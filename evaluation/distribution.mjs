import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { archive, decide, interval, separateOutcomes } from "./evaluate.mjs";
import { features, rankOpportunity } from "../worker/intelligence.mjs";

const methods = [
  "random",
  "newest",
  "followers",
  "engagement",
  "velocity",
  "keywords",
  "agent",
  "distribution",
];
const pct = z.number().min(0).max(100);
const metric = z.strictObject({
  windows: z.int().positive(),
  precisionAt1: pct,
  ndcgAt3: pct,
  gainShare: pct,
  meanAgeMinutes: z.number().nonnegative(),
  paired95: z.tuple([z.number(), z.number()]),
});
export const replayReport = z.strictObject({
  kind: archive.shape.kind,
  posts: z.int().positive(),
  empty: z.int().nonnegative(),
  uncontested: z.int().nonnegative(),
  methods: z.strictObject(
    Object.fromEntries(methods.map((m) => [m, metric.nullable()])),
  ),
});
const total = (m) => m.likes + m.reposts + m.replies;
const pace = (m) => m.likes + 4 * m.reposts + 3 * m.replies;
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const round = (n) => Number(n.toFixed(3));
const compare = (x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
const weights = [1, 1 / Math.log2(3), 0.5];
const dcg = (gains) =>
  gains.slice(0, 3).reduce((sum, gain, i) => sum + weights[i] * gain, 0);

// Ranking sees only data at the decision boundary. Creator counts in these
// archives lack measurement dates and must never become model inputs.
export function scoreWindow(rows, now, kind) {
  const { eligible } = decide(rows, now, kind);
  const byId = new Map(rows.map((x) => [x.id, x]));
  return eligible
    .map(({ id, agent, keywords, velocity }) => {
      const { counts, previous, createdAt, content } = byId.get(id);
      const ageMinutes = (Date.parse(now) - Date.parse(createdAt)) / 60000;
      const elapsed = previous
        ? (Date.parse(now) - Date.parse(previous.at)) / 60000
        : 0;
      const f = features({
        ageMinutes,
        ...counts,
        matchedTerms: keywords ?? 1,
        question: content?.text.includes("?") ?? false,
        words:
          content?.text
            .normalize("NFKC")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " ")
            .trim()
            .split(" ").length ?? 0,
        ...(elapsed >= 5 && elapsed <= 30
          ? {
              recentRate:
                (60 * Math.max(0, pace(counts) - pace(previous))) / elapsed,
            }
          : {}),
      });
      return {
        id,
        agent,
        newest: -ageMinutes,
        keywords,
        velocity,
        engagement: kind === "text" ? undefined : total(counts),
        distribution: rankOpportunity(f),
      };
    })
    .sort(compare);
}

export function replay(input, archivedFollowers = {}) {
  const { kind, windows } = archive.parse(input);
  const followers = z
    .record(z.string(), z.int().nonnegative())
    .parse(archivedFollowers);
  const seen = new Set(),
    results = [];
  let empty = 0,
    uncontested = 0;
  for (const window of windows) {
    const { features: observations, growth } = separateOutcomes(
      window,
      kind,
      seen,
    );
    const rows = scoreWindow(observations, window.now, kind);
    if (rows.length < 2) {
      uncontested++;
      continue;
    }
    const gain = (x) => Math.max(0, growth.get(x.id));
    const ideal = rows.map(gain).sort((a, b) => b - a);
    if (!ideal[0]) {
      empty++;
      continue;
    }
    const result = {};
    for (const key of methods) {
      const value = (r) => (key === "followers" ? followers[r.id] : r[key]);
      if (key !== "random" && !rows.every((x) => Number.isFinite(value(x))))
        continue;
      const order =
        key === "random"
          ? rows
          : rows.slice().sort((a, b) => value(b) - value(a) || compare(a, b));
      // Exact random expectation, including tied winners and short lists.
      const top = key === "random" ? rows : [order[0]];
      result[key] = {
        precisionAt1: 100 * mean(top.map((x) => Number(gain(x) === ideal[0]))),
        gainShare: (100 * mean(top.map(gain))) / ideal[0],
        meanAgeMinutes: mean(top.map((x) => -x.newest)),
        ndcgAt3:
          (100 *
            dcg(
              key === "random" ? rows.map(() => mean(ideal)) : order.map(gain),
            )) /
          dcg(ideal),
      };
    }
    results.push(result);
  }
  if (!results.length) throw Error("No informative windows");
  const summary = { kind, posts: seen.size, empty, uncontested, methods: {} };
  for (const key of methods) {
    const matched = results.filter((x) => x[key]);
    const averages = (field) => round(mean(matched.map((x) => x[key][field])));
    summary.methods[key] = matched.length
      ? {
          windows: matched.length,
          precisionAt1: averages("precisionAt1"),
          gainShare: averages("gainShare"),
          ndcgAt3: averages("ndcgAt3"),
          meanAgeMinutes: averages("meanAgeMinutes"),
          paired95: interval(
            matched.map((x) => x.distribution.gainShare - x[key].gainShare),
          ),
        }
      : null;
  }
  return replayReport.parse(summary);
}

function table(title, r) {
  const heading = [
    "## " + title,
    "",
    r.posts +
      " candidates · " +
      r.uncontested +
      " windows without competition · " +
      r.empty +
      " zero-gain contests excluded.",
    "",
    "| Method | Windows | Precision@1 | nDCG@3 | Share of best | Age in minutes | Paired 95% gap (pp) |",
    "|---|---:|---:|---:|---:|---:|---:|",
  ];
  return [
    ...heading,
    ...Object.entries(r.methods).map(([key, x]) =>
      x
        ? "| " +
          key +
          " | " +
          x.windows +
          " | " +
          x.precisionAt1 +
          "% | " +
          x.ndcgAt3 +
          "% | " +
          x.gainShare +
          "% | " +
          x.meanAgeMinutes +
          " | " +
          x.paired95.join(" to ") +
          " |"
        : "| " + key + " | — | — | — | — | — | — |",
    ),
    "",
  ];
}

export function report(directory) {
  const read = (file) =>
    JSON.parse(readFileSync(join(directory, file), "utf8"));
  const mixed = read("mixed.json"),
    text = read("text.json");
  const followerCounts = JSON.parse(
    execFileSync(
      "python3",
      [fileURLToPath(new URL("./followers.py", import.meta.url)), directory],
      { maxBuffer: 8000000 },
    ),
  );
  const trajectory = replay(mixed, followerCounts);
  const uncrowded = replay({
    ...mixed,
    windows: mixed.windows
      .map((w) => ({
        ...w,
        items: w.items.filter(
          (x) => x.counts.replies < 100 && pace(x.counts) >= 4,
        ),
      }))
      .filter((w) => w.items.length),
  });
  const cold = replay(text);
  const later = replay({
    ...text,
    windows: text.windows.filter((w) => w.now >= "2023-02-01"),
  });
  const single = replay({
    ...mixed,
    windows: mixed.windows.map((w) => ({
      ...w,
      items: w.items.map(({ previous, ...item }) => item),
    })),
  });
  return [
    "# Opportunity ranking on archived X posts",
    "",
    "This replay measures how much activity the selected source post received. It cannot estimate who would see our reply, whether a creator would respond or how many new followers or conversions we would earn.",
    "",
    "The distribution score prioritizes conversations with room to contribute. The earlier agent optimizes engagement growth. Compare both against the same planner-eligible candidates before review thresholds, creator history and safety review. A lower distribution score on this proxy is evidence against replacing the reach ranking on that objective.",
    "",
    ...table("Mixed ages, 24-hour net interaction gains", trajectory),
    "The follower row is a separate retrospective diagnostic. Dataverse metadata has no verified observation time for followers. Only complete windows are shown. The live scoring functions receive no follower metadata here. The archive lacks text, so keyword ranking is unavailable. Content features are held constant across candidates.",
    "",
    "Removing the earlier snapshot changes distribution share from " +
      trajectory.methods.distribution.gainShare +
      "% to " +
      single.methods.distribution.gainShare +
      "% and agent share from " +
      trajectory.methods.agent.gainShare +
      "% to " +
      single.methods.agent.gainShare +
      "%.",
    "",
    ...table("Sensitivity to the activity and crowding gates", uncrowded),
    "This subset permits fewer than 100 replies and at least four weighted interactions at decision time. Zero-candidate windows drop out. It checks sensitivity to crowding, without claiming to reproduce review eligibility in the absence of actual text.",
    "",
    ...table("Cold start, archived likes and reposts", cold),
    ...table("Later cold-start subset, February 2023", later),
    "The cold-start archive has text but no decision-time engagement, hence the missing velocity and engagement rows. This chronological subset overlaps the full sample. Both were previously explored, so neither is an independent prospective test.",
    "",
    "## Interpretation",
    "",
    "Precision@1 counts tied winners. nDCG@3 uses linear, nonnegative gains with logarithmic position discounts. Share of best is selected gain over maximum gain, averaged across informative windows. Age is the average time since publication at selection, a proxy for discovery latency. Gaps subtract each comparator’s share from the distribution share with 2,000 fixed-seed paired window bootstrap samples. Random uses exact expectations. Other ties use ascending hashed IDs.",
    "",
    "Trajectory windows are synthetic groups of real posts with study-interpolated measurements. Cold-start labels have unknown observation ages. See [methods and source data](README.md) for preprocessing and limitations. There are no labeled safety outcomes, contact costs or attributable growth outcomes in these sources.",
    "",
  ].join("\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(report(process.argv[2] ?? ".history-data"));
