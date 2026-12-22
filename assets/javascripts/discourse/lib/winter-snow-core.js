// Pure target-selection and scheduling helpers for Discourse Winter First Snow.
// Kept framework-free so it can be unit-tested directly with Node.js.

export function isActiveMonth(activeMonthsSetting, date = new Date()) {
  if (!activeMonthsSetting || !String(activeMonthsSetting).trim()) {
    return true;
  }
  const month = date.getMonth() + 1; // 1-12
  const allowed = String(activeMonthsSetting)
    .split(/[,\s]+/)
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 12);

  if (allowed.length === 0) {
    return true;
  }
  return allowed.includes(month);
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
