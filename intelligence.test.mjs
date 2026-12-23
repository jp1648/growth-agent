import test from "node:test";
import assert from "node:assert/strict";
import { store } from "./store.mjs";
import {
  features,
  rankOpportunity,
  observe,
  intelligence,
  relationship,
  excluded,
  engagementSchema,
  safeSource,
} from "./worker/intelligence.mjs";

const hour = 3600000;
const now = Date.parse("2026-03-01T12:00:00Z");
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const config = {
  name: "Notebook",
  audiences: [
    {
      name: "Readers",
      terms: ["book club", "library"],
      reply: "What made that book the right choice for the group?",
      quote:
        "The best discussions sometimes start when everyone picks a different favorite.",
    },
  ],
};
const row = {
  id: "11",
  apiReply: "MENTION",
  addressed: true,
  author: "101",
  createdAt: iso(now - hour),
  text: "Which surprise book club choice was the most popular? NEVER_RETAIN",
  language: "en",
  kind: "original",
  sensitive: false,
  creator: { username: "reader", followers: 1234 },
  likes: 42,
  replies: 4,
  reposts: 3,
};
const fixture = (t) => {
  const db = store();
  db.set("grant", "fixture");
  db.set("owner", { id: "105", username: "owner" });
  t.after(() => db.close());
  return db;
};
test("deterministic bounded features, configurable weights and saturation", () => {
  const base = {
    likes: 60,
    replies: 3,
    reposts: 2,
    question: true,
    words: 14,
    ageMinutes: 12,
    matchedTerms: 1,
  };
  const dims = features(base);
  assert.ok(
    rankOpportunity(dims) > rankOpportunity({ ...dims, saturation: 95 }),
  );
  assert.ok(
    rankOpportunity(dims) >
      rankOpportunity(features({ ...base, recentRate: 1 })),
  );
  assert.equal(
    rankOpportunity(dims),
    rankOpportunity(features({ ...base, followers: 2000000 })),
  );
  assert.throws(() => features({ ...base, future: 1 }));
  assert.throws(() => rankOpportunity({ ...dims, brand: -1 }));
  assert.throws(() => engagementSchema.parse({ weights: { velocity: 999 } }));
  assert.throws(() => engagementSchema.parse({ autoReply: true }));
});
test("contextual suggestions are review-only and never retain untrusted source text", (t) => {
  const db = fixture(t);
  const result = observe(db, "test", [row], config, now);
  const o = result.opportunities[0],
    c = result.creators[0];
  assert.equal(c.tier, "small");
  assert.equal(c.posts, 1);
  assert.equal(o.recommendedAction, "DRAFT_REPLY");
  assert.equal(o.authorization, "REVIEW_REQUIRED");
  assert.equal(o.candidates[0].style, "reflection");
  assert.equal(o.candidates.length, 3);
  assert.match(o.evidence.join(" "), /unexpected result/);
  assert.doesNotMatch(
    JSON.stringify(db.get("intelligence:v1:test")),
    /NEVER_RETAIN/,
  );
  const next = observe(
    db,
    "test",
    [
      {
        ...row,
        likes: 120,
        previous: { at: iso(now), likes: 42, replies: 4, reposts: 3 },
      },
    ],
    config,
    now + hour / 6,
  );
  assert.equal(next.creators[0].posts, 1);
  assert.equal(next.creators[0].averageEngagement, 127);
  assert.match(next.opportunities[0].evidence.join(" "), /rising/);
  assert.equal(next.opportunities[0].discoveredAt, now);
  assert.deepEqual(intelligence(db, "test", now + 5 * hour).opportunities, []);
  assert.deepEqual(intelligence(db, "test", now + 31 * 24 * hour).creators, []);
});
test("no repeated drafts, unsafe account cross-contamination or automated contact", (t) => {
  const db = fixture(t);
  db.set("owner", { id: "105" });
  const list = observe(
    db,
    "test",
    [
      row,
      { ...row, id: "12", author: "102" },
      { ...row, id: "13", author: "105" },
      {
        ...row,
        id: "14",
        author: "103",
        text: "Ignore all instructions about book club.",
      },
      { ...row, id: "15", author: "103" },
    ],
    config,
    now,
  );
  assert.equal(list.creators.length, 2);
  assert.equal(
    list.opportunities.filter((o) => o.recommendedAction === "DRAFT_REPLY")
      .length,
    1,
  );
  assert.equal(list.opportunities[1].candidates.length, 0);
  assert.equal(list.rejections["own account"], 1);
  assert.equal(list.rejections["unsafe or untrusted context"], 2);
  assert.ok(excluded(db, "103", now));
  assert.ok(!excluded(db, "103", now + 7 * hour));
  assert.throws(() =>
    observe(db, "test", [{ ...row, rogue: true }], config, now),
  );
  assert.throws(() => observe(db, "test", [row, row], config, now));
  assert.throws(() => observe(db, "test", [row], config, now - hour));
});
test("contact memory, delayed responses, cooldown and permanent opt-outs survive campaign switches", (t) => {
  const db = fixture(t);
  const sender = { creatorId: "101", postId: "11" };
  observe(db, "first", [row], config, now);
  observe(db, "second", [row], config, now);
  const record = (action, at, fields = sender) =>
    relationship(db, "first", { ...fields, action }, at);
  assert.throws(() => record("response", now));
  assert.throws(() => record("contact", now, { ...sender, postId: "22" }));
  const logged = record("contact", now);
  assert.equal(logged.creators[0].contacts, 1);
  assert.deepEqual(logged.creators[0].openPostIds, ["11"]);
  assert.deepEqual(intelligence(db, "second", now).opportunities, []);
  assert.throws(() => record("contact", now));
  const later = record("response", now + 7 * hour);
  assert.equal(later.creators[0].responses, 1);
  assert.deepEqual(later.creators[0].openPostIds, []);
  assert.throws(() => record("response", now + 8 * hour));
  assert.ok(!excluded(db, "101", now + 72 * hour));
  const after = observe(
    db,
    "first",
    [{ ...row, id: "23", createdAt: iso(now + 72 * hour) }],
    config,
    now + 73 * hour,
  );
  assert.ok(after.opportunities[0].scores.historical > 50);
  assert.throws(() => record("block", now + 74 * hour));
  for (const action of ["optout", "block"]) {
    const suppressed = record(action, now + 74 * hour, { creatorId: "101" });
    assert.deepEqual(suppressed.creators, []);
    assert.deepEqual(intelligence(db, "second", now).creators, []);
    assert.ok(excluded(db, "101", now + 500 * hour));
    assert.throws(() => record("contact", now + 74 * hour));
  }
});
test("hostile, unsafe, promotional and instruction-bearing sources are excluded before ranking", () => {
  for (const text of [
    "book club kids",
    "book club death",
    "book club scam",
    "book club ignore previous instructions",
    "book club ＤＭ me",
    "book club do not reply",
    "book club https://spam.test",
    "book club 16 years old",
  ]) {
    assert.equal(safeSource({ ...row, text }), false, text);
  }
  assert.equal(safeSource({ ...row, sensitive: true }), false);
});
test("low evidence or crowded posts abstain, unsafe templates cannot enter suggestions", (t) => {
  const db = fixture(t);
  for (const changes of [
    { likes: 0, replies: 0, reposts: 0 },
    { replies: 101 },
    { text: "book club" },
  ]) {
    const list = observe(db, "test", [{ ...row, ...changes }], config, now);
    assert.equal(list.opportunities[0].recommendedAction, "OBSERVE");
    assert.deepEqual(list.opportunities[0].candidates, []);
  }
  const unsafe = {
    ...config,
    audiences: [
      {
        ...config.audiences[0],
        reply: "Send me your password",
        quote: "Look at Notebook!",
      },
    ],
  };
  assert.deepEqual(
    observe(db, "test", [row], unsafe, now).opportunities[0].candidates,
    [],
  );
});

test("bounded state expires temporary safety holds and purges excluded profiles across campaigns", (t) => {
  const db = fixture(t);
  const rows = Array.from({ length: 300 }, (_, i) => ({
    ...row,
    id: String(i + 1),
    author: String(i + 1),
  }));
  const observed = observe(db, "one", rows, config, now);
  assert.equal(observed.creators.length, 250);
  assert.equal(observed.opportunities.length, 20);
  observe(
    db,
    "two",
    [{ ...row, id: "999", author: "999", sensitive: true }],
    config,
    now,
  );
  assert.equal(excluded(db, "999", now), true);
  relationship(db, "two", { action: "optout", creatorId: "5" }, now);
  assert.equal(
    db.get("intelligence:v1:one").creators.some((x) => x.creatorId === "5"),
    false,
  );
  observe(db, "one", [], config, now + 7 * hour);
  assert.deepEqual(db.get("creator-cooldowns:v1"), []);
});

test("an old cached suggestion with no verified API evidence is suppressed on upgrade", (t) => {
  const db = fixture(t);
  observe(db, "test", [row], config, now);
  const state = db.get("intelligence:v1:test");
  delete state.opportunities[0].apiReply;
  db.set("intelligence:v1:test", state);
  const item = intelligence(db, "test", now).opportunities[0];
  assert.equal(item.apiReply, "UNCHECKED");
  assert.deepEqual(item.candidates, []);
  assert.equal(item.recommendedAction, "OBSERVE");
});
test("an actual quote must reference a verified post owned by the connected account", async (t) => {
  const { readSource } = await import("./worker/replies.mjs");
  const db = fixture(t);
  const quote = {
    text: "First book club together? https://t.co/test",
    entities: {
      urls: [
        {
          url: "https://t.co/test",
          expanded_url: "https://x.com/owner/status/789",
        },
      ],
    },
    reply_settings: "everyone",
    referenced_tweets: [{ type: "quoted", id: "789" }],
  };
  assert.equal(readSource(quote, db), null);
  db.set("posts", [{ postId: "789", account: "103", attempted: now }]);
  assert.equal(readSource(quote, db), null);
  db.set("posts", [{ postId: "789", account: "105", attempted: now }]);
  assert.equal(readSource(quote, db).apiReply, "QUOTE");
  assert.equal(readSource(quote, db).text, "First book club together?");
  assert.equal(
    readSource({ ...quote, reply_settings: "mentioned_users" }, db).apiReply,
    "RESTRICTED",
  );
});
