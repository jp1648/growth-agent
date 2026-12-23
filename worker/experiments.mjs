import { z } from "zod";
const count = z.int().nonnegative(),
  rate = z.number().nonnegative().nullable();
const row = z.strictObject({
  dimension: z.string(),
  label: z.string(),
  posts: count,
  impressions: count,
  actions: count,
  rate,
  lower: rate,
  upper: rate,
});
const summary = z.strictObject({
  medianImpressions: rate,
  impressions: count,
  actions: count,
  visits: count,
  joins: count,
  matches: count,
  measured: count,
  tracked: count,
  likes: count,
  visitRate: rate,
  conversionRate: rate,
});
const report = z.strictObject({
  policy: z.literal("pooled-v1"),
  rows: z.array(row),
  recommendation: z.string(),
  summary,
});
export const actions = (m) => m.reply_count + m.retweet_count;
export function stage(post, now) {
  if (!post.postId)
    return post.attempted
      ? "UNCONFIRMED"
      : post.scheduledAt
        ? "SCHEDULED"
        : "REVIEWED";
  const age = now - post.attempted;
  if (age >= 7 * 86400000) return "LEARNED";
  if (!post.metrics) return "PUBLISHED";
  if (age < 3600000) return "OBSERVING";
  if (age < 86400000) return "EVALUATING";
  return post.funnel?.matches || actions(post.metrics) ? "FOLLOW_UP" : "RETIRE";
}
const ratio = (a, b) => (b ? Math.round((1e5 * a) / b) / 100 : null);
// Byar's approximate Poisson limits. Actions are counts, not unique viewers.
function bounds(a, n) {
  const bound = (x, z) =>
    x
      ? ratio(x * Math.max(0, 1 - 1 / (9 * x) + z / (3 * Math.sqrt(x))) ** 3, n)
      : ratio(0, n);
  return {
    rate: ratio(a, n),
    lower: bound(a, -1.96),
    upper: bound(a + 1, 1.96),
  };
}
export function experiments(posts, now) {
  const measured = posts.filter(
    (p) =>
      p.postId &&
      p.metrics &&
      p.attempted <= now &&
      (!p.measured || p.measured <= now),
  );
  const groups = new Map(),
    values = [];
  const totals = {
    impressions: 0,
    actions: 0,
    likes: 0,
    visits: 0,
    joins: 0,
    matches: 0,
    tracked: 0,
    measured: measured.length,
  };
  let linked = 0;
  for (const p of measured) {
    const m = p.metrics,
      n = m.impression_count,
      a = actions(m);
    values.push(n);
    totals.impressions += n;
    totals.actions += a;
    totals.likes += m.like_count;
    if (p.funnel) {
      linked += n;
      totals.tracked++;
      totals.visits += p.funnel.clicks;
      totals.joins += p.funnel.joins;
      totals.matches += p.funnel.matches;
    }
    if (now - p.attempted < 3600000) continue;
    const body = p.body ?? p.text;
    for (const [dimension, label] of Object.entries({
      Format: p.format,
      Series: p.series,
      Audience: p.audience,
      Placement: p.standalone ? "Standalone" : "Linked",
      Length: body.length <= 100 ? "Short" : "Long",
      Opening: body.split(/[.!]/, 1)[0].includes("?")
        ? "Question"
        : "Statement",
      Hour: new Date(p.attempted).getUTCHours() + " UTC",
    })) {
      if (!label) continue;
      const key = JSON.stringify([dimension, label]);
      const g = groups.get(key) ?? {
        dimension,
        label,
        posts: 0,
        impressions: 0,
        actions: 0,
      };
      g.posts++;
      g.impressions += n;
      g.actions += a;
      groups.set(key, g);
    }
  }
  values.sort((a, b) => a - b);
  const mid = values.length / 2;
  const rows = [...groups.values()].map((g) => ({
    ...g,
    ...bounds(g.actions, g.impressions),
  }));
  let recommendation =
    "Explore different formats until two comparable groups have at least 3 posts and 300 impressions each.";
  const qualified = rows
    .filter((g) => g.posts >= 3 && g.impressions >= 300)
    .sort((a, b) => b.lower - a.lower);
  for (const g of qualified) {
    const rivals = qualified.filter(
      (x) => x.dimension === g.dimension && x.label !== g.label,
    );
    if (!rivals.length) continue;
    recommendation =
      "The ranges overlap. Alternate comparable posts before changing the mix.";
    if (rivals.every((r) => g.lower > r.upper)) {
      recommendation =
        "Retest " +
        g.label +
        " against " +
        rivals[0].label +
        " in the same time window. The observed rates differ but this is not a causal test.";
      break;
    }
  }
  return report.parse({
    policy: "pooled-v1",
    summary: {
      ...totals,
      medianImpressions: values.length
        ? (values[Math.floor(mid)] + values[Math.ceil(mid) - 1]) / 2
        : null,
      visitRate: ratio(totals.visits, linked),
      conversionRate: ratio(totals.matches, totals.visits),
    },
    rows,
    recommendation,
  });
}
