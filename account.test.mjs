import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { store } from "./store.mjs";
import { accountManager } from "./worker/account.mjs";

function setup(t) {
  const db = store();
  t.after(() => db.close());
  const env = {
    X_TARGET_HANDLE: "example_bot",
    RAILWAY_PUBLIC_DOMAIN: "app.example",
    X_BUDGET_CENTS: "500",
    X_CLIENT_ID: randomUUID(),
    X_CLIENT_SECRET: randomUUID(),
    X_VAULT_KEY: randomBytes(32).toString("base64"),
  };
  const state = {
    now: Date.now(),
    user: { id: "123", username: env.X_TARGET_HANDLE },
    writes: [],
    exchanges: 0,
  };
  const access = randomUUID();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = new URL(url).pathname;
    assert.equal(options.redirect, "error");
    if (path === "/2/oauth2/token") {
      state.exchanges++;
      assert.ok(options.headers.Authorization.startsWith("Basic "));
      assert.equal(
        options.body.get("grant_type"),
        state.exchanges === 1 ? "authorization_code" : "refresh_token",
      );
      return Response.json({
        access_token: access,
        refresh_token: randomUUID(),
        expires_in: 300,
      });
    }
    assert.equal(options.headers.Authorization, "Bearer " + access);
    if (path === "/2/users/me") return Response.json({ data: state.user });
    if (path === "/2/tweets") {
      assert.equal(options.method, "POST");
      state.writes.push(JSON.parse(options.body));
      if (state.timeout) throw Error("timeout");
      return Response.json({ data: { id: "456" } });
    }
    assert.equal(path, "/2/tweets/456");
    return Response.json({
      data: {
        author_id: state.user.id,
        id: "456",
        text: state.writes[0].text,
        created_at: new Date(state.now).toISOString(),
        public_metrics: {
          impression_count: 200,
          retweet_count: 3,
          like_count: 5,
          reply_count: 2,
        },
      },
    });
  });
  const manager = accountManager(env, db, () => state.now);
  const { cookie, url } = manager.begin();
  const params = new URL(url).searchParams;
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("redirect_uri"), manager.status().callback);
  params.set("code", randomUUID());
  const connect = () => manager.finish(params, cookie);
  const draft = async () => {
    await manager.execute({ action: "draft", ...manager.status().ideas[0] });
    return { action: "publish", id: manager.status().draft.id };
  };
  return { manager, state, db, connect, draft, params, access, env };
}
test("OAuth binds the browser, expires, rejects a different account and prevents replay", async (t) => {
  const { manager, connect, state, params, db } = setup(t);
  await assert.rejects(manager.finish(params, "wrong"));
  state.user.username = "other";
  await assert.rejects(connect(), /Wrong account/);
  await assert.rejects(connect(), /Invalid OAuth/);
  assert.equal(db.get("grant"), undefined);
  const next = manager.begin();
  state.now += 600001;
  await assert.rejects(
    manager.finish(new URL(next.url).searchParams, next.cookie),
    /Invalid OAuth/,
  );
});
test("one exact approval refreshes the grant and publishes once, then measures", async (t) => {
  const { manager, connect, state, db, draft, access } = setup(t);
  await connect();
  assert.ok(!JSON.stringify(manager.status()).includes(access));
  assert.ok(!db.get("grant").includes(access));
  const cmd = await draft();
  const text = manager.status().draft.text;
  assert.equal(state.writes.length, 0);
  await assert.rejects(manager.execute({ ...cmd, text: "changed" }));
  await assert.rejects(manager.execute({ ...cmd, id: "a".repeat(43) }));
  state.now += 300000;
  const pending = manager.execute(cmd);
  await assert.rejects(manager.execute(cmd));
  await pending;
  assert.equal(state.exchanges, 2);
  await assert.rejects(manager.execute(cmd));
  assert.deepEqual(state.writes, [{ text }]);
  assert.equal(db.get("spent"), 22);
  await manager.execute({ action: "measure", postId: "456" });
  assert.equal(db.get("outcomes")[0].reposts, 3);
  assert.equal(manager.status().posts[0].metrics.like_count, 5);
  await assert.rejects(manager.execute(await draft()), /Cooldown/);
  await manager.execute({ action: "disconnect" });
  assert.equal(db.get("grant"), null);
  assert.equal(manager.status().connected, false);
});
test("lost response survives restart and requires a matching receipt", async (t) => {
  const { manager, connect, state, db, draft, env } = setup(t);
  await connect();
  const cmd = await draft();
  state.timeout = true;
  await assert.rejects(manager.execute(cmd), /timeout/);
  const restarted = accountManager(env, db, () => state.now);
  await assert.rejects(restarted.execute(cmd));
  await assert.rejects(restarted.execute({ ...cmd, action: "discard" }));
  const verify = { ...cmd, action: "verify", postId: "456" };
  state.user.id = "789";
  await assert.rejects(restarted.execute(verify));
  state.user.id = "123";
  await restarted.execute(verify);
  assert.equal(state.writes.length, 1);
  assert.equal(restarted.status().draft, null);
});
test("insufficient budget, changed account, modified and expired drafts block sending", async (t) => {
  const { manager, connect, state, db, draft } = setup(t);
  await connect();
  const cmd = await draft();
  db.set("spent", 480);
  await assert.rejects(manager.execute(cmd), /Budget/);
  db.set("spent", 1);
  state.user.id = "789";
  await assert.rejects(manager.execute(cmd), /Wrong account/);
  const saved = db.get("review");
  db.set("review", { ...saved, text: "changed" });
  await assert.rejects(manager.execute(cmd), /Stale/);
  db.set("review", saved);
  state.now += 10800001;
  await assert.rejects(manager.execute(cmd), /Expired/);
  assert.equal(state.writes.length, 0);
});
