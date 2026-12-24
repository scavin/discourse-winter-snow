# Discourse Winter Snow (`discourse-winter-snow`)

[中文说明 (Chinese README)](./README.zh_CN.md) | [Deployment Guide (中文)](./DEPLOY.md)

A seasonal winter snowfall Easter egg plugin for Discourse (2.7+ / 3.x) with interactive snow sweeping, a 1% rare full-page Blizzard event, per-user timezone support, and three auto-created winter badges.

## Features

- **Daily snowfall on the homepage (Dec 20 to Feb 10 by default)**
  - For logged-in users, snowflakes land and accumulate on the bottom border of their topmost own topic, falling back to their topmost replied topic, and finally to a snowbank at the bottom-left corner of the viewport.
  - For anonymous visitors, soft snow accumulates at the bottom-left corner once per day without calling backend APIs or granting badges.
  - Users can clear the snow either by clicking the snowpile (or the subtle sweep pill that appears after snow piles up) or by brushing it away with their cursor/finger.
- **1% rare Blizzard event (logged-in users only)**
  - Determined server-side via `HMAC-SHA256(secret, "blizzard:season:date:user_id") % 100 < chance`, so refreshing cannot reroll the odds.
  - Snow accumulates across visible topic rows with angled wind streaks and a subtle frost vignette around the screen edges. Clearing any row sweeps the entire page.
- **Three auto-created badges with bundled artwork**
  - Created idempotently on boot using `SiteSetting.default_locale` (ships with English and Simplified Chinese locales) and automatically bound to three 256x256 transparent PNG icons (~9-13 KB each).
  - Admins can rename, edit, or rebind any badge directly in **Admin > Settings > Plugins** (`winter_snow_*_badge_id`) without breaking automatic granting.
- **Unlock toast notification**
  - Displays a lightweight glassmorphic toast when a user unlocks any of the three badges (bottom-right on desktop, full-width bottom bar on mobile, auto-dismisses after 6 seconds, pauses on hover).
- **Avatar menu replay**
  - Logged-in users can trigger a pure visual light-snow replay anytime via "Let it snow again" in the user menu. Users who encounter a blizzard today or own the **Blizzard Survivor** badge also permanently unlock a **"Replay blizzard"** menu item. Replays never call `/winter-snow/sweep.json` and do not count toward badges.
- **Global multi-timezone support with anti-cheat protection**
  - Uses each logged-in user's Discourse profile timezone (`user.user_option.timezone`) by default, falling back to `winter_snow_timezone` (`UTC`).
  - Anti-cheat guards: monotonic recorded dates, 18-hour cooldown on timezone changes, O(1) per-user active Redis token key, per-user atomic mutex around `PluginStore`, minimum dwell time check (default 3s, with automatic client retry on `too_early`), `RateLimiter` on both endpoints, and `Cache-Control: no-store, private` + `Vary: Cookie`.
- **Lightweight and respectful of system settings**
  - Zero extra Ruby gems and zero database migrations.
  - Uses Discourse `staticModules: true` (`about.json`) with dynamic `import()` so the snow engine (~9.2 KB Brotli) is only fetched inside the active date window. Outside winter (or when `prefers-reduced-motion: reduce` is enabled), only the ~1.6 KB Brotli initializer/date-check entry loads, with zero network requests, DOM nodes, or listeners.
  - Automatically skips animation when `prefers-reduced-motion: reduce` is enabled.

## Bundled Badges

| Badge | Tier | Unlock Condition | Preview |
| :--- | :--- | :--- | :---: |
| **First Snow Sweeper** (`初雪扫雪者`) | Bronze | Sweep winter snow for the first time | <img src="data/badges/first_sweep_bronze.png" width="64" height="64" alt="First Snow Sweeper" /> |
| **Winter Snow Keeper** (`冬日守雪人`) | Silver | Sweep snow on 5 distinct days in a single winter season | <img src="data/badges/snow_keeper_silver.png" width="64" height="64" alt="Winter Snow Keeper" /> |
| **Blizzard Survivor** (`暴雪亲历者`) | Gold | Encounter and clear a rare 1% daily winter blizzard | <img src="data/badges/blizzard_survivor_gold.png" width="64" height="64" alt="Blizzard Survivor" /> |

## Installation

Add the repository URL to your container's `app.yml` file under `hooks.after_code`:

```yaml
hooks:
  after_code:
    - exec:
        cd: $home/plugins
        cmd:
          - git clone https://github.com/discourse/docker_manager.git
          - git clone https://github.com/scavin/discourse-winter-snow.git
```

Rebuild the container:

```bash
cd /var/discourse
./launcher rebuild app
```

On first boot, the plugin creates the three badges, uploads their icons through Discourse's `UploadCreator`, and fills their IDs into the plugin settings automatically. Subsequent updates can be applied through Discourse's Docker Manager (`/admin/upgrade`) without a full container rebuild.

## Site Settings

Search `winter_snow` under **Admin > Settings > Plugins**:

| Setting | Default | Description |
| :--- | :--- | :--- |
| `winter_snow_enabled` | `true` | Master toggle for snowfall and badges |
| `winter_snow_active_dates` | `12-20..02-10` | Active date range (`MM-DD..MM-DD`, cross-year supported). Leave blank to run year-round for testing |
| `winter_snow_use_user_timezone` | `true` | Use each logged-in user's Discourse profile timezone for daily reset and active date checks |
| `winter_snow_timezone` | `UTC` | Fallback IANA timezone for guests or users without a profile timezone |
| `winter_snow_skip_pinned_topics` | `true` | Skip pinned topics when selecting the user's topmost topic |
| `winter_snow_snowflake_density` | `34` | Desktop light-snow flake count (12-90) |
| `winter_snow_enable_replay_button` | `true` | Add "Let it snow again" to the logged-in user avatar menu |
| `winter_snow_blizzard_chance_percent` | `1` | Server-side daily Blizzard chance percentage (0-100) |
| `winter_snow_sweeps_for_keeper_badge` | `5` | Distinct winter days required for Winter Snow Keeper |
| `winter_snow_min_dwell_seconds` | `3` | Minimum seconds between page load and sweep submission |
| `winter_snow_min_trust_level` | `0` | Minimum trust level required to earn winter badges (0-4) |
| `winter_snow_secret_salt` | `""` | Optional extra salt mixed into HMAC rolls and tokens |
| `winter_snow_test_force_weather` | `""` | QA override (`""`, `light`, or `blizzard`). Leave blank in production |
| `winter_snow_first_sweep_badge_id` | `0` | Auto-filled Bronze badge ID (set a custom badge ID to override) |
| `winter_snow_snow_keeper_badge_id` | `0` | Auto-filled Silver badge ID (set a custom badge ID to override) |
| `winter_snow_blizzard_badge_id` | `0` | Auto-filled Gold badge ID (set a custom badge ID to override) |

## Testing

```bash
ruby test/weather_service_test.rb
node --test test/winter-snow-core.test.mjs
```

## License

MIT
