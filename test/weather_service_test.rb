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
  attr_reader :kv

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

  def user_has_blizzard_badge?(user)
    return false unless user

    !!@awarded[[user.id, "blizzard_survivor"]]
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
      winter_snow_active_dates: "12-20..02-10",
      winter_snow_use_user_timezone: true,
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

  def test_multi_tab_same_day_reuses_single_redis_key_and_prevents_double_sweep
    tokens = 25.times.map { @service.status_for(@user)[:sweep_token] }
    assert_equal 1, tokens.uniq.length
    assert_equal 1, @redis.kv.keys.count { |k| k.start_with?("winter_snow:active_token:") }

    @now += 5
    res1 = @service.record_sweep!(@user, token: tokens[0])
    assert_equal true, res1[:ok]
    assert_equal false, res1[:already_recorded]
    assert_equal 1, res1[:season_sweeps]

    res2 = @service.record_sweep!(@user, token: tokens[1])
    assert_equal false, res2[:ok]
    assert_equal "token_expired_or_used", res2[:reason]
  end

  def test_staged_and_system_users_are_ineligible_and_concurrent_mutex_blocks_race
    staged_user = OpenStruct.new(id: 501, active?: true, suspended?: false, staged?: true, trust_level: 2)
    system_user = OpenStruct.new(id: -1, active?: true, suspended?: false, staged?: false, trust_level: 4)
    assert_nil @service.status_for(staged_user)[:sweep_token]
    assert_nil @service.status_for(system_user)[:sweep_token]
    assert_equal "user_ineligible", @service.record_sweep!(staged_user, token: "abc")[:reason]
    assert_equal "user_ineligible", @service.record_sweep!(system_user, token: "abc")[:reason]

    # Simulate an in-flight concurrent sweep holding the per-user mutex
    token = @service.status_for(@user)[:sweep_token]
    @now += 5
    @redis.set("winter_snow:user_mutex:#{@user.id}", "1", nx: true, ex: 10)
    blocked = @service.record_sweep!(@user, token: token)
    assert_equal false, blocked[:ok]
    assert_equal "concurrent_sweep", blocked[:reason]

    # Once mutex is released, the untouched token still succeeds cleanly
    @redis.del("winter_snow:user_mutex:#{@user.id}")
    ok = @service.record_sweep!(@user, token: token)
    assert_equal true, ok[:ok]
    assert_equal 1, ok[:season_sweeps]
    assert_nil @redis.get("winter_snow:user_mutex:#{@user.id}")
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

  def test_active_date_range_dec_20_to_feb_10_boundaries
    # Dec 19 (Asia/Shanghai) -> inactive
    @now = Time.utc(2026, 12, 19, 12, 0, 0)
    assert_equal false, @service.status_for(@user)[:active]
    assert_equal "inactive", @service.record_sweep!(@user, token: "abc")[:reason]

    # Dec 20 00:05 Asia/Shanghai (Dec 19 16:05 UTC) -> active!
    @now = Time.utc(2026, 12, 19, 16, 5, 0)
    assert_equal true, @service.status_for(@user)[:active]

    # Dec 31 & Jan 1 -> active
    @now = Time.utc(2026, 12, 31, 10, 0, 0)
    assert_equal true, @service.status_for(@user)[:active]
    @now = Time.utc(2027, 1, 1, 10, 0, 0)
    assert_equal true, @service.status_for(@user)[:active]

    # Feb 10 23:50 Asia/Shanghai (Feb 10 15:50 UTC) -> active!
    @now = Time.utc(2027, 2, 10, 15, 50, 0)
    assert_equal true, @service.status_for(@user)[:active]

    # Feb 11 00:05 Asia/Shanghai (Feb 10 16:05 UTC) -> inactive!
    @now = Time.utc(2027, 2, 10, 16, 5, 0)
    assert_equal false, @service.status_for(@user)[:active]
    assert_equal "inactive", @service.record_sweep!(@user, token: "abc")[:reason]

    # Blank setting -> year-round active for testing
    @settings[:winter_snow_active_dates] = ""
    @now = Time.utc(2027, 7, 15, 10, 0, 0)
    assert_equal true, @service.status_for(@user)[:active]
  end

  def test_bundled_badge_images_exist
    DiscourseWinterSnow::BadgeManager::BADGE_SPECS.each do |_key, spec|
      path = DiscourseWinterSnow::BadgeManager.badge_image_path(spec)
      refute_nil path
      assert File.exist?(path), "Expected bundled badge image at #{path}"
      refute_nil spec[:setting_key]
    end
  end

  def test_global_users_use_their_own_discourse_profile_timezone
    tokyo_user = OpenStruct.new(
      id: 101,
      active?: true,
      suspended?: false,
      trust_level: 1,
      user_option: OpenStruct.new(timezone: "Asia/Tokyo"),
    )
    ny_user = OpenStruct.new(
      id: 102,
      active?: true,
      suspended?: false,
      trust_level: 1,
      user_option: OpenStruct.new(timezone: "America/New_York"),
    )
    invalid_tz_user = OpenStruct.new(
      id: 103,
      active?: true,
      suspended?: false,
      trust_level: 1,
      user_option: OpenStruct.new(timezone: "Mars/Olympus"),
    )

    # 2026-12-19 15:30 UTC => Tokyo is 2026-12-20 00:30 (active!), New York is 2026-12-19 10:30 (inactive!)
    @now = Time.utc(2026, 12, 19, 15, 30, 0)
    tokyo_st = @service.status_for(tokyo_user)
    ny_st = @service.status_for(ny_user)
    invalid_st = @service.status_for(invalid_tz_user)

    assert_equal true, tokyo_st[:active]
    assert_equal "2026-12-20", tokyo_st[:today]
    assert_equal "Asia/Tokyo", tokyo_st[:timezone]

    assert_equal false, ny_st[:active]
    assert_equal "2026-12-19", ny_st[:today]
    assert_equal "America/New_York", ny_st[:timezone]

    # Invalid user timezone safely falls back to site timezone (Asia/Shanghai -> 23:30 Dec 19 -> inactive)
    assert_equal "Asia/Shanghai", invalid_st[:timezone]
    assert_equal false, invalid_st[:active]
  end

  def test_same_timezone_midnight_rollover_works_without_cooldown_false_positive
    london_user = OpenStruct.new(
      id: 201,
      active?: true,
      suspended?: false,
      trust_level: 1,
      user_option: OpenStruct.new(timezone: "Europe/London"),
    )

    # Day 1 at 23:55 UTC
    @now = Time.utc(2026, 12, 22, 23, 55, 0)
    st1 = @service.status_for(london_user)
    assert_equal true, st1[:should_snow]
    @now += 5
    res1 = @service.record_sweep!(london_user, token: st1[:sweep_token])
    assert_equal true, res1[:ok]
    assert_equal 1, res1[:season_sweeps]

    # Day 2 at 00:05 UTC (10 minutes later, same timezone, genuinely next local day!)
    @now = Time.utc(2026, 12, 23, 0, 5, 0)
    st2 = @service.status_for(london_user)
    assert_equal true, st2[:should_snow]
    @now += 5
    res2 = @service.record_sweep!(london_user, token: st2[:sweep_token])
    assert_equal true, res2[:ok]
    assert_equal false, res2[:already_recorded]
    assert_equal 2, res2[:season_sweeps]
  end

  def test_timezone_hopping_forward_and_backward_cannot_farm_multiple_days
    opt = OpenStruct.new(timezone: "Pacific/Niue") # UTC-11
    hopper = OpenStruct.new(
      id: 301,
      active?: true,
      suspended?: false,
      trust_level: 1,
      user_option: opt,
    )

    # 2026-12-22 10:00 UTC => Pacific/Niue is 2026-12-21 23:00
    @now = Time.utc(2026, 12, 22, 10, 0, 0)
    st1 = @service.status_for(hopper)
    assert_equal "2026-12-21", st1[:today]
    @now += 5
    res1 = @service.record_sweep!(hopper, token: st1[:sweep_token])
    assert_equal 1, res1[:season_sweeps]

    # Immediately hop forward to Pacific/Kiritimati (UTC+14 => 2026-12-23 00:00) -> blocked by 18h cooldown!
    opt.timezone = "Pacific/Kiritimati"
    @now += 30
    st_forward = @service.status_for(hopper)
    assert_equal false, st_forward[:should_snow]
    assert_equal true, st_forward[:already_swept_today]
    assert_nil st_forward[:sweep_token]

    # Even after 19 hours when forward hop succeeds on 2026-12-23, hopping BACKWARD to 2026-12-22 is blocked!
    @now += 19 * 3600
    st2 = @service.status_for(hopper)
    assert_equal true, st2[:should_snow]
    @now += 5
    res2 = @service.record_sweep!(hopper, token: st2[:sweep_token])
    assert_equal 2, res2[:season_sweeps]

    # Hop backward to Pacific/Niue (earlier date than max recorded date) -> permanently blocked even after 20h!
    opt.timezone = "Pacific/Niue"
    @now += 10
    st_back = @service.status_for(hopper)
    assert_equal false, st_back[:should_snow]
    assert_equal true, st_back[:already_swept_today]
  end

  def test_blizzard_replay_unlocked_by_badge_or_todays_blizzard
    assert_equal false, @service.can_replay_blizzard?(nil)
    assert_equal false, @service.status_for(nil)[:can_replay_blizzard]

    @settings[:winter_snow_test_force_weather] = "light"
    st_light = @service.status_for(@user)
    assert_equal false, st_light[:can_replay_blizzard]

    # Today hits Blizzard -> immediately unlocked for replay
    @settings[:winter_snow_test_force_weather] = "blizzard"
    st_blizz = @service.status_for(@user)
    assert_equal true, st_blizz[:can_replay_blizzard]

    # Sweep Blizzard to earn the Blizzard Survivor badge
    @now += 4
    res = @service.record_sweep!(@user, token: st_blizz[:sweep_token])
    assert_equal true, res[:ok]
    assert_equal true, res[:can_replay_blizzard]
    assert_includes res[:granted_badges].map { |b| b[:key] }, "blizzard_survivor"

    # Next day on a normal light-snow day -> still unlocked permanently
    @now = Time.utc(2026, 12, 23, 10, 0, 0)
    @settings[:winter_snow_test_force_weather] = "light"
    st_next = @service.status_for(@user)
    assert_equal "light", st_next[:weather]
    assert_equal true, st_next[:can_replay_blizzard]

    # Outside active window (e.g. Feb 11 right after Feb 10 expiry, and July) -> both hidden!
    @now = Time.utc(2027, 2, 11, 10, 0, 0)
    assert_equal false, @service.active_now?(@user)
    assert_equal false, @service.can_replay_blizzard?(@user)

    @now = Time.utc(2027, 7, 15, 10, 0, 0)
    assert_equal false, @service.active_now?(@user)
    assert_equal false, @service.can_replay_blizzard?(@user)

    # Next winter season (no blizzard_dates in new season, but still owns badge) -> unlocked again!
    @now = Time.utc(2027, 12, 20, 10, 0, 0)
    st_next_winter = @service.status_for(@user)
    assert_equal "2027-2028", st_next_winter[:season]
    assert_equal "light", st_next_winter[:weather]
    assert_equal true, @service.active_now?(@user)
    assert_equal true, st_next_winter[:can_replay_blizzard]

    # When plugin is disabled -> both hidden immediately!
    @settings[:winter_snow_enabled] = false
    assert_equal false, @service.active_now?(@user)
    assert_equal false, @service.can_replay_blizzard?(@user)
  end
end
