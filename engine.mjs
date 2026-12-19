import * as c from "./contracts.mjs";
import {
  rank,
  queries,
  performance,
  propose,
  fingerprint,
} from "./planner.mjs";
import { DatabaseSync } from "node:sqlite";
export function store(file = ":memory:") {
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, value TEXT NOT NULL)",
  );
  const read = db.prepare("SELECT value FROM state WHERE id=1");
  const write = db.prepare("INSERT OR REPLACE INTO state VALUES (1,?)");
  return {
    close: () => db.close(),
    transaction(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const state = JSON.parse(read.get()?.value ?? '{"now":null,"rows":[]}');
        state.rows = state.rows.map((r) => c.record.parse(r));
        if (state.rows.some((r) => fingerprint(r.draft) !== r.draft.id))
          throw Error("STATE_FAILURE");
        const result = fn(state);
        write.run(JSON.stringify(state));
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
export async function cycle(input, clients, db) {
  const req = c.request.parse(input);
  if (clients.kind !== req.client) throw Error("CLIENT_FAILURE");
  const { now, mode } = req;
  const ms = Date.parse(now);
  const warnings = new Set();
  const snapshot = db.transaction((s) => s.rows);
  const readings = new Map();
  let signals = [];
  if (mode !== "paused") {
    try {
      signals = c.signals.parse(
        await clients.search(
          c.discovery.parse({ now, language: "en", limit: 500, queries }),
        ),
      );
    } catch {
      throw Error("CLIENT_FAILURE");
    }
    for (const row of snapshot.filter(
      (r) =>
        r.status === "published" &&
        ms - Date.parse(r.attemptedAt) < 7 * 86400000,
    )) {
      try {
        const m = c.metrics.nullable().parse(
          await clients.measure(
            c.measurement.parse({
              now,
              postId: row.postId,
              campaign: new URL(
                row.draft.text.split("\n").at(-1),
              ).searchParams.get("utm_campaign"),
            }),
          ),
        );
        if (m) readings.set(row.postId, m);
      } catch {
        warnings.add("metrics_unavailable");
      }
    }
  }
  const result = db.transaction((state) => {
    if (state.now && now < state.now) throw Error("CLOCK_REVERSED");
    const rows = mode === "preview" ? structuredClone(state.rows) : state.rows;
    function output(action, opportunities = [], proposed = null) {
      return c.report.parse({
        version: 1,
        client: req.client,
        now,
        action,
        scanned: signals.length,
        opportunities,
        proposed,
        queue: rows,
        performance: performance(rows),
        warnings: [...warnings],
      });
    }
    if (mode === "paused") return output("paused");
    if (mode !== "preview") state.now = now;
    const isOpen = (r) =>
      ["pending", "scheduled", "approved"].includes(r.status);
    for (const r of rows) {
      if (isOpen(r) && r.draft.expires <= now) r.status = "expired";
      const m = readings.get(r.postId);
      if (!m) continue;
      if (r.metrics && Object.keys(m).some((k) => m[k] < r.metrics[k]))
        warnings.add("metrics_regression");
      else r.metrics = m;
    }
    const opportunities = rank(signals, now, performance(rows));
    const open = rows.find(isOpen);
    if (mode === "review" && open?.status === "scheduled")
      open.status = "pending";
    if (req.approve.length) {
      if (open?.status !== "pending" || open.draft.id !== req.approve[0])
        throw Error("INVALID_APPROVAL");
      open.status = "approved";
    }
    if (rows.some((r) => r.status === "reserved")) {
      warnings.add("unconfirmed_publish");
      return output("uncertain", opportunities);
    }
    const recent = rows.filter(
      (r) => r.attemptedAt && ms - Date.parse(r.attemptedAt) < 86400000,
    );
    if (
      recent.length >= 2 ||
      recent.some((r) => ms - Date.parse(r.attemptedAt) < 6 * 3600000)
    )
      return output("limited", opportunities);
    const proposed = open ? null : propose(opportunities, rows, now);
    if (mode === "preview") return output("preview", opportunities, proposed);
    if (proposed)
      rows.push(
        c.record.parse({
          draft: proposed,
          status: mode === "auto" ? "scheduled" : "pending",
          attemptedAt: null,
          postId: null,
          metrics: null,
        }),
      );
    if (
      ["approved", "scheduled"].includes(open?.status) &&
      open.draft.due <= now
    ) {
      // Commit reservation BEFORE crossing the publisher boundary. Never retry on ambiguity.
      open.status = "reserved";
      open.attemptedAt = now;
      return { send: open.draft, report: output("uncertain", opportunities) };
    }
    return output(
      open || proposed ? "waiting" : "empty",
      opportunities,
      proposed,
    );
  });
  if (!result.send) return result;
  const { id, text } = result.send;
  const report = result.report;
  try {
    const receipt = c.receipt.parse(
      await clients.publish(c.publish.parse({ idempotencyKey: id, text })),
    );
    if (receipt.idempotencyKey !== id) throw Error("MISMATCH");
    report.queue = db.transaction((state) => {
      const row = state.rows.find((r) => r.draft.id === id);
      if (
        row?.status !== "reserved" ||
        state.rows.some((r) => r.postId === receipt.postId)
      )
        throw Error("MISMATCH");
      row.postId = receipt.postId;
      row.status = "published";
      return state.rows;
    });
    report.action = "published";
  } catch {
    report.warnings.push("unconfirmed_publish");
  }
  return c.report.parse(report);
}
