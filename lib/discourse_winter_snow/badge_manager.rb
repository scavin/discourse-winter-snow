# frozen_string_literal: true

module ::DiscourseWinterSnow
  class BadgeManager
    STORE_KEY = "badge_ids"

    BADGE_SPECS = {
      "first_sweep" => {
        badge_type: :bronze,
        icon: "snowflake",
        default_name: "初雪扫雪者",
        default_description: "首次发现冬日彩蛋并清扫了积雪",
        default_long_description: "在冬季访问社区首页时发现了飘雪彩蛋，并亲手清扫了积雪。",
      },
      "snow_keeper" => {
        badge_type: :silver,
        icon: "snowflake",
        default_name: "冬日守雪人",
        default_description: "同一冬季累计 5 天完成扫雪",
        default_long_description: "在整个冬季累计 5 个不同日期回到社区并清扫积雪。",
      },
      "blizzard_survivor" => {
        badge_type: :gold,
        icon: "wind",
        default_name: "暴雪亲历者",
        default_description: "遭遇并清扫了每日仅 1% 概率的稀有暴雪",
        default_long_description: "在每日 1% 概率的冬季暴雪中亲手扫清了整页积雪。",
      },
    }.freeze

    def self.ensure_badges!
      stored = PluginStore.get(STORE_NAMESPACE, STORE_KEY)
      stored = stored.is_a?(Hash) ? stored.dup : {}
      changed = false

      BADGE_SPECS.each do |key, spec|
        badge = find_badge_by_key(key, stored, spec)
        unless badge
          badge = create_badge!(key, spec)
        end

        if badge && stored[key].to_i != badge.id
          stored[key] = badge.id
          changed = true
        end
      end

      PluginStore.set(STORE_NAMESPACE, STORE_KEY, stored) if changed
      stored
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
          granted << {
            key: key,
            id: badge.id,
            name: badge.name,
            description: badge.description,
            icon: badge.icon,
          }
        end
      end

      granted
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
        val = I18n.t("winter_snow.badges.#{key}.#{field}", default: fallback)
        return val if val && !val.empty?
      end
      fallback
    end
  end
end
