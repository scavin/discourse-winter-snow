# frozen_string_literal: true

module ::DiscourseWinterSnow
  class BadgeManager
    STORE_KEY = "badge_ids"

    BADGE_SPECS = {
      "first_sweep" => {
        badge_type: :bronze,
        icon: "snowflake",
        image_file: "first_sweep_bronze.png",
        setting_key: :winter_snow_first_sweep_badge_id,
        default_name: "初雪扫雪者",
        default_description: "首次发现冬日彩蛋并清扫了积雪",
        default_long_description: "在冬季访问社区首页时发现了飘雪彩蛋，并亲手清扫了积雪。",
      },
      "snow_keeper" => {
        badge_type: :silver,
        icon: "snowflake",
        image_file: "snow_keeper_silver.png",
        setting_key: :winter_snow_snow_keeper_badge_id,
        default_name: "冬日守雪人",
        default_description: "同一冬季累计 5 天完成扫雪",
        default_long_description: "在整个冬季累计 5 个不同日期回到社区并清扫积雪。",
      },
      "blizzard_survivor" => {
        badge_type: :gold,
        icon: "wind",
        image_file: "blizzard_survivor_gold.png",
        setting_key: :winter_snow_blizzard_badge_id,
        default_name: "暴雪亲历者",
        default_description: "遭遇并清扫了每日仅 1% 概率的稀有暴雪",
        default_long_description: "在每日 1% 概率的冬季暴雪中亲手扫清了整页积雪。",
      },
    }.freeze

    def self.ensure_badges!(force_images: false)
      stored = PluginStore.get(STORE_NAMESPACE, STORE_KEY)
      stored = stored.is_a?(Hash) ? stored.dup : {}
      changed = false

      BADGE_SPECS.each do |key, spec|
        configured_id = configured_badge_id(spec)
        custom_override = false

        badge =
          if configured_id > 0
            found = Badge.find_by(id: configured_id)
            custom_override = !found.nil? && stored[key].to_i > 0 && found.id != stored[key].to_i
            found
          end

        badge ||= find_badge_by_key(key, stored, spec)
        created = false
        unless badge
          badge = create_badge!(key, spec)
          created = true
        end

        if badge
          # Attach bundled PNG for plugin-managed badges (never overwrite an admin's manually overridden badge)
          ensure_badge_image!(badge, spec, force: force_images) if created || !custom_override || force_images
          sync_setting_badge_id!(spec, badge.id) if configured_id == 0

          if stored[key].to_i != badge.id
            stored[key] = badge.id
            changed = true
          end
        end
      end

      PluginStore.set(STORE_NAMESPACE, STORE_KEY, stored) if changed
      stored
    end

    def self.configured_badge_id(spec)
      setting_key = spec[:setting_key]
      return 0 unless setting_key && defined?(SiteSetting) && SiteSetting.respond_to?(setting_key)

      SiteSetting.public_send(setting_key).to_i
    rescue
      0
    end

    def self.sync_setting_badge_id!(spec, badge_id)
      setting_key = spec[:setting_key]
      setter = :"#{setting_key}="
      return unless setting_key && badge_id.to_i > 0
      return unless defined?(SiteSetting) && SiteSetting.respond_to?(setter)

      SiteSetting.public_send(setter, badge_id.to_i)
    rescue => e
      Rails.logger.warn("[discourse-winter-snow] Could not sync #{setting_key}: #{e.message}") if defined?(Rails)
    end

    def self.badge_image_path(spec)
      file = spec[:image_file]
      return nil unless file

      File.expand_path("../../data/badges/#{file}", __dir__)
    end

    def self.ensure_badge_image!(badge, spec, force: false)
      return unless badge && defined?(UploadCreator) && defined?(Discourse)
      return if !force && badge.respond_to?(:image_upload_id) && badge.image_upload_id.present?

      path = badge_image_path(spec)
      return unless path && File.exist?(path)

      system_user = Discourse.system_user
      return unless system_user

      # Copy to a Tempfile because Discourse's UploadCreator may move/unlink the passed file
      require "fileutils"
      require "tempfile"
      ext = File.extname(path)
      tmp = Tempfile.new(["winter-snow-badge", ext])
      begin
        tmp.binmode
        FileUtils.cp(path, tmp.path)
        tmp.rewind
        upload = UploadCreator.new(tmp, File.basename(path), type: "badge_image").create_for(system_user.id)
        if upload&.persisted?
          badge.update!(image_upload_id: upload.id)
        elsif defined?(Rails)
          Rails.logger.warn(
            "[discourse-winter-snow] Failed to upload badge image #{File.basename(path)}: #{upload&.errors&.full_messages&.join(', ')}",
          )
        end
      ensure
        tmp.close
        tmp.unlink
      end
    rescue => e
      Rails.logger.warn("[discourse-winter-snow] Failed to attach badge image: #{e.message}") if defined?(Rails)
    end

    def self.grant_for_sweep!(user, season_sweeps:, weather:)
      return [] unless user

      badge_ids = ensure_badges!
      target_sweeps = SiteSetting.winter_snow_sweeps_for_keeper_badge.to_i
      target_sweeps = 5 if target_sweeps < 1

      eligible_keys = ["first_sweep"]
      eligible_keys << "snow_keeper" if season_sweeps.to_i >= target_sweeps
      eligible_keys << "blizzard_survivor" if weather.to_s == "blizzard"

      granted = []

      eligible_keys.each do |key|
        badge_id = badge_ids[key]
        next unless badge_id

        badge = Badge.find_by(id: badge_id, enabled: true)
        next unless badge

        already_has = UserBadge.exists?(user_id: user.id, badge_id: badge.id)
        BadgeGranter.grant(badge, user)

        unless already_has
          tier =
            case badge.badge_type_id
            when BadgeType::Gold
              "gold"
            when BadgeType::Silver
              "silver"
            else
              "bronze"
            end

          granted << {
            key: key,
            id: badge.id,
            slug: badge.respond_to?(:slug) && !badge.slug.to_s.empty? ? badge.slug : "-",
            name: badge.name,
            description: badge.description,
            icon: badge.icon,
            image_url: badge.respond_to?(:image_url) ? badge.image_url : nil,
            tier: tier,
          }
        end
      end

      granted
    end

    def self.user_has_blizzard_badge?(user)
      return false unless user && defined?(UserBadge) && defined?(Badge)

      spec = BADGE_SPECS["blizzard_survivor"]
      configured_id = configured_badge_id(spec)
      if configured_id > 0
        return UserBadge.exists?(user_id: user.id, badge_id: configured_id)
      end

      stored = PluginStore.get(STORE_NAMESPACE, STORE_KEY)
      stored = stored.is_a?(Hash) ? stored : {}
      badge_id = stored["blizzard_survivor"].to_i
      if badge_id > 0
        return UserBadge.exists?(user_id: user.id, badge_id: badge_id)
      end

      badge = find_badge_by_key("blizzard_survivor", stored, spec)
      return false unless badge

      UserBadge.exists?(user_id: user.id, badge_id: badge.id)
    rescue => _e
      false
    end

    def self.find_badge_by_key(key, stored, spec)
      if stored[key]
        badge = Badge.find_by(id: stored[key])
        return badge if badge
      end

      localized_name = translate_badge_field(key, "name", spec[:default_name])
      Badge.find_by(name: localized_name) || Badge.find_by(name: spec[:default_name])
    end

    def self.create_badge!(key, spec)
      badge_type_id =
        case spec[:badge_type]
        when :gold
          BadgeType::Gold
        when :silver
          BadgeType::Silver
        else
          BadgeType::Bronze
        end

      grouping_id =
        if defined?(BadgeGrouping::Community)
          BadgeGrouping::Community
        else
          BadgeGrouping::Other
        end

      Badge.create!(
        name: translate_badge_field(key, "name", spec[:default_name]),
        description: translate_badge_field(key, "description", spec[:default_description]),
        long_description:
          translate_badge_field(key, "long_description", spec[:default_long_description]),
        badge_type_id: badge_type_id,
        badge_grouping_id: grouping_id,
        icon: spec[:icon],
        enabled: true,
        allow_title: false,
        multiple_grant: false,
        listable: true,
        show_posts: false,
        target_posts: false,
        system: false,
      )
    end

    def self.translate_badge_field(key, field, fallback)
      if defined?(I18n)
        locale =
          if defined?(SiteSetting) && SiteSetting.respond_to?(:default_locale) &&
               !SiteSetting.default_locale.to_s.strip.empty?
            SiteSetting.default_locale
          else
            I18n.locale
          end
        val = I18n.t("winter_snow.badges.#{key}.#{field}", locale: locale, default: fallback)
        return val if val && !val.empty?
      end
      fallback
    end
  end
end
