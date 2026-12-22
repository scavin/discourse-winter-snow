# frozen_string_literal: true

require "json"
require "openssl"
require "securerandom"
require "time"

module ::DiscourseWinterSnow
  class WeatherService
    TOKEN_TTL_SECONDS = 6 * 3600
    DAILY_LOCK_TTL_SECONDS = 48 * 3600

    # Minimal fallback offsets when running outside Rails ActiveSupport::TimeZone
    FALLBACK_TZ_OFFSETS = {
      "UTC" => "+00:00",
      "Asia/Shanghai" => "+08:00",
      "Asia/Taipei" => "+08:00",
      "Asia/Hong_Kong" => "+08:00",
      "Asia/Tokyo" => "+09:00",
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
      now = current_server_time
      today_str = now.strftime("%Y-%m-%d")

      unless enabled? && active_month?(now.month)
        return {
          active: false,
          authenticated: !user.nil?,
          should_snow: false,
          today: today_str,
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
          season_sweeps: 0,
          target_sweeps: target_sweeps,
          sweep_token: nil,
          today: today_str,
        }
      end

      season = season_key(now)
      weather = weather_for(user_id: user.id, date_str: today_str, season: season)
      record = load_user_record(user.id, season)
      dates = Array(record["dates"])
      already_swept = dates.include?(today_str)

      if already_swept
        return {
          active: true,
          authenticated: true,
          weather: weather,
          should_snow: false,
          already_swept_today: true,
          season: season,
          season_sweeps: dates.length,
          target_sweeps: target_sweeps,
          sweep_token: nil,
          today: today_str,
        }
      end

      token =
        if eligible_for_badges?(user)
          issue_sweep_token(
            user_id: user.id,
            date_str: today_str,
            season: season,
            weather: weather,
            now: now,
          )
        end

      {
        active: true,
        authenticated: true,
        weather: weather,
        should_snow: true,
        already_swept_today: false,
        season: season,
        season_sweeps: dates.length,
        target_sweeps: target_sweeps,
        sweep_token: token,
        min_dwell_seconds: min_dwell_seconds,
        today: today_str,
      }
    end

    def record_sweep!(user, token:)
      now = current_server_time
      today_str = now.strftime("%Y-%m-%d")

      return { ok: false, reason: "inactive" } unless enabled? && active_month?(now.month)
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
      )
      return { ok: false, reason: "invalid_signature" } unless secure_compare(sig, expected_sig)

      t_key = token_redis_key(user.id, today_str, nonce)
      raw_payload = @redis.get(t_key)
      return { ok: false, reason: "token_expired_or_used" } unless raw_payload

      payload = JSON.parse(raw_payload)
      if payload["issued_at"].to_i != issued_at ||
           payload["weather"].to_s != weather ||
           payload["season"].to_s != season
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

      # Atomically consume single-use nonce (prevents replay)
      consumed = @redis.del(t_key)
      return { ok: false, reason: "token_already_used" } unless consumed.to_i == 1

      # Atomic per-user daily lock (prevents concurrent race double-counting)
      lock_key = daily_lock_redis_key(user.id, season, today_str)
      lock_acquired = acquire_daily_lock(lock_key)

      record = load_user_record(user.id, season)
      dates = Array(record["dates"])
      blizzard_dates = Array(record["blizzard_dates"])

      if !lock_acquired || dates.include?(today_str)
        return {
          ok: true,
          already_recorded: true,
          weather: weather,
          season: season,
          season_sweeps: dates.length,
          target_sweeps: target_sweeps,
          granted_badges: [],
        }
      end

      dates << today_str
      blizzard_dates << today_str if weather == "blizzard" && !blizzard_dates.include?(today_str)

      save_user_record(
        user.id,
        season,
        {
          "dates" => dates,
          "blizzard_dates" => blizzard_dates,
          "updated_at" => now.iso8601,
        },
      )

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
        season: season,
        season_sweeps: dates.length,
        target_sweeps: target_sweeps,
        granted_badges: granted,
      }
    rescue JSON::ParserError
      { ok: false, reason: "invalid_token_payload" }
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

    def active_month?(month)
      raw = setting(:winter_snow_active_months, "11,12,1,2").to_s.strip
      return true if raw.empty?

      months =
        raw
          .split(",")
          .map { |s| s.strip.to_i }
          .select { |m| m >= 1 && m <= 12 }
      return true if months.empty?

      months.include?(month.to_i)
    end

    def current_server_time
      utc_now = @clock.call.utc
      tz_name = setting(:winter_snow_timezone, "Asia/Shanghai").to_s.strip
      tz_name = "UTC" if tz_name.empty?

      if defined?(ActiveSupport::TimeZone)
        tz = ActiveSupport::TimeZone[tz_name]
        return utc_now.in_time_zone(tz) if tz
      end

      offset = FALLBACK_TZ_OFFSETS[tz_name]
      return utc_now.getlocal(offset) if offset

      utc_now
    end

    private

    def enabled?
      !!setting(:winter_snow_enabled, true)
    end

    def target_sweeps
      val = setting(:winter_snow_sweeps_for_keeper_badge, 5).to_i
      val < 1 ? 5 : val
    end

    def min_dwell_seconds
      setting(:winter_snow_min_dwell_seconds, 3).to_i.clamp(0, 60)
    end

    def active_user?(user)
      active = user.respond_to?(:active?) ? user.active? : true
      suspended = user.respond_to?(:suspended?) ? user.suspended? : false
      active && !suspended
    end

    def meets_trust_level?(user)
      min_tl = setting(:winter_snow_min_trust_level, 0).to_i.clamp(0, 4)
      tl = user.respond_to?(:trust_level) ? user.trust_level.to_i : 0
      tl >= min_tl
    end

    def eligible_for_badges?(user)
      active_user?(user) && meets_trust_level?(user)
    end

    def issue_sweep_token(user_id:, date_str:, season:, weather:, now:)
      nonce = SecureRandom.hex(16)
      issued_at = now.to_i
      sig = sign_token(
        user_id: user_id,
        date_str: date_str,
        nonce: nonce,
        issued_at: issued_at,
        weather: weather,
      )
      payload = {
        issued_at: issued_at,
        weather: weather,
        season: season,
      }.to_json
      @redis.setex(token_redis_key(user_id, date_str, nonce), TOKEN_TTL_SECONDS, payload)
      "#{nonce}.#{issued_at}.#{sig}"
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

    def sign_token(user_id:, date_str:, nonce:, issued_at:, weather:)
      OpenSSL::HMAC.hexdigest(
        "SHA256",
        signing_key,
        "sweep:#{user_id}:#{date_str}:#{nonce}:#{issued_at}:#{weather}",
      )
    end

    def signing_key
      custom = setting(:winter_snow_secret_salt, "").to_s.strip
      base =
        @secret_key_base ||
          (defined?(Rails) && Rails.respond_to?(:application) && Rails.application&.secret_key_base) ||
          "discourse-winter-snow-fallback-key"
      "#{base}:#{custom}:discourse-winter-snow"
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

    def acquire_daily_lock(key)
      result = @redis.set(key, "1", nx: true, ex: DAILY_LOCK_TTL_SECONDS)
      result == true || result == "OK"
    end

    def token_redis_key(user_id, date_str, nonce)
      "winter_snow:token:#{user_id}:#{date_str}:#{nonce}"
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
