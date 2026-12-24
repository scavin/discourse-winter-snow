# frozen_string_literal: true

# name: discourse-winter-snow
# about: Winter snowfall Easter egg with 1% rare Blizzard, avatar menu replay, and anti-cheat winter badges
# meta_topic_id:
# version: 1.1.0
# authors: scavin
# url: https://github.com/scavin/discourse-winter-snow
# required_version: 2.7.0

enabled_site_setting :winter_snow_enabled

register_asset "stylesheets/common/winter-snow.scss"
register_svg_icon "snowflake"
register_svg_icon "wind"

after_initialize do
  module ::DiscourseWinterSnow
    PLUGIN_NAME = "discourse-winter-snow"
    STORE_NAMESPACE = "discourse_winter_snow"

    class Engine < ::Rails::Engine
      engine_name PLUGIN_NAME
      isolate_namespace DiscourseWinterSnow
    end
  end

  require_relative "lib/discourse_winter_snow/badge_manager"
  require_relative "lib/discourse_winter_snow/weather_service"
  require_relative "app/controllers/discourse_winter_snow/snow_controller"
  require_relative "config/routes"

  Discourse::Application.routes.append do
    mount ::DiscourseWinterSnow::Engine, at: "/winter-snow"
  end

  add_to_serializer(:current_user, :winter_snow_active) do
    next false unless SiteSetting.winter_snow_enabled

    ::DiscourseWinterSnow::WeatherService.new.active_now?(object)
  end

  add_to_serializer(:current_user, :can_replay_blizzard) do
    next false unless SiteSetting.winter_snow_enabled

    ::DiscourseWinterSnow::WeatherService.new.can_replay_blizzard?(object)
  end

  begin
    if defined?(ActiveRecord::Base) &&
         ActiveRecord::Base.connection.table_exists?("badges") &&
         !(defined?(Discourse) && Discourse.respond_to?(:readonly_mode?) && Discourse.readonly_mode?)
      ::DiscourseWinterSnow::BadgeManager.ensure_badges!
    end
  rescue => e
    Rails.logger.warn("[discourse-winter-snow] Deferred badge initialization: #{e.message}") if defined?(Rails)
  end
end
