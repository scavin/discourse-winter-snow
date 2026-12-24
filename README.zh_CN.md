# Discourse Winter Snow Plugin (`discourse-winter-snow`)

冬日飘雪彩蛋 + 1% 稀有暴雪 + 头像菜单重温 + 服务端防作弊冬季徽章插件（Discourse 2.7 / 3.x）。

## 核心功能

- **普通小雪（每日首次访问自动触发）**：
  - **已登录用户**：优先落到首页最上方自己发布的话题底线；若无则落到参与回复的话题底线；若都没有则落到屏幕左下角。
  - **匿名游客**：仅展示柔和细雪并落到屏幕左下角，每日一次，不发徽章、不触发暴雪。
  - **多种扫雪交互**：可直接点击积雪、在雪堆上用鼠标/手指轻刷扫雪，或点击积雪成型后浮现的轻提示胶囊一键扫清；获得任一徽章时会在桌面端右下角 / 移动端底部弹出轻玻璃质感的解锁提示条。
- **非冬季零冗余加载**：通过 `about.json`（`staticModules: true`）配合动态 `import()` 按需拆分引擎 chunk；非活动日期内仅加载极小入口脚本，不下载引擎、不发起网络请求、不挂载 DOM。
- **1% 稀有暴雪彩蛋（登录用户专享）**：
  - 服务端通过 `HMAC-SHA256(secret, "blizzard:season:date:user_id") % 100 < 1` 确定性抽签，防刷新刷概率。
  - 暴雪时整页所有可见话题底线同时积雪，伴随斜向风雪丝与边缘霜晕；点击任意积雪行即可一键扫清全页。
- **头像菜单「再次下雪」与「重温暴雪」**：
  - 登录用户点击右上角头像菜单中的 **「再次下雪」** 可随时纯视觉重温普通小雪；当天抽中暴雪或已拥有 **「暴雪亲历者」** 徽章的用户，还会永久解锁 **「重温暴雪」** 入口，随时重温全页暴雪（均不调用记分接口、不计入徽章）。
- **3 枚自动创建的冬季徽章（内置专属透明底徽章图）+ 服务端防作弊**：
  1. **初雪扫雪者**（铜）：首次完成扫雪。
  2. **冬日守雪人**（银）：同一冬季（默认 12 月 20 日至次年 2 月 10 日，跨年算同一季）累计 5 个不同日期完成扫雪。
  3. **暴雪亲历者**（金）：遭遇并清扫 1% 稀有暴雪。
  - **全球多时区友好**：默认优先使用每位已登录用户在 Discourse 个人设置中的时区（`user.user_option.timezone`），让全球不同国家的用户都在各自当地午夜 0 点迎来新一天与冬季生效窗口；未设置个人时区或游客自动回退到站点兜底时区（默认 `UTC`）。
  - **防作弊**：单调递增日期校验 + 切换时区 18 小时冷却（防改时区刷多天）+ Redis 原子每日唯一锁 + HMAC 一次性签发 Token + 最短停留时间校验（默认 3 秒，前端遇 `too_early` 自动按 `retry_after` 补发）+ `RateLimiter` 限流 + 信任等级门槛。

## 本地测试机部署方式

### 方式 A：本地 Discourse 源码开发环境（`bin/ember-cli` / `rails s`）

将整个目录复制到 Discourse 源码的 `plugins/` 目录下：

```bash
cp -r discourse-winter-snow-plugin /path/to/discourse/plugins/discourse-winter-snow
cd /path/to/discourse
# 重启 Rails 与 Ember 服务，徽章会在启动时自动创建
```

### 方式 B：本地 Docker 版 Discourse（`/var/discourse`）

1. 将插件推到 Git 仓库（或挂载到容器内），在 `containers/app.yml` 的 `hooks.after_code` 中加入：

```yaml
hooks:
  after_code:
    - exec:
        cd: $home/plugins
        cmd:
          - git clone https://github.com/scavin/discourse-winter-snow.git
```

2. 执行重建：

```bash
cd /var/discourse
./launcher rebuild app
```

## 测试机快速验收技巧

在 Discourse 后台 **管理 → 设置 → 插件** 中搜索 `winter_snow`：

- `winter_snow_active_dates`：默认 `12-20..02-10`（12 月 20 日至次年 2 月 10 日）；测试非冬季日期时可**留空**（全年开启）。
- `winter_snow_test_force_weather`：可临时设为 `blizzard` 立即体验全页暴雪与「暴雪亲历者」徽章，测完后清空恢复 1% 概率。
- `winter_snow_sweeps_for_keeper_badge`：测试「冬日守雪人」徽章时可临时改成 `1` 或 `2`。
