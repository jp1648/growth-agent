import { z } from "zod";
const hour = 3600000;
export const distribution = z.strictObject({
  voice: z.string().trim().min(5).max(300),
  windowsUtc: z
    .array(z.int().min(0).max(23))
    .min(1)
    .max(12)
    .refine((a) => new Set(a).size === a.length),
  siteFeature: z.boolean().default(false),
  series: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(50),
        audience: z.string().min(1).max(60),
        weight: z.int().positive().max(100),
        placement: z.enum(["standalone", "campaign"]),
        direction: z.string().trim().min(8).max(300),
      }),
    )
    .min(1)
    .max(15)
    .refine((a) => new Set(a.map((x) => x.name)).size === a.length),
});
function lifecycle(post, now) {
  const age = (now - post.attempted) / hour,
    m = post.metrics,
    f = post.funnel;
  if (age >= 144) return "Retire this post and carry the results forward";
  if (age < 1 || !m) return "Wait for the first measurement";
  if (m.impression_count < 100)
    return "Reach is still low. Try a fresh angle in another window";
  if (f?.matches) return "Test this topic with a new example";
  if (f?.joins) return "Check the final conversion step";
  if (f?.clicks) return "Check the landing experience";
  if (m.retweet_count || m.reply_count)
    return "Develop a follow-up around the same question";
  return "Test a more specific opening";
}
export function plan(config, posts, samples, scans, now, history = posts) {
  const published = posts.filter((p) => p.postId);
  const labeled = published.filter((p) =>
    config.series.some((s) => s.name === p.series),
  );
  const recent = scans.filter((r) => now - r.at < 6 * hour);
  const series = config.series
    .map((s) => {
      const rows = labeled.filter((p) => p.series === s.name);
      const observed = rows.filter(
        (p) => p.metrics && now - p.attempted >= hour,
      );
      const impressions = observed.reduce(
        (v, p) => v + p.metrics.impression_count,
        0,
      );
      const actions = observed.reduce(
        (v, p) =>
          v +
          (s.placement === "campaign"
            ? (p.funnel?.matches ?? 0)
            : p.metrics.retweet_count + p.metrics.reply_count),
        0,
      );
      const buzz = recent.find((r) => r.topic === s.audience)?.score ?? 0;
      // Weighted rotation dominates transient interest and noisy small samples.
      const share = s.weight / config.series.reduce((v, x) => v + x.weight, 0);
      const priority =
        (labeled.length + 1) * share -
        rows.length +
        Math.min(0.3, buzz / 200) +
        (observed.length >= 3 && impressions >= 300
          ? Math.min(0.25, (10 * actions) / (impressions + 500))
          : 0);
      return {
        ...s,
        posts: rows.length,
        impressions,
        actions,
        buzz,
        priority: Number(priority.toFixed(4)),
      };
    })
    .sort((a, b) => b.priority - a.priority);
  const times = history.map((p) => p.attempted).sort((a, b) => b - a);
  const earliest = Math.max(
    now,
    (times[0] ?? 0) + 6 * hour,
    (times[1] ?? 0) + 24 * hour,
  );
  const windows = config.windowsUtc
    .map((h) => {
      const rows = published.filter(
        (p) => new Date(p.attempted).getUTCHours() === h && p.metrics,
      );
      const start = Math.floor(earliest / (24 * hour)) * 24 * hour + h * hour;
      const reach = rows.reduce(
        (sum, p) => sum + p.metrics.impression_count,
        0,
      );
      return {
        hour: h,
        at: start < earliest ? start + 24 * hour : start,
        posts: rows.length,
        mean: rows.length ? Math.round(reach / rows.length) : null,
      };
    })
    .sort(
      (a, b) =>
        Math.min(2, a.posts) - Math.min(2, b.posts) ||
        (b.mean ?? 0) - (a.mean ?? 0) ||
        a.at - b.at,
    );
  const last = samples.at(-1);
  return {
    history: samples,
    voice: config.voice,
    siteFeature: config.siteFeature,
    series,
    windows,
    earliest,
    signals: recent,
    followers: last
      ? {
          ...last,
          change: samples.length > 1 ? last.count - samples[0].count : null,
          since: samples[0].at,
        }
      : null,
    latest: published
      .slice(-5)
      .reverse()
      .map((p) => ({ postId: p.postId, next: lifecycle(p, now) })),
  };
}
