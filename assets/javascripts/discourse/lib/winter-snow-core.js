// Pure target-selection and scheduling helpers for Discourse Winter First Snow.
// Kept framework-free so it can be unit-tested directly with Node.js.

function isValidMonthDay(month, day) {
  return (
    Number.isFinite(month) &&
    Number.isFinite(day) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31
  );
}

function matchActiveDateOnce(activeDatesSetting, date) {
  const month = date.getMonth() + 1; // 1-12
  const day = date.getDate(); // 1-31
  const md = month * 100 + day;

  const tokens = String(activeDatesSetting)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const token of tokens) {
    const rangeMatch = token.match(
      /^(\d{1,2})[-/](\d{1,2})\s*(?:\.\.|~|to|\s-\s)\s*(\d{1,2})[-/](\d{1,2})$/i
    );
    if (rangeMatch) {
      const sm = parseInt(rangeMatch[1], 10);
      const sd = parseInt(rangeMatch[2], 10);
      const em = parseInt(rangeMatch[3], 10);
      const ed = parseInt(rangeMatch[4], 10);
      if (isValidMonthDay(sm, sd) && isValidMonthDay(em, ed)) {
        const startMd = sm * 100 + sd;
        const endMd = em * 100 + ed;
        if (
          startMd <= endMd
            ? md >= startMd && md <= endMd
            : md >= startMd || md <= endMd
        ) {
          return true;
        }
      }
      continue;
    }

    const singleDateMatch = token.match(/^(\d{1,2})[-/](\d{1,2})$/);
    if (singleDateMatch) {
      const sm = parseInt(singleDateMatch[1], 10);
      const sd = parseInt(singleDateMatch[2], 10);
      if (isValidMonthDay(sm, sd) && md === sm * 100 + sd) {
        return true;
      }
      continue;
    }

    if (/^\d{1,2}$/.test(token)) {
      const m = parseInt(token, 10);
      if (m >= 1 && m <= 12 && month === m) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Determine whether `date` falls inside `activeDatesSetting`.
 * Supports:
 * - Blank string: always active (year-round testing)
 * - Date ranges: "12-20..02-10" (cross-year supported, also accepts ~, /, "to", " - ")
 * - Single dates: "12-25"
 * - Legacy comma-separated months: "11,12,1,2"
 * - Optional `{ padDays: 1 }` for timezone-tolerant client pre-checks
 */
export function isActiveDate(
  activeDatesSetting,
  date = new Date(),
  { padDays = 0 } = {}
) {
  if (activeDatesSetting == null || !String(activeDatesSetting).trim()) {
    return true;
  }

  const pad = Math.max(0, Math.min(3, Math.floor(Number(padDays) || 0)));
  if (pad === 0) {
    return matchActiveDateOnce(activeDatesSetting, date);
  }

  for (let offset = -pad; offset <= pad; offset++) {
    const shifted = new Date(date.getTime() + offset * 86400000);
    if (matchActiveDateOnce(activeDatesSetting, shifted)) {
      return true;
    }
  }

  return false;
}

export function isActiveMonth(activeSetting, date = new Date()) {
  return isActiveDate(activeSetting, date);
}

export function getLocalDateStamp(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getDailyStorageKey(currentUser, date = new Date()) {
  const userPart = currentUser?.id ? `u${currentUser.id}` : "anon";
  return `d_winter_snow_seen_${getLocalDateStamp(date)}_${userPart}`;
}

/**
 * Determine whether a topic item is authored by `currentUser` (OP) or replied to by `currentUser`.
 * Supports both Ember Topic model data (preferred) and DOM poster-avatar fallback.
 */
export function classifyTopicOwnership({ topic, rowElement, currentUser }) {
  if (!currentUser) {
    return { isOwnTopic: false, isRepliedTopic: false };
  }

  const uid = currentUser.id;
  const uname = (currentUser.username || "").toLowerCase();

  // 1. Prefer Discourse Topic model data (handles topics with many replies via `topic.posted`)
  if (topic) {
    const posters = Array.isArray(topic.posters) ? topic.posters : [];
    const firstPoster = posters[0];
    const creatorId =
      topic.creator?.id ??
      firstPoster?.user_id ??
      firstPoster?.user?.id ??
      null;
    const creatorUsername = (
      topic.creator?.username ??
      firstPoster?.user?.username ??
      ""
    ).toLowerCase();

    const isOwnByModel =
      (uid != null && creatorId === uid) ||
      (uname && creatorUsername === uname);

    if (isOwnByModel) {
      return { isOwnTopic: true, isRepliedTopic: true };
    }

    const inPosters = posters.some((p) => {
      const pid = p?.user_id ?? p?.user?.id;
      const puname = (p?.user?.username || "").toLowerCase();
      return (uid != null && pid === uid) || (uname && puname === uname);
    });

    const isRepliedByModel = Boolean(topic.posted) || inPosters;
    if (isRepliedByModel) {
      return { isOwnTopic: false, isRepliedTopic: true };
    }

    return { isOwnTopic: false, isRepliedTopic: false };
  }

  // 2. DOM fallback (when Ember model is unavailable)
  if (rowElement && uname) {
    const posterLinks = Array.from(
      rowElement.querySelectorAll(
        "td.posters a[data-user-card], .posters a[data-user-card], .topic-posters a[data-user-card]"
      )
    );

    if (posterLinks.length > 0) {
      const usernames = posterLinks.map((a) =>
        (a.getAttribute("data-user-card") || "").toLowerCase()
      );
      if (usernames[0] === uname) {
        return { isOwnTopic: true, isRepliedTopic: true };
      }
      if (usernames.includes(uname)) {
        return { isOwnTopic: false, isRepliedTopic: true };
      }
    }
  }

  return { isOwnTopic: false, isRepliedTopic: false };
}

/**
 * Select the snow landing target strictly following priority:
 *   1. Topmost topic created by currentUser (own_topic)
 *   2. Topmost topic replied to by currentUser (replied_topic)
 *   3. Screen bottom-left persistent snowdrift (bottom_left)
 *
 * @param {Object} params
 * @param {Array<{topicId: number|string, element: any, isPinned?: boolean}>} params.rows Visual top-to-bottom topic rows
 * @param {Map<number|string, any>} [params.topicsById] Discourse Topic model map
 * @param {{id?: number, username?: string}|null} params.currentUser
 * @param {boolean} [params.skipPinned=true]
 */
export function selectSnowTarget({
  rows = [],
  topicsById = new Map(),
  currentUser = null,
  skipPinned = true,
}) {
  if (!currentUser) {
    return { mode: "bottom_left", targetRow: null, topicId: null };
  }

  let topmostOwn = null;
  let topmostReplied = null;

  for (const row of rows) {
    const numericId = Number(row.topicId);
    const topic =
      topicsById.get(row.topicId) ??
      (Number.isFinite(numericId) ? topicsById.get(numericId) : undefined);

    const isPinned =
      Boolean(row.isPinned) ||
      Boolean(topic && topic.pinned && !topic.unpinned);

    if (skipPinned && isPinned) {
      continue;
    }

    const { isOwnTopic, isRepliedTopic } = classifyTopicOwnership({
      topic,
      rowElement: row.element,
      currentUser,
    });

    if (isOwnTopic && !topmostOwn) {
      topmostOwn = row;
      break; // Highest priority found at topmost position
    }

    if (isRepliedTopic && !topmostReplied) {
      topmostReplied = row;
    }
  }

  if (topmostOwn) {
    return {
      mode: "own_topic",
      targetRow: topmostOwn.element,
      topicId: topmostOwn.topicId,
    };
  }

  if (topmostReplied) {
    return {
      mode: "replied_topic",
      targetRow: topmostReplied.element,
      topicId: topmostReplied.topicId,
    };
  }

  return { mode: "bottom_left", targetRow: null, topicId: null };
}
