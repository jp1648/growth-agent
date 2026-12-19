import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, decide, summary } from "./evaluate.mjs";
import { rank, performance } from "../planner.mjs";
const now = "2024-01-01T05:00:00Z";
const item = (id, h, likes, gain) => ({
  id,
  createdAt: "2024-01-01T0" + h + ":00:00Z",
  observedAt: now,
  counts: { likes, replies: 0, reposts: 0 },
  outcome: {
    at: "2024-01-02T05:00:00Z",
    counts: { likes: likes + gain, replies: 0, reposts: 0 },
  },
});
const data = () => ({
  version: 1,
  kind: "trajectory",
  windows: [{ now, items: [item("a", 1, 8000, 100), item("b", 4, 500, 10)] }],
});
test("scores future increments and exact random expectation, without future inputs", () => {
  const x = data(),
    r = evaluate(x);
  assert.equal(r.methods.original.avgGain, 10);
  assert.equal(r.methods.agent.avgGain, 100);
  assert.equal(r.methods.velocity.avgGain, 100);
  assert.equal(r.methods.uncapped.avgGain, 100);
  assert.equal(r.methods.random.avgGain, 55);
  assert.equal(r.methods.random.winnerPct, 50);
  assert.deepEqual(r.methods.original.paired95PP, [90, 90]);
  assert.deepEqual(r.methods.likes.paired95PP, [0, 0]);
  const rows = x.windows[0].items;
  const first = decide(rows, now, x.kind).picks;
  rows[1].outcome.counts.likes += 1000;
  assert.deepEqual(decide(rows, now, x.kind).picks, first);
  assert.equal(evaluate(x).methods.original.winnerPct, 100);
  assert.equal(evaluate(x).methods.agent.winnerPct, 0);
  assert.throws(() => summary.parse({ ...r, debug: 1 }));
});
test("rejects stale or future inputs, wrong horizons, duplicate posts, schema drift", () => {
  for (const corrupt of [
    (x) => (x.observedAt = x.outcome.at),
    (x) => (x.outcome.at = now),
    (x) => (x.id = "b"),
    (x) => (x.extra = true),
    (x) => (x.counts.likes = "0"),
    (x) => (x.createdAt = "2023-12-31T22:00:00Z"),
  ]) {
    const d = data();
    corrupt(d.windows[0].items[0]);
    assert.throws(() => evaluate(d));
  }
});
test("matches actual planner on full data and rejects leaked counts in cold-start mode", () => {
  const d = data();
  d.kind = "full";
  const rows = d.windows[0].items;
  for (const x of rows)
    x.content = {
      author: x.id,
      text: "my chatgpt knows",
      language: "en",
      sensitive: false,
      kind: "original",
    };
  const expected = rank(
    rows.map((x) => ({
      id: x.id,
      createdAt: x.createdAt,
      ...x.content,
      ...x.counts,
    })),
    now,
    performance([]),
  );
  assert.equal(decide(rows, now, d.kind).picks.agent, expected[0].signalId);
  assert.equal(evaluate(d).methods.agent.avgGain, 100);
  assert.equal(evaluate(d).methods.original.avgGain, 10);
  d.kind = "text";
  for (const x of rows) x.outcome.at = null;
  assert.throws(() => evaluate(d), /leakage/);
  for (const x of rows) x.counts.likes = 0;
  assert.equal(evaluate(d).methods.likes, undefined);
});
test("identical inputs and reordered candidates give the same summary", () => {
  const d = data(),
    r = evaluate(d);
  d.windows[0].items.reverse();
  assert.deepEqual(evaluate(d), r);
});
test("all-zero windows and net declines stay visible", () => {
  const d = data();
  d.windows.push({ now, items: [item("c", 1, 100, -5), item("d", 1, 100, 0)] });
  const r = evaluate(d);
  assert.equal(r.zero, 1);
  assert.equal(r.negative, 1);
  assert.equal(r.methods.original.avgGain, 5);
  assert.equal(r.methods.agent.avgGain, 50);
  assert.equal(r.methods.original.bestSharePct, 10);
  assert.equal(r.methods.agent.bestSharePct, 100);
});
test("recent momentum separates a plateau from a growing post, including the actual planner", () => {
  const d = data();
  const rows = d.windows[0].items;
  const now = d.windows[0].now;
  for (const [i, r] of rows.entries()) {
    r.createdAt = "2024-01-01T03:00:00Z";
    r.counts.likes = i ? 5000 : 8000;
    r.previous = {
      ...r.counts,
      at: "2024-01-01T04:45:00Z",
      likes: i ? 2700 : 7950,
    };
    r.outcome.counts.likes = i ? 20000 : 8100;
  }
  const r = evaluate(d);
  assert.equal(r.methods.agent.winnerPct, 100);
  assert.equal(r.methods.likes.winnerPct, 0);
  assert.equal(r.methods.velocity.winnerPct, 0);
  const sigs = rows.map((x) => ({
    id: x.id,
    author: x.id,
    text: "my chatgpt knows",
    language: "en",
    kind: "original",
    sensitive: false,
    createdAt: x.createdAt,
    ...x.counts,
    previous: x.previous,
  }));
  assert.equal(rank(sigs, now, performance([]))[0].signalId, "b");
  for (const at of ["2024-01-01T02:30:00Z", now, "2024-01-01T05:15:00Z"]) {
    rows[0].previous.at = at;
    assert.throws(() => evaluate(d), /prior snapshot/);
  }
});

import { comparisons, verifyBaseline } from "./benchmarks.mjs";
test("the benchmark gate rejects ties, losses and changes to the baseline", () => {
  const current = evaluate(data());
  assert.equal(
    comparisons(current).every((x) => !x.passed),
    true,
  );
  const historical = structuredClone(current);
  historical.methods.agent = historical.methods.original;
  delete historical.methods.original;
  verifyBaseline(current, historical);
  historical.methods.likes.winnerPct -= 1;
  assert.throws(() => verifyBaseline(current, historical), /benchmark drift/);
});
test("text tie-breaks only affect ranking, preserve the eligibility gate and ignore URL digits", () => {
  const input = [
    "my chatgpt",
    "my chatgpt https://example.org/123",
    "my chatgpt https://example.org/abc",
    "my chatgpt 😀 https://example.org/abc",
  ];
  const scores = input.map(
    (text) =>
      rank(
        [
          {
            text,
            id: "id",
            author: "a",
            likes: 0,
            replies: 0,
            reposts: 0,
            createdAt: "2024-01-01T04:00:00Z",
            language: "en",
            kind: "original",
            sensitive: false,
          },
        ],
        now,
        performance([]),
      )[0],
  );
  assert.equal(new Set(scores.map((s) => s.score)).size, 1);
  assert.ok(scores[0].priority < scores[1].priority);
  assert.equal(scores[1].priority, scores[2].priority);
  assert.ok(scores[3].priority > scores[2].priority);
});
test("short or missing history uses lifetime pace and never leaks into text-only samples", () => {
  const x = data();
  const a = x.windows[0].items[0];
  const before = evaluate(x);
  a.previous = { ...a.counts, at: "2024-01-01T04:59:00Z" };
  assert.deepEqual(evaluate(x), before);
  a.previous.at = "2024-01-01T04:00:00Z";
  assert.deepEqual(evaluate(x), before);
  a.content = {
    author: "a",
    kind: "original",
    text: "my chatgpt",
    language: "en",
    sensitive: false,
  };
  a.counts.likes = 0;
  assert.throws(() => decide([a], now, "text"), /leakage/);
});
