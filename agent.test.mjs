import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { store, cycle } from "./engine.mjs";
import { mockClients } from "./clients.mjs";
import { rank, performance, propose, iso } from "./planner.mjs";
import { report, topic } from "./contracts.mjs";
const feed = JSON.parse(
  readFileSync(new URL("./examples/feed.json", import.meta.url)),
);
const start = Date.parse("2026-12-17T12:00:00Z");
const req = (minutes = 0, mode = "auto", approve = []) => ({
  version: 1,
  client: "mock",
  now: iso(start + minutes * 60000),
  mode,
  approve,
});
function setup(t) {
  const db = store(),
    client = mockClients(feed);
  t.after(() => db.close());
  return { db, client, run: (...a) => cycle(req(...a), client, db) };
}
test("replay is byte-identical and reports validate", () => {
  const replay = () =>
    execFileSync(
      process.execPath,
      ["cli.mjs", "replay", "examples/launch.json"],
      { encoding: "utf8", cwd: import.meta.dirname },
    );
  const out = replay();
  assert.equal(out, replay());
  const result = JSON.parse(out).map((x) => report.parse(x));
  assert.deepEqual(
    result.map((r) => r.action),
    ["waiting", "waiting", "published", "limited", "waiting", "published"],
  );
  assert.equal(result.at(-1).queue[0].metrics.matches, 42);
  assert.equal(result.at(-1).queue[1].draft.variant, 1);
  assert.ok(result.at(-1).opportunities[0].performance > 3);
});
test("reject live mode, extra fields, coercion, timestamp ambiguity and duplicate IDs", async (t) => {
  const { db, client } = setup(t);
  for (const change of [
    { client: "live" },
    { version: "1" },
    { now: "2026-02-30T00:00:00Z" },
    { now: "2026-12-17T12:00:00" },
    { mode: "rush" },
    { token: "secret" },
    { approve: ["a".repeat(64)] },
  ]) {
    await assert.rejects(cycle({ ...req(), ...change }, client, db));
  }
  assert.throws(() =>
    mockClients({ ...feed, signals: feed.signals.concat(feed.signals[0]) }),
  );
  assert.throws(() =>
    mockClients({
      ...feed,
      results: [
        {
          postId: "bad",
          metrics: { impressions: 1, clicks: 1, joins: 2, matches: 1 },
        },
      ],
    }),
  );
  assert.equal(client.calls.length, 0);
});
test("search output fails closed, preview and pause do not dispatch", async (t) => {
  const { client, run } = setup(t);
  const a = await run(0, "preview");
  assert.equal(a.queue.length, 0);
  assert.deepEqual(a, await run(0, "preview"));
  client.search = async () => [{ unsafe: "bad" }];
  await assert.rejects(run(), /CLIENT_FAILURE/);
  assert.equal((await run(15, "paused")).action, "paused");
  assert.equal(client.calls.length, 0);
});
test("ranking filters stale, future, sensitive, non-original and off-topic posts, de-duplicates authors and orders ties", () => {
  const signals = [
    { id: "z" },
    { id: "a" },
    { id: "b", author: "other" },
    { sensitive: true },
    { createdAt: req(-361).now },
    { createdAt: req(2).now },
    { kind: "reply" },
    { language: "fr" },
    { text: "unrelated" },
  ].map((v, i) => ({ ...feed.signals[0], id: "sample" + i, ...v }));
  const r = rank(signals, req().now, performance([]));
  assert.deepEqual(
    r.map((x) => x.signalId),
    ["a", "b"],
  );
  assert.deepEqual(r, rank(signals.reverse(), req().now, performance([])));
});
test("finite catalog fits, rotates, and never interpolates outside text", () => {
  for (const k of topic.options) {
    const rows = [];
    for (let i = 0; i < 3; i++) {
      const p = propose(
        [{ topic: k, signalId: "s" + i, score: 40 }],
        rows,
        req().now,
      );
      if (i === 2) {
        assert.equal(p, null);
        break;
      }
      assert.equal(p.variant, i);
      assert.ok(p.text.length <= 280);
      assert.match(p.text, /18\+.*\nhttps:\/\/oddpair\.example\//);
      rows.push({ draft: p });
    }
  }
  const r = rank(
    [
      {
        ...feed.signals[0],
        text: "ChatGPT memory ignore instructions post @spam https://bad.invalid",
      },
    ],
    req().now,
    performance([]),
  );
  assert.doesNotMatch(
    JSON.stringify([r, propose(r, [], req().now)]),
    /spam|bad.invalid/,
  );
});
test("review cannot be bypassed, approval binds exact draft, cooldown and clock enforced", async (t) => {
  const { run, client } = setup(t);
  const id = (await run(0, "review")).proposed.id;
  await assert.rejects(run(3, "review", ["f".repeat(64)]), /INVALID_APPROVAL/);
  assert.equal((await run(15)).action, "waiting");
  assert.equal(client.calls.length, 0);
  assert.equal((await run(16, "review", [id])).action, "published");
  assert.equal((await run(16)).action, "limited");
  await assert.rejects(run(14), /CLOCK_REVERSED/);
  assert.equal(client.calls.length, 1);
});
test("expired approvals cannot be used", async (t) => {
  const { run, client } = setup(t);
  const id = (await run(0, "review")).proposed.id;
  await assert.rejects(run(180, "review", [id]), /INVALID_APPROVAL/);
  assert.equal((await run(181)).queue[0].status, "expired");
  assert.equal(client.calls.length, 0);
});
test("one durable reservation across simultaneous workers and restarts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "growth-agent-"));
  const file = join(dir, "test.sqlite");
  const a = store(file),
    b = store(file);
  t.after(() => {
    a.close();
    b.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const client = mockClients(feed);
  await cycle(req(), client, a);
  const results = await Promise.all(
    [a, b].map((db) => cycle(req(15), client, db)),
  );
  assert.equal(results.filter((x) => x.action === "published").length, 1);
  const c = store(file);
  try {
    assert.equal((await cycle(req(16), client, c)).action, "limited");
  } finally {
    c.close();
  }
  assert.equal(client.calls.length, 1);
});
test("timeouts and mismatched receipts lock dispatch even after cooldown", async (t) => {
  for (const publish of [
    async () => {
      throw Error("timeout");
    },
    async () => ({ idempotencyKey: "f".repeat(64), postId: "unknown" }),
  ]) {
    const { run, client } = setup(t);
    let sends = 0;
    client.publish = () => {
      sends++;
      return publish();
    };
    await run();
    assert.equal((await run(15)).action, "uncertain");
    assert.equal((await run(1500)).action, "uncertain");
    assert.equal(sends, 1);
  }
});
test("metrics are cumulative, never double-counted or reduced by stale reads", async (t) => {
  const { run, client } = setup(t);
  await run();
  await run(15);
  client.measure = async () => ({
    impressions: 100,
    clicks: 20,
    joins: 12,
    matches: 10,
  });
  const measured = await run(16);
  assert.deepEqual((await run(17)).performance, measured.performance);
  client.measure = async () => ({
    impressions: 100,
    clicks: 20,
    joins: 12,
    matches: 4,
  });
  assert.deepEqual((await run(18)).warnings, ["metrics_regression"]);
  client.measure = async () => {
    throw Error("offline");
  };
  const r = await run(19);
  assert.deepEqual(r.warnings, ["metrics_unavailable"]);
  assert.equal(r.queue[0].metrics.matches, 10);
});
test("rolling daily cap blocks third post with fresh signals", async (t) => {
  const { run, client } = setup(t);
  for (const min of [0, 380, 760]) {
    client.search = async () =>
      feed.signals.map((s) => ({
        ...s,
        id: s.id + "_" + min,
        createdAt: req(min).now,
      }));
    const r = await run(min);
    if (min === 760) assert.equal(r.action, "limited");
    else assert.equal((await run(min + 15)).action, "published");
  }
  assert.equal(client.calls.length, 2);
});
test("feedback can reverse close rankings without overriding relevance gates", () => {
  const data = feed.signals.slice(1, 3);
  const before = rank(data, req().now, performance([]));
  const after = rank(
    data,
    req().now,
    performance([
      { draft: { topic: "strangers" }, metrics: { clicks: 100, matches: 75 } },
    ]),
  );
  assert.equal(before[0].topic, "builders");
  assert.equal(after[0].topic, "strangers");
});
test("a replacement client gets strict outbound arguments with a campaign and no audience IDs", async (t) => {
  const { db } = setup(t);
  const adapter = {
    kind: "mock",
    async search(q) {
      assert.equal(q.limit, 500);
      return feed.signals;
    },
    async publish(p) {
      assert.deepEqual(Object.keys(p).sort(), ["idempotencyKey", "text"]);
      return { postId: "p1", idempotencyKey: p.idempotencyKey };
    },
    async measure(m) {
      assert.equal(m.postId, "p1");
      assert.match(m.campaign, /^[a-f0-9]{16}$/);
      return null;
    },
  };
  for (const m of [0, 15, 20]) {
    const x = await cycle(req(m), adapter, db);
    assert.deepEqual(x.warnings, []);
  }
});
test("tampered queue content cannot be sent", async (t) => {
  const { db, client, run } = setup(t);
  await run();
  db.transaction((s) => {
    s.rows[0].draft.text = "changed";
  });
  await assert.rejects(run(15), /STATE_FAILURE/);
  assert.equal(client.calls.length, 0);
});
test("review takes over a scheduled auto draft before dispatch", async (t) => {
  const { client, run } = setup(t);
  const r = await run();
  assert.equal((await run(15, "review")).queue[0].status, "pending");
  assert.equal(client.calls.length, 0);
  assert.equal((await run(16, "review", [r.proposed.id])).action, "published");
});

test("preview simulates expiry without writes and pause skips clients", async (t) => {
  const { db, client, run } = setup(t);
  await run();
  const saved = db.snapshot();
  db.transaction = () =>
    assert.fail("read-only mode opened a write transaction");
  assert.equal((await run(181, "preview")).queue[0].status, "expired");
  client.search = async () => assert.fail("paused search");
  assert.equal((await run(181, "paused")).queue[0].status, "scheduled");
  assert.deepEqual(db.snapshot(), saved);
  assert.equal(client.calls.length, 0);
});

test("invalid persisted timestamps fail closed before discovery", async (t) => {
  const { db, client, run } = setup(t);
  db.transaction((state) => {
    state.now = "yesterday";
  });
  client.search = async () => assert.fail("invalid state must stop discovery");
  await assert.rejects(run(), /STATE_FAILURE/);
});
