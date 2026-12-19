import { z } from "zod";
import { signal, instant } from "../contracts.mjs";
import { rank, performance, momentum, priority } from "../planner.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const counters = signal.pick({ likes: true, replies: true, reposts: true });
const key = signal.shape.id;
export const archive = z.strictObject({
  version: z.literal(1),
  kind: z.enum(["trajectory", "text", "full"]),
  windows: z
    .array(
      z.strictObject({
        now: instant,
        items: z
          .array(
            z.strictObject({
              id: key,
              createdAt: instant,
              observedAt: instant,
              counts: counters,
              previous: signal.shape.previous,
              content: signal
                .pick({
                  text: true,
                  author: true,
                  language: true,
                  kind: true,
                  sensitive: true,
                })
                .optional(),
              outcome: z.strictObject({
                at: instant.nullable(),
                counts: counters,
              }),
            }),
          )
          .min(1)
          .max(500),
      }),
    )
    .min(1),
});
const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => sum(a) / a.length;
const round = (x) => Number(x.toFixed(4));
const total = (m) => m.likes + m.reposts + m.replies;
const delta = (a, b) => (Date.parse(a) - Date.parse(b)) / 60000;
const neutral = performance([]);
const n = z.int().nonnegative(),
  pct = z.number().min(0).max(100);
const metric = z.strictObject({
  avgGain: z.number().nonnegative(),
  bestSharePct: pct,
  winnerPct: pct,
  agentMinusMethodPP: z.number(),
  paired95PP: z.tuple([z.number(), z.number()]),
});
export const summary = z.strictObject({
  version: z.literal(1),
  kind: archive.shape.kind,
  posts: n,
  eligible: n,
  saturated: n,
  windows: n,
  uncontested: n,
  compared: n,
  zero: n,
  negative: n,
  belowThreshold: n.nullable(),
  methods: z.strictObject({
    agent: metric,
    original: metric,
    keywords: metric.optional(),
    likes: metric.optional(),
    velocity: metric.optional(),
    uncapped: metric.optional(),
    random: metric,
  }),
});

// This function never receives outcomes. One pick per independent window.
export function decide(items, now, kind) {
  const eligible = [];
  for (const {
    id,
    createdAt,
    observedAt,
    counts,
    content,
    previous,
  } of items) {
    const age = delta(now, createdAt);
    if (age < 0 || age >= 360 || observedAt > now || observedAt < createdAt)
      throw Error("invalid snapshot time");
    if ((kind === "trajectory") !== !content) throw Error("wrong content mode");
    if (kind === "text" && (total(counts) !== 0 || previous))
      throw Error("snapshot leakage");
    const { rate, velocity, freshness } = momentum(counts, age);
    const c = content
      ? rank(
          [{ id, createdAt, ...counts, ...content, previous }],
          now,
          neutral,
        )[0]
      : null;
    if (content && !c) continue;
    eligible.push({
      id,
      agent: c?.priority ?? priority({ ...counts, previous }, now, age),
      original: c?.score ?? velocity + freshness,
      ...(content ? { keywords: Math.min(2, c.evidence.length) } : {}),
      ...(kind !== "text"
        ? {
            likes: counts.likes,
            velocity: rate,
            uncapped:
              (c?.score ?? velocity + freshness) -
              velocity +
              Math.floor(rate / 10),
          }
        : {}),
      saturated: velocity === 40,
    });
  }
  if (!eligible.length) return { eligible, picks: {} };
  const picks = {};
  for (const k of Object.keys(eligible[0]).filter(
    (k) => !["id", "saturated"].includes(k),
  )) {
    const sorted = [...eligible].sort(
      (a, b) => b[k] - a[k] || (a.id < b.id ? -1 : 1),
    );
    picks[k] = sorted[0].id;
  }
  return { eligible, picks };
}
// Resample paired windows. Relative-time cohorts have no calendar dates.
function interval(values) {
  let seed = 2166136261;
  const samples = [];
  for (let b = 0; b < 2000; b++) {
    let s = 0;
    for (let i = 0; i < values.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      s += values[Math.floor((seed / 4294967296) * values.length)];
    }
    samples.push(s / values.length);
  }
  samples.sort((a, b) => a - b);
  return [round(samples[50]), round(samples[1949])];
}
export function evaluate(input) {
  const { windows, kind } = archive.parse(input);
  const seen = new Set(),
    results = [];
  let eligible = 0,
    saturated = 0,
    abstain = 0,
    negative = 0,
    zero = 0,
    uncontested = 0;
  for (const { items, now } of windows) {
    const outcomes = new Map();
    const features = items.map(({ outcome, ...x }) => {
      if (seen.has(x.id)) throw Error("repeated post");
      seen.add(x.id);
      if (
        kind === "text"
          ? outcome.at !== null
          : delta(outcome.at, now) !== 1440 || x.observedAt !== now
      )
        throw Error("invalid horizon");
      outcomes.set(x.id, outcome.counts);
      return x;
    });
    const decision = decide(features, now, kind);
    const pool = decision.eligible;
    eligible += pool.length;
    saturated += pool.filter((x) => x.saturated).length;
    if (pool.length < 2) {
      uncontested++;
      continue;
    }
    if (kind !== "trajectory" && pool.every((x) => x.original < 35)) abstain++;
    const current = new Map(features.map((x) => [x.id, x.counts]));
    const y = new Map(
      pool.map(({ id }) => {
        const growth = total(outcomes.get(id)) - total(current.get(id));
        if (growth < 0) negative++;
        return [id, Math.max(0, growth)];
      }),
    );
    const best = Math.max(...y.values());
    if (!best) zero++;
    const record = {};
    for (const [name, id] of Object.entries(decision.picks)) {
      const gain = y.get(id);
      record[name] = {
        gain,
        share: best ? gain / best : 0,
        hit: Number(gain === best && best > 0),
      };
    }
    record.random = {
      gain: mean([...y.values()]),
      share: best ? mean([...y.values()]) / best : 0,
      hit: best
        ? [...y.values()].filter((n) => n === best).length / pool.length
        : 0,
    };
    results.push({ best, record });
  }
  if (!results.length || zero === results.length)
    throw Error("no informative windows");
  const methods = {};
  for (const k of Object.keys(results[0].record)) {
    const active = results.filter((r) => r.best > 0);
    const diff = active.map(
      (r) => 100 * (r.record.agent.share - r.record[k].share),
    );
    methods[k] = {
      avgGain: round(mean(results.map((r) => r.record[k].gain))),
      bestSharePct: round(100 * mean(active.map((r) => r.record[k].share))),
      winnerPct: round(100 * mean(active.map((r) => r.record[k].hit))),
      agentMinusMethodPP: round(mean(diff)),
      paired95PP: interval(diff),
    };
  }
  return summary.parse({
    version: 1,
    kind,
    posts: seen.size,
    eligible,
    saturated,
    windows: windows.length,
    uncontested,
    compared: results.length,
    zero,
    negative,
    belowThreshold: kind === "trajectory" ? null : abstain,
    methods,
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(
      JSON.stringify(
        evaluate(JSON.parse(readFileSync(process.argv[2], "utf8"))),
        null,
        2,
      ),
    );
  } catch (e) {
    console.error(
      JSON.stringify({
        error:
          e instanceof z.ZodError
            ? "invalid archive"
            : e instanceof SyntaxError
              ? "invalid JSON"
              : e.code || e.message,
      }),
    );
    process.exitCode = 1;
  }
}
