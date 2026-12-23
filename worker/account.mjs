import { client as transport } from "./clients.mjs";
import { enabled, reserve, log } from "./operations.mjs";
import { relationship } from "./intelligence.mjs";
import { actions, stage } from "./experiments.mjs";
import { campaign, variant } from "./campaign.mjs";
import { outcome, ideasFor, defaults } from "./editorial.mjs";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { z } from "zod";

const scopes = "tweet.read users.read tweet.write offline.access";
const random = () => randomBytes(32).toString("base64url");
const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const id = z.string().regex(/^[1-9][0-9]{0,19}$/);
const credentials = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.int().positive(),
  scope: z.string().optional(),
});
const identity = z.object({ id, username: z.string().min(1) });
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const commands = z.union([
  z.strictObject({ action: z.literal("webReview"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("relationship"), entry: z.unknown() }),
  z.strictObject({
    action: z.literal("schedule"),
    id: token,
    at: z.iso.datetime(),
  }),
  z.strictObject({
    action: z.literal("generate"),
    audience: variant,
    series: variant.optional(),
  }),
  z.strictObject({ action: z.literal("insights") }),
  z.strictObject({ action: z.enum(["feature", "unfeature"]), postId: id }),
  z.strictObject({
    action: z.literal("draft"),
    audience: variant.optional(),
    series: variant.optional(),
    format: z.enum(["question", "observation", "series"]),
    text: z.string().trim().min(1).max(280),
  }),
  z.strictObject({
    action: z.enum(["publish", "discard", "archive"]),
    id: token,
  }),
  z.strictObject({ action: z.literal("verify"), id: token, postId: id }),
  z.strictObject({ action: z.literal("measure"), postId: id }),
  z.strictObject({ action: z.literal("disconnect") }),
]);
const hour = 3600000;
function fingerprint({
  account,
  text,
  format,
  expires,
  nonce,
  campaign,
  tracking,
  body,
  audience,
  series,
  standalone,
  scheduledAt,
}) {
  const fields = [account, text, format, expires, nonce];
  if (campaign) fields.push(campaign, tracking, body, audience);
  if (series || standalone) fields.push(series, !!standalone);
  if (scheduledAt !== undefined) fields.push(scheduledAt);
  return digest(JSON.stringify(fields));
}

async function json(env, url, options) {
  const response = await transport(env, "x")(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("X request failed");
  return response.json();
}

// Tokens on the volume are useless without the separate service secret.
function vault(key, handle) {
  const secret = Buffer.from(key, "base64");
  if (secret.length !== 32) throw Error("Invalid vault key");
  const context = Buffer.from(handle);
  return {
    lock(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secret, iv);
      cipher.setAAD(context);
      const encrypted = Buffer.concat([
        cipher.update(JSON.stringify(value)),
        cipher.final(),
      ]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString(
        "base64",
      );
    },
    unlock(value) {
      const bytes = Buffer.from(value, "base64");
      const cipher = createDecipheriv(
        "aes-256-gcm",
        secret,
        bytes.subarray(0, 12),
      );
      cipher.setAAD(context);
      cipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(
        Buffer.concat([
          cipher.update(bytes.subarray(28)),
          cipher.final(),
        ]).toString(),
      );
    },
  };
}

export function accountManager(env, db, now = Date.now) {
  const handle = z
    .string()
    .regex(/^[a-zA-Z0-9_]{1,15}$/)
    .parse(env.X_TARGET_HANDLE)
    .toLowerCase();
  const domain = z
    .string()
    .regex(/^[a-zA-Z0-9.-]+$/)
    .parse(env.RAILWAY_PUBLIC_DOMAIN);
  const callback = "https://" + domain + "/oauth/callback";
  const budget = z.coerce
    .number()
    .int()
    .min(0)
    .max(5000)
    .parse(env.X_BUDGET_CENTS);
  const ready = Boolean(
    env.X_CLIENT_ID?.trim() && env.X_CLIENT_SECRET?.trim() && env.X_VAULT_KEY,
  );
  const box = ready ? vault(env.X_VAULT_KEY, handle) : null;
  const active = campaign(env, db, now);
  let generated = null;
  const history = () => db.get("posts") ?? [];
  const pin = () => db.get("owner");
  if (pin() && pin().username !== handle) throw Error("Unexpected account");
  let busy = false;
  let pending;
  const connected = () => Boolean(ready && db.get("grant") && pin());
  function status() {
    return {
      handle,
      callback,
      ready,
      connected: connected(),
      busy,
      campaign: active?.status() ?? null,
      generated,
      ideas: active
        ? active.ideas()
        : (db.get("topics") ?? defaults)
            .flatMap(ideasFor)
            .filter(
              (i) =>
                i.format !== "series" &&
                !history().some((p) => p.text === i.text),
            ),
      draft: db.get("review") ?? null,
      posts: history()
        .filter((p) => (p.campaign ?? null) === (active?.key ?? null))
        .map((p) => ({ ...p, lifecycle: stage(p, now()) }))
        .slice(-32)
        .reverse(),
    };
  }
  function begin() {
    if (!ready || busy) throw Error("OAuth unavailable");
    const state = random(),
      verifier = random(),
      cookie = random();
    pending = { state, verifier, cookie, expires: now() + 600000 };
    const params = new URLSearchParams({
      response_type: "code",
      client_id: env.X_CLIENT_ID.trim(),
      redirect_uri: callback,
      scope: scopes,
      state,
      code_challenge: digest(verifier),
      code_challenge_method: "S256",
    });
    return { cookie, url: "https://x.com/i/oauth2/authorize?" + params };
  }
  async function exchange(fields) {
    const basic = Buffer.from(
      env.X_CLIENT_ID.trim() + ":" + env.X_CLIENT_SECRET.trim(),
    ).toString("base64");
    const result = credentials.parse(
      await json(env, "https://api.x.com/2/oauth2/token", {
        method: "POST",
        headers: {
          Authorization: "Basic " + basic,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(fields),
      }),
    );
    if (
      result.scope &&
      !scopes
        .split(" ")
        .every((scope) => result.scope.split(" ").includes(scope))
    )
      throw Error("Missing scope");
    return {
      access: result.access_token,
      refresh: result.refresh_token,
      expires: now() + result.expires_in * 1000,
    };
  }
  async function access() {
    if (!connected()) throw Error("Connect first");
    let grant = box.unlock(db.get("grant"));
    if (now() + 60000 >= grant.expires) {
      grant = await exchange({
        grant_type: "refresh_token",
        refresh_token: grant.refresh,
      });
      db.set("grant", box.lock(grant));
    }
    return grant.access;
  }
  function debit(cents, kind = "publish") {
    reserve(db, budget, kind, cents, now());
  }
  async function lookup(path, bearer) {
    db.transaction(() =>
      debit(1, path.startsWith("users/") ? "owner" : "metrics"),
    );
    const result = await json(env, "https://api.x.com/2/" + path, {
      headers: { Authorization: "Bearer " + bearer },
    });
    return result.data;
  }
  async function owner(bearer) {
    const user = identity.parse(await lookup("users/me", bearer));
    if (
      user.username.toLowerCase() !== handle ||
      (pin() && pin().id !== user.id)
    )
      throw Error("Wrong account");
    return { id: user.id, username: handle };
  }
  async function finish(params, cookie) {
    if (
      busy ||
      !pending ||
      pending.expires <= now() ||
      pending.cookie !== cookie ||
      pending.state !== params.get("state")
    )
      throw Error("Invalid OAuth session");
    const { verifier } = pending;
    pending = null;
    busy = true;
    try {
      const code = z.string().min(1).max(2048).parse(params.get("code"));
      const grant = await exchange({
        grant_type: "authorization_code",
        code,
        redirect_uri: callback,
        code_verifier: verifier,
      });
      const user = await owner(grant.access);
      db.transaction(() => {
        db.set("owner", user);
        db.set("grant", box.lock(grant));
      });
    } finally {
      busy = false;
    }
  }
  function review(cmd) {
    const row = db.get("review");
    if (
      !row ||
      row.id !== cmd.id ||
      row.id !== fingerprint(row) ||
      row.account !== pin()?.id
    )
      throw Error("Stale approval");
    return row;
  }
  function record(cmd, postId) {
    db.transaction(() => {
      const row = review(cmd);
      if (!row.attempted || history().some((post) => post.postId === postId))
        throw Error("Invalid receipt");
      db.set("posts", [...history(), { ...row, postId }]);
      db.set("review", null);
    });
  }
  function eligible(row, at = now()) {
    if (row.scheduledAt && at < row.scheduledAt) throw Error("Too early");
    if (row.attempted || row.expires <= at)
      throw Error("Expired or already sent");
    const recent = history().filter((post) => at - post.attempted < 24 * hour);
    if (
      recent.length >= 2 ||
      recent.some((post) => at - post.attempted < 6 * hour)
    )
      throw Error("Cooldown");
    if (history().some((post) => post.text === row.text))
      throw Error("Duplicate post");
  }
  function schedule(cmd) {
    const row = review(cmd);
    const at = Date.parse(cmd.at),
      start = Date.parse(env.SPRINT_START_UTC);
    if (
      !row.standalone ||
      row.campaign !== active?.key ||
      row.scheduledAt ||
      row.expires <= now() ||
      !(
        now() >= start &&
        at > now() &&
        at <= now() + 7 * 24 * hour &&
        at + 300000 < start + 14 * 24 * hour
      )
    )
      throw Error("Invalid schedule");
    const scheduled = { ...row, scheduledAt: at, expires: at + 300000 };
    eligible(scheduled, at);
    db.set("review", { ...scheduled, id: fingerprint(scheduled) });
  }
  async function dispatch(live) {
    const row = db.get("review");
    if (
      busy ||
      db.get("halted") ||
      !row?.scheduledAt ||
      row.attempted ||
      row.dispatchStarted ||
      now() < row.scheduledAt ||
      now() >= row.expires ||
      !live() ||
      !connected()
    )
      return;
    busy = true;
    try {
      review(row);
      db.set("review", { ...row, dispatchStarted: now() });
      await send(row, live);
    } finally {
      busy = false;
    }
  }
  async function send(cmd, live) {
    if (env.AGENT_MODE === "review") throw Error("Review only");
    const row = review(cmd);
    if (row.scheduledAt && !live?.()) throw Error("Scheduled only");
    eligible(row);
    if ((db.get("spent") ?? 0) + 21 > budget) throw Error("Budget reached");
    if ((row.campaign ?? null) !== (active?.key ?? null))
      throw Error("Campaign changed");
    if (active) await active.totals(row, "PUT");
    const bearer = await access();
    await owner(bearer);
    // A lost response must never make the same approval usable again.
    db.transaction(() => {
      const current = review(cmd);
      if (current.scheduledAt && !live?.()) throw Error("Paused");
      eligible(current);
      debit(20);
      db.set("review", { ...current, attempted: now() });
    });
    const result = await json(env, "https://api.x.com/2/tweets", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + bearer,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: row.text }),
    });
    record(cmd, id.parse(result.data.id));
  }
  async function measure(postId) {
    const post = history().find((p) => p.postId === postId);
    if (!post) throw Error("Unknown post");
    if ((post.campaign ?? null) !== (active?.key ?? null))
      throw Error("Campaign changed");
    const funnel = active ? await active.totals(post) : null;
    const data = await lookup(
      "tweets/" + postId + "?tweet.fields=author_id,public_metrics",
      await access(),
    );
    if (data.id !== postId || data.author_id !== pin().id)
      throw Error("Wrong post");
    const count = z.int().nonnegative();
    const metrics = z
      .object({
        impression_count: count,
        retweet_count: count,
        like_count: count,
        reply_count: count,
      })
      .parse(data.public_metrics);
    if (
      post.metrics &&
      metrics.impression_count < post.metrics.impression_count
    )
      throw Error("Impressions regressed");
    db.transaction(() => {
      db.set(
        "posts",
        history().map((p) =>
          p.postId === postId
            ? {
                ...p,
                metrics,
                samples: [
                  ...(p.samples ?? []),
                  {
                    at: now(),
                    impressions: metrics.impression_count,
                    actions: actions(metrics),
                  },
                ].slice(-32),
                funnel,
                reads: (p.reads ?? 0) + 1,
                measured: now(),
              }
            : p,
        ),
      );
      if (active || !metrics.impression_count) return;
      const rows = db.get("outcomes") ?? [];
      const follows = rows.find((r) => r.postId === postId)?.follows ?? null;
      db.set("outcomes", [
        ...rows.filter((r) => r.postId !== postId),
        outcome.parse({
          postId,
          format: post.format,
          impressions: metrics.impression_count,
          reposts: metrics.retweet_count,
          follows,
        }),
      ]);
    });
  }
  async function insights() {
    if (!active?.status().distribution) throw Error("No distribution profile");
    const user = identity
      .extend({
        public_metrics: z.object({ followers_count: z.int().nonnegative() }),
      })
      .parse(
        await lookup("users/me?user.fields=public_metrics", await access()),
      );
    if (user.id !== pin().id || user.username.toLowerCase() !== handle)
      throw Error("Wrong account");
    const key = "followers:" + active.key;
    db.set(
      key,
      [
        ...(db.get(key) ?? []),
        { at: now(), count: user.public_metrics.followers_count },
      ].slice(-90),
    );
  }
  async function execute(input) {
    const cmd = commands.parse(input);
    if (
      env.AGENT_MODE === "review" &&
      ["schedule", "publish", "feature", "unfeature"].includes(cmd.action)
    )
      throw Error("Review only");
    if (busy) throw Error("Busy");
    busy = true;
    try {
      if (cmd.action === "disconnect") {
        pending = null;
        db.set("grant", null);
        return;
      }
      if (cmd.action === "relationship") {
        if (!active) throw Error("No campaign");
        relationship(db, active.key, cmd.entry, now());
        active.clearResearch();
        log(db, "relationship", 0, now());
        return;
      }
      if (cmd.action !== "discard") enabled(db);
      if (!connected()) throw Error("Not connected");
      if (cmd.action === "webReview") {
        if (!active) throw Error("No campaign");
        db.set("web-review:" + active.key, cmd.enabled);
      } else if (cmd.action === "schedule") schedule(cmd);
      else if (cmd.action === "insights") await insights();
      else if (cmd.action === "feature" || cmd.action === "unfeature") {
        const post = history().find(
          (p) => p.postId === cmd.postId && p.account === pin().id,
        );
        if (!active || !post) throw Error("Unknown post");
        if (cmd.action === "feature") await measure(post.postId);
        await active.feature(post, cmd.action === "feature" ? "PUT" : "DELETE");
      } else if (cmd.action === "generate") {
        if (!active || db.get("review")) throw Error("Unavailable");
        generated = await active.generate(cmd.audience, undefined, cmd.series);
      } else if (cmd.action === "draft") {
        if (!active && (cmd.audience || cmd.series)) throw Error("No campaign");
        if (db.get("review") || cmd.text.includes("[Add one surprising"))
          throw Error("Finish the draft");
        const draft = {
          account: pin().id,
          ...(active ? active.prepare(cmd) : { text: cmd.text }),
          format: cmd.format,
          nonce: random(),
          expires: now() + 3 * hour,
        };
        generated = null;
        db.set("review", { ...draft, id: fingerprint(draft) });
      } else if (cmd.action === "archive") {
        db.transaction(() => {
          const row = review(cmd);
          if (!row.attempted) throw Error("Nothing to archive");
          db.set("posts", [...history(), { ...row, postId: null }]);
          db.set("review", null);
        });
      } else if (cmd.action === "discard") {
        if (review(cmd).attempted) throw Error("Check receipt");
        db.set("review", null);
      } else if (cmd.action === "publish") await send(cmd);
      else if (cmd.action === "measure") await measure(cmd.postId);
      else if (cmd.action === "verify") {
        const row = review(cmd);
        if (!row.attempted) throw Error("No attempt");
        const data = await lookup(
          "tweets/" +
            cmd.postId +
            "?tweet.fields=author_id,entities,created_at",
          await access(),
        );
        let text = data.text;
        for (const link of data.entities?.urls ?? [])
          text = text.replace(link.url, link.expanded_url);
        if (
          data.id !== cmd.postId ||
          data.author_id !== pin().id ||
          text !== row.text ||
          !(Math.abs(Date.parse(data.created_at) - row.attempted) < 300000)
        )
          throw Error("Wrong receipt");
        record(cmd, cmd.postId);
      }
    } finally {
      busy = false;
    }
  }
  async function create(audience, round, series) {
    if (busy || !active || !connected()) throw Error("Unavailable");
    busy = true;
    try {
      return await active.generate(audience, round, series);
    } finally {
      busy = false;
    }
  }
  return { connected, status, begin, finish, execute, create, dispatch };
}
