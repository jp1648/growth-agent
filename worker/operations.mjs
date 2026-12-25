import { z } from "zod";
const count = z.int().nonnegative();
const event = z.strictObject({
  at: count,
  kind: z.enum([
    "research",
    "profiles",
    "owner",
    "metrics",
    "publish",
    "model",
    "halt",
    "resume",
    "relationship",
  ]),
  cents: count,
});
export const discoveryEnabled = (env) =>
  env.PAID_DISCOVERY === undefined || env.PAID_DISCOVERY === "on";
const day = 86400000;
export function enabled(db) {
  if (db.get("halted") === true) throw Error("Emergency stop");
}
// Caller must hold the write transaction, including the final pre-publish check.
export function reserve(db, limitCents, kind, cents, at) {
  enabled(db);
  const total = (db.get("spent") ?? 0) + cents;
  if (total > limitCents) throw Error("X budget reached");
  log(db, kind, cents, at);
  db.set("spent", total);
}
export function log(db, kind, cents, at) {
  const item = event.parse({ at, kind, cents });
  const history = db.get("operations") ?? [];
  db.set("operations", [item, ...history].slice(0, 512));
  const key = "cost:" + Math.floor(at / day);
  db.set(key, (db.get(key) ?? 0) + cents);
}
export function stop(db, halted, at) {
  db.transaction(() => {
    db.set("halted", z.boolean().parse(halted));
    log(db, halted ? "halt" : "resume", 0, at);
  });
}
export function usage(db, data) {
  const parsed = z
    .object({ prompt_tokens: count, completion_tokens: count })
    .safeParse(data);
  if (!parsed.success) return;
  const { prompt_tokens, completion_tokens } = parsed.data;
  const prev = db.get("modelUsage") ?? { inputs: 0, outputs: 0, reported: 0 };
  db.set("modelUsage", {
    inputs: prev.inputs + prompt_tokens,
    outputs: prev.outputs + completion_tokens,
    reported: prev.reported + 1,
  });
}
const ops = z.strictObject({
  halted: z.boolean(),
  spentCents: count,
  limitCents: count,
  todayCents: count,
  dailyTargetCents: count,
  modelCalls: count,
  modelTokens: count.nullable(),
  modelReported: count,
  modelCostUsd: z.number().nonnegative().nullable(),
  events: z.array(event),
});
export function operations(db, env, now) {
  const limitCents = count.parse(Number(env.X_BUDGET_CENTS ?? 0)),
    spentCents = db.get("spent") ?? 0;
  const todayCents = db.get("cost:" + Math.floor(now / day)) ?? 0;
  const end = Date.parse(env.SPRINT_START_UTC) + 14 * day;
  const days = Number.isFinite(end)
    ? Math.max(1, Math.ceil((end - now) / day))
    : 1;
  const stats = db.get("modelUsage");
  const modelCalls = db.get("modelCalls") ?? 0;
  const prices = [
    env.COPY_INPUT_USD_PER_MILLION,
    env.COPY_OUTPUT_USD_PER_MILLION,
  ].map(Number);
  return ops.parse({
    halted: db.get("halted") ?? false,
    limitCents,
    spentCents,
    todayCents,
    dailyTargetCents: Math.floor(
      Math.max(0, limitCents - spentCents + todayCents) / days,
    ),
    modelCalls,
    modelReported: stats?.reported ?? 0,
    modelTokens: stats ? stats.inputs + stats.outputs : null,
    modelCostUsd:
      stats &&
      stats.reported === modelCalls &&
      prices.every((p) => Number.isFinite(p) && p > 0)
        ? (stats.inputs * prices[0] + stats.outputs * prices[1]) / 1e6
        : null,
    events: (db.get("operations") ?? []).slice(0, 40),
  });
}
