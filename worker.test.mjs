import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { store } from "./store.mjs";
import { liveTransport } from "./worker/adapter.mjs";
import { runner } from "./worker/runner.mjs";
import { simulator } from "./worker/simulation.mjs";

function setup(t, mode = "simulation", budget = 50) {
  const db = store();
  t.after(() => db.close());
  let time = Date.parse("2026-12-01T10:00:00Z");
  const clock = () => time;
  const env = {
    AGENT_MODE: mode,
    X_BEARER_TOKEN: randomUUID(),
    X_USER_TOKEN: randomUUID(),
    X_BUDGET_CENTS: String(budget),
    X_ACCOUNT_ID: "90001",
    ALLOW_ONE_POST: "90001",
    ATTRIBUTION_KEY: randomUUID(),
    CAMPAIGN_ORIGIN: "https://campaign.invalid/",
  };
  const fake = simulator(db, clock);
  const requests = [];
  const state = {};
  // Intercept the entire network boundary even for tests of the production adapter.
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    requests.push([options.method ?? "GET", url.pathname]);
    if (url.hostname === "campaign.invalid") {
      assert.equal(
        options.headers.Authorization,
        "Bearer " + env.ATTRIBUTION_KEY,
      );
      return Response.json(
        await fake.attribution(url.pathname.split("/").at(-1), options.method),
      );
    }
    assert.equal(url.origin, "https://api.x.com");
    assert.equal(
      options.headers.Authorization,
      "Bearer " + (mode === "shadow" ? env.X_BEARER_TOKEN : env.X_USER_TOKEN),
    );
    if (url.pathname === "/2/users/me" && state.mismatch)
      return Response.json({ data: { id: "5" } });
    if (url.searchParams.get("tweet.fields") === "author_id,entities")
      return Response.json({
        data: { author_id: fake.account, ...db.get("simulatedPosts")[0] },
      });
    const answer = await fake.request(
      url.pathname.slice(3) + url.search,
      options.body && JSON.parse(options.body),
    );
    if (options.method === "POST" && state.timeout) throw Error("lost receipt");
    return Response.json(answer);
  });
  const worker = runner(env, db, clock);
  const send = (action, extra = {}) => worker.execute({ action, ...extra });
  return {
    worker,
    send,
    db,
    env,
    clock,
    requests,
    state,
    advance: () => (time += 900000),
  };
}

test("simulation runs offline and only the approved draft reaches the mock", async (t) => {
  const { send, requests, db, clock } = setup(t);
  const first = await send("start");
  assert.equal(first.last.top, 92);
  assert.equal(first.last.scanned, 4);
  const { id, text } = first.queue[0].draft;
  assert.equal((await send("approve", { id })).queue[0].status, "approved");
  assert.equal((await send("advance")).last.action, "published");
  const measured = await send("tick");
  assert.equal(measured.last.action, "limited");
  assert.equal(measured.queue[0].metrics.matches, 42);
  assert.deepEqual(db.get("simulatedPosts"), [{ id: "100000", text }]);
  await send("pause");
  assert.equal(
    runner({ AGENT_MODE: "simulation" }, db, clock).status().running,
    false,
  );
  await assert.rejects(send("tick"));
  assert.equal((await send("reset")).queue.length, 0);
  assert.deepEqual(requests, []);
});

test("reject, forged approvals and command fields cannot dispatch", async (t) => {
  const { send, db } = setup(t);
  const first = await send("start");
  await assert.rejects(
    send("approve", { id: first.queue[0].draft.id, text: "replace" }),
  );
  await send("reject", { id: first.queue[0].draft.id });
  await assert.rejects(send("approve", { id: first.queue[0].draft.id }));
  assert.equal(db.get("simulatedPosts"), undefined);
});

test("shadow previews cannot write, accelerate or exceed their budget", async (t) => {
  const { send, requests, worker } = setup(t, "shadow", 5);
  const first = await send("start");
  assert.equal(first.queue.length, 0);
  assert.ok(first.last.preview);
  await assert.rejects(send("tick"));
  assert.equal(worker.status().running, false);
  await assert.rejects(send("advance"));
  assert.deepEqual(requests, [["GET", "/2/tweets/search/recent"]]);
});

test("live adapter with stubbed HTTP verifies identity, registers campaign, sends once and persists metrics", async (t) => {
  const { send, advance, requests, db } = setup(t, "x");
  const first = await send("start");
  const draft = first.queue[0].draft;
  assert.match(draft.text, /https:\/\/campaign.invalid\//);
  await send("approve", { id: draft.id });
  advance();
  assert.equal((await send("tick")).last.action, "published");
  const result = await send("tick");
  assert.equal(result.queue[0].metrics.matches, 42);
  assert.equal(result.spentCents, 27);
  assert.deepEqual(
    requests.map(([method]) => method),
    ["GET", "GET", "PUT", "POST", "GET", "GET"],
  );
  assert.equal(db.get("simulatedPosts").length, 1);
  await assert.rejects(send("advance"));
  await assert.rejects(send("reset"));
});

test("wrong account and insufficient budget stop before a public attempt", async (t) => {
  for (const budget of [25, 50]) {
    await t.test(String(budget), async (t) => {
      const { send, advance, state, worker, requests } = setup(t, "x", budget);
      const first = await send("start");
      state.mismatch = true;
      await send("approve", { id: first.queue[0].draft.id });
      advance();
      await assert.rejects(send("tick"), budget === 25 ? /budget/ : /account/);
      assert.equal(worker.status().running, false);
      assert.equal(worker.status().queue[0].status, "approved");
      assert.ok(requests.every(([method]) => method === "GET"));
    });
  }
});

test("lost receipt pauses, blocks retries and can be verified by post ID", async (t) => {
  const { send, advance, state, requests } = setup(t, "x");
  const first = await send("start");
  const { id } = first.queue[0].draft;
  await send("approve", { id });
  state.timeout = true;
  advance();
  const result = await send("tick");
  assert.equal(result.last.action, "uncertain");
  assert.equal(result.running, false);
  await assert.rejects(send("start"));
  await assert.rejects(send("reconcile", { id, postId: "99" }));
  const verified = await send("reconcile", { id, postId: "100000" });
  assert.equal(verified.queue[0].status, "published");
  assert.equal(requests.filter(([method]) => method === "POST").length, 1);
});

test("app-only shadow blocks all requests at zero spend and cannot use user credentials", async (t) => {
  const { env, db, requests } = setup(t, "shadow", 0);
  delete env.X_ACCOUNT_ID;
  delete env.X_USER_TOKEN;
  const trial = store();
  t.after(() => trial.close());
  const worker = runner(env, trial);
  await assert.rejects(worker.execute({ action: "start" }), /CLIENT_FAILURE/);
  assert.equal(worker.status().running, false);
  assert.equal(worker.status().spentCents, 0);
  const request = liveTransport({ ...env, X_BUDGET_CENTS: "100" }, db);
  db.set("running", true);
  await assert.rejects(request("tweets", { text: "forbidden" }), /read-only/);
  await assert.rejects(request("users/me"), /read-only/);
  assert.throws(() =>
    liveTransport(
      { ...env, X_BEARER_TOKEN: undefined, X_USER_TOKEN: randomUUID() },
      db,
    ),
  );
  assert.deepEqual(requests, []);
});
