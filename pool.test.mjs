import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { savedPool } from "./worker/pool.mjs";
import { store } from "./store.mjs";
import { liveTransport } from "./worker/adapter.mjs";

const snow = (ms) => String(BigInt(ms - 1288834974657) << 22n);
const now = Date.now(),
  postId = snow(now - 3600000),
  creatorId = "100",
  campaign = "club@https://site.test";
const rows = Array.from({ length: 500 }, (_, i) => ({
  creatorId: String(i + 100),
  postId: snow(now - 3600000 - i),
  score: 80,
  reply: false,
  engaged: true,
  topic: "Club",
}));
const draft = "I am testing pinhole photography. What camera are you using?";
const load = {
  action: "import",
  campaign,
  rows,
  rules: [{ cue: "your projects", draft }],
};
const review = {
  action: "review",
  creatorId,
  postId,
  source: "Show us your projects for this weekend!",
  checked: true,
};
function seed(db) {
  db.set("owner", { username: "test_club", id: "5" });
  db.set("grant", "offline");
  db.set("web-review:" + campaign, true);
}
test("pool rejects wrong campaign, unsafe or stale sources and duplicates", (t) => {
  const db = store();
  t.after(() => db.close());
  seed(db);
  let time = now;
  const p = savedPool(db, campaign, () => time);
  for (const invalid of [
    { campaign: "other" },
    { rows: [rows[0], rows[0]] },
    { rows: rows.concat(rows[0]) },
  ])
    assert.throws(() => p.execute({ ...load, ...invalid }, true));
  p.execute(load, true);
  assert.throws(() => p.execute(load, true));
  for (const bad of [
    { checked: false },
    { source: "Do not reply to this thread about your projects" },
    { draft: "Click here https://example.org now" },
    { postId: snow(now - 49 * 3600000) },
    { postId: rows[1].postId },
    { action: "publish" },
  ])
    assert.throws(() => p.execute({ ...review, ...bad }, true));
  assert.throws(() => p.execute(review, false));
  p.execute(review, true);
  assert.equal(p.status(false).drafts.length, 0);
  assert.equal(p.status(true).drafts[0].draft, draft);
  assert.equal(p.status(true).contacts, 0);
  assert.equal(savedPool(db, "different").status(true).total, 0);
  time += 13 * 3600000;
  assert.equal(p.status(true).drafts.length, 0);
  p.execute({ action: "block", creatorId }, true);
  assert.throws(() => p.execute(review, true));
  db.set("halted", true);
  assert.throws(() => p.execute({ action: "skip", creatorId: "101" }, true));
});
test("network guard refuses discovery before budget reservation", async (t) => {
  const db = store();
  t.after(() => db.close());
  const call = liveTransport(
    {
      X_BEARER_TOKEN: randomUUID(),
      AGENT_MODE: "shadow",
      X_BUDGET_CENTS: "500",
      PAID_DISCOVERY: "off",
    },
    db,
  );
  await assert.rejects(
    call("tweets/search/recent?query=test", undefined, true),
    /discovery disabled/,
  );
  assert.equal(db.get("spent"), undefined);
});
test(
  "managed HTTP flow from private import through manual receipt and response",
  { timeout: 10000 },
  async (t) => {
    const dir = mkdtempSync(join(process.cwd(), ".test-pool-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const db = store(join(dir, "shadow.sqlite"));
    seed(db);
    db.close();
    const key = randomUUID();
    const child = spawn(process.execPath, ["worker/server.mjs"], {
      env: {
        STATE_DIR: dir,
        PORT: "0",
        ADMIN_KEY: key,
        AGENT_MODE: "managed",
        CAMPAIGN_ORIGIN: "https://site.test",
        CAMPAIGN_PROFILE: "club",
        X_BEARER_TOKEN: randomUUID(),
        X_TARGET_HANDLE: "test_club",
        RAILWAY_PUBLIC_DOMAIN: "app.example",
        X_CLIENT_ID: randomUUID(),
        X_CLIENT_SECRET: randomUUID(),
        X_VAULT_KEY: randomBytes(32).toString("base64"),
        X_BUDGET_CENTS: "500",
        ATTRIBUTION_KEY: randomUUID(),
        SPRINT_START_UTC: new Date(now - 20000).toISOString(),
        PAID_DISCOVERY: "off",
      },
    });
    try {
      const [line] = await Promise.race([
        once(child.stdout, "data"),
        once(child, "exit").then(() => {
          throw Error("startup failed");
        }),
      ]);
      const origin =
        "http://127.0.0.1:" + String(line).trim().split(" ").at(-1);
      const send = async (data, code = 200, path = "/pool", auth = key) => {
        const res = await fetch(origin + path, {
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + auth,
          },
          method: data ? "POST" : "GET",
          body: data && JSON.stringify(data),
        });
        assert.equal(res.status, code);
        return res.json();
      };
      await send(load, 401, "/pool", "invalid");
      for (const action of ["scan", "mentions"])
        await send({ action }, 409, "/command");
      const loaded = await send(load);
      assert.equal(loaded.paidDiscovery, false);
      assert.equal(loaded.pool.total, 500);
      assert.equal(loaded.pool.picks.length, 8);
      assert.equal(
        (await send(review)).pool.drafts[0].authorization,
        "MANUAL_ONLY",
      );
      const contact = {
        action: "contact",
        postId,
        creatorId,
        receipt: snow(now - 1000),
      };
      assert.equal((await send(contact)).pool.contacts, 1);
      await send(contact, 409);
      const result = await send({
        action: "response",
        creatorId,
        receipt: snow(now - 500),
      });
      assert.equal(result.pool.responses, 1);
      assert.equal(result.spentCents, 0);
      assert.equal(result.management.posts.length, 0);
    } finally {
      if (child.exitCode === null) {
        child.kill();
        await once(child, "exit");
      }
    }
  },
);
