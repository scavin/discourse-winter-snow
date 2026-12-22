# Discourse 冬日飘雪插件（`discourse-winter-snow`）部署文档

本文档涵盖 **Discourse 后端插件版**（含 3 枚自动创建的冬季徽章、1% 稀有暴雪、头像菜单「再次下雪」与完整服务端防作弊）在**本地测试机**和**生产服务器**上的完整部署、验收与运维步骤。

> [!NOTE]
> **插件版 vs 主题组件版**
> - **完整功能（含徽章 + 防作弊）**：必须使用后端插件（`discourse-winter-snow-plugin`），需要放入 Discourse 的 `plugins/` 目录并重启/重建。
> - **仅纯视觉下雪（不发徽章）**：可直接使用纯前端主题组件包（`discourse-winter-snow.zip`），在后台网页直接上传，无需重建。

---

## 一、环境与前置条件

- **Discourse 版本**：2.7+ / 3.x（兼容桌面端表格视图与移动端卡片视图）
- **额外依赖**：**无**（零第三方 Ruby Gem、零数据库表迁移；数据存储复用 Discourse 内置 `PluginStore` 与 Redis）
- **自动注册资源**：
  - 接口：`GET /winter-snow/status.json`、`POST /winter-snow/sweep.json`
  - SVG 图标：`snowflake`、`wind`
  - 3 枚自定义徽章：首次启动时自动幂等创建（支持在后台自由改名与改文案）

---

## 二、部署方式

根据你本地测试机或服务器的运行方式，任选其一即可：

### 方式 A：本地 Discourse 源码开发机（Mac / Linux，最快）

适合本地通过 `rails s` / `bin/ember-cli` 运行 Discourse 的环境：

```bash
# 1. 解压并放入 Discourse 的 plugins 目录（目录名建议保持 discourse-winter-snow）
tar -xzf discourse-winter-snow-plugin.tar.gz
mv discourse-winter-snow-plugin /path/to/discourse/plugins/discourse-winter-snow

# 2. 进入 Discourse 根目录并重启服务（无需 bundle install 或 db:migrate）
cd /path/to/discourse
bin/ember-cli -u
# 若分别启动前后端，请同时重启 rails s 与 ember-cli
```

启动完成后，服务端会自动初始化 3 枚冬季徽章并挂载路由。

---

### 方式 B：Docker 版 Discourse（本地 Docker 测试机 / 生产环境标准方式）

#### B1. 通过 Git 仓库安装（推荐，升级与回滚最方便）

1. 将 `discourse-winter-snow-plugin` 目录内容推送到你的 Git 仓库（例如 `https://github.com/scavin/discourse-winter-snow.git`）。
2. 编辑 `/var/discourse/containers/app.yml`，在 `hooks.after_code` 下追加 `git clone`：

```yaml
hooks:
  after_code:
    - exec:
        cd: $home/plugins
        cmd:
          - git clone https://github.com/discourse/docker_manager.git
          - git clone https://github.com/scavin/discourse-winter-snow.git
```

> [!TIP]
> 若使用**私有 GitHub 仓库**，可将地址写为 `https://<Personal_Access_Token>@github.com/<账号>/discourse-winter-snow.git`（建议使用仅具该仓库只读权限的 Fine-grained PAT）。

3. 重建容器生效：

```bash
cd /var/discourse
./launcher rebuild app
```

#### B2. 本地 Docker 测试机免推 Git 快速挂载（仅限测试）

如果本地测试机尚未推到远程 Git，可直接把解压后的目录挂载进容器：

1. 将插件解压到宿主机目录，例如 `/var/discourse/shared/standalone/local-plugins/discourse-winter-snow`。
2. 在 `/var/discourse/containers/app.yml` 的 `volumes:` 下增加一行挂载：

```yaml
volumes:
  - volume:
      host: /var/discourse/shared/standalone/local-plugins/discourse-winter-snow
      guest: /var/www/discourse/plugins/discourse-winter-snow
```

3. 执行一次 `./launcher rebuild app` 让资产编译生效（后续若只改 Ruby 逻辑，通常 `./launcher restart app` 即可）。

---

### 方式 C：纯前端主题组件免重建体验（无徽章）

如果只想先在后台预览视觉效果：

1. 进入 Discourse **管理（Admin） → 外观（Customize） → 主题（Themes） → 组件（Components）**。
2. 点击 **安装（Install） → 从本地设备上传（From your device）**，选择 `discourse-winter-snow.zip`。
3. 将组件勾选挂载到当前启用的主题即可生效。

---

## 三、后台配置说明

插件安装完成后，进入 **管理（Admin） → 设置（Settings） → 插件（Plugins）**，搜索 `winter_snow`：

| 配置项 | 默认值 | 说明 | 测试机建议 | 生产建议 |
| :--- | :--- | :--- | :--- | :--- |
| `winter_snow_enabled` | `true` | 总开关 | `true` | `true` |
| `winter_snow_active_dates` | `12-20..02-10` | 生效日期范围（`MM-DD..MM-DD`，支持跨年，**留空则全年开启**） | 非冬季测试时留空 | `12-20..02-10` |
| `winter_snow_skip_pinned_topics` | `true` | 跳过置顶话题，优先落到用户自己的普通话题/回复 | `true` | `true` |
| `winter_snow_snowflake_density` | `34` | 桌面端普通小雪同时飘落数量（12–90） | `34` | `30–40` |
| `winter_snow_enable_replay_button` | `true` | 已登录用户头像菜单显示「再次下雪」重温按钮 | `true` | `true` |
| `winter_snow_blizzard_chance_percent` | `1` | 每日服务端暴雪概率百分比（0–100） | `1`（配合下方强制项测试） | `1` |
| `winter_snow_sweeps_for_keeper_badge` | `5` | 同一冬季累计扫雪多少天发放「冬日守雪人」徽章 | 测试时可临时改为 `1` | `5` |
| `winter_snow_min_dwell_seconds` | `3` | 防作弊：打开首页到扫雪提交的最短停留秒数 | `3` | `3–5` |
| `winter_snow_min_trust_level` | `0` | 可累计扫雪与获徽章的最低信任等级（0–4） | `0` | 按社区防小号需要设 `0` 或 `1` |
| `winter_snow_use_user_timezone` | `true` | 优先使用每位登录用户的 Discourse 个人默认时区（支持全球用户本地午夜 0 点重置，内置防切换时区刷天冷却） | `true` | `true` |
| `winter_snow_timezone` | `UTC` | 兜底时区（用户未设置个人时区、匿名游客或关闭个人时区开关时生效） | `Asia/Shanghai` 或 `UTC` | 国际站保持 `UTC`，国内站可设为 `Asia/Shanghai` |
| `winter_snow_secret_salt` | `""` | 可选额外密钥盐（留空默认混合站点 `secret_key_base`） | 留空即可 | 可填随机字符串 |
| `winter_snow_test_force_weather` | `""` | 测试专用强制天气：`""` / `light` / `blizzard` | 测暴雪时设为 `blizzard` | **务必留空** |
| `winter_snow_first_sweep_badge_id` | `0`（自动回填） | 「初雪扫雪者」关联徽章 ID（首次启动自动创建并回填，可改绑已有徽章 ID） | 自动回填即可 | 自动回填或填自定义徽章 ID |
| `winter_snow_snow_keeper_badge_id` | `0`（自动回填） | 「冬日守雪人」关联徽章 ID（首次启动自动创建并回填，可改绑已有徽章 ID） | 自动回填即可 | 自动回填或填自定义徽章 ID |
| `winter_snow_blizzard_badge_id` | `0`（自动回填） | 「暴雪亲历者」关联徽章 ID（首次启动自动创建并回填，可改绑已有徽章 ID） | 自动回填即可 | 自动回填或填自定义徽章 ID |

---

## 四、测试机完整验收清单

建议按以下 6 步逐项验收：

1. **检查 3 枚徽章已自动生成**
   - 打开 **管理 → 徽章（Badges）**，确认存在 **初雪扫雪者**（铜）、**冬日守雪人**（银）、**暴雪亲历者**（金）。
   - 如需微调名称或文案，直接在后台编辑保存即可（插件通过 ID 关联，改名不影响发放）。
2. **验收普通小雪与目标定位（已登录）**
   - 用普通账号打开首页（确保 `winter_snow_active_dates` 包含当前日期或已留空）。
   - 确认雪花从顶部自然飘落，无任何“点击扫雪”提示文字，细雪在目标话题底线上方由薄变厚慢慢累积。
   - **停留至少 3 秒后**点击积雪行：雪花爆散消散、停止飘雪，且收到 Discourse 系统通知获得 **「初雪扫雪者」** 徽章。
   - 再次刷新首页：当天不再自动下雪。
3. **验收匿名游客体验**
   - 打开浏览器无痕窗口（未登录）访问首页：仅出现柔和细雪，累积到屏幕左下角，且 Network 中不会发出 `POST /winter-snow/sweep.json`。
   - 同一天再次刷新无痕标签页不再触发。
4. **验收头像菜单「再次下雪」**
   - 已登录账号点击右上角头像，在下拉菜单点击 **「再次下雪」**：首页重新飘起普通小雪，点击扫雪后 **不会** 调用 `/winter-snow/sweep.json`，不增加徽章进度。
5. **验收 1% 暴雪与全页积雪**
   - 在后台将 `winter_snow_test_force_weather` 设为 `blizzard`。
   - 用另一个当天未扫雪的账号（或按第五节命令清空当前测试账号当日记录）打开首页：确认出现斜向风雪丝 + 边缘轻霜 + 整页可见话题底线同时积雪。
   - 停留 3 秒后点击任意积雪行：整页积雪一键扫空，并获得 **「暴雪亲历者」** 徽章。
6. **验收防作弊接口（可选）**
   - 在浏览器开发者工具 Console 中尝试立即重放刚才的 `POST /winter-snow/sweep.json` 请求，应返回 `422`（`token_expired_or_used`）；
   - 打开首页 1 秒内直接发包，应返回 `{"ok":false,"reason":"too_early"}`。

---

## 五、测试数据清理与上线前恢复

### 1. 清除单个测试账号的当日扫雪记录（方便反复测）

在 Discourse 容器内（`./launcher enter app`）或源码目录执行 `rails c`：

```ruby
user_id = User.find_by(username: "你的测试用户名").id
season = "2026-2027" # 11-12月与次年1-2月同属一个跨年冬季

# 1) 删除该用户本季的扫雪天数记录
PluginStore.remove("discourse_winter_snow", "sweeps:#{season}:u#{user_id}")

# 2) 删除 Redis 当日唯一锁
Discourse.redis.keys("winter_snow:daily_lock:#{season}:*:#{user_id}").each do |k|
  Discourse.redis.del(k)
end
```

> [!WARNING]
> **正式上线前检查清单**
> 1. 将 `winter_snow_test_force_weather` **清空**（恢复 1% 服务端 HMAC 抽签）。
> 2. 将 `winter_snow_active_dates` 设回 `12-20..02-10`。
> 3. 将 `winter_snow_sweeps_for_keeper_badge` 设回 `5`。
> 4. 确认 `winter_snow_use_user_timezone`（推荐 `true`）与兜底时区 `winter_snow_timezone` 符合社区需要。

---

## 六、常见问题排查

| 现象 | 可能原因 | 排查方式 |
| :--- | :--- | :--- |
| 打开首页完全没下雪 | ① 不在 `winter_snow_active_dates` 生效日期范围内（默认 12-20..02-10）；② 当天已扫过雪；③ 系统开启了“减弱动态效果” | 在浏览器直接访问 `/winter-snow/status.json` 查看 `active` 与 `should_snow` 字段；检查系统无障碍 `prefers-reduced-motion` 设置 |
| 扫雪后没收到徽章 | ① 停留不足 `winter_snow_min_dwell_seconds`（默认 3 秒）；② 通过头像菜单「再次下雪」触发；③ 账号信任等级低于门槛或未激活 | 打开浏览器 Network 查看 `POST /winter-snow/sweep.json` 返回体中的 `reason` 或 `granted_badges` |
| 头像菜单没看到雪花图标 | 插件添加后未完成资产重建或未刷新前端缓存 | Docker 版确认已执行 `./launcher rebuild app`；浏览器强刷（`Cmd/Ctrl + Shift + R`） |
| 后台修改了徽章名称后还能发吗？ | 可以 | 插件将 3 枚徽章的 ID 缓存在 `PluginStore("discourse_winter_snow", "badge_ids")` 中，改名、改描述、改图标均不影响自动发放 |

---

## 七、卸载插件

1. **Docker 版**：从 `containers/app.yml` 中移除插件的 `git clone` 或 `volumes` 挂载行，执行 `./launcher rebuild app`。
2. **源码开发机**：删除 `plugins/discourse-winter-snow` 目录并重启服务。
3. 如需同时下架已创建的 3 枚徽章，在 Discourse **管理 → 徽章** 中禁用或删除即可（不会影响论坛已有帖子与用户数据）。
