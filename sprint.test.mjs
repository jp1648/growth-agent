import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sprint, shortlist, friendly } from "./worker/sprint.mjs";
import { store } from "./store.mjs";

const hour = 3600000,
  start = Date.parse("2026-01-01T00:00:00Z");
const idea = {
  text: "Which hobby would you share with someone on HobbyTable?",
  format: "question",
  audience: "Photography",
};
test("filter abuse, targeting, and similar messages before review", () => {
  const examples = [
    "DM me to join",
    "You are a loser",
    "@unknown hi",
    "Shut up!",
    "You idiot",
    "You suck!!",
  ];
  for (const message of examples) assert.equal(friendly(message), false);
  assert.equal(
    shortlist(
      [
        idea,
        ...examples.map((text) => ({ text })),
        { ...idea, text: idea.text.replace("hobby", "interest") },
      ],
      [],
      "HobbyTable",
    ).length,
    1,
  );
  assert.equal(
    shortlist([idea], [{ body: idea.text }], "HobbyTable").length,
    0,
  );
});
function fixture(t, overrides = {}) {
  const db = store();
  t.after(() => db.close());
  const env = {
    SPRINT_START_UTC: new Date(start).toISOString(),
    X_BUDGET_CENTS: "1500",
    ATTRIBUTION_KEY: randomUUID(),
    ...overrides,
  };
  const owner = {
    connected: true,
    campaign: {
      tracked: true,
      key: "sample",
      name: "HobbyTable",
      site: "https://site.test/",
      strategy: [{ topic: "Photography" }],
    },
    posts: [
      { postId: "12", attempted: start, body: "New workshop hours announced." },
    ],
  };
  let state = { time: start, reads: 0, scans: 0, creates: 0, totals: 0 };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://site.test/campaign/progress");
    assert.equal(options.redirect, "error");
    state.totals++;
    return Response.json({ start, joins: 8, matches: 3 });
  });
  const boot = () =>
    sprint(
      env,
      db,
      {
        read: () => owner,
        insights: async () => {
          state.samples = (state.samples ?? 0) + 1;
        },
        scan: async (focus) => {
          state.focus = focus;
          state.scans++;
        },
        measure: async (id) => {
          assert.equal(id, "12");
          state.reads++;
          owner.posts[0].measured = state.time;
        },
        create: async (audience, round, series) => {
          state.chosen = { audience, series };
          state.creates++;
          return [idea];
        },
      },
      () => state.time,
    );
  return { boot, owner, state, db };
}
test("restart-safe scheduling, insight checkpoints, pause, end and budget", async (t) => {
  const { state, boot, db, owner } = fixture(t);
  const s = boot();
  await Promise.all([s.tick(), s.tick()]);
  await boot().tick();
  assert.equal(state.scans, 1);
  assert.equal(state.creates, 1);
  assert.equal(s.status().progress.joins, 8);
  for (const hours of [1, 2, 6, 12, 24, 72, 144, 150, 170]) {
    state.time = start + hours * hour;
    await s.tick();
  }
  assert.equal(state.reads, 5);
  const scans = state.scans;
  s.pause(true);
  state.time += 24 * hour;
  await boot().tick();
  assert.equal(state.scans, scans);
  s.pause(false);
  db.set("spent", 1499);
  await s.tick();
  assert.equal(state.scans, scans);
  owner.connected = false;
  assert.equal(s.status().running, false);
  owner.connected = true;
  state.time = start + 14 * 24 * hour;
  assert.equal(s.status().running, false);
  const prior = state.totals;
  await s.tick();
  assert.equal(state.totals, prior);
});

test("daily account readings and targeted rotation survive restarts, pause and budget limits", async (t) => {
  const { state, boot, db, owner } = fixture(t);
  owner.campaign.strategy = [{ topic: "A" }, { topic: "B" }];
  owner.campaign.distribution = {
    series: [{ name: "First series", audience: "B" }],
  };
  await boot().tick();
  assert.equal(state.focus, "A");
  assert.deepEqual(state.chosen, { audience: "B", series: "First series" });
  assert.equal(state.samples, 1);
  state.time += 12 * hour;
  await boot().tick();
  assert.equal(state.samples, 1);
  assert.equal(state.focus, "B");
  state.time += 12 * hour;
  boot().pause(true);
  await boot().tick();
  assert.equal(state.samples, 1);
  boot().pause(false);
  await boot().tick();
  assert.equal(state.samples, 2);
  assert.equal(state.focus, "A");
  db.set("spent", 1490);
  state.time += 24 * hour;
  await boot().tick();
  assert.equal(state.samples, 2);
});
test("paid discovery disabled preserves creative, insights and campaign measurement", async (t) => {
  const { boot, state, db, owner } = fixture(t, { PAID_DISCOVERY: "off" });
  owner.campaign.distribution = {
    series: [{ name: "Photo walk", audience: "Photography" }],
  };
  const s = boot();
  await s.tick();
  state.time += 25 * hour;
  await boot().tick();
  assert.equal(state.scans, 0);
  assert.equal(state.creates, 2);
  assert.equal(state.samples, 2);
  assert.equal(state.totals, 2);
  assert.ok(state.reads);
  assert.deepEqual(s.status().issues, []);
});
