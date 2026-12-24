# frozen_string_literal: true

require "json"
require "openssl"
require "securerandom"
require "time"

module ::DiscourseWinterSnow
  class WeatherService
    TOKEN_TTL_SECONDS = 6 * 3600
    DAILY_LOCK_TTL_SECONDS = 48 * 3600
    USER_MUTEX_TTL_SECONDS = 10
    TIMEZONE_CHANGE_COOLDOWN_SECONDS = 18 * 3600

    # Minimal fallback offsets when running outside Rails ActiveSupport::TimeZone
    FALLBACK_TZ_OFFSETS = {
      "UTC" => "+00:00",
      "Europe/London" => "+00:00",
      "Europe/Berlin" => "+01:00",
      "Asia/Shanghai" => "+08:00",
      "Asia/Taipei" => "+08:00",
      "Asia/Hong_Kong" => "+08:00",
      "Asia/Tokyo" => "+09:00",
      "Pacific/Auckland" => "+13:00",
      "Pacific/Kiritimati" => "+14:00",
      "Pacific/Niue" => "-11:00",
      "America/Los_Angeles" => "-08:00",
      "America/New_York" => "-05:00",
    }.freeze

    def initialize(
      store: nil,
      redis: nil,
      settings: nil,
      badge_manager: nil,
      clock: nil,
      secret_key_base: nil
    )
      @store = store || default_store
      @redis = redis || default_redis
      @settings = settings || (defined?(SiteSetting) ? SiteSetting : nil)
      @badge_manager = badge_manager || BadgeManager
      @clock = clock || -> { Time.now.utc }
      @secret_key_base = secret_key_base
    end

    def status_for(user)
      tz_name = resolve_timezone_for(user)
      now = current_server_time(user, tz_name: tz_name)
      today_str = now.strftime("%Y-%m-%d")

      unless enabled? && active_date?(now)
        return {
          active: false,
          authenticated: !user.nil?,
          should_snow: false,
          today: today_str,
          timezone: tz_name,
        }
      end

      # Anonymous guests always get light snow only, bottom-left only, zero badges / tokens
      if user.nil?
        return {
          active: true,
          authenticated: false,
          weather: "light",
          should_snow: true,
          already_swept_today: false,
          can_replay_blizzard: false,
          season_sweeps: 0,
          target_sweeps: target_sweeps,
          sweep_token: nil,
          today: today_str,
          timezone: tz_name,
        }
      end

      season = season_key(now)
      weather = weather_for(user_id: user.id, date_str: today_str, season: season)
      record = load_user_record(user.id, season)
      dates = Array(record["dates"])
      already_swept =
        already_swept_or_past_date?(dates, today_str) ||
          timezone_change_cooldown_active?(record, tz_name, now)
      replay_blizzard =
        can_replay_blizzard?(user, today_weather: weather, record: record, tz_name: tz_name)

      if already_swept
        return {
          active: true,
          authenticated: true,
          weather: weather,
          should_snow: false,
          already_swept_today: true,
          can_replay_blizzard: replay_blizzard,
          season: season,
          season_sweeps: dates.length,
          target_sweeps: target_sweeps,
          sweep_token: nil,
          today: today_str,
          timezone: tz_name,
        }
      end

      token =
        if eligible_for_badges?(user) && !readonly_mode?
          issue_sweep_token(
            user_id: user.id,
            date_str: today_str,
            season: season,
            weather: weather,
            tz_name: tz_name,
            now: now,
          )
        end

      {
        active: true,
        authenticated: true,
        weather: weather,
        should_snow: true,
        already_swept_today: false,
        can_replay_blizzard: replay_blizzard,
        season: season,
        season_sweeps: dates.length,
        target_sweeps: target_sweeps,
        sweep_token: token,
        min_dwell_seconds: min_dwell_seconds,
        today: today_str,
        timezone: tz_name,
      }
    end

    def record_sweep!(user, token:)
      tz_name = resolve_timezone_for(user)
      now = current_server_time(user, tz_name: tz_name)
      today_str = now.strftime("%Y-%m-%d")

      return { ok: false, reason: "inactive" } unless enabled? && active_date?(now)
      return { ok: false, reason: "readonly" } if readonly_mode?
      return { ok: false, reason: "unauthenticated" } if user.nil?
      return { ok: false, reason: "user_ineligible" } unless active_user?(user)
      return { ok: false, reason: "trust_level_too_low" } unless meets_trust_level?(user)

      season = season_key(now)
      weather = weather_for(user_id: user.id, date_str: today_str, season: season)

      parsed = parse_token(token)
      return { ok: false, reason: "invalid_token" } unless parsed

      nonce, issued_at, sig = parsed
      expected_sig = sign_token(
        user_id: user.id,
        date_str: today_str,
        nonce: nonce,
        issued_at: issued_at,
        weather: weather,
        tz_name: tz_name,
      )
      return { ok: false, reason: "invalid_signature" } unless secure_compare(sig, expected_sig)

      t_key = active_token_redis_key(user.id, today_str)
      raw_payload = @redis.get(t_key)
      return { ok: false, reason: "token_expired_or_used" } unless raw_payload

      payload = JSON.parse(raw_payload)
      if !secure_compare(payload["nonce"].to_s, nonce) ||
           payload["issued_at"].to_i != issued_at ||
           payload["weather"].to_s != weather ||
           payload["season"].to_s != season ||
           payload["timezone"].to_s != tz_name
        return { ok: false, reason: "token_mismatch" }
      end

      elapsed = now.to_i - issued_at
      if elapsed < min_dwell_seconds
        return {
          ok: false,
          reason: "too_early",
          retry_after: min_dwell_seconds - elapsed,
        }
      end

      # Per-user short atomic mutex closes cross-timezone concurrent race windows on PluginStore
      mutex_key = user_mutex_redis_key(user.id)
      unless acquire_lock(mutex_key, USER_MUTEX_TTL_SECONDS)
        return { ok: false, reason: "concurrent_sweep" }
      end

      begin
        # Atomically consume single-use token (prevents replay)
        consumed = @redis.del(t_key)
        return { ok: false, reason: "token_already_used" } unless consumed.to_i == 1

        # Atomic per-user daily lock (prevents concurrent race double-counting)
        lock_key = daily_lock_redis_key(user.id, season, today_str)
        lock_acquired = acquire_lock(lock_key, DAILY_LOCK_TTL_SECONDS)

        record = load_user_record(user.id, season)
        dates = Array(record["dates"])
        blizzard_dates = Array(record["blizzard_dates"])

        if !lock_acquired ||
             already_swept_or_past_date?(dates, today_str) ||
             timezone_change_cooldown_active?(record, tz_name, now)
          return {
            ok: true,
            already_recorded: true,
            weather: weather,
            can_replay_blizzard:
              can_replay_blizzard?(user, today_weather: weather, record: record, tz_name: tz_name),
            season: season,
            season_sweeps: dates.length,
            target_sweeps: target_sweeps,
            granted_badges: [],
          }
        end

        dates << today_str
        blizzard_dates << today_str if weather == "blizzard" && !blizzard_dates.include?(today_str)

        updated_record = {
          "dates" => dates,
          "blizzard_dates" => blizzard_dates,
          "last_tz" => tz_name,
          "last_sweep_at" => now.to_i,
          "updated_at" => now.iso8601,
        }
        save_user_record(user.id, season, updated_record)

        granted =
          @badge_manager.grant_for_sweep!(
            user,
            season_sweeps: dates.length,
            weather: weather,
          )

        {
          ok: true,
          already_recorded: false,
          weather: weather,
          can_replay_blizzard:
            can_replay_blizzard?(
              user,
              today_weather: weather,
              record: updated_record,
              tz_name: tz_name,
            ),
          season: season,
          season_sweeps: dates.length,
          target_sweeps: target_sweeps,
          granted_badges: granted,
        }
      ensure
        @redis.del(mutex_key)
      end
    rescue JSON::ParserError
      { ok: false, reason: "invalid_token_payload" }
    end

    def active_now?(user = nil, tz_name: nil)
      return false unless enabled?

      resolved_tz = tz_name || resolve_timezone_for(user)
      active_date?(current_server_time(user, tz_name: resolved_tz))
    end

    def can_replay_blizzard?(user, today_weather: nil, record: nil, tz_name: nil)
      return false if user.nil? || !enabled?

      resolved_tz = tz_name || resolve_timezone_for(user)
      now = current_server_time(user, tz_name: resolved_tz)
      return false unless active_date?(now)

      today_str = now.strftime("%Y-%m-%d")
      season = season_key(now)

      weather = today_weather || weather_for(user_id: user.id, date_str: today_str, season: season)
      return true if weather == "blizzard"

      rec = record || load_user_record(user.id, season)
      return true if Array(rec["blizzard_dates"]).any?

      if @badge_manager.respond_to?(:user_has_blizzard_badge?)
        return true if @badge_manager.user_has_blizzard_badge?(user)
      end

      false
    end

    def weather_for(user_id:, date_str:, season:)
      override = setting(:winter_snow_test_force_weather, "").to_s.strip
      return override if override == "light" || override == "blizzard"

      chance = setting(:winter_snow_blizzard_chance_percent, 1).to_i.clamp(0, 100)
      return "light" if chance <= 0
      return "blizzard" if chance >= 100

      digest = OpenSSL::HMAC.digest(
        "SHA256",
        signing_key,
        "blizzard:#{season}:#{date_str}:#{user_id}",
      )
      roll = digest.unpack1("N") % 100
      roll < chance ? "blizzard" : "light"
    end

    def season_key(time)
      if time.month >= 7
        "#{time.year}-#{time.year + 1}"
      else
        "#{time.year - 1}-#{time.year}"
      end
    end

    def active_date?(time)
      raw = active_dates_setting
      return true if raw.empty?

      month = time.month.to_i
      day = time.day.to_i
      md = month * 100 + day

      rules = parse_active_date_rules(raw)
      return false if rules.empty?

      rules.any? do |rule|
        case rule[:type]
        when :range
          start_md = rule[:start_md]
          end_md = rule[:end_md]
          if start_md <= end_md
            md >= start_md && md <= end_md
          else
            md >= start_md || md <= end_md
          end
        when :month
          month == rule[:month]
        else
          false
        end
      end
    end

    def active_month?(month)
      active_date?(Time.utc(2026, month.to_i, 15))
    end

    def resolve_timezone_for(user = nil)
      if use_user_timezone? && user
        user_tz = extract_user_timezone(user)
        return user_tz if valid_timezone?(user_tz)
      end

      fallback = setting(:winter_snow_timezone, "UTC").to_s.strip
      return fallback if valid_timezone?(fallback)

      "UTC"
    end

    def current_server_time(user = nil, tz_name: nil)
      utc_now = @clock.call.utc
      resolved = tz_name || resolve_timezone_for(user)

      if defined?(ActiveSupport::TimeZone)
        tz = ActiveSupport::TimeZone[resolved]
        return utc_now.in_time_zone(tz) if tz
      end

      offset = FALLBACK_TZ_OFFSETS[resolved]
      return utc_now.getlocal(offset) if offset

      utc_now
    end

    private

    def enabled?
      !!setting(:winter_snow_enabled, true)
    end

    def use_user_timezone?
      !!setting(:winter_snow_use_user_timezone, true)
    end

    def extract_user_timezone(user)
      tz =
        if user.respond_to?(:user_option) && user.user_option.respond_to?(:timezone)
          user.user_option.timezone
        elsif user.respond_to?(:timezone)
          user.timezone
        end
      tz.to_s.strip
    end

    def valid_timezone?(tz_name)
      return false if tz_name.nil? || tz_name.empty?

      if defined?(ActiveSupport::TimeZone)
        return !ActiveSupport::TimeZone[tz_name].nil?
      end

      FALLBACK_TZ_OFFSETS.key?(tz_name)
    end

    def already_swept_or_past_date?(dates, today_str)
      return false if dates.empty?

      dates.include?(today_str) || today_str <= dates.max.to_s
    end

    def timezone_change_cooldown_active?(record, tz_name, now)
      last_tz = record["last_tz"].to_s.strip
      last_sweep_at = record["last_sweep_at"].to_i
      return false if last_tz.empty? || last_sweep_at <= 0
      return false if last_tz == tz_name

      (now.to_i - last_sweep_at) < TIMEZONE_CHANGE_COOLDOWN_SECONDS
    end

    def active_dates_setting
      val = setting(:winter_snow_active_dates, nil)
      val = setting(:winter_snow_active_months, nil) if val.nil?
      val = "12-20..02-10" if val.nil?
      val.to_s.strip
    end

    def parse_active_date_rules(raw)
      rules = []
      raw.split(",").each do |part|
        token = part.strip
        next if token.empty?

        if (m = token.match(/\A(\d{1,2})[-\/](\d{1,2})\s*(?:\.\.|~|to|\s-\s)\s*(\d{1,2})[-\/](\d{1,2})\z/i))
          sm, sd, em, ed = m.captures.map(&:to_i)
          if valid_month_day?(sm, sd) && valid_month_day?(em, ed)
            rules << { type: :range, start_md: sm * 100 + sd, end_md: em * 100 + ed }
          end
        elsif (m = token.match(/\A(\d{1,2})[-\/](\d{1,2})\z/))
          sm, sd = m.captures.map(&:to_i)
          if valid_month_day?(sm, sd)
            md = sm * 100 + sd
            rules << { type: :range, start_md: md, end_md: md }
          end
        elsif token.match?(/\A\d{1,2}\z/)
          mon = token.to_i
          rules << { type: :month, month: mon } if mon >= 1 && mon <= 12
        end
      end
      rules
    end

    def valid_month_day?(month, day)
      month >= 1 && month <= 12 && day >= 1 && day <= 31
    end

    def target_sweeps
      val = setting(:winter_snow_sweeps_for_keeper_badge, 5).to_i
      val < 1 ? 5 : val
    end

    def min_dwell_seconds
      setting(:winter_snow_min_dwell_seconds, 3).to_i.clamp(0, 60)
    end

    def active_user?(user)
      return false if user.respond_to?(:id) && user.id.to_i <= 0

      active = user.respond_to?(:active?) ? user.active? : true
      suspended = user.respond_to?(:suspended?) ? user.suspended? : false
      staged = user.respond_to?(:staged?) ? user.staged? : false
      active && !suspended && !staged
    end

    def readonly_mode?
      defined?(Discourse) && Discourse.respond_to?(:readonly_mode?) && Discourse.readonly_mode?
    end

    def meets_trust_level?(user)
      min_tl = setting(:winter_snow_min_trust_level, 0).to_i.clamp(0, 4)
      tl = user.respond_to?(:trust_level) ? user.trust_level.to_i : 0
      tl >= min_tl
    end

    def eligible_for_badges?(user)
      active_user?(user) && meets_trust_level?(user)
    end

    def issue_sweep_token(user_id:, date_str:, season:, weather:, tz_name:, now:)
      t_key = active_token_redis_key(user_id, date_str)

      # O(1) Redis memory: reuse existing active token for the same user/day/weather/timezone
      existing_raw = @redis.get(t_key)
      if existing_raw
        begin
          existing = JSON.parse(existing_raw)
          if existing["token"].is_a?(String) &&
               !existing["token"].empty? &&
               existing["weather"].to_s == weather &&
               existing["season"].to_s == season &&
               existing["timezone"].to_s == tz_name &&
               existing["issued_at"].to_i > 0
            return existing["token"]
          end
        rescue JSON::ParserError
          # Regenerate corrupted token payload below
        end
      end

      nonce = SecureRandom.hex(16)
      issued_at = now.to_i
      sig = sign_token(
        user_id: user_id,
        date_str: date_str,
        nonce: nonce,
        issued_at: issued_at,
        weather: weather,
        tz_name: tz_name,
      )
      token = "#{nonce}.#{issued_at}.#{sig}"
      payload = {
        token: token,
        nonce: nonce,
        issued_at: issued_at,
        weather: weather,
        season: season,
        timezone: tz_name,
      }.to_json
      @redis.setex(t_key, TOKEN_TTL_SECONDS, payload)
      token
    end

    def parse_token(token)
      return nil unless token.is_a?(String)

      parts = token.strip.split(".")
      return nil unless parts.length == 3

      nonce, issued_str, sig = parts
      return nil unless nonce.match?(/\A[0-9a-f]{32}\z/)
      return nil unless issued_str.match?(/\A\d+\z/)
      return nil unless sig.match?(/\A[0-9a-f]{64}\z/)

      [nonce, issued_str.to_i, sig]
    end

    def sign_token(user_id:, date_str:, nonce:, issued_at:, weather:, tz_name:)
      OpenSSL::HMAC.hexdigest(
        "SHA256",
        signing_key,
        "sweep:#{user_id}:#{date_str}:#{nonce}:#{issued_at}:#{weather}:#{tz_name}",
      )
    end

    def signing_key
      custom = setting(:winter_snow_secret_salt, "").to_s.strip
      base = @secret_key_base.to_s.strip
      if base.empty? && defined?(Rails) && Rails.respond_to?(:application)
        base = Rails.application&.secret_key_base.to_s.strip
      end
      if base.empty?
        base = persistent_fallback_secret
      end
      "#{base}:#{custom}:discourse-winter-snow"
    end

    def persistent_fallback_secret
      if @store
        stored = @store.get(STORE_NAMESPACE, "auto_signing_secret").to_s.strip
        return stored unless stored.empty?

        generated = SecureRandom.hex(32)
        @store.set(STORE_NAMESPACE, "auto_signing_secret", generated) unless readonly_mode?
        return generated
      end
      @ephemeral_fallback_secret ||= SecureRandom.hex(32)
    end

    def secure_compare(a, b)
      return false unless a.is_a?(String) && b.is_a?(String) && a.bytesize == b.bytesize

      if defined?(OpenSSL.fixed_length_secure_compare)
        OpenSSL.fixed_length_secure_compare(a, b)
      else
        res = 0
        a.bytes.zip(b.bytes) { |x, y| res |= (x ^ y) }
        res == 0
      end
    end

    def acquire_lock(key, ttl_seconds)
      result = @redis.set(key, "1", nx: true, ex: ttl_seconds)
      result == true || result == "OK"
    end

    def active_token_redis_key(user_id, date_str)
      "winter_snow:active_token:#{user_id}:#{date_str}"
    end

    def user_mutex_redis_key(user_id)
      "winter_snow:user_mutex:#{user_id}"
    end

    def daily_lock_redis_key(user_id, season, date_str)
      "winter_snow:daily_lock:#{season}:#{date_str}:#{user_id}"
    end

    def user_record_key(user_id, season)
      "sweeps:#{season}:u#{user_id}"
    end

    def load_user_record(user_id, season)
      val = @store.get(STORE_NAMESPACE, user_record_key(user_id, season))
      val.is_a?(Hash) ? val : { "dates" => [], "blizzard_dates" => [] }
    end

    def save_user_record(user_id, season, record)
      @store.set(STORE_NAMESPACE, user_record_key(user_id, season), record)
    end

    def setting(name, default)
      return default unless @settings

      if @settings.respond_to?(name)
        val = @settings.public_send(name)
        return val.nil? ? default : val
      end
      if @settings.is_a?(Hash)
        return @settings.fetch(name, @settings.fetch(name.to_s, default))
      end
      default
    end

    def default_store
      defined?(PluginStore) ? PluginStore : nil
    end

    def default_redis
      defined?(Discourse) && Discourse.respond_to?(:redis) ? Discourse.redis : nil
    end
  end
end
