import { ajax } from "discourse/lib/ajax";
import getURL from "discourse/lib/get-url";
import { i18n } from "discourse-i18n";
import {
  getDailyStorageKey,
  getLocalDateStamp,
  isActiveDate,
  selectSnowTarget,
} from "./winter-snow-core";

function isDarkThemeActive() {
  try {
    const bg = getComputedStyle(document.body).backgroundColor || "";
    const match = bg.match(/\d+/g);
    if (match && match.length >= 3) {
      const [r, g, b] = match.map(Number);
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return luminance < 0.5;
    }
  } catch {
    // ignore
  }
  return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
}

function isHomepageRoute(api) {
  try {
    const router = api.container.lookup("service:router");
    const routeName = router?.currentRouteName || "";
    if (
      routeName === "discovery.latest" ||
      routeName === "discovery.top" ||
      routeName === "discovery.new" ||
      routeName === "discovery.unread" ||
      routeName === "discovery.hot" ||
      routeName === "discovery.categories" ||
      routeName === "discovery.index"
    ) {
      return true;
    }
    if (routeName.startsWith("topic.")) {
      return false;
    }
  } catch {
    // fallback to pathname
  }

  const path = window.location.pathname || "/";
  return (
    path === "/" ||
    /^\/(latest|top|new|unread|hot|categories)(\/|$)/.test(path)
  );
}

function collectDiscourseTopicsMap(api) {
  const map = new Map();

  const addTopics = (list) => {
    if (!Array.isArray(list)) {
      return;
    }
    for (const topic of list) {
      if (topic && topic.id != null) {
        map.set(Number(topic.id), topic);
      }
    }
  };

  try {
    const router = api.container.lookup("service:router");
    let route = router?.currentRoute;
    while (route) {
      addTopics(route.attributes?.list?.topics);
      addTopics(route.attributes?.topics);
      route = route.parent;
    }
  } catch {
    // ignore
  }

  try {
    const listController = api.container.lookup("controller:discovery/list");
    addTopics(listController?.model?.topics);
  } catch {
    // ignore
  }

  return map;
}

function queryVisibleTopicRows() {
  const nodes = document.querySelectorAll(
    ".topic-list-body .topic-list-item[data-topic-id], .topic-list tbody tr[data-topic-id]"
  );

  return Array.from(nodes).map((el) => ({
    topicId: Number(el.getAttribute("data-topic-id")),
    element: el,
    isPinned: el.classList.contains("pinned"),
  }));
}

function isElementInViewport(el) {
  if (!el) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.top >= 32 && rect.top <= window.innerHeight - 24;
}

function translate(key, fallback, opts = null) {
  try {
    if (typeof i18n === "function") {
      const value = opts ? i18n(key, opts) : i18n(key);
      if (value && !value.includes("missing")) {
        return value;
      }
    }
  } catch {
    // ignore
  }
  if (!opts) {
    return fallback;
  }
  return String(fallback).replace(/%\{(\w+)\}/g, (_, k) =>
    opts[k] != null ? String(opts[k]) : ""
  );
}

function safeBadgeImageUrl(url) {
  if (!url || typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://")
  ) {
    return trimmed;
  }
  return null;
}

function createSnowSprites(isDark) {
  const makeFallingSprite = (size, soft) => {
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    const cx = size / 2;
    const g = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
    if (isDark) {
      g.addColorStop(0, "rgba(255, 255, 255, 1)");
      g.addColorStop(soft ? 0.36 : 0.54, "rgba(235, 246, 255, 0.86)");
      g.addColorStop(0.76, "rgba(195, 224, 255, 0.24)");
      g.addColorStop(1, "rgba(195, 224, 255, 0)");
    } else {
      g.addColorStop(0, "rgba(255, 255, 255, 1)");
      g.addColorStop(soft ? 0.4 : 0.56, "rgba(232, 244, 255, 0.92)");
      g.addColorStop(0.78, "rgba(128, 180, 232, 0.46)");
      g.addColorStop(1, "rgba(128, 180, 232, 0)");
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cx, cx, 0, Math.PI * 2);
    ctx.fill();
    return c;
  };

  // Crisp pure-white fine snow micro-grain (no per-grain dark halo)
  const makePowderDot = (size, colorHex) => {
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    const cx = size / 2;
    const r = size * 0.45;
    const g = ctx.createRadialGradient(cx, cx, r * 0.25, cx, cx, r);
    g.addColorStop(0, colorHex);
    g.addColorStop(0.72, colorHex);
    g.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cx, r, 0, Math.PI * 2);
    ctx.fill();
    return c;
  };

  const makeCrystalSprite = (size) => {
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    const cx = size / 2;
    const arm = size * 0.38;
    ctx.translate(cx, cx);
    ctx.strokeStyle = isDark
      ? "rgba(255, 255, 255, 0.95)"
      : "rgba(255, 255, 255, 0.98)";
    ctx.lineWidth = 1.05;
    ctx.lineCap = "round";
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(arm, 0);
      ctx.moveTo(arm * 0.56, 0);
      ctx.lineTo(arm * 0.82, -arm * 0.26);
      ctx.moveTo(arm * 0.56, 0);
      ctx.lineTo(arm * 0.82, arm * 0.26);
      ctx.stroke();
      ctx.rotate(Math.PI / 3);
    }
    return c;
  };

  return {
    crisp: makeFallingSprite(20, false),
    soft: makeFallingSprite(26, true),
    powderWhite: makePowderDot(16, "rgba(255, 255, 255, 0.98)"),
    powderIce: makePowderDot(16, "rgba(238, 247, 255, 0.95)"),
    powderTint: makePowderDot(16, "rgba(222, 239, 254, 0.9)"),
    crystal: makeCrystalSprite(18),
  };
}

class GranularSnowPile {
  constructor({
    canvas,
    width,
    height,
    mode,
    sprites,
    isDark = false,
    maxGrains = null,
  }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.layerCanvas = document.createElement("canvas");
    this.layerCtx = this.layerCanvas.getContext("2d");
    this.mode = mode;
    this.sprites = sprites;
    this.isDark = isDark;
    this.binStep = 3;
    this.baseOffset = 0;
    this.grains = [];
    this.glints = [];
    this.maxGrains = maxGrains || (mode === "row" ? 3200 : 2200);
    this.resize(width, height);
  }

  resize(width, height) {
    const prevWidth = this.width || width;
    const prevHeight = this.height || height;
    this.width = Math.max(80, Math.round(width));
    this.height = Math.max(40, Math.round(height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.layerCanvas.width = Math.floor(this.width * dpr);
    this.layerCanvas.height = Math.floor(this.height * dpr);
    this.layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.bins = Math.max(24, Math.ceil(this.width / this.binStep) + 1);
    this.heights = new Float32Array(this.bins);
    this.maxProfile = new Float32Array(this.bins);

    for (let i = 0; i < this.bins; i++) {
      const u = i / (this.bins - 1);
      if (this.mode === "bottom_left") {
        const falloff = Math.pow(Math.max(0, 1 - u), 1.55);
        this.maxProfile[i] =
          Math.min(72, this.height - 14) * falloff + 2.5 * (1 - u);
      } else {
        const rowUsable = Math.max(36, this.height - 4);
        const softWave =
          0.95 +
          0.05 * Math.sin(u * Math.PI * 5.2 + 0.6) +
          0.03 * Math.cos(u * Math.PI * 9.1);
        const cornerSoft =
          Math.min(1, u * 30 + 0.72) * Math.min(1, (1 - u) * 30 + 0.72);
        this.maxProfile[i] = rowUsable * softWave * cornerSoft;
      }
    }

    if (this.grains.length > 0 && prevWidth > 0) {
      const rx = this.width / prevWidth;
      const dy = this.height - prevHeight;
      for (const g of this.grains) {
        g.x *= rx;
        g.y += dy;
      }
      for (const gl of this.glints) {
        gl.x *= rx;
        gl.y += dy;
      }
      this.rebuildHeightsFromGrains();
      this.redrawLayerFromGrains();
    }
  }

  stampGrain(g) {
    if (!this.sprites) {
      return;
    }
    const ctx = this.layerCtx;
    if (g.isCrystal) {
      const sz = g.r * 3.1;
      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.rotate(g.rotation);
      ctx.globalAlpha = g.alpha;
      ctx.drawImage(this.sprites.crystal, -sz * 0.5, -sz * 0.5, sz, sz);
      ctx.restore();
    } else {
      const sp =
        g.tone === 0
          ? this.sprites.powderWhite
          : g.tone === 1
          ? this.sprites.powderIce
          : this.sprites.powderTint;
      const sz = g.r * 2.35;
      ctx.globalAlpha = g.alpha;
      ctx.drawImage(sp, g.x - sz * 0.5, g.y - sz * 0.5, sz, sz);
    }
    ctx.globalAlpha = 1;
  }

  redrawLayerFromGrains() {
    this.layerCtx.clearRect(0, 0, this.width, this.height);
    for (let i = 0; i < this.grains.length; i++) {
      this.stampGrain(this.grains[i]);
    }
  }

  rebuildHeightsFromGrains() {
    this.heights.fill(0);
    const baseY = this.height - this.baseOffset;
    for (const g of this.grains) {
      const idx = Math.max(
        0,
        Math.min(this.bins - 1, Math.round(g.x / this.binStep))
      );
      const topH = Math.max(0, baseY - g.y + g.r * 0.45);
      if (topH > this.heights[idx]) {
        this.heights[idx] = Math.min(this.maxProfile[idx], topH);
      }
    }
  }

  getSurfaceYAtX(localX) {
    const idx = Math.max(
      0,
      Math.min(this.bins - 1, Math.round(localX / this.binStep))
    );
    return this.height - this.baseOffset - this.heights[idx];
  }

  getGrainCount() {
    return this.grains.length;
  }

  pickPreferredTargetX() {
    if (this.mode === "bottom_left") {
      return Math.pow(Math.random(), 1.5) * 0.94 * this.width;
    }

    let bestU = 0.02 + Math.random() * 0.96;
    let bestHeadroom = -1;
    for (let k = 0; k < 3; k++) {
      const u = 0.02 + Math.random() * 0.96;
      const idx = Math.min(
        this.bins - 1,
        Math.max(0, Math.round(u * (this.bins - 1)))
      );
      const headroom = this.maxProfile[idx] - this.heights[idx];
      if (headroom > bestHeadroom) {
        bestHeadroom = headroom;
        bestU = u;
      }
    }
    return bestU * this.width;
  }

  addLandingFlake(localX, flakeRadius, now, boost = 1) {
    if (this.grains.length >= this.maxGrains) {
      return;
    }

    let idx = Math.max(
      0,
      Math.min(this.bins - 1, Math.round(localX / this.binStep))
    );

    for (let step = 0; step < 4; step++) {
      const curH = this.heights[idx];
      const leftH = idx > 0 ? this.heights[idx - 1] : curH + 99;
      const rightH = idx < this.bins - 1 ? this.heights[idx + 1] : curH + 99;
      if (leftH + 1.1 < curH && leftH <= rightH) {
        idx -= 1;
      } else if (rightH + 1.1 < curH && rightH < leftH) {
        idx += 1;
      } else {
        break;
      }
    }

    const baseY = this.height - this.baseOffset;
    const curH = this.heights[idx];
    const capH = this.maxProfile[idx];
    if (curH >= capH - 0.5) {
      return;
    }

    const isRow = this.mode === "row";
    const widthScale = isRow
      ? Math.max(0.75, Math.min(1.25, this.width / 760))
      : 1;

    const centerX = idx * this.binStep + (Math.random() - 0.5) * 4;
    const clusterCount = isRow ? (boost > 1 ? 6 : 7) : 5;

    for (let s = 0; s < clusterCount; s++) {
      if (this.grains.length >= this.maxGrains) {
        break;
      }
      const spreadX = s === 0 ? 0 : (Math.random() - 0.5) * (isRow ? 18 : 14);
      const gx = Math.max(1, Math.min(this.width - 1, centerX + spreadX));
      const gIdx = Math.max(
        0,
        Math.min(this.bins - 1, Math.round(gx / this.binStep))
      );
      const localCap = this.maxProfile[gIdx];
      const localH = this.heights[gIdx];
      if (localH >= localCap) {
        continue;
      }

      const r =
        s === 0
          ? Math.min(2.45, 1.35 + flakeRadius * 0.42)
          : 0.95 + Math.random() * 1.25;
      const fillDepth = Math.min(
        localCap,
        localH + (s < 3 ? Math.random() * 1.4 : -Math.random() * (1.75 * boost))
      );
      const gy = Math.min(baseY - 0.4, baseY - Math.max(0.4, fillDepth));
      const isNearBase = fillDepth < 3.5;

      const grain = {
        x: gx,
        y: gy,
        r,
        alpha: 0.78 + Math.random() * 0.22,
        tone: isNearBase
          ? Math.random() < 0.5
            ? 1
            : 2
          : Math.random() < 0.68
          ? 0
          : 1,
        isCrystal: s === 0 && Math.random() < 0.16,
        rotation: Math.random() * Math.PI,
      };
      this.grains.push(grain);
      this.stampGrain(grain);

      if (s === 0 && this.glints.length < 28 && Math.random() < 0.08) {
        this.glints.push({
          x: gx,
          y: gy,
          r: 1.2 + Math.random() * 0.9,
          phase: Math.random() * Math.PI * 2,
          speed: 0.0016 + Math.random() * 0.002,
        });
      }
    }

    const lift = isRow
      ? (1.7 + flakeRadius * 0.65) * widthScale * boost
      : 1.15 + flakeRadius * 0.48;
    const spreadBins = isRow ? 5 : 4;
    for (let d = -spreadBins; d <= spreadBins; d++) {
      const ni = idx + d;
      if (ni < 0 || ni >= this.bins) {
        continue;
      }
      const weight = Math.exp(-(d * d) / (isRow ? 8.5 : 5.5));
      this.heights[ni] = Math.min(
        this.maxProfile[ni],
        this.heights[ni] + lift * weight
      );
    }
  }

  brush(localX, localY, radius = 20) {
    if (this.grains.length === 0) {
      return [];
    }
    const r2 = radius * radius;
    const detached = [];
    for (let i = this.grains.length - 1; i >= 0; i--) {
      const g = this.grains[i];
      const dx = g.x - localX;
      const dy = g.y - localY;
      if (dx * dx + dy * dy <= r2) {
        if (detached.length < 18) {
          detached.push(g);
        }
        this.grains.splice(i, 1);
      }
    }
    if (detached.length > 0) {
      for (let i = this.glints.length - 1; i >= 0; i--) {
        const dx = this.glints[i].x - localX;
        const dy = this.glints[i].y - localY;
        if (dx * dx + dy * dy <= r2) {
          this.glints.splice(i, 1);
        }
      }
      this.rebuildHeightsFromGrains();
      this.redrawLayerFromGrains();
    }
    return detached;
  }

  sweepAll(maxBurstSamples = 140) {
    const all = this.grains;
    const samples = [];
    if (all.length > 0) {
      const step = Math.max(1, Math.floor(all.length / maxBurstSamples));
      for (let i = 0; i < all.length; i += step) {
        samples.push(all[i]);
      }
    }
    this.grains = [];
    this.glints = [];
    this.heights.fill(0);
    this.layerCtx.clearRect(0, 0, this.width, this.height);
    this.ctx.clearRect(0, 0, this.width, this.height);
    return samples;
  }

  render(now) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    if (this.grains.length === 0) {
      return;
    }

    ctx.save();
    ctx.shadowColor = this.isDark
      ? "rgba(186, 224, 255, 0.28)"
      : "rgba(96, 152, 214, 0.42)";
    ctx.shadowBlur = this.isDark ? 4 : 2.5;
    ctx.shadowOffsetY = this.isDark ? 0 : -0.6;
    ctx.drawImage(this.layerCanvas, 0, 0, this.width, this.height);
    ctx.restore();

    if (this.glints.length > 0) {
      ctx.save();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 0.8;
      for (let i = 0; i < this.glints.length; i++) {
        const gl = this.glints[i];
        const tw = 0.5 + 0.5 * Math.sin(now * gl.speed + gl.phase);
        if (tw < 0.72) {
          continue;
        }
        const a = (tw - 0.72) / 0.28;
        const arm = gl.r * 1.4;
        ctx.globalAlpha = a * 0.85;
        ctx.beginPath();
        ctx.moveTo(gl.x - arm, gl.y);
        ctx.lineTo(gl.x + arm, gl.y);
        ctx.moveTo(gl.x, gl.y - arm);
        ctx.lineTo(gl.x, gl.y + arm);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}

class WinterSnowController {
  constructor(api, siteSettings) {
    this.api = api;
    this.siteSettings = siteSettings;
    this.canvas = null;
    this.ctx = null;
    this.rafId = null;
    this.flakes = [];
    this.puffs = [];
    this.sprites = null;
    this.ledges = [];
    this.driftEl = null;
    this.driftPile = null;
    this.frostEl = null;
    this.resizeHandler = null;
    this.rowResizeObserver = null;
    this.pointerHandler = null;
    this.lastPointer = null;
    this.isRunning = false;
    this.stopRequested = false;
    this.isDark = false;
    this.currentWeather = "light";
    this.isReplaySession = false;
    this.canReplayBlizzard = Boolean(
      api.getCurrentUser?.()?.can_replay_blizzard
    );
    this._blizzardMenuRegistered = false;
    this.sweepToken = null;
    this.sweepSubmitted = false;
    this.statusReceivedAt = 0;
    this.minDwellSeconds = 3;
    this.cachedStatus = null;
    this.pendingSweepTimer = null;
    this.pendingReplay = false;
    this.pendingReplayWeather = "light";
    this.brushedGrainCount = 0;
    this.hintTimer = null;
    this.sparkleRafId = null;
    this.statusRequestId = 0;
  }

  syncThemeClass() {
    this.isDark = isDarkThemeActive();
    document.documentElement.classList.toggle(
      "d-winter-snow--dark",
      this.isDark
    );
    this.sprites = createSnowSprites(this.isDark);
  }

  isActiveForCurrentUser() {
    if (!this.siteSettings.winter_snow_enabled) {
      return false;
    }
    const currentUser = this.api.getCurrentUser?.();
    if (typeof currentUser?.winter_snow_active === "boolean") {
      return currentUser.winter_snow_active;
    }
    return isActiveDate(this.siteSettings.winter_snow_active_dates);
  }

  ensureBlizzardReplayMenuItem() {
    if (
      this._blizzardMenuRegistered ||
      !this.canReplayBlizzard ||
      !this.siteSettings.winter_snow_enable_replay_button ||
      !this.isActiveForCurrentUser()
    ) {
      return;
    }

    const currentUser = this.api.getCurrentUser?.();
    if (!currentUser) {
      return;
    }

    if (typeof this.api.addQuickAccessProfileItem === "function") {
      try {
        this.api.addQuickAccessProfileItem({
          icon: "wind",
          className: "winter-snow-replay-blizzard",
          content: translate(
            "winter_snow.replay_blizzard_menu_label",
            "重温暴雪"
          ),
          href: "#winter-snow-replay-blizzard",
        });
        this._blizzardMenuRegistered = true;
      } catch {
        // ignore if unavailable on older themes
      }
    }
  }

  triggerVisualReplay(weather = "light") {
    const requestedWeather =
      weather === "blizzard" && this.canReplayBlizzard ? "blizzard" : "light";

    // Pure visual replay only — never calls POST /winter-snow/sweep.json
    if (isHomepageRoute(this.api)) {
      this.run({
        isReplay: true,
        weather: requestedWeather,
        sweepToken: null,
      });
      return;
    }

    // Navigate back to homepage first so replay lands cleanly on topic rows
    try {
      const router = this.api.container.lookup("service:router");
      if (router && typeof router.transitionTo === "function") {
        this.pendingReplay = true;
        this.pendingReplayWeather = requestedWeather;
        router.transitionTo("discovery.latest");
        return;
      }
    } catch {
      // fallback to local replay if router unavailable
    }

    this.run({
      isReplay: true,
      weather: requestedWeather,
      sweepToken: null,
    });
  }

  registerAvatarMenuReplay() {
    if (
      !this.siteSettings.winter_snow_enable_replay_button ||
      !this.isActiveForCurrentUser()
    ) {
      return;
    }

    const currentUser = this.api.getCurrentUser?.();
    if (!currentUser) {
      return;
    }

    const label = translate("winter_snow.replay_menu_label", "再次下雪");

    if (typeof this.api.addQuickAccessProfileItem === "function") {
      try {
        this.api.addQuickAccessProfileItem({
          icon: "snowflake",
          className: "winter-snow-replay",
          content: label,
          href: "#winter-snow-replay",
        });
      } catch {
        // ignore if unavailable on older themes
      }
    }

    this.ensureBlizzardReplayMenuItem();

    if (!this._replayClickBound) {
      this._replayClickBound = true;
      document.addEventListener(
        "click",
        (e) => {
          const blizzardTrigger = e.target?.closest?.(
            ".winter-snow-replay-blizzard a, a.winter-snow-replay-blizzard, .winter-snow-replay-blizzard button, button.winter-snow-replay-blizzard"
          );
          if (blizzardTrigger) {
            e.preventDefault();
            e.stopPropagation();
            document.body.click();
            if (this.canReplayBlizzard) {
              this.triggerVisualReplay("blizzard");
            }
            return;
          }

          const trigger = e.target?.closest?.(
            ".winter-snow-replay a, a.winter-snow-replay, .winter-snow-replay button, button.winter-snow-replay"
          );
          if (!trigger) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          document.body.click();
          this.triggerVisualReplay("light");
        },
        { capture: true }
      );
    }
  }

  attachFrost() {
    this.clearFrost();
    const el = document.createElement("div");
    el.id = "d-winter-snow-frost";
    document.body.appendChild(el);
    this.frostEl = el;
    requestAnimationFrame(() => el.classList.add("is-active"));
  }

  clearFrost() {
    if (this.frostEl) {
      this.frostEl.classList.remove("is-active");
      const old = this.frostEl;
      this.frostEl = null;
      setTimeout(() => old.remove(), 900);
    }
  }

  clearTopicDecorations() {
    clearTimeout(this.hintTimer);
    this.hintTimer = null;
    for (const ledge of this.ledges) {
      if (ledge.rowEl && ledge.clickHandler) {
        ledge.rowEl.removeEventListener("click", ledge.clickHandler, {
          capture: true,
        });
      }
      ledge.el?.remove();
      ledge.rowEl?.classList.remove(
        "d-winter-snow-target",
        "d-winter-snow-target--own",
        "d-winter-snow-target--replied",
        "d-winter-snow-target--melted"
      );
    }
    this.ledges = [];
  }

  clearDrift() {
    this.driftEl?.remove();
    this.driftEl = null;
    this.driftPile = null;
  }

  stopSparkleLoop() {
    if (this.sparkleRafId) {
      cancelAnimationFrame(this.sparkleRafId);
      this.sparkleRafId = null;
    }
  }

  startSparkleLoop() {
    this.stopSparkleLoop();
    const tick = (now) => {
      if (
        this.ledges.length === 0 &&
        !this.driftPile &&
        this.puffs.length === 0
      ) {
        this.sparkleRafId = null;
        return;
      }
      for (const ledge of this.ledges) {
        if (!ledge.isDirect && ledge.rowEl && ledge.rowEl.isConnected) {
          const curBottom = ledge.rowEl.getBoundingClientRect().bottom;
          if (
            ledge.lastRowBottom == null ||
            Math.abs(curBottom - ledge.lastRowBottom) >= 1
          ) {
            this.positionLedge(ledge);
          }
        }
        ledge.pile.render(now);
      }
      this.driftPile?.render(now);
      if (!this.isRunning && this.puffs.length > 0 && this.ctx) {
        this.ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        this.updateAndDrawPuffs();
      } else if (!this.isRunning && this.puffs.length === 0 && this.canvas) {
        this.stopCanvasOnly();
      }
      this.sparkleRafId = requestAnimationFrame(tick);
    };
    this.sparkleRafId = requestAnimationFrame(tick);
  }

  stopCanvasOnly() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
      this.ctx = null;
    }
    this.flakes = [];
    this.isRunning = false;
  }

  detachGlobalListeners() {
    if (this.resizeHandler) {
      window.removeEventListener("resize", this.resizeHandler);
      this.resizeHandler = null;
    }
    if (this.pointerHandler) {
      window.removeEventListener("pointermove", this.pointerHandler);
      this.pointerHandler = null;
    }
    if (this.rowResizeObserver) {
      this.rowResizeObserver.disconnect();
      this.rowResizeObserver = null;
    }
  }

  stopCanvas() {
    this.stopCanvasOnly();
    this.puffs = [];
  }

  teardownAll() {
    this.statusRequestId++;
    this.stopCanvas();
    this.stopSparkleLoop();
    this.clearTopicDecorations();
    this.clearDrift();
    this.clearFrost();
    this.detachGlobalListeners();
  }

  sendSweepRequest(token, retryCount = 0) {
    if (!token || this.sweepSubmitted) {
      return;
    }

    ajax("/winter-snow/sweep.json", {
      type: "POST",
      data: { token },
    })
      .then((res) => {
        if (res?.ok) {
          this.sweepSubmitted = true;
          this.sweepToken = null;
          if (res.can_replay_blizzard) {
            this.canReplayBlizzard = true;
            this.ensureBlizzardReplayMenuItem();
          }
          if (this.cachedStatus) {
            this.cachedStatus.already_swept_today = true;
            this.cachedStatus.should_snow = false;
            this.cachedStatus.sweep_token = null;
            if (res.can_replay_blizzard) {
              this.cachedStatus.can_replay_blizzard = true;
            }
          }
          if (Array.isArray(res.granted_badges) && res.granted_badges.length > 0) {
            this.showBadgeToasts(res.granted_badges, {
              seasonSweeps: Number(res.season_sweeps) || 1,
              targetSweeps: Number(res.target_sweeps) || 5,
            });
          }
          return;
        }

        if (res?.reason === "too_early" && retryCount < 2) {
          const waitMs = Math.max(
            350,
            Math.ceil((Number(res.retry_after) || 1) * 1000) + 250
          );
          clearTimeout(this.pendingSweepTimer);
          this.pendingSweepTimer = setTimeout(() => {
            this.pendingSweepTimer = null;
            this.sendSweepRequest(token, retryCount + 1);
          }, waitMs);
        }
      })
      .catch(() => {
        // Silently ignore network/rate-limit errors so UI stays seamless
      });
  }

  submitSweepToServer() {
    if (this.isReplaySession || this.sweepSubmitted || !this.sweepToken) {
      return;
    }
    const token = this.sweepToken;
    this.sweepToken = null;
    if (this.cachedStatus) {
      this.cachedStatus.should_snow = false;
      this.cachedStatus.sweep_token = null;
    }

    const elapsedMs = Date.now() - (this.statusReceivedAt || 0);
    const requiredMs = Math.max(0, (this.minDwellSeconds || 3) * 1000);
    const remainingMs = requiredMs - elapsedMs;

    clearTimeout(this.pendingSweepTimer);
    if (remainingMs > 80) {
      this.pendingSweepTimer = setTimeout(() => {
        this.pendingSweepTimer = null;
        this.sendSweepRequest(token, 0);
      }, remainingMs + 150);
    } else {
      this.sendSweepRequest(token, 0);
    }
  }

  ensureToastStack() {
    let stack = document.getElementById("d-winter-snow-toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "d-winter-snow-toast-stack";
      stack.className = "d-winter-snow-toast-stack";
      stack.setAttribute("role", "status");
      stack.setAttribute("aria-live", "polite");
      document.body.appendChild(stack);
    }
    return stack;
  }

  showBadgeToasts(badges, { seasonSweeps = 1, targetSweeps = 5 } = {}) {
    if (!Array.isArray(badges) || badges.length === 0) {
      return;
    }

    this.isDark = isDarkThemeActive();
    document.documentElement.classList.toggle(
      "d-winter-snow--dark",
      this.isDark
    );

    badges.forEach((badge, idx) => {
      setTimeout(() => {
        this.renderSingleBadgeToast(badge, { seasonSweeps, targetSweeps });
      }, idx * 260);
    });
  }

  renderSingleBadgeToast(badge, { seasonSweeps = 1, targetSweeps = 5 } = {}) {
    if (!badge || !badge.name) {
      return;
    }

    const stack = this.ensureToastStack();
    const durationMs = 6000;
    const key = String(badge.key || "");
    const tier =
      badge.tier === "gold" || key === "blizzard_survivor"
        ? "gold"
        : badge.tier === "silver" || key === "snow_keeper"
        ? "silver"
        : "bronze";

    const card = document.createElement("a");
    card.className = `d-winter-snow-toast d-winter-snow-toast--${tier}`;
    const badgePath = badge.id
      ? `/badges/${encodeURIComponent(badge.id)}/${encodeURIComponent(badge.slug || "-")}`
      : "/badges";
    card.href = typeof getURL === "function" ? getURL(badgePath) : badgePath;
    card.style.setProperty("--ws-progress-duration", `${durationMs}ms`);

    const iconWrap = document.createElement("div");
    iconWrap.className = "d-winter-snow-toast__icon";
    const safeImg = safeBadgeImageUrl(badge.image_url);
    if (safeImg) {
      const img = document.createElement("img");
      img.src = safeImg;
      img.alt = String(badge.name);
      img.width = 48;
      img.height = 48;
      iconWrap.appendChild(img);
    } else {
      const glyph = document.createElement("span");
      glyph.className = "d-winter-snow-toast__glyph";
      glyph.textContent = tier === "gold" ? "✨" : "❄️";
      iconWrap.appendChild(glyph);
    }

    const body = document.createElement("div");
    body.className = "d-winter-snow-toast__body";

    const eyebrow = document.createElement("div");
    eyebrow.className = "d-winter-snow-toast__eyebrow";
    eyebrow.textContent =
      key === "blizzard_survivor"
        ? translate(
            "winter_snow.toast_eyebrow_blizzard",
            "✨ 解锁 1% 稀有冬季徽章"
          )
        : translate("winter_snow.toast_eyebrow", "❄️ 解锁冬日彩蛋徽章");

    const title = document.createElement("div");
    title.className = "d-winter-snow-toast__title";
    title.textContent = String(badge.name);

    const desc = document.createElement("div");
    desc.className = "d-winter-snow-toast__desc";
    desc.textContent = String(badge.description || "");

    body.appendChild(eyebrow);
    body.appendChild(title);
    if (desc.textContent) {
      body.appendChild(desc);
    }

    let metaText = "";
    if (key === "first_sweep" && targetSweeps > 1 && seasonSweeps < targetSweeps) {
      metaText = translate(
        "winter_snow.toast_progress_hint",
        "本季已扫雪 %{current} / %{target} 天 · 累计 %{target} 天可解锁冬日守雪人",
        { current: seasonSweeps, target: targetSweeps }
      );
    } else if (key === "snow_keeper") {
      metaText = translate(
        "winter_snow.toast_keeper_complete",
        "本季已完成 %{current} / %{target} 天扫雪 · 感谢整个冬天的陪伴",
        { current: seasonSweeps, target: targetSweeps }
      );
    } else if (key === "blizzard_survivor") {
      metaText = translate(
        "winter_snow.toast_blizzard_hint",
        "你亲手扫清了罕见的整页暴雪！"
      );
    }

    if (metaText) {
      const meta = document.createElement("div");
      meta.className = "d-winter-snow-toast__meta";
      meta.textContent = metaText;
      body.appendChild(meta);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "d-winter-snow-toast__close";
    closeBtn.setAttribute(
      "aria-label",
      translate("winter_snow.toast_close", "关闭")
    );
    closeBtn.textContent = "×";

    const bar = document.createElement("div");
    bar.className = "d-winter-snow-toast__bar";

    card.appendChild(iconWrap);
    card.appendChild(body);
    card.appendChild(closeBtn);
    card.appendChild(bar);
    stack.appendChild(card);

    requestAnimationFrame(() => card.classList.add("is-visible"));

    let remaining = durationMs;
    let startedAt = Date.now();
    let timer = null;
    let dismissed = false;

    const dismiss = () => {
      if (dismissed) {
        return;
      }
      dismissed = true;
      clearTimeout(timer);
      card.classList.remove("is-visible");
      card.classList.add("is-leaving");
      setTimeout(() => {
        card.remove();
        if (stack.childElementCount === 0) {
          stack.remove();
        }
      }, 360);
    };

    const startTimer = () => {
      startedAt = Date.now();
      timer = setTimeout(dismiss, remaining);
    };

    card.addEventListener("mouseenter", () => {
      clearTimeout(timer);
      remaining = Math.max(400, remaining - (Date.now() - startedAt));
    });
    card.addEventListener("mouseleave", () => {
      if (!dismissed) {
        startTimer();
      }
    });
    closeBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    });

    startTimer();
  }

  revealHints() {
    for (const ledge of this.ledges) {
      ledge.hintEl?.classList.add("is-visible");
    }
    this.driftEl
      ?.querySelector(".d-winter-snow-hint")
      ?.classList.add("is-visible");
  }

  sweepAndStop(originX = null) {
    if (this.stopRequested) {
      return;
    }
    clearTimeout(this.hintTimer);
    this.hintTimer = null;
    this.stopRequested = true;
    this.ensureOverlayCanvas();
    this.clearFrost();
    this.submitSweepToServer();

    const currentUser = this.api.getCurrentUser?.() || null;
    if (!currentUser && !this.isReplaySession) {
      try {
        localStorage.setItem(getDailyStorageKey(null), "1");
      } catch {
        // ignore
      }
    }

    const isBlizzard = this.currentWeather === "blizzard";
    const totalPiles = this.ledges.length + (this.driftPile ? 1 : 0);
    const perPileSamples = Math.max(
      24,
      Math.floor((isBlizzard ? 260 : 140) / Math.max(1, totalPiles))
    );

    const spawnSweepFromPile = (el, pile) => {
      if (!el || !pile) {
        return;
      }
      const rect = el.getBoundingClientRect();
      const cx = originX != null ? originX : rect.left + rect.width * 0.5;
      const samples = pile.sweepAll(perPileSamples);
      for (const g of samples) {
        const gx = rect.left + g.x;
        const gy = rect.top + g.y;
        const dir = gx >= cx ? 1 : -1;
        this.puffs.push({
          x: gx,
          y: gy,
          vx:
            dir * (1.4 + Math.random() * (isBlizzard ? 5.2 : 3.4)) +
            (Math.random() - 0.5) * 1.6,
          vy: -1.6 - Math.random() * (isBlizzard ? 4.0 : 2.8),
          r: Math.max(1.4, g.r * 0.75),
          alpha: Math.min(0.96, g.alpha),
        });
      }
    };

    const ledgesToClean = [...this.ledges];
    for (const ledge of ledgesToClean) {
      spawnSweepFromPile(ledge.el, ledge.pile);
      ledge.el?.classList.add("is-sweeping");
      ledge.rowEl?.classList.add("d-winter-snow-target--melted");
      if (ledge.rowEl && ledge.clickHandler) {
        ledge.rowEl.removeEventListener("click", ledge.clickHandler, {
          capture: true,
        });
      }
    }

    spawnSweepFromPile(this.driftEl, this.driftPile);
    this.driftEl?.classList.add("is-sweeping");

    const driftToClean = this.driftEl;
    this.ledges = [];
    this.driftEl = null;
    this.driftPile = null;
    this.detachGlobalListeners();

    if (!this.isRunning && this.puffs.length > 0) {
      this.startSparkleLoop();
    }

    setTimeout(() => {
      for (const ledge of ledgesToClean) {
        ledge.el?.remove();
        ledge.rowEl?.classList.remove(
          "d-winter-snow-target",
          "d-winter-snow-target--own",
          "d-winter-snow-target--replied",
          "d-winter-snow-target--melted"
        );
      }
      driftToClean?.remove();
    }, 480);
  }

  positionLedge(ledge) {
    if (!ledge || !ledge.el || !ledge.rowEl) {
      return;
    }

    const rowRect = ledge.rowEl.getBoundingClientRect();
    const borderBottom =
      parseFloat(getComputedStyle(ledge.rowEl).borderBottomWidth) || 0;
    const width = Math.max(120, Math.round(rowRect.width));
    const height = Math.max(40, Math.round(rowRect.height - borderBottom));

    if (ledge.isDirect) {
      if (ledge.pile.width !== width || ledge.pile.height !== height) {
        ledge.pile.resize(width, height);
      }
      ledge.lastRowBottom = rowRect.bottom;
      return;
    }

    if (!ledge.hostEl) {
      return;
    }
    const hostRect = ledge.hostEl.getBoundingClientRect();
    const left = rowRect.left - hostRect.left - (ledge.hostEl.clientLeft || 0);
    const bottomInHost =
      rowRect.bottom -
      borderBottom -
      hostRect.top -
      (ledge.hostEl.clientTop || 0);
    const top = bottomInHost - height;

    ledge.el.style.left = `${Math.round(left)}px`;
    ledge.el.style.top = `${Math.round(top)}px`;
    ledge.el.style.width = `${width}px`;
    ledge.el.style.height = `${height}px`;
    ledge.lastRowBottom = rowRect.bottom;

    if (ledge.pile.width !== width || ledge.pile.height !== height) {
      ledge.pile.resize(width, height);
    }
  }

  positionAllLedges() {
    for (const ledge of this.ledges) {
      this.positionLedge(ledge);
    }
  }

  addTopicLedge(
    rowEl,
    { highlightMode = null, maxGrains = null, showHint = false } = {}
  ) {
    if (!rowEl) {
      return null;
    }

    rowEl.classList.add("d-winter-snow-target");
    if (highlightMode === "own_topic") {
      rowEl.classList.add("d-winter-snow-target--own");
    } else if (highlightMode === "replied_topic") {
      rowEl.classList.add("d-winter-snow-target--replied");
    }

    const isTableRow = rowEl.tagName === "TR";
    const el = document.createElement("div");
    el.className = isTableRow
      ? "d-winter-snow-ledge"
      : "d-winter-snow-ledge d-winter-snow-ledge--direct";
    const canvas = document.createElement("canvas");
    el.appendChild(canvas);

    let hintEl = null;
    if (showHint) {
      hintEl = document.createElement("button");
      hintEl.type = "button";
      hintEl.className = "d-winter-snow-hint d-winter-snow-hint--row";
      hintEl.textContent = translate("winter_snow.sweep_row_hint", "❄️ 扫雪");
      hintEl.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.sweepAndStop(e.clientX);
      });
      el.appendChild(hintEl);
    }

    let hostEl;
    let isDirect;
    if (isTableRow) {
      const tableEl = rowEl.closest("table");
      hostEl =
        (tableEl ? tableEl.parentElement : rowEl.parentElement) ||
        document.body;
      hostEl.classList.add("d-winter-snow-host");
      isDirect = false;
      hostEl.appendChild(el);
    } else {
      rowEl.classList.add("d-winter-snow-host");
      hostEl = rowEl;
      isDirect = true;
      rowEl.appendChild(el);
    }

    const rowRect = rowEl.getBoundingClientRect();
    const borderBottom =
      parseFloat(getComputedStyle(rowEl).borderBottomWidth) || 0;
    const initHeight = Math.max(40, Math.round(rowRect.height - borderBottom));
    const pile = new GranularSnowPile({
      canvas,
      width: Math.max(120, Math.round(rowRect.width)),
      height: initHeight,
      mode: "row",
      sprites: this.sprites,
      isDark: this.isDark,
      maxGrains,
    });

    const clickHandler = (e) => {
      this.sweepAndStop(e.clientX);
    };
    rowEl.addEventListener("click", clickHandler, { capture: true });

    const ledge = {
      rowEl,
      hostEl,
      el,
      hintEl,
      pile,
      isDirect,
      clickHandler,
      lastRowBottom: rowRect.bottom,
    };
    this.ledges.push(ledge);
    this.positionLedge(ledge);

    if (typeof ResizeObserver !== "undefined") {
      if (!this.rowResizeObserver) {
        this.rowResizeObserver = new ResizeObserver(() =>
          this.positionAllLedges()
        );
      }
      this.rowResizeObserver.observe(rowEl);
      if (hostEl && hostEl !== rowEl) {
        this.rowResizeObserver.observe(hostEl);
      }
    }

    return ledge;
  }

  attachBottomLeftDrift() {
    this.clearDrift();

    const drift = document.createElement("div");
    drift.id = "d-winter-snow-drift";
    const canvas = document.createElement("canvas");
    drift.appendChild(canvas);

    const hitBtn = document.createElement("button");
    hitBtn.type = "button";
    hitBtn.className = "d-winter-snow-drift__hit";
    hitBtn.setAttribute(
      "aria-label",
      translate("winter_snow.sweep_hint", "❄️ 点一下扫雪")
    );
    hitBtn.addEventListener("click", (e) => {
      this.sweepAndStop(e.clientX);
    });
    hitBtn.addEventListener("mouseenter", () => {
      this.revealHints();
    });
    drift.appendChild(hitBtn);

    const hintBtn = document.createElement("button");
    hintBtn.type = "button";
    hintBtn.className = "d-winter-snow-hint d-winter-snow-hint--drift";
    hintBtn.textContent = translate("winter_snow.sweep_hint", "❄️ 点一下扫雪");
    hintBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.sweepAndStop(e.clientX);
    });
    drift.appendChild(hintBtn);

    document.body.appendChild(drift);
    this.driftEl = drift;

    const rect = drift.getBoundingClientRect();
    this.driftPile = new GranularSnowPile({
      canvas,
      width: rect.width || Math.min(380, window.innerWidth * 0.68),
      height: rect.height || 108,
      mode: "bottom_left",
      sprites: this.sprites,
      isDark: this.isDark,
    });
  }

  ensureOverlayCanvas() {
    if (this.canvas && this.ctx) {
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.id = "d-winter-snow-canvas";
    document.body.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.canvas = canvas;
    this.ctx = ctx;
  }

  attachGlobalListeners() {
    this.detachGlobalListeners();

    this.resizeHandler = () => {
      if (this.canvas && this.ctx) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.canvas.width = Math.floor(window.innerWidth * dpr);
        this.canvas.height = Math.floor(window.innerHeight * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      this.positionAllLedges();
      if (this.driftEl && this.driftPile) {
        const rect = this.driftEl.getBoundingClientRect();
        this.driftPile.resize(rect.width, rect.height);
      }
    };
    window.addEventListener("resize", this.resizeHandler, { passive: true });

    this.pointerHandler = (e) => {
      const px = e.clientX;
      const py = e.clientY;
      const vx = this.lastPointer ? (px - this.lastPointer.x) * 0.2 : 0;
      const vy = this.lastPointer ? (py - this.lastPointer.y) * 0.14 : -0.6;
      this.lastPointer = { x: px, y: py };

      const speed = Math.min(3, Math.hypot(vx, vy));
      if (speed < 0.35) {
        return;
      }

      const tryBrush = (el, pile) => {
        if (!el || !pile) {
          return;
        }
        const rect = el.getBoundingClientRect();
        if (
          px < rect.left - 12 ||
          px > rect.right + 12 ||
          py < rect.top - 8 ||
          py > rect.bottom + 10
        ) {
          return;
        }
        const detached = pile.brush(
          px - rect.left,
          py - rect.top,
          14 + speed * 3.5
        );
        if (detached.length > 0) {
          this.brushedGrainCount += detached.length;
          this.revealHints();
          this.ensureOverlayCanvas();
          for (const g of detached) {
            this.puffs.push({
              x: rect.left + g.x,
              y: rect.top + g.y,
              vx: vx * 0.55 + (Math.random() - 0.5) * 1.9,
              vy: Math.min(-0.35, vy * 0.35) - Math.random() * 1.4,
              r: g.r * 0.78,
              alpha: Math.min(0.95, g.alpha),
            });
          }
          if (!this.sparkleRafId && !this.isRunning) {
            this.startSparkleLoop();
          }
          // Treat thorough brushing as a natural sweep gesture
          if (
            !this.stopRequested &&
            (this.brushedGrainCount >= 65 ||
              (this.brushedGrainCount >= 24 && pile.getGrainCount() <= 45))
          ) {
            this.sweepAndStop(px);
          }
        }
      };

      for (const ledge of this.ledges) {
        tryBrush(ledge.el, ledge.pile);
      }
      tryBrush(this.driftEl, this.driftPile);
    };
    window.addEventListener("pointermove", this.pointerHandler, {
      passive: true,
    });
  }

  drawSpriteFlake(x, y, r, alpha, soft) {
    if (!this.ctx || !this.sprites) {
      return;
    }
    const sprite = soft ? this.sprites.soft : this.sprites.crisp;
    const size = r * (soft ? 4.2 : 3.3);
    this.ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    this.ctx.drawImage(sprite, x - size * 0.5, y - size * 0.5, size, size);
  }

  drawWindStreak(x, y, vx, vy, r, alpha) {
    if (!this.ctx) {
      return;
    }
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.strokeStyle = this.isDark
      ? "rgba(236, 248, 255, 0.92)"
      : "rgba(182, 218, 248, 0.88)";
    ctx.lineWidth = Math.max(1, r * 0.72);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - vx * 3.1, y - vy * 3.1);
    ctx.stroke();
    ctx.restore();
  }

  updateAndDrawPuffs() {
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.965;
      p.vy += 0.065;
      p.alpha -= 0.022;
      if (p.alpha <= 0) {
        this.puffs.splice(i, 1);
        continue;
      }
      this.drawSpriteFlake(p.x, p.y, p.r, p.alpha, true);
    }
    if (this.ctx) {
      this.ctx.globalAlpha = 1;
    }
  }

  run({ isReplay = false, weather = "light", sweepToken = null } = {}) {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      return;
    }

    const currentUser = this.api.getCurrentUser?.() || null;
    const rows = queryVisibleTopicRows();
    const topicsById = collectDiscourseTopicsMap(this.api);

    this.isReplaySession = Boolean(isReplay);
    this.sweepToken = isReplay || !currentUser ? null : sweepToken;
    this.sweepSubmitted = false;
    this.brushedGrainCount = 0;
    clearTimeout(this.hintTimer);
    this.hintTimer = null;

    const effectiveWeather =
      !currentUser
        ? "light"
        : isReplay
        ? weather === "blizzard" && this.canReplayBlizzard
          ? "blizzard"
          : "light"
        : weather === "blizzard"
        ? "blizzard"
        : "light";
    const isBlizzard = effectiveWeather === "blizzard";
    this.currentWeather = effectiveWeather;

    this.syncThemeClass();
    this.stopCanvas();
    this.stopSparkleLoop();
    this.clearTopicDecorations();
    this.clearDrift();
    this.clearFrost();
    this.ensureOverlayCanvas();

    let animationMode = "bottom_left";
    let hasOffscreenRowEasterEgg = false;

    if (isBlizzard) {
      this.attachFrost();
      const blizzardRows = rows.slice(0, 12);
      if (blizzardRows.length > 0) {
        animationMode = "blizzard_all_rows";
        blizzardRows.forEach((r, idx) => {
          this.addTopicLedge(r.element, {
            highlightMode: null,
            maxGrains: 1400,
            showHint: idx === 0,
          });
        });
      } else {
        animationMode = "bottom_left";
        this.attachBottomLeftDrift();
      }
    } else {
      const selection = selectSnowTarget({
        rows,
        topicsById,
        currentUser,
        skipPinned: this.siteSettings.winter_snow_skip_pinned_topics !== false,
      });

      animationMode = selection.mode;
      let landingRowEl = selection.targetRow;

      if (
        (selection.mode === "own_topic" ||
          selection.mode === "replied_topic") &&
        !isElementInViewport(landingRowEl)
      ) {
        this.addTopicLedge(landingRowEl, {
          highlightMode: selection.mode,
          showHint: true,
        });
        animationMode = "bottom_left";
        landingRowEl = null;
        hasOffscreenRowEasterEgg = true;
      } else if (landingRowEl) {
        this.addTopicLedge(landingRowEl, {
          highlightMode: selection.mode,
          showHint: true,
        });
      }

      if (animationMode === "bottom_left") {
        this.attachBottomLeftDrift();
      }
    }

    this.attachGlobalListeners();
    this.hintTimer = setTimeout(() => {
      if (!this.stopRequested) {
        this.revealHints();
      }
    }, 4500);

    const isMobile = window.innerWidth < 640;
    const baseCount = Math.max(
      12,
      Math.min(90, Number(this.siteSettings.winter_snow_snowflake_density) || 34)
    );
    const totalFlakes = isBlizzard
      ? isMobile
        ? 95
        : 155
      : isMobile
      ? Math.round(baseCount * 0.62)
      : baseCount;

    const pickTargetLedge = () => {
      if (animationMode === "blizzard_all_rows" && this.ledges.length > 0) {
        const idx = Math.floor(Math.random() * this.ledges.length);
        return this.ledges[idx];
      }
      if (animationMode !== "bottom_left" && this.ledges.length > 0) {
        return this.ledges[0];
      }
      return null;
    };

    const getLedgeRectAndPile = (ledge) => {
      if (!ledge || !ledge.el || !ledge.pile) {
        return null;
      }
      if (!ledge.isDirect && ledge.rowEl) {
        const curBottom = ledge.rowEl.getBoundingClientRect().bottom;
        if (
          ledge.lastRowBottom == null ||
          Math.abs(curBottom - ledge.lastRowBottom) >= 1
        ) {
          this.positionLedge(ledge);
        }
      }
      return {
        rect: ledge.el.getBoundingClientRect(),
        pile: ledge.pile,
      };
    };

    const spawnFlake = (initialSpread) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const assignedLedge = pickTargetLedge();
      const target = assignedLedge
        ? getLedgeRectAndPile(assignedLedge)
        : this.driftEl && this.driftPile
        ? { rect: this.driftEl.getBoundingClientRect(), pile: this.driftPile }
        : null;
      const homing =
        Boolean(target) && Math.random() < (isBlizzard ? 0.74 : 0.84);

      const layerRoll = Math.random();
      const layer = layerRoll < 0.34 ? 0 : layerRoll < 0.82 ? 1 : 2;

      let targetX =
        animationMode === "bottom_left"
          ? Math.pow(Math.random(), 1.6) * vw * 0.65
          : Math.random() * vw;
      if (homing && target) {
        targetX = target.rect.left + target.pile.pickPreferredTargetX();
      }

      let startX;
      let startY;
      if (isBlizzard) {
        const fromRightEdge = !initialSpread && Math.random() < 0.35;
        if (fromRightEdge) {
          startX = vw + 12 + Math.random() * 40;
          startY = Math.random() * vh * 0.75;
        } else {
          startX = homing
            ? targetX + 120 + Math.random() * 340
            : Math.random() * (vw + 320);
          startY = initialSpread
            ? -12 - Math.random() * 240
            : -10 - Math.random() * 70;
        }
      } else {
        const driftOffset =
          animationMode === "bottom_left"
            ? 24 + Math.random() * 140
            : (Math.random() - 0.5) * 120;
        startX = Math.max(
          -24,
          Math.min(vw + 24, homing ? targetX + driftOffset : targetX)
        );
        startY = initialSpread
          ? -12 - Math.random() * 260
          : -10 - Math.random() * 80;
      }

      const r = isBlizzard
        ? layer === 0
          ? 1.0 + Math.random() * 0.7
          : layer === 1
          ? 1.6 + Math.random() * 1.1
          : 2.3 + Math.random() * 1.25
        : layer === 0
        ? 0.95 + Math.random() * 0.55
        : layer === 1
        ? 1.35 + Math.random() * 0.8
        : 2.0 + Math.random() * 0.85;

      const vy = isBlizzard
        ? layer === 0
          ? 1.6 + Math.random() * 1.0
          : layer === 1
          ? 2.6 + Math.random() * 1.4
          : 3.6 + Math.random() * 1.6
        : layer === 0
        ? 0.52 + Math.random() * 0.32
        : layer === 1
        ? 0.82 + Math.random() * 0.42
        : 1.08 + Math.random() * 0.4;

      return {
        x: startX,
        y: startY,
        targetX,
        assignedLedge,
        homing,
        layer,
        r,
        vy,
        isStreak: isBlizzard && layer === 2 && Math.random() < 0.55,
        swayAmp: isBlizzard
          ? 0.55 + Math.random() * 1.1
          : 0.16 + Math.random() * 0.34,
        swayFreq: isBlizzard
          ? 0.03 + Math.random() * 0.035
          : 0.011 + Math.random() * 0.014,
        phase: Math.random() * Math.PI * 2,
        alpha: isBlizzard
          ? layer === 0
            ? 0.4 + Math.random() * 0.25
            : layer === 1
            ? 0.65 + Math.random() * 0.25
            : 0.78 + Math.random() * 0.2
          : layer === 0
          ? 0.32 + Math.random() * 0.18
          : layer === 1
          ? 0.5 + Math.random() * 0.24
          : 0.6 + Math.random() * 0.2,
      };
    };

    this.flakes = Array.from({ length: totalFlakes }, () => spawnFlake(true));
    this.puffs = [];
    this.isRunning = true;
    this.stopRequested = false;

    const startTime = performance.now();

    const animate = (now) => {
      if (!this.ctx) {
        return;
      }
      if (document.hidden) {
        this.rafId = requestAnimationFrame(animate);
        return;
      }

      const elapsed = now - startTime;
      const fadeIn = Math.min(1, elapsed / (isBlizzard ? 700 : 1100));
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const respawnChance = this.stopRequested ? 0 : 1;

      const gust = isBlizzard
        ? 0.5 + 0.5 * Math.sin(now * 0.0014) * Math.cos(now * 0.00055)
        : 0;
      const globalWind = isBlizzard
        ? -2.8 - gust * 3.4 + Math.sin(now * 0.004) * 0.7
        : Math.sin(now * 0.00035) * 0.18 +
          Math.sin(now * 0.0009) * 0.08 +
          (animationMode === "bottom_left" ? -0.15 : 0);

      this.ctx.clearRect(0, 0, vw, vh);

      let activeCount = 0;

      for (let i = 0; i < this.flakes.length; i++) {
        const f = this.flakes[i];
        if (f.done) {
          continue;
        }
        activeCount++;

        const target = f.assignedLedge
          ? getLedgeRectAndPile(f.assignedLedge)
          : this.driftEl && this.driftPile
          ? { rect: this.driftEl.getBoundingClientRect(), pile: this.driftPile }
          : null;

        f.phase += f.swayFreq;
        let vx;
        if (f.homing && target && !this.stopRequested) {
          const dx = f.targetX - f.x;
          vx = isBlizzard
            ? dx * 0.015 +
              globalWind * (0.55 + f.layer * 0.22) +
              Math.sin(f.phase) * f.swayAmp
            : dx * 0.012 + Math.sin(f.phase) * f.swayAmp + globalWind * 0.35;
        } else {
          vx =
            globalWind * (isBlizzard ? 0.65 + f.layer * 0.28 : 1) +
            Math.sin(f.phase) * f.swayAmp;
        }
        f.x += vx;
        f.y += f.vy;

        if (this.stopRequested) {
          f.alpha -= 0.036;
          if (f.alpha <= 0) {
            f.done = true;
            continue;
          }
          if (f.isStreak) {
            this.drawWindStreak(f.x, f.y, vx, f.vy, f.r, f.alpha);
          } else {
            this.drawSpriteFlake(f.x, f.y, f.r, f.alpha, f.layer !== 1);
          }
          continue;
        }

        let landed = false;
        if (f.homing && target) {
          const localX = f.x - target.rect.left;
          const surfaceLocalY = target.pile.getSurfaceYAtX(localX);
          const landingY = target.rect.top + surfaceLocalY;

          if (f.y >= landingY) {
            landed = true;
            if (localX >= -6 && localX <= target.rect.width + 6) {
              target.pile.addLandingFlake(
                localX,
                f.r,
                now,
                isBlizzard ? 1.35 : 1
              );

              if (hasOffscreenRowEasterEgg && this.ledges[0]) {
                this.ledges[0].pile.addLandingFlake(
                  this.ledges[0].pile.pickPreferredTargetX(),
                  f.r,
                  now
                );
              }
            }
          }
        } else if (f.y >= vh + 14 || f.x < -80) {
          landed = true;
        }

        if (landed) {
          if (Math.random() < respawnChance) {
            this.flakes[i] = spawnFlake(false);
          } else {
            f.done = true;
          }
          continue;
        }

        if (f.isStreak) {
          this.drawWindStreak(f.x, f.y, vx, f.vy, f.r, f.alpha * fadeIn);
        } else {
          this.drawSpriteFlake(f.x, f.y, f.r, f.alpha * fadeIn, f.layer !== 1);
        }
      }

      for (const ledge of this.ledges) {
        if (!ledge.isDirect && ledge.rowEl && ledge.rowEl.isConnected) {
          const curBottom = ledge.rowEl.getBoundingClientRect().bottom;
          if (
            ledge.lastRowBottom == null ||
            Math.abs(curBottom - ledge.lastRowBottom) >= 1
          ) {
            this.positionLedge(ledge);
          }
        }
        ledge.pile.render(now);
      }
      this.driftPile?.render(now);
      this.updateAndDrawPuffs();

      if (activeCount > 0 || this.puffs.length > 0) {
        this.rafId = requestAnimationFrame(animate);
      } else {
        for (const ledge of this.ledges) {
          ledge.pile.render(now);
        }
        this.driftPile?.render(now);
        this.stopCanvasOnly();
        if (this.ledges.length > 0 || this.driftPile) {
          this.startSparkleLoop();
        }
      }
    };

    this.rafId = requestAnimationFrame(animate);
  }

  hasActiveConnectedSnow() {
    if (!this.isRunning && this.ledges.length === 0 && !this.driftEl) {
      return false;
    }
    if (this.ledges.length > 0) {
      return this.ledges.every((l) => l.rowEl && l.rowEl.isConnected);
    }
    return Boolean(this.driftEl && this.driftEl.isConnected);
  }

  async checkAndStartForPage() {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      return;
    }

    const reqId = ++this.statusRequestId;

    if (this.pendingReplay) {
      const replayWeather = this.pendingReplayWeather || "light";
      this.pendingReplay = false;
      this.pendingReplayWeather = "light";
      this.waitForRowsAndRun(reqId, {
        isReplay: true,
        weather: replayWeather,
        sweepToken: null,
      });
      return;
    }

    // Avoid resetting already-active snow when query params/hash change on the same list
    if (this.hasActiveConnectedSnow() && !this.stopRequested) {
      return;
    }

    const currentUser = this.api.getCurrentUser?.() || null;

    if (!currentUser) {
      if (!isActiveDate(this.siteSettings.winter_snow_active_dates)) {
        return;
      }
      let alreadySeen = false;
      try {
        alreadySeen = Boolean(localStorage.getItem(getDailyStorageKey(null)));
      } catch {
        alreadySeen = false;
      }
      if (alreadySeen) {
        return;
      }
      this.waitForRowsAndRun(reqId, {
        isReplay: false,
        weather: "light",
        sweepToken: null,
      });
      return;
    }

    // Reuse fresh unused status/token when switching between homepage tabs (/latest <-> /top)
    if (
      this.cachedStatus &&
      this.cachedStatus.userId === currentUser.id &&
      this.cachedStatus.today === getLocalDateStamp() &&
      Date.now() - this.statusReceivedAt < 5 * 60 * 1000
    ) {
      if (this.cachedStatus.can_replay_blizzard) {
        this.canReplayBlizzard = true;
        this.ensureBlizzardReplayMenuItem();
      }
      if (!this.cachedStatus.active || !this.cachedStatus.should_snow) {
        return;
      }
      this.waitForRowsAndRun(reqId, {
        isReplay: false,
        weather: this.cachedStatus.weather || "light",
        sweepToken: this.cachedStatus.sweep_token || null,
      });
      return;
    }

    try {
      const status = await ajax("/winter-snow/status.json");
      if (reqId !== this.statusRequestId || !isHomepageRoute(this.api)) {
        return;
      }
      this.statusReceivedAt = Date.now();
      this.minDwellSeconds = Number(status?.min_dwell_seconds ?? 3);
      this.cachedStatus = {
        ...status,
        userId: currentUser.id,
      };
      if (status?.can_replay_blizzard) {
        this.canReplayBlizzard = true;
        this.ensureBlizzardReplayMenuItem();
      }
      if (!status?.active || !status?.should_snow) {
        return;
      }
      this.waitForRowsAndRun(reqId, {
        isReplay: false,
        weather: status.weather || "light",
        sweepToken: status.sweep_token || null,
      });
    } catch {
      // Fail quietly if server endpoint is temporarily unreachable
    }
  }

  waitForRowsAndRun(reqId, runOptions) {
    let attempts = 0;
    const tick = () => {
      if (reqId !== this.statusRequestId || !isHomepageRoute(this.api)) {
        return;
      }
      attempts++;
      const rows = queryVisibleTopicRows();
      if (rows.length > 0 || attempts >= 8) {
        this.run(runOptions);
      } else {
        setTimeout(tick, 120);
      }
    };
    setTimeout(tick, 180);
  }
}

export function setupWinterSnow(api, siteSettings) {
  const controller = new WinterSnowController(api, siteSettings);
  controller.registerAvatarMenuReplay();

  api.onPageChange(() => {
    if (!isHomepageRoute(api)) {
      controller.teardownAll();
      return;
    }
    controller.checkAndStartForPage();
  });

  // Trigger immediately in case the async chunk finished loading after initial route transition
  if (isHomepageRoute(api)) {
    controller.checkAndStartForPage();
  }
}
