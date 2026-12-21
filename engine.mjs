import * as c from "./contracts.mjs";
import { rank, queries, performance, propose } from "./planner.mjs";
export { store } from "./store.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MEASUREMENT_WINDOW = 7 * DAY;
const COOLDOWN = 6 * HOUR;
const DAILY_LIMIT = 2;

export async function discover(clients, now, searchQueries = queries) {
  try {
    const query = c.discovery.parse({
      now,
      language: "en",
      limit: 500,
      queries: searchQueries,
    });
    return c.signals.parse(await clients.search(query));
  } catch (cause) {
    throw Error("CLIENT_FAILURE", { cause });
  }
}

async function measureRecentPosts(clients, rows, now, warnings) {
  const readings = new Map();
  const cutoff = Date.parse(now) - MEASUREMENT_WINDOW;
  for (const { status, attemptedAt, postId, draft } of rows) {
    if (status !== "published" || Date.parse(attemptedAt) <= cutoff) continue;
    try {
      const link = new URL(draft.text.split("\n").at(-1));
      const campaign = link.searchParams.get("utm_campaign");
      const request = c.measurement.parse({ now, postId, campaign });
      const metrics = c.metrics
        .nullable()
        .parse(await clients.measure(request));
      if (metrics) readings.set(postId, metrics);
    } catch {
      warnings.add("metrics_unavailable");
    }
  }
  return readings;
}

const isOpen = (row) =>
  ["pending", "scheduled", "approved"].includes(row.status);

function refreshQueue(rows, now, readings, warnings) {
  for (const row of rows) {
    if (isOpen(row) && row.draft.expires <= now) row.status = "expired";
    const metrics = readings.get(row.postId);
    if (!metrics) continue;
    if (
      row.metrics &&
      Object.keys(metrics).some((key) => metrics[key] < row.metrics[key])
    ) {
      warnings.add("metrics_regression");
      continue;
    }
    row.metrics = metrics;
  }
}

function applyReview(open, approval) {
  if (open?.status === "scheduled") open.status = "pending";
  if (!approval) return;
  if (open?.status !== "pending" || open.draft.id !== approval)
    throw Error("INVALID_APPROVAL");
  open.status = "approved";
}

function reachedLimit(rows, now) {
  const current = Date.parse(now);
  let attempts = 0;
  for (const { attemptedAt } of rows) {
    if (!attemptedAt) continue;
    const age = current - Date.parse(attemptedAt);
    if (age < COOLDOWN) return true;
    if (age < DAY) attempts++;
  }
  return attempts >= DAILY_LIMIT;
}

function plan(state, request, signals, readings, warnings, destination) {
  const { now, mode } = request;
  if (state.now && now < state.now) throw Error("CLOCK_REVERSED");
  const { rows } = state;
  if (mode !== "paused") refreshQueue(rows, now, readings, warnings);
  const stats = performance(rows);
  const opportunities = rank(signals, now, stats);

  function report(action, proposed = null) {
    return c.report.parse({
      version: 1,
      client: request.client,
      now,
      action,
      scanned: signals.length,
      opportunities,
      proposed,
      queue: rows,
      performance: stats,
      warnings: [...warnings],
    });
  }

  if (mode === "paused") return report("paused");
  if (mode !== "preview") state.now = now;
  const open = rows.find(isOpen);
  if (mode === "review") applyReview(open, request.approve[0]);
  if (rows.some((row) => row.status === "reserved")) {
    warnings.add("unconfirmed_publish");
    return report("uncertain");
  }
  if (reachedLimit(rows, now)) return report("limited");
  const proposed = open ? null : propose(opportunities, rows, now, destination);
  if (mode === "preview") return report("preview", proposed);
  if (proposed) {
    rows.push({
      draft: proposed,
      status: mode === "auto" ? "scheduled" : "pending",
      attemptedAt: null,
      postId: null,
      metrics: null,
    });
    return report("waiting", proposed);
  }
  if (!open) return report("empty");
  if (open.status === "pending" || open.draft.due > now)
    return report("waiting");

  // Commit before calling the publisher so an ambiguous response cannot trigger a retry.
  open.status = "reserved";
  open.attemptedAt = now;
  return { send: open.draft, report: report("uncertain") };
}

function confirmPublication(rows, id, postId) {
  const row = rows.find((row) => row.draft.id === id);
  if (row?.status !== "reserved" || rows.some((row) => row.postId === postId))
    throw Error("MISMATCH");
  row.postId = postId;
  row.status = "published";
  return rows;
}

async function publishReserved({ send, report }, clients, db) {
  const { id, text } = send;
  try {
    const request = c.publish.parse({ idempotencyKey: id, text });
    const receipt = c.receipt.parse(await clients.publish(request));
    if (receipt.idempotencyKey !== id) throw Error("MISMATCH");
    report.queue = db.transaction(({ rows }) =>
      confirmPublication(rows, id, receipt.postId),
    );
    report.action = "published";
  } catch {
    report.warnings.push("unconfirmed_publish");
  }
  return c.report.parse(report);
}

/**
 * @param {unknown} input
 * @param {Omit<ReturnType<typeof import("./clients.mjs").mockClients>, "calls"> | ReturnType<typeof import("./worker/adapter.mjs").adapter>} clients
 * @param {ReturnType<typeof import("./store.mjs").store>} db
 * @returns {Promise<import("zod").infer<typeof c.report>>}
 */
export async function cycle(input, clients, db) {
  const request = c.request.parse(input);
  if (clients.kind !== request.client) throw Error("CLIENT_FAILURE");
  const { now, mode } = request;
  const snapshot = db.snapshot();
  const warnings = new Set();
  if (mode === "paused")
    return plan(snapshot, request, [], new Map(), warnings);
  const signals = await discover(clients, now);
  const readings = await measureRecentPosts(
    clients,
    snapshot.rows,
    now,
    warnings,
  );
  // Re-read after client calls because another worker may have reserved a draft.
  const decide = (state) =>
    plan(state, request, signals, readings, warnings, clients.destination);
  const result =
    mode === "preview" ? decide(db.snapshot()) : db.transaction(decide);
  return result.send ? publishReserved(result, clients, db) : result;
}
