import { z } from "zod";
import { signal, instant } from "../contracts.mjs";
import {
  rank,
  performance,
  momentum,
  priority,
  MAX_AGE_MINUTES,
  MIN_SCORE,
  VELOCITY_CAP,
} from "../planner.mjs";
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

function scorePost(
  { id, createdAt, observedAt, counts, content, previous },
  now,
  kind,
) {
  const age = delta(now, createdAt);
  if (
    age < 0 ||
    age >= MAX_AGE_MINUTES ||
    observedAt > now ||
    observedAt < createdAt
  )
    throw Error("invalid snapshot time");
  if ((kind === "trajectory") !== !content) throw Error("wrong content mode");
  if (kind === "text" && (total(counts) !== 0 || previous))
    throw Error("snapshot leakage");

  const candidate = content
    ? rank(
        [{ id, createdAt, ...counts, ...content, previous }],
        now,
        neutral,
      )[0]
    : null;
  if (content && !candidate) return null;
  const { rate, velocity, freshness } = momentum(counts, age);
  const original = candidate?.score ?? velocity + freshness;
  const scores = {
    id,
    agent: candidate?.priority ?? priority({ ...counts, previous }, now, age),
    original,
  };
  if (candidate) scores.keywords = Math.min(2, candidate.evidence.length);
  if (kind !== "text") {
    scores.likes = counts.likes;
    scores.velocity = rate;
    scores.uncapped = original - velocity + Math.floor(rate / 10);
  }
  return { ...scores, saturated: velocity === VELOCITY_CAP };
}

export function decide(items, now, kind) {
  const eligible = items
    .map((item) => scorePost(item, now, kind))
    .filter(Boolean);
  const picks = {};
  for (const method of Object.keys(eligible[0] ?? {})) {
    if (method === "id" || method === "saturated") continue;
    let best = eligible[0];
    for (const post of eligible) {
      if (
        post[method] > best[method] ||
        (post[method] === best[method] && post.id < best.id)
      )
        best = post;
    }
    picks[method] = best.id;
  }
  return { eligible, picks };
}
// Resample paired windows. Relative-time cohorts have no calendar dates.
export function interval(values) {
  let seed = 2166136261;
  const samples = [];
  const resamples = 2000;
  for (let b = 0; b < resamples; b++) {
    let sampleTotal = 0;
    for (let i = 0; i < values.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      sampleTotal += values[Math.floor((seed / 4294967296) * values.length)];
    }
    samples.push(sampleTotal / values.length);
  }
  samples.sort((a, b) => a - b);
  const tail = Math.floor(resamples * 0.025);
  return [round(samples[tail]), round(samples[resamples - 1 - tail])];
}
export function separateOutcomes({ items, now }, kind, seen) {
  const growth = new Map();
  const features = [];
  for (const { outcome, ...post } of items) {
    if (seen.has(post.id)) throw Error("repeated post");
    seen.add(post.id);
    const valid =
      kind === "text"
        ? outcome.at === null
        : delta(outcome.at, now) === 24 * 60 && post.observedAt === now;
    if (!valid) throw Error("invalid horizon");
    growth.set(post.id, total(outcome.counts) - total(post.counts));
    features.push(post);
  }
  return { features, growth };
}

function comparePicks(picks, gains) {
  const values = [...gains.values()];
  const best = Math.max(...values);
  const record = {};
  for (const [name, id] of Object.entries(picks)) {
    const gain = gains.get(id);
    record[name] = {
      gain,
      share: best ? gain / best : 0,
      hit: Number(gain === best && best > 0),
    };
  }
  // Use the exact expectation so random selection adds no sampling noise.
  const average = mean(values);
  record.random = {
    gain: average,
    share: best ? average / best : 0,
    hit: best
      ? values.filter((value) => value === best).length / values.length
      : 0,
  };
  return { best, record };
}

function summarizeMethods(results) {
  const active = results.filter((result) => result.best > 0);
  if (!active.length) throw Error("no informative windows");
  const methods = {};
  for (const method of Object.keys(results[0].record)) {
    const diff = active.map(
      ({ record }) => 100 * (record.agent.share - record[method].share),
    );
    methods[method] = {
      avgGain: round(mean(results.map(({ record }) => record[method].gain))),
      bestSharePct: round(
        100 * mean(active.map(({ record }) => record[method].share)),
      ),
      winnerPct: round(
        100 * mean(active.map(({ record }) => record[method].hit)),
      ),
      agentMinusMethodPP: round(mean(diff)),
      paired95PP: interval(diff),
    };
  }
  return methods;
}

/**
 * @param {unknown} input
 * @returns {z.infer<typeof summary>}
 */
export function evaluate(input) {
  const { windows, kind } = archive.parse(input);
  const seen = new Set();
  const results = [];
  const counts = {
    eligible: 0,
    saturated: 0,
    uncontested: 0,
    zero: 0,
    negative: 0,
  };
  let belowThreshold = 0;
  for (const window of windows) {
    const { features, growth } = separateOutcomes(window, kind, seen);
    const { eligible, picks } = decide(features, window.now, kind);
    counts.eligible += eligible.length;
    counts.saturated += eligible.filter((post) => post.saturated).length;
    if (eligible.length < 2) {
      counts.uncontested++;
      continue;
    }
    if (
      kind !== "trajectory" &&
      eligible.every((post) => post.original < MIN_SCORE)
    )
      belowThreshold++;
    const gains = new Map();
    for (const { id } of eligible) {
      const gain = growth.get(id);
      if (gain < 0) counts.negative++;
      gains.set(id, Math.max(0, gain));
    }
    const result = comparePicks(picks, gains);
    if (!result.best) counts.zero++;
    results.push(result);
  }
  return summary.parse({
    version: 1,
    kind,
    posts: seen.size,
    ...counts,
    windows: windows.length,
    compared: results.length,
    belowThreshold: kind === "trajectory" ? null : belowThreshold,
    methods: summarizeMethods(results),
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
