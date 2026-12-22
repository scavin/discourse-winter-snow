# frozen_string_literal: true

require "minitest/autorun"
require "ostruct"
require "time"

module ::DiscourseWinterSnow
  PLUGIN_NAME = "discourse-winter-snow"
  STORE_NAMESPACE = "discourse_winter_snow"
end

module BadgeType
  Gold = 1
  Silver = 2
  Bronze = 3
end

module BadgeGrouping
  Community = 2
  Other = 5
end

class FakePluginStore
  def initialize
    @data = {}
  end

  def get(ns, key)
    @data[[ns, key]]
  end

  def set(ns, key, val)
    @data[[ns, key]] = val
  end
end

class FakeRedis
  def initialize
    @kv = {}
  end

  def get(key)
    @kv[key]
  end

  def setex(key, _ttl, val)
    @kv[key] = val
    "OK"
  end

  def set(key, val, nx: false, ex: nil)
    return false if nx && @kv.key?(key)

    @kv[key] = val
    true
  end

  def del(key)
    @kv.key?(key) ? (@kv.delete(key); 1) : 0
  end
end

class FakeBadgeManager
  attr_reader :grants

  def initialize
    @grants = []
    @awarded = {}
  end

  def grant_for_sweep!(user, season_sweeps:, weather:)
    keys = ["first_sweep"]
    keys << "snow_keeper" if season_sweeps >= 5
    keys << "blizzard_survivor" if weather == "blizzard"

    newly = []
    keys.each do |k|
      pair = [user.id, k]
      next if @awarded[pair]

      @awarded[pair] = true
      entry = { key: k, name: k }
      @grants << { user_id: user.id, key: k }
      newly << entry
    end
    newly
  end
end

require_relative "../lib/discourse_winter_snow/badge_manager"
require_relative "../lib/discourse_winter_snow/weather_service"

class WeatherServiceTest < Minitest::Test
  def setup
    @store = FakePluginStore.new
    @redis = FakeRedis.new
    @badges = FakeBadgeManager.new
    @now = Time.utc(2026, 12, 22, 10, 0, 0) # 18:00 Asia/Shanghai
    @settings = {
      winter_snow_enabled: true,
      winter_snow_active_months: "11,12,1,2",
      winter_snow_blizzard_chance_percent: 1,
      winter_snow_sweeps_for_keeper_badge: 5,
      winter_snow_min_dwell_seconds: 3,
      winter_snow_min_trust_level: 0,
      winter_snow_timezone: "Asia/Shanghai",
      winter_snow_secret_salt: "test-salt",
      winter_snow_test_force_weather: "",
    }
    @service = DiscourseWinterSnow::WeatherService.new(
      store: @store,
      redis: @redis,
      settings: @settings,
      badge_manager: @badges,
      clock: -> { @now },
      secret_key_base: "unit-test-secret",
    )
    @user = OpenStruct.new(id: 42, active?: true, suspended?: false, trust_level: 1)
  end

  def test_anonymous_user_gets_light_snow_without_token_and_cannot_sweep
    status = @service.status_for(nil)
    assert_equal true, status[:active]
    assert_equal false, status[:authenticated]
    assert_equal "light", status[:weather]
    assert_equal true, status[:should_snow]
    assert_nil status[:sweep_token]

    res = @service.record_sweep!(nil, token: "anything")
    assert_equal false, res[:ok]
    assert_equal "unauthenticated", res[:reason]
  end

  def test_deterministic_blizzard_roll_and_one_percent_distribution
    first = @service.weather_for(user_id: 99, date_str: "2026-12-22", season: "2026-2027")
    50.times do
      assert_equal first, @service.weather_for(user_id: 99, date_str: "2026-12-22", season: "2026-2027")
    end

    blizzards = (1..2000).count do |uid|
      @service.weather_for(user_id: uid, date_str: "2026-12-22", season: "2026-2027") == "blizzard"
    end
    assert_operator blizzards, :>=, 5
    assert_operator blizzards, :<=, 45
  end

  def test_min_dwell_time_blocks_instant_bot_without_burning_token
    status = @service.status_for(@user)
    token = status[:sweep_token]
    refute_nil token

    # 1 second later -> too_early, token preserved
    @now += 1
    early = @service.record_sweep!(@user, token: token)
    assert_equal false, early[:ok]
    assert_equal "too_early", early[:reason]
    assert_equal 2, early[:retry_after]

    # 3 seconds later -> succeeds with same token
    @now += 2
    ok = @service.record_sweep!(@user, token: token)
    assert_equal true, ok[:ok]
    assert_equal false, ok[:already_recorded]
    assert_equal 1, ok[:season_sweeps]
    assert_equal ["first_sweep"], ok[:granted_badges].map { |b| b[:key] }

    # Replaying consumed token -> rejected
    replay = @service.record_sweep!(@user, token: token)
    assert_equal false, replay[:ok]
    assert_equal "token_expired_or_used", replay[:reason]
  end

  def test_tampered_token_or_wrong_user_is_rejected
    token = @service.status_for(@user)[:sweep_token]
    @now += 5

    other_user = OpenStruct.new(id: 999, active?: true, suspended?: false, trust_level: 2)
    stolen = @service.record_sweep!(other_user, token: token)
    assert_equal false, stolen[:ok]
    assert_equal "invalid_signature", stolen[:reason]

    parts = token.split(".")
    tampered = "#{parts[0]}.#{parts[1].to_i - 10}.#{parts[2]}"
    res = @service.record_sweep!(@user, token: tampered)
    assert_equal false, res[:ok]
    assert_equal "invalid_signature", res[:reason]
  end

  def test_multi_tab_same_day_double_sweep_is_deduplicated
    token1 = @service.status_for(@user)[:sweep_token]
    token2 = @service.status_for(@user)[:sweep_token]
    @now += 5

    res1 = @service.record_sweep!(@user, token: token1)
    assert_equal true, res1[:ok]
    assert_equal false, res1[:already_recorded]
    assert_equal 1, res1[:season_sweeps]

    res2 = @service.record_sweep!(@user, token: token2)
    assert_equal true, res2[:ok]
    assert_equal true, res2[:already_recorded]
    assert_equal 1, res2[:season_sweeps]
    assert_empty res2[:granted_badges]
  end

  def test_trust_level_and_suspended_gates
    @settings[:winter_snow_min_trust_level] = 2
    low_tl_user = OpenStruct.new(id: 7, active?: true, suspended?: false, trust_level: 1)
    assert_nil @service.status_for(low_tl_user)[:sweep_token]
    res = @service.record_sweep!(low_tl_user, token: "abc")
    assert_equal "trust_level_too_low", res[:reason]

    @settings[:winter_snow_min_trust_level] = 0
    suspended = OpenStruct.new(id: 8, active?: true, suspended?: true, trust_level: 3)
    res2 = @service.record_sweep!(suspended, token: "abc")
    assert_equal "user_ineligible", res2[:reason]
  end

  def test_cross_year_five_sweeps_and_blizzard_grant_all_three_badges
    days = [
      [Time.utc(2026, 12, 28, 4, 0, 0), "light"],
      [Time.utc(2026, 12, 29, 4, 0, 0), "light"],
      [Time.utc(2026, 12, 30, 4, 0, 0), "light"],
      [Time.utc(2026, 12, 31, 4, 0, 0), "light"],
      [Time.utc(2027, 1, 2, 4, 0, 0), "blizzard"],
    ]

    results = []
    days.each do |time, forced_weather|
      @now = time
      @settings[:winter_snow_test_force_weather] = forced_weather
      st = @service.status_for(@user)
      assert_equal true, st[:should_snow]
      assert_equal forced_weather, st[:weather]

      @now += 4
      results << @service.record_sweep!(@user, token: st[:sweep_token])
    end

    assert_equal ["first_sweep"], results[0][:granted_badges].map { |b| b[:key] }
    assert_empty results[1][:granted_badges]
    assert_empty results[2][:granted_badges]
    assert_empty results[3][:granted_badges]
    assert_equal %w[snow_keeper blizzard_survivor], results[4][:granted_badges].map { |b| b[:key] }
    assert_equal 5, results[4][:season_sweeps]
    assert_equal "2026-2027", results[4][:season]

    # Visiting again on Day 5 should not trigger snow again
    after = @service.status_for(@user)
    assert_equal false, after[:should_snow]
    assert_equal true, after[:already_swept_today]
  end
end
