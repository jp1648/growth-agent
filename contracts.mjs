import { z } from "zod";
const obj = z.strictObject,
  count = z.int().min(0).max(1e10);
export const instant = z.iso
  .datetime({ precision: 0 })
  .refine((s) => new Date(s).toISOString() === s.slice(0, -1) + ".000Z");
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const topic = z.enum(["memory", "strangers", "personality", "builders"]);
export const replyStatus = z.enum([
  "MENTION",
  "QUOTE",
  "UNSUMMONED",
  "RESTRICTED",
  "INCOMPLETE",
  "DISCONNECTED",
  "UNCHECKED",
]);
export const signal = obj({
  apiReply: replyStatus.optional(),
  addressed: z.boolean().optional(),
  fullNote: z.boolean().optional(),
  id: key,
  author: key,
  creator: obj({
    username: z.string().regex(/^[a-zA-Z0-9_]{1,15}$/),
    followers: count,
  }).optional(),
  createdAt: instant,
  text: z.string().trim().min(1).max(25000),
  likes: count,
  replies: count,
  reposts: count,
  language: z.string().regex(/^[a-z]{2}$/),
  kind: z.enum(["original", "reply", "repost"]),
  sensitive: z.boolean(),
  previous: obj({
    at: instant,
    likes: count,
    replies: count,
    reposts: count,
  }).optional(),
});
export const signals = z
  .array(signal)
  .max(500)
  .refine((a) => a.length === new Set(a.map((x) => x.id)).size);
export const discovery = obj({
  now: instant,
  language: z.literal("en"),
  queries: z.array(z.string().min(1)).min(1),
  limit: z.literal(500),
});
export const metrics = obj({
  impressions: count,
  clicks: count,
  joins: count,
  matches: count,
}).refine(
  (m) =>
    m.matches <= m.joins && m.joins <= m.clicks && m.clicks <= m.impressions,
);
export const fixture = obj({
  signals,
  results: z
    .array(obj({ postId: key, metrics }))
    .max(500)
    .refine((r) => new Set(r.map((x) => x.postId)).size === r.length),
});
export const request = obj({
  version: z.literal(1),
  client: z.enum(["mock", "simulation", "shadow", "x"]),
  now: instant,
  mode: z.enum(["preview", "review", "auto", "paused"]),
  approve: z.array(digest).max(1),
})
  .refine((x) => !x.approve.length || x.mode === "review")
  .refine((x) => x.client === "mock" || x.mode !== "auto")
  .refine(
    (x) => x.client !== "shadow" || ["preview", "paused"].includes(x.mode),
  );
export const candidate = obj({
  signalId: key,
  author: key,
  topic,
  ageMinutes: count,
  score: count,
  priority: z.number().nonnegative(),
  evidence: z.array(z.string().min(1)).min(1),
  velocity: count,
  performance: count,
  replyForReview: z.string().min(1).max(250),
});
export const draft = obj({
  id: digest,
  signalId: key,
  topic,
  variant: z.int().min(0).max(1),
  text: z.string().min(1).max(280),
  due: instant,
  expires: instant,
});
export const publish = obj({ idempotencyKey: digest, text: draft.shape.text });
export const receipt = obj({ idempotencyKey: digest, postId: key });
export const measurement = obj({
  postId: key,
  now: instant,
  campaign: z.string().regex(/^[a-f0-9]{16}$/),
});
export const record = obj({
  draft,
  status: z.enum([
    "pending",
    "scheduled",
    "approved",
    "reserved",
    "published",
    "expired",
  ]),
  attemptedAt: instant.nullable(),
  postId: key.nullable(),
  metrics: metrics.nullable(),
});
export const report = obj({
  version: z.literal(1),
  client: z.enum(["mock", "simulation", "shadow", "x"]),
  now: instant,
  action: z.enum([
    "paused",
    "preview",
    "waiting",
    "published",
    "uncertain",
    "limited",
    "empty",
  ]),
  scanned: count,
  opportunities: z.array(candidate).max(10),
  proposed: draft.nullable(),
  queue: z.array(record),
  performance: z.array(
    obj({ topic, clicks: count, matches: count, bonus: count }),
  ),
  warnings: z.array(
    z.enum([
      "metrics_unavailable",
      "metrics_regression",
      "unconfirmed_publish",
    ]),
  ),
});
export const failure = obj({
  error: z.enum([
    "INVALID_INPUT",
    "INVALID_APPROVAL",
    "CLOCK_REVERSED",
    "CLIENT_FAILURE",
    "STATE_FAILURE",
    "USAGE",
  ]),
});
export const scenario = z
  .array(obj({ request, feed: fixture.optional() }))
  .min(1)
  .max(500)
  .refine((steps) => !!steps[0].feed);
export const contracts = {
  scenario,
  request,
  fixture,
  discovery,
  signals,
  publish,
  receipt,
  measurement,
  metrics,
  report,
  failure,
};
