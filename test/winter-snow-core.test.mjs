import test from "node:test";
import assert from "node:assert/strict";
import {
  isActiveDate,
  isActiveMonth,
  getDailyStorageKey,
  classifyTopicOwnership,
  selectSnowTarget,
} from "../assets/javascripts/discourse/lib/winter-snow-core.js";

test("isActiveDate enforces Dec 20 to Feb 10 cross-year window and supports empty/legacy settings", () => {
  assert.equal(isActiveDate("12-20..02-10", new Date(2026, 11, 19)), false);
  assert.equal(isActiveDate("12-20..02-10", new Date(2026, 11, 20)), true);
  assert.equal(isActiveDate("12-20..02-10", new Date(2026, 11, 31)), true);
  assert.equal(isActiveDate("12-20..02-10", new Date(2027, 0, 1)), true);
  assert.equal(isActiveDate("12-20..02-10", new Date(2027, 1, 10)), true);
  assert.equal(isActiveDate("12-20..02-10", new Date(2027, 1, 11)), false);
  assert.equal(isActiveDate("12-20..02-10", new Date(2027, 6, 15)), false);

  // Same-year range
  assert.equal(isActiveDate("01-05..01-20", new Date(2027, 0, 4)), false);
  assert.equal(isActiveDate("01-05..01-20", new Date(2027, 0, 5)), true);
  assert.equal(isActiveDate("01-05..01-20", new Date(2027, 0, 20)), true);
  assert.equal(isActiveDate("01-05..01-20", new Date(2027, 0, 21)), false);

  // Blank setting -> year-round active
  assert.equal(isActiveDate("", new Date(2027, 6, 15)), true);

  // Timezone-tolerant +/- 1 day padding for client pre-filter
  assert.equal(isActiveDate("12-20..02-10", new Date(2026, 11, 18), { padDays: 1 }), false);
  assert.equal(isActiveDate("12-20..02-10", new Date(2026, 11, 19), { padDays: 1 }), true);
  assert.equal(isActiveDate("12-20..02-10", new Date(2027, 1, 11), { padDays: 1 }), true);
  assert.equal(isActiveDate("12-20..02-10", new Date(2027, 1, 12), { padDays: 1 }), false);

  // Legacy month-list compatibility
  assert.equal(isActiveMonth("11,12,1,2", new Date(2026, 11, 22)), true);
  assert.equal(isActiveMonth("11,12,1,2", new Date(2026, 6, 15)), false);
});

test("getDailyStorageKey scopes by local date and user id", () => {
  const d = new Date(2026, 11, 22);
  assert.equal(
    getDailyStorageKey({ id: 42, username: "alice" }, d),
    "d_winter_snow_seen_2026-12-22_u42"
  );
  assert.equal(getDailyStorageKey(null, d), "d_winter_snow_seen_2026-12-22_anon");
});

test("prioritizes own topic over replied topic even when replied topic is higher", () => {
  const currentUser = { id: 7, username: "alice" };
  const rows = [
    { topicId: 101, element: { id: "row-101" }, isPinned: false },
    { topicId: 102, element: { id: "row-102" }, isPinned: false },
    { topicId: 103, element: { id: "row-103" }, isPinned: false },
  ];
  const topicsById = new Map([
    [101, { id: 101, posted: true, posters: [{ user_id: 1 }, { user_id: 7 }] }],
    [102, { id: 102, posted: true, posters: [{ user_id: 7 }] }],
    [103, { id: 103, posted: true, posters: [{ user_id: 7 }] }],
  ]);

  const res = selectSnowTarget({ rows, topicsById, currentUser, skipPinned: true });
  assert.equal(res.mode, "own_topic");
  assert.equal(res.topicId, 102); // topmost own topic
});

test("falls back to topmost replied topic when no own topic exists", () => {
  const currentUser = { id: 7, username: "alice" };
  const rows = [
    { topicId: 201, element: { id: "row-201" }, isPinned: false },
    { topicId: 202, element: { id: "row-202" }, isPinned: false },
    { topicId: 203, element: { id: "row-203" }, isPinned: false },
  ];
  const topicsById = new Map([
    [201, { id: 201, posted: false, posters: [{ user_id: 1 }] }],
    [202, { id: 202, posted: true, posters: [{ user_id: 2 }, { user_id: 3 }] }], // `posted: true` even when avatar scrolled out
    [203, { id: 203, posted: true, posters: [{ user_id: 4 }, { user_id: 7 }] }],
  ]);

  const res = selectSnowTarget({ rows, topicsById, currentUser, skipPinned: true });
  assert.equal(res.mode, "replied_topic");
  assert.equal(res.topicId, 202);
});

test("falls back to bottom_left when user has neither own nor replied topics", () => {
  const currentUser = { id: 7, username: "alice" };
  const rows = [
    { topicId: 301, element: { id: "row-301" }, isPinned: false },
    { topicId: 302, element: { id: "row-302" }, isPinned: false },
  ];
  const topicsById = new Map([
    [301, { id: 301, posted: false, posters: [{ user_id: 1 }] }],
    [302, { id: 302, posted: false, posters: [{ user_id: 2 }] }],
  ]);

  const res = selectSnowTarget({ rows, topicsById, currentUser, skipPinned: true });
  assert.equal(res.mode, "bottom_left");
  assert.equal(res.targetRow, null);
});

test("skips pinned topics when skipPinned is true", () => {
  const currentUser = { id: 7, username: "alice" };
  const rows = [
    { topicId: 401, element: { id: "row-401" }, isPinned: true },
    { topicId: 402, element: { id: "row-402" }, isPinned: false },
  ];
  const topicsById = new Map([
    [401, { id: 401, pinned: true, posters: [{ user_id: 7 }] }],
    [402, { id: 402, pinned: false, posted: true, posters: [{ user_id: 2 }, { user_id: 7 }] }],
  ]);

  const res = selectSnowTarget({ rows, topicsById, currentUser, skipPinned: true });
  assert.equal(res.mode, "replied_topic");
  assert.equal(res.topicId, 402);

  const resIncludePinned = selectSnowTarget({
    rows,
    topicsById,
    currentUser,
    skipPinned: false,
  });
  assert.equal(resIncludePinned.mode, "own_topic");
  assert.equal(resIncludePinned.topicId, 401);
});

test("DOM fallback classifies OP vs replied poster accurately", () => {
  const makeRow = (cards) => ({
    querySelectorAll: () =>
      cards.map((name) => ({ getAttribute: () => name })),
  });
  const user = { id: 7, username: "Alice" };

  assert.deepEqual(
    classifyTopicOwnership({
      topic: null,
      rowElement: makeRow(["alice", "bob"]),
      currentUser: user,
    }),
    { isOwnTopic: true, isRepliedTopic: true }
  );

  assert.deepEqual(
    classifyTopicOwnership({
      topic: null,
      rowElement: makeRow(["bob", "alice"]),
      currentUser: user,
    }),
    { isOwnTopic: false, isRepliedTopic: true }
  );
});

test("anonymous user always falls back to bottom_left", () => {
  const rows = [{ topicId: 501, element: { id: "row-501" }, isPinned: false }];
  const res = selectSnowTarget({ rows, topicsById: new Map(), currentUser: null });
  assert.equal(res.mode, "bottom_left");
});
