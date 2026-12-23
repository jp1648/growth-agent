import { client as transport } from "./clients.mjs";
import {
  observe,
  webReviewEnabled,
  intelligence,
  excluded,
  safeSource,
  engagementSchema,
} from "./intelligence.mjs";
import { experiments } from "./experiments.mjs";
import { log, usage, enabled } from "./operations.mjs";
import { distribution, plan } from "./distribution.mjs";
import { friendly } from "./sprint.mjs";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { topics } from "./editorial.mjs";
import { discover } from "../engine.mjs";
import { rankSignals, MIN_SCORE } from "../planner.mjs";

const label = z.string().trim().min(1).max(60);
const copy = z
  .string()
  .trim()
  .min(8)
  .max(240)
  .refine(
    (t) => !/(?:@|https?:|www\.|\b\w+\.[a-z]{2,}\b|[\p{Cc}\p{Cf}])/iu.test(t),
  );
const concept = z.strictObject({
  name: label,
  terms: topics,
  contexts: z
    .array(
      z.strictObject({
        intent: label,
        cues: topics,
        responses: z
          .array(copy)
          .min(2)
          .max(3)
          .refine((a) => new Set(a).size === a.length),
      }),
    )
    .max(12)
    .optional(),
  question: copy,
  observation: copy,
  reply: copy,
  quote: copy,
});
export const profile = z
  .strictObject({
    name: label,
    brief: z.string().trim().min(1).max(1000),
    labels: z.tuple([label, label, label]),
    disclosure: label,
    event: copy.optional(),
    distribution: distribution.optional(),
    engagement: engagementSchema.optional(),
    goal: z.int().positive().default(10000),
    audiences: z.array(concept).min(1).max(10),
  })
  .refine(
    (p) =>
      (!p.distribution ||
        p.distribution.series.every((s) =>
          p.audiences.some((a) => a.name === s.audience),
        )) &&
      new Set(p.audiences.map((a) => a.name)).size === p.audiences.length,
  );
const count = z.int().nonnegative().max(1e10);
const funnel = z
  .strictObject({ clicks: count, joins: count, matches: count })
  .refine((f) => f.clicks >= f.joins && f.joins >= f.matches);
const creative = z.strictObject({
  format: z.enum(["question", "observation"]),
  text: copy,
});
export const variant = z.string().trim().min(1).max(60);
const day = 86400000;
const formatDate = (ms) =>
  new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

// Learn from pooled results, never an average of ratios. Shrink small samples
// towards one conversion per thousand impressions and bound the ranking effect.
export function strategy(audiences, posts) {
  return audiences
    .map(({ name }) => {
      const rows = posts.filter(
        (p) =>
          p.audience === name && p.funnel && p.metrics?.impression_count > 0,
      );
      const sum = (fn) => rows.reduce((a, p) => a + fn(p), 0);
      const impressions = sum((p) => p.metrics.impression_count),
        conversions = sum((p) => p.funnel.matches);
      const rate = impressions
        ? Number(((1000 * conversions) / impressions).toFixed(2))
        : null;
      const bonus = Math.min(
        12,
        Math.round((3000 * (conversions + 1)) / (impressions + 1000)),
      );
      return {
        topic: name,
        posts: rows.length,
        impressions,
        conversions,
        rate,
        bonus,
      };
    })
    .sort((a, b) => b.bonus - a.bonus);
}
export function campaign(env, db, clock = Date.now) {
  if (!env.CAMPAIGN_PROFILE) return null;
  const slug = z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,48}$/)
    .parse(env.CAMPAIGN_PROFILE);
  const config = profile.parse(
    JSON.parse(
      env.CAMPAIGN_PROFILE_JSON ??
        readFileSync(
          new URL("./campaigns/" + slug + ".json", import.meta.url),
          "utf8",
        ),
    ),
  );
  const profiles = !!config.distribution;
  const site = new URL(env.CAMPAIGN_ORIGIN);
  if (site.protocol !== "https:" || site.href !== site.origin + "/")
    throw Error("Expected a site root");
  const key = slug + "@" + site.origin;
  const terms = topics.parse(config.audiences.flatMap((a) => a.terms));
  const catalog = Object.fromEntries(config.audiences.map((a) => [a.name, a]));
  const audience = (name) => config.audiences.find((a) => a.name === name);
  const receipts = () =>
    (db.get("posts") ?? []).filter((p) => p.campaign === key);
  const learn = () => strategy(config.audiences, receipts());
  if (terms.join(" OR ").length + terms.length * 2 + 40 > 512)
    throw Error("Search too long");
  const event = env.CAMPAIGN_EVENT_UTC
    ? Date.parse(z.iso.datetime().parse(env.CAMPAIGN_EVENT_UTC))
    : 0;
  const tracked = Boolean(env.ATTRIBUTION_KEY?.length >= 32);
  const model = Boolean(
    env.COPY_MODEL && env.COPY_ENDPOINT && env.COPY_API_KEY,
  );
  const url = (tracking) =>
    site.href + "?utm_source=x&utm_medium=organic&utm_campaign=" + tracking;
  const suffix = (tracking) =>
    "\n\n" + config.disclosure + "\n" + url(tracking);
  const maxLength = Math.min(240, 280 - suffix("0".repeat(16)).length);
  if (maxLength < 8) throw Error("Campaign link too long");
  const independent = copy.refine(
    (v) => friendly(v) && !v.toLowerCase().includes(config.name.toLowerCase()),
  );
  const fitting = copy.refine((v) => v.length <= maxLength && friendly(v));
  function ideas() {
    const prior = new Set(receipts().map((p) => p.body));
    const rows = learn().flatMap(({ topic }) =>
      ["question", "observation"].map((format) => ({
        audience: topic,
        format,
        text: audience(topic)[format],
      })),
    );
    if (config.event && event > clock() && event - clock() < 7 * day)
      rows.unshift({
        audience: rows[0].audience,
        format: "series",
        text: config.event.replace("{time}", formatDate(event)),
      });
    return rows.filter(
      (i) => !prior.has(i.text) && fitting.safeParse(i.text).success,
    );
  }
  const research = "research:" + key;
  const channel = (name, topic) => {
    if (name === undefined) return;
    const s = config.distribution?.series.find(
      (x) => x.name === name && x.audience === topic,
    );
    if (!s) throw Error("Invalid series");
    return s;
  };
  function queryFor(phrases) {
    return (
      "(" +
      phrases.map((t) => '"' + t + '"').join(" OR ") +
      ") lang:en -is:retweet -is:reply"
    );
  }
  const allowed = (p) => p.creatorId && !excluded(db, p.creatorId, clock());
  const mentionKey = "mentions:" + key;
  async function mentions(client, now) {
    enabled(db);
    const owner = db.get("owner");
    const handle = z
      .string()
      .regex(/^[a-zA-Z0-9_]{1,15}$/)
      .parse(owner?.username);
    if (handle !== env.X_TARGET_HANDLE?.toLowerCase())
      throw Error("Wrong account");
    const at = Date.parse(now);
    if (at - (db.get(mentionKey)?.at ?? -Infinity) < 60000) return;
    const source = await discover(client, now, [
      "@" + handle + " lang:en -is:retweet -is:reply",
    ]);
    const rows = source.filter((s) => s.author !== owner.id && s.addressed);
    observe(db, key, rows, config, at, true);
    db.set(mentionKey, { at, count: rows.length });
  }
  async function scan(client, now, focus) {
    if (focus && !audience(focus)) throw Error("Invalid audience");
    const phrases = focus ? audience(focus).terms : terms;
    const query = queryFor(phrases);
    enabled(db);
    const at = Date.parse(now);
    const cacheKey = "scan:" + key + ":" + query;
    const cached = db.get(cacheKey);
    if (
      cached &&
      cached.snapshot.picks.every(allowed) &&
      at >= cached.at &&
      at - cached.at < 60000
    )
      return cached.snapshot;
    const signals = await discover(client, now, [query]);
    const peers = signals.filter((s) => s.author !== db.get("owner")?.id);
    observe(
      db,
      key,
      peers,
      focus ? { ...config, audiences: [audience(focus)] } : config,
      at,
    );
    const eligible = signals.filter(
      (s) =>
        s.author !== db.get("owner")?.id &&
        safeSource(s) &&
        !excluded(db, s.author, at) &&
        friendly(s.text) &&
        (s.likes >= 5 || s.reposts >= 1 || s.replies >= 2) &&
        !/\b(?:kids?|children|school|minor|under 18|1[0-7] (?:yo|years? old))\b/i.test(
          s.text,
        ),
    );
    const picks = [];
    for (const r of rankSignals(
      eligible,
      now,
      focus ? { [focus]: audience(focus) } : catalog,
      learn(),
    )) {
      if (r.score < MIN_SCORE || picks.some((p) => p.topic === r.topic))
        continue;
      const source = eligible.find((s) => s.id === r.signalId);
      picks.push({
        topic: r.topic,
        score: r.score,
        ageMinutes: r.ageMinutes,
        signalId: r.signalId,
        creatorId: source.author,
        reposts: source.reposts,
        likes: source.likes,
        replies: source.replies,
        evidence: r.evidence,
        bonus: r.performance,
        ...(source.previous
          ? {
              gain:
                Math.max(0, source.likes - source.previous.likes) +
                Math.max(0, source.reposts - source.previous.reposts) +
                Math.max(0, source.replies - source.previous.replies),
            }
          : {}),
        apiReply: source.apiReply ?? "UNCHECKED",
      });
      if (picks.length === 3) break;
    }

    const fresh = picks.map(
      ({
        topic,
        score,
        signalId,
        creatorId,
        likes,
        reposts,
        replies,
        gain,
      }) => ({
        creatorId,
        topic,
        score,
        signalId,
        likes,
        reposts,
        replies,
        gain,
        at,
      }),
    );
    db.set(
      research,
      [
        ...fresh,
        ...(db.get(research) ?? []).filter(
          (x) =>
            allowed(x) &&
            at - x.at < 21600000 &&
            !fresh.some((y) => y.signalId === x.signalId),
        ),
      ].slice(0, 20),
    );
    const pool = ideas();
    const snapshot = {
      campaign: key,
      action: "explore",
      now,
      scanned: signals.length,
      top: picks[0]?.score ?? null,
      picks,
      ideas: picks.flatMap((p) =>
        pool
          .filter((i) => i.audience === p.topic && i.format !== "series")
          .slice(0, 1),
      ),
    };
    db.set(cacheKey, { at, snapshot });
    return snapshot;
  }
  function clearResearch() {
    db.set("last", null);
    db.set(
      research,
      (db.get(research) ?? []).filter(
        (x) => x.creatorId && !excluded(db, x.creatorId, clock()),
      ),
    );
    for (const phrases of [terms, ...config.audiences.map((a) => a.terms)])
      db.set("scan:" + key + ":" + queryFor(phrases), null);
  }
  async function generate(name, round, series) {
    const slot = channel(series, name),
      organic = slot?.placement === "standalone";
    const meta = slot ? { series } : {};
    const batch = Number.isInteger(round);
    const a = audience(name);
    if (!model || !a) throw Error("Model unavailable");
    const endpoint = new URL(env.COPY_ENDPOINT);
    if (
      endpoint.protocol !== "https:" ||
      endpoint.username ||
      endpoint.password
    )
      throw Error("Invalid endpoint");
    const quotaKey = "copy:" + new Date(clock()).toISOString().slice(0, 10);
    const limit = z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .parse(env.COPY_DAILY_LIMIT ?? 3);
    db.transaction(() => {
      const n = db.get(quotaKey) ?? 0;
      if (n >= limit) throw Error("Daily copy limit");
      enabled(db);
      db.set(quotaKey, n + 1);
      db.set("modelCalls", (db.get("modelCalls") ?? 0) + 1);
      log(db, "model", 0, clock());
    });
    // Only send the operator's campaign brief, never X text, handles or visitor data.
    const modern =
      endpoint.origin === "https://api.openai.com" &&
      env.COPY_MODEL.startsWith("gpt-5.4");
    const angles = ["curiosity", "example", "invitation"];
    const single = {
      type: "object",
      additionalProperties: false,
      required: ["format", "text"],
      properties: {
        format: {
          type: "string",
          enum: ["question", "observation"],
        },
        text: {
          type: "string",
          pattern: "^.{8," + maxLength + "}$",
        },
      },
    };
    let rules =
      "Write friendly, warm, respectful English originals. No vulgarity, conflict, fear, insults, sensitive topics, targeting individuals, requests for personal details, trends, hashtags, mentions, URLs, invented claims or results. Adults only. No guaranteed outcomes. Name the product. Stay within the facts. Use a single line of up to 22 words per draft. The service appends the disclosure and link. Each post is a JSON object with only format (question or observation) and text.";
    if (organic)
      rules = rules
        .replace(
          "Name the product.",
          "Do not mention or promote the product. Write an independent conversation starter.",
        )
        .replace(
          "The service appends the disclosure and link.",
          "No links or calls to visit a site.",
        );
    const response = await transport(env, "model")(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + env.COPY_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: env.COPY_MODEL,
        ...(modern
          ? {
              reasoning_effort: "none",
              max_completion_tokens: batch ? 540 : 220,
            }
          : { temperature: 0, max_tokens: batch ? 540 : 220 }),
        response_format: modern
          ? {
              type: "json_schema",
              json_schema: {
                name: "campaign_post",
                strict: true,
                schema: batch
                  ? {
                      type: "object",
                      additionalProperties: false,
                      required: angles,
                      properties: Object.fromEntries(
                        angles.map((angle) => [angle, single]),
                      ),
                    }
                  : single,
              },
            }
          : { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              rules +
              (batch
                ? " Return a JSON object with three distinct post objects named curiosity, example and invitation. Use different hooks, include one vivid everyday example, and avoid repeating earlier language."
                : " Return one post object."),
          },
          {
            role: "user",
            content: JSON.stringify({
              ...(batch
                ? {
                    round,
                    creativeDirection: [
                      "an unexpected shared interest",
                      "a small everyday ritual",
                      "two perspectives on a hobby",
                      "an icebreaker",
                      "a playful choice",
                    ][round % 5],
                  }
                : {}),
              ...(slot
                ? { voice: config.distribution.voice, series: slot.direction }
                : {}),
              product: config.name,
              facts: config.brief,
              audience: name,
              interests: a.terms,
              maxLength,
            }),
          },
        ],
      }),
    });
    if (!response.ok) throw Error("Copy unavailable");
    const result = await response.json();
    usage(db, result.usage);
    const parsed = JSON.parse(result.choices[0].message.content);
    if (batch) {
      const group = z
        .strictObject(
          Object.fromEntries(angles.map((angle) => [angle, z.unknown()])),
        )
        .parse(parsed);
      return angles.flatMap((angle) => {
        const candidate = creative.safeParse(group[angle]);
        if (
          !candidate.success ||
          !fitting.safeParse(candidate.data.text).success
        )
          return [];
        if (
          organic &&
          candidate.data.text.toLowerCase().includes(config.name.toLowerCase())
        )
          return [];
        return [{ ...candidate.data, audience: name, angle, ...meta }];
      });
    }
    const idea = creative.parse(parsed);
    fitting.parse(idea.text);
    if (organic && idea.text.toLowerCase().includes(config.name.toLowerCase()))
      throw Error("Product in standalone");
    return { ...idea, audience: name, ...meta };
  }
  function prepare(cmd) {
    const slot = channel(cmd.series, cmd.audience);
    const body = (
      slot?.placement === "standalone" ? independent : fitting
    ).parse(cmd.text);
    if (!audience(cmd.audience) || receipts().some((p) => p.body === body))
      throw Error("Invalid audience or duplicate");
    if (
      cmd.format === "series" &&
      !ideas().some((i) => i.format === "series" && i.text === body)
    )
      throw Error("Event unavailable");

    if (slot && cmd.format === "series") throw Error("Event only");
    if (slot?.placement === "standalone") {
      return {
        campaign: key,
        series: slot.name,
        body,
        audience: cmd.audience,
        text: body,
        standalone: true,
      };
    }
    const tracking = randomBytes(8).toString("hex");
    return {
      campaign: key,
      ...(slot ? { series: slot.name } : {}),
      tracking,
      body,
      audience: cmd.audience,
      text: body + suffix(tracking),
    };
  }
  async function totals(row, method = "GET") {
    if (row.standalone) {
      if (
        !tracked ||
        row.campaign !== key ||
        row.text !== row.body ||
        row.tracking ||
        !independent.safeParse(row.text).success ||
        channel(row.series, row.audience)?.placement !== "standalone"
      )
        throw Error("Invalid standalone");
      return null;
    }
    if (
      !tracked ||
      row.campaign !== key ||
      !audience(row.audience) ||
      !/^[a-f0-9]{16}$/.test(row.tracking) ||
      row.text !== row.body + suffix(row.tracking)
    )
      throw Error("Invalid campaign");
    if (
      method === "PUT" &&
      row.format === "series" &&
      !ideas().some((i) => i.format === "series" && i.text === row.body)
    )
      throw Error("Event expired");
    if (method === "PUT" && !friendly(row.body))
      throw Error("Content check failed");
    const response = await transport(env, "analytics")(
      site.href + "campaign/" + row.tracking,
      {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { Authorization: "Bearer " + env.ATTRIBUTION_KEY },
      },
    );
    if (!response.ok) throw Error("Measurement unavailable");
    const data = funnel.parse(await response.json());
    if (row.funnel && Object.keys(data).some((k) => data[k] < row.funnel[k]))
      throw Error("Counts regressed");
    return data;
  }
  async function feature(post, method) {
    if (
      !tracked ||
      !config.distribution?.siteFeature ||
      post.campaign !== key ||
      post.standalone ||
      !post.postId
    )
      throw Error("Unavailable");
    const res = await transport(env, "analytics")(
      site.href + "campaign/" + post.tracking + "/feature/" + post.postId,
      {
        method,
        headers: { Authorization: "Bearer " + env.ATTRIBUTION_KEY },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (res.status !== 204) throw Error("Site feature unavailable");
  }
  function status() {
    return {
      key,
      name: config.name,
      brief: config.brief,
      labels: config.labels,
      disclosure: config.disclosure,
      site: site.href,
      tracked,
      model,
      maxLength,
      strategy: learn(),
      goal: config.goal,
      scanCents: profiles ? 15 : 5,
      webReview: webReviewEnabled(db, key),
      mentionCheck: db.get(mentionKey) ?? null,
      intelligence: intelligence(db, key, clock()),
      experiments: experiments(receipts(), clock()),
      distribution: config.distribution
        ? plan(
            config.distribution,
            receipts(),
            db.get("followers:" + key) ?? [],
            (db.get(research) ?? []).filter(allowed),
            clock(),
            db.get("posts") ?? [],
          )
        : null,
      event: event > clock() ? formatDate(event) : null,
    };
  }
  return {
    key,
    terms,
    profiles,
    clearResearch,
    mentions,
    scan,
    ideas,
    feature,
    prepare,
    generate,
    totals,
    status,
  };
}
