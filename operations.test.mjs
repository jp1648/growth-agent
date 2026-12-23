import { test } from "node:test";
import assert from "node:assert/strict";
import { store } from "./store.mjs";
import { runner } from "./worker/runner.mjs";
import { replay, client, offline } from "./worker/clients.mjs";
import { stop, reserve, usage, operations } from "./worker/operations.mjs";
import { experiments, stage } from "./worker/experiments.mjs";
import { randomUUID } from "node:crypto";
const now = Date.parse("2026-06-01T12:00:00Z");
const config = {
  AGENT_MODE: "shadow",
  CAMPAIGN_PROFILE: "garden",
  CAMPAIGN_ORIGIN: "https://garden.test/",
  X_BEARER_TOKEN: randomUUID(),
  X_BUDGET_CENTS: "29",
};
test("emergency stop, daily totals and model usage keep separate durable counts", (t) => {
  const db = store();
  t.after(() => db.close());
  const charge = () =>
    db.transaction(() => reserve(db, 29, "profiles", 15, now));
  stop(db, true, now);
  assert.throws(charge, /stop/);
  stop(db, false, now);
  charge();
  assert.throws(charge, /budget/i);
  assert.equal(operations(db, config, now).todayCents, 15);
  assert.equal(operations(db, config, now + 86400000).todayCents, 0);
  assert.equal(operations(db, config, now).modelTokens, null);
  db.set("modelCalls", 1);
  usage(db, { prompt_tokens: 10, completion_tokens: 5 });
  const ops = operations(
    db,
    {
      ...config,
      COPY_INPUT_USD_PER_MILLION: "1",
      COPY_OUTPUT_USD_PER_MILLION: "2",
    },
    now,
  );
  assert.equal(ops.modelTokens, 15);
  assert.equal(ops.modelCostUsd, 0.00002);
  assert.equal(ops.spentCents, 15);
});
test("strict offline transports stop on missing, reordered or extra events", async () => {
  assert.throws(() => offline(config, { x: () => {} }));
  const run = replay(config, [
    {
      service: "model",
      method: "POST",
      path: "/copy",
      data: { hello: true },
      status: 200,
    },
    {
      service: "analytics",
      method: "GET",
      path: "/progress",
      status: 204,
      data: null,
    },
  ]);
  await assert.rejects(client(run.env, "x")("https://api.test/copy"));
  const r = await client(run.env, "model")("https://api.test/copy", {
    method: "POST",
  });
  assert.deepEqual(await r.json(), { hello: true });
  assert.equal(
    (await client(run.env, "analytics")("https://api.test/progress")).status,
    204,
  );
  assert.equal(run.remaining(), 0);
  await assert.rejects(client(run.env, "model")("https://api.test/copy"));
  await assert.rejects(
    client({ AGENT_MODE: "simulation" }, "x")("https://api.test/"),
  );
});
test("enriched searches prepay, cache identical requests, never reuse payment or fetch after halt", async (t) => {
  const db = store();
  t.after(() => db.close());
  let time = now,
    calls = 0;
  const fail = () => assert.fail("unexpected transport");
  const env = offline(config, {
    analytics: fail,
    model: fail,
    x: async (url, opts) => {
      calls++;
      assert.equal(db.get("spent"), 15);
      assert.equal(opts.method, "GET");
      assert.equal(new URL(url).searchParams.get("expansions"), "author_id");
      return Response.json({ meta: { result_count: 0 } });
    },
  });
  const agent = runner(env, db, () => time);
  const scan = () =>
    agent.execute({ action: "scan", audience: "Herb growers" });
  await scan();
  await scan();
  assert.equal(calls, 1);
  stop(db, true, time);
  await assert.rejects(scan);
  stop(db, false, time);
  time += 61000;
  await assert.rejects(scan);
  assert.equal(calls, 1);
  assert.equal(db.get("spent"), 15);
});
test("experiments exclude future measurements, count only linked visits, distinguish missing data and require samples", () => {
  const fixture = (name, n, actions) => ({
    format: "question",
    audience: "growers",
    series: name,
    text: "A question?",
    attempted: now - 7200000,
    measured: now,
    postId: "1",
    metrics: {
      reply_count: actions,
      retweet_count: 0,
      impression_count: n,
      like_count: 0,
    },
  });
  const a = fixture("first", 200, 22),
    b = fixture("second", 100, 0);
  const later = { ...a, measured: now + 1 };
  assert.equal(stage(a, now), "EVALUATING");
  assert.equal(stage(a, now + 8 * 86400000), "LEARNED");
  assert.equal(experiments([], now).summary.medianImpressions, null);
  const early = experiments([a, b, later], now);
  assert.equal(early.summary.medianImpressions, 150);
  assert.equal(early.summary.visitRate, null);
  assert.match(early.recommendation, /Explore/);
  const rows = [
    a,
    b,
    a,
    b,
    a,
    { ...b, funnel: { clicks: 1, joins: 0, matches: 0 } },
  ];
  const report = experiments(rows, now);
  assert.match(report.recommendation, /Retest first/);
  assert.equal(report.summary.visitRate, 10);
  assert.equal(report.summary.conversionRate, 0);
  assert.ok(report.rows.every((g) => g.lower <= g.rate && g.rate <= g.upper));
});
