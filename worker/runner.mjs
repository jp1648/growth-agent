import { client as transport } from "./clients.mjs";
import { campaign } from "./campaign.mjs";
import { defaults, topics, outcome, summarize, explore } from "./editorial.mjs";
import { z } from "zod";
import { cycle } from "../engine.mjs";
import { iso } from "../planner.mjs";
import { adapter, liveTransport } from "./adapter.mjs";
import { simulator } from "./simulation.mjs";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const postId = z.string().regex(/^\d{1,20}$/);
export const command = z.union([
  z.strictObject({ action: z.literal("mentions") }),
  z.strictObject({
    action: z.literal("scan"),
    audience: z.string().min(1).max(60),
  }),
  z.strictObject({ action: z.literal("topics"), terms: topics }),
  z.strictObject({ action: z.literal("outcome"), result: outcome }),
  z.strictObject({
    action: z.enum(["start", "pause", "tick", "advance", "reset", "scan"]),
  }),
  z.strictObject({ action: z.enum(["approve", "reject"]), id: digest }),
  z.strictObject({ action: z.literal("reconcile"), id: digest, postId }),
]);
export const modes = z.enum(["simulation", "shadow", "x"]);
const utc = (ms) => iso(Math.floor(ms / 1000) * 1000);

function origin(value) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.href !== url.origin + "/" ||
    url.hostname.endsWith(".example")
  )
    throw Error("invalid origin");
  return url.href;
}

function external(env, db, kind, clock) {
  const destination = origin(env.CAMPAIGN_ORIGIN);
  const account =
    kind === "shadow" && !env.X_ACCOUNT_ID
      ? "app-only"
      : postId.parse(env.X_ACCOUNT_ID);
  const request = liveTransport(env, db, clock);
  if (kind === "x") {
    if (env.ALLOW_ONE_POST !== account) throw Error("write gate");
    z.string().min(32).parse(env.ATTRIBUTION_KEY);
  }
  return {
    destination,
    account,
    request,
    async attribution(campaign, method = "GET") {
      const result = await transport(env, "analytics")(
        destination + "campaign/" + campaign,
        {
          method,
          headers: { Authorization: "Bearer " + env.ATTRIBUTION_KEY },
          signal: AbortSignal.timeout(5000),
          redirect: "error",
        },
      );
      if (!result.ok) throw Error("attribution unavailable");
      return result.json();
    },
  };
}

export function runner(env, db, now = Date.now) {
  const kind = modes.parse(env.AGENT_MODE);
  const simulated = kind === "simulation";
  const clock = () => now() + (simulated ? (db.get("offset") ?? 0) : 0);
  const api = simulated ? simulator(db, clock) : external(env, db, kind, clock);
  const identity = [kind, api.account, api.destination];
  const active = kind === "shadow" ? campaign(env, db, clock) : null;
  api.profiles = active?.profiles ?? false;
  const prior = db.get("identity");
  const newProject =
    active &&
    prior?.[0] === kind &&
    prior[1] === api.account &&
    db.get("campaignScope") !== active.key;
  if (
    !newProject &&
    db.get("identity") &&
    JSON.stringify(db.get("identity")) !== JSON.stringify(identity)
  )
    throw Error("account changed");
  db.set("identity", identity);
  const running = () => db.get("running") === true;
  const clients = adapter({
    ...api,
    kind,
    db,
    canSend: () => running() && (simulated || kind === "x"),
  });
  let busy = false;
  const scope = active?.key ?? null;
  if ((db.get("campaignScope") ?? null) !== scope)
    db.transaction(() => {
      db.set("campaignScope", scope);
      db.set("running", false);
      db.set("last", null);
      db.set("observations", []);
    });
  const scan = (client, focus) =>
    active
      ? active.scan(client, utc(clock()), focus)
      : explore(client, utc(clock()), terms());
  const terms = () =>
    active?.terms ?? topics.parse(db.get("topics") ?? defaults);
  function status() {
    return {
      kind,
      account: api.account,
      ...(kind === "shadow"
        ? { terms: terms(), rates: summarize(db.get("outcomes") ?? []) }
        : {}),
      running: running(),
      busy,
      now: utc(clock()),
      spentCents: db.get("spent") ?? 0,
      last: db.get("last") ?? null,
      queue: db.snapshot().rows,
      error: db.get("error") ?? null,
    };
  }

  async function reconcile(input) {
    const row = db
      .snapshot()
      .rows.find(
        (row) => row.status === "reserved" && row.draft.id === input.id,
      );
    if (!row || kind !== "x") throw Error("no reservation");
    const { data } = await api.request(
      "tweets/" + input.postId + "?tweet.fields=author_id,entities",
    );
    let text = data.text;
    for (const link of data.entities?.urls ?? [])
      text = text.replace(link.url, link.expanded_url);
    if (
      data.id !== input.postId ||
      data.author_id !== api.account ||
      text !== row.draft.text
    )
      throw Error("receipt mismatch");
    db.transaction(({ rows }) => {
      const reserved = rows.find(
        (item) => item.status === "reserved" && item.draft.id === input.id,
      );
      if (!reserved || rows.some((item) => item.postId === data.id))
        throw Error("receipt mismatch");
      reserved.status = "published";
      reserved.postId = data.id;
    });
    db.set("last", { action: "reconciled", now: utc(clock()) });
  }

  async function tick(approval) {
    if (kind === "shadow") {
      if (approval) throw Error("read only");
      db.set("last", await scan(clients));
      return;
    }
    const rows = db.snapshot().rows;
    const blocked = rows.some((row) => row.status === "reserved");
    const published = rows.find((row) => row.status === "published");
    if (blocked) throw Error("check receipt");
    const measuring = Boolean(published && kind === "x");
    if (
      measuring &&
      clock() - Date.parse(published.attemptedAt) >= 7 * 86400000
    ) {
      db.set("running", false);
      db.set("last", { action: "complete", now: utc(clock()) });
      return;
    }
    const request = {
      version: 1,
      client: kind,
      now: utc(clock()),
      mode: "review",
      approve: approval ? [approval] : [],
    };
    const pending = rows.find((row) => row.status === "pending");
    if (
      approval &&
      (pending?.draft.id !== approval || pending.draft.expires <= request.now)
    )
      throw Error("invalid approval");
    const due = rows.find(
      ({ status, draft }) =>
        (status === "approved" ||
          (status === "pending" && draft.id === approval)) &&
        draft.due <= request.now &&
        draft.expires > request.now,
    );
    // Verify the account and campaign before reserving a send. A failed preflight is safe to retry.
    if (due) {
      if (
        !simulated &&
        (db.get("spent") ?? 0) + 21 > Number(env.X_BUDGET_CENTS)
      )
        throw Error("budget");
      const identity = await api.request("users/me");
      if (identity.data.id !== api.account) throw Error("account mismatch");
      const link = new URL(due.draft.text.split("\n").at(-1));
      if (link.origin !== new URL(api.destination).origin)
        throw Error("unexpected destination");
      await api.attribution(link.searchParams.get("utm_campaign"), "PUT");
      if (!running()) throw Error("paused");
    }
    // A pending post can be approved without another paid discovery request.
    const skipSearch =
      measuring ||
      rows.some(
        (row) =>
          ["approved", "pending"].includes(row.status) &&
          row.draft.expires > request.now,
      );
    const client = skipSearch
      ? { ...clients, search: async () => [] }
      : clients;
    const report = await cycle(request, client, db);
    const { action, scanned, opportunities, warnings } = report;
    db.set("last", {
      action,
      now: request.now,
      scanned,
      top: opportunities[0]?.score ?? null,
      warnings,
    });
    if (
      action === "uncertain" ||
      (measuring && warnings.includes("metrics_unavailable"))
    )
      db.set("running", false);
  }

  async function execute(input) {
    const cmd = command.parse(input);
    if (cmd.action === "pause") {
      db.set("running", false);
      return status();
    }
    if (busy) throw Error("busy");
    if (cmd.action === "topics" || cmd.action === "outcome") {
      if (kind !== "shadow" || active) throw Error("editorial only");
      if (cmd.action === "topics") {
        if (running()) throw Error("pause first");
        db.transaction(() => {
          db.set("topics", cmd.terms);
          db.set("last", null);
          db.set("observations", []);
        });
      } else {
        const rows = db.get("outcomes") ?? [];
        const others = rows.filter((row) => row.postId !== cmd.result.postId);
        db.set("outcomes", [...others, cmd.result]);
      }
      return status();
    }
    busy = true;
    try {
      if (cmd.action === "scan" || cmd.action === "mentions") {
        if (kind !== "shadow" || running()) throw Error("paused shadow only");
        // Never persist a running schedule for a single scan, even if the process exits mid-request.
        const once = adapter({
          ...api,
          kind,
          db,
          canSend: () => false,
          request: (path) => api.request(path, undefined, true),
        });
        if (cmd.action === "mentions") {
          if (!active) throw Error("No campaign");
          await active.mentions(once, utc(clock()));
        } else db.set("last", await scan(once, cmd.audience));
      } else if (cmd.action === "reset") {
        if (!simulated || running()) throw Error("reset disabled");
        db.transaction((state) => {
          state.rows = [];
          state.now = null;
          for (const key of [
            "offset",
            "last",
            "observations",
            "simulatedPosts",
            "error",
            "epoch",
          ])
            db.set(key, null);
        });
      } else if (cmd.action === "reject") {
        db.transaction(({ rows }) => {
          const row = rows.find(
            (row) => row.status === "pending" && row.draft.id === cmd.id,
          );
          if (!row) throw Error("invalid draft");
          row.status = "expired";
        });
      } else if (cmd.action === "reconcile") {
        await reconcile(cmd);
      } else {
        if (cmd.action === "start") db.set("running", true);
        if (!running()) throw Error("paused");
        if (cmd.action === "advance") {
          if (!simulated) throw Error("disabled");
          db.set("offset", (db.get("offset") ?? 0) + 900000);
        }
        await tick(cmd.id);
      }
      db.set("error", null);
    } catch (error) {
      db.set(
        "error",
        "Cycle stopped. Check configuration, credits and queue before resuming.",
      );
      db.set("running", false);
      throw error;
    } finally {
      busy = false;
    }
    return status();
  }
  return { execute, status };
}
