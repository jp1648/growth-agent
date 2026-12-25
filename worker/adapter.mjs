import { readSource } from "./replies.mjs";
import { client as transport } from "./clients.mjs";
import { reserve, discoveryEnabled } from "./operations.mjs";
import { z } from "zod";
import { iso } from "../planner.mjs";
import { metrics, publish, signals } from "../contracts.mjs";

const id = z.string().regex(/^\d{1,20}$/);
const counts = z.object({
  like_count: z.int().nonnegative(),
  reply_count: z.int().nonnegative(),
  retweet_count: z.int().nonnegative(),
});
const entities = z.object({
  mentions: z
    .array(z.object({ username: z.string(), id: id.optional() }))
    .optional(),
  urls: z
    .array(z.object({ url: z.string(), expanded_url: z.string().optional() }))
    .optional(),
});
const searchResult = z
  .object({
    includes: z
      .object({
        users: z
          .array(
            z.object({
              id,
              username: z.string().regex(/^[a-zA-Z0-9_]{1,15}$/),
              public_metrics: z.object({
                followers_count: z.int().nonnegative(),
              }),
            }),
          )
          .max(10)
          .optional(),
      })
      .optional(),
    meta: z.object({ result_count: z.int().min(0).max(10) }),
    data: z
      .array(
        z.object({
          id,
          author_id: id,
          text: z.string(),
          created_at: z.iso.datetime(),
          lang: z.string(),
          possibly_sensitive: z.boolean(),
          public_metrics: counts,
          reply_settings: z.string().optional(),
          entities: entities.optional(),
          note_tweet: z
            .object({ text: z.string(), entities: entities.optional() })
            .optional(),
          referenced_tweets: z
            .array(z.object({ type: z.string(), id: id.optional() }))
            .optional(),
        }),
      )
      .default([]),
  })
  .refine((r) => r.meta.result_count === r.data.length);
const campaignCounts = z
  .object({
    clicks: z.int().nonnegative(),
    joins: z.int().nonnegative(),
    matches: z.int().nonnegative(),
  })
  .strict();

export function adapter({
  kind,
  destination,
  db,
  request,
  attribution,
  account,
  canSend,
  profiles = false,
}) {
  return {
    kind,
    destination,
    async search({ queries, now }) {
      const phrases = queries.map((query) => query.split(" lang:")[0]);
      const query =
        "(" + phrases.join(" OR ") + ") lang:en -is:retweet -is:reply";
      const params = new URLSearchParams({
        query,
        max_results: "10",
        sort_order: "relevancy",
        start_time: iso(
          Math.floor((Date.parse(now) - 6 * 3600000) / 1000) * 1000,
        ),
        "tweet.fields":
          "author_id,created_at,lang,possibly_sensitive,public_metrics,referenced_tweets,note_tweet,entities,reply_settings",
      });
      if (profiles) {
        params.set("expansions", "author_id");
        params.set("user.fields", "public_metrics,username");
      }
      const result = searchResult.parse(
        await request("tweets/search/recent?" + params),
      );
      const creators = new Map(
        (result.includes?.users ?? []).map((u) => [
          u.id,
          { username: u.username, followers: u.public_metrics.followers_count },
        ]),
      );
      const prior = new Map(db.get("observations") ?? []);
      const next = [];
      const posts = [];
      for (const tweet of result.data) {
        if (
          tweet.lang !== "en" ||
          tweet.possibly_sensitive ||
          tweet.referenced_tweets?.some((r) => r.type !== "quoted") ||
          tweet.author_id === account
        )
          continue;
        const source = readSource(tweet, db);
        if (!source) continue;
        const createdAt = iso(
          Math.floor(Date.parse(tweet.created_at) / 1000) * 1000,
        );
        if (createdAt > now) continue;
        const {
          like_count: likes,
          reply_count: replies,
          retweet_count: reposts,
        } = tweet.public_metrics;
        const previous = prior.get(tweet.id);
        const observation = { at: now, likes, replies, reposts };
        const age = previous
          ? Date.parse(now) - Date.parse(previous.at)
          : Infinity;
        next.push([tweet.id, age < 300000 ? previous : observation]);
        posts.push({
          id: tweet.id,
          author: tweet.author_id,
          ...(creators.has(tweet.author_id)
            ? { creator: creators.get(tweet.author_id) }
            : {}),
          createdAt,
          ...source,
          language: "en",
          sensitive: false,
          kind: "original",
          likes,
          replies,
          reposts,
          previous:
            age >= 300000 && age <= 1800000 && previous.at >= createdAt
              ? previous
              : undefined,
        });
      }
      const validated = signals.parse(posts);
      db.set("observations", next);
      return validated;
    },
    async publish(input) {
      const { idempotencyKey, text } = publish.parse(input);
      if (!canSend() || kind === "shadow") throw Error("disabled");
      const result = await request("tweets", { text });
      return { idempotencyKey, postId: id.parse(result.data.id) };
    },
    async measure({ postId, campaign }) {
      const funnel = campaignCounts.parse(await attribution(campaign));
      const result = await request(
        "tweets/" + id.parse(postId) + "?tweet.fields=public_metrics",
      );
      if (result.data.id !== postId) throw Error("wrong receipt");
      return metrics.parse({
        impressions: result.data.public_metrics.impression_count,
        ...funnel,
      });
    },
  };
}

// Reserve the maximum estimated charge before I/O, including uncertain requests.
export function liveTransport(env, db, clock = Date.now) {
  const readOnly = env.AGENT_MODE === "shadow";
  const token = z
    .string()
    .trim()
    .min(16)
    .parse(readOnly ? env.X_BEARER_TOKEN : env.X_USER_TOKEN);
  const budget = z.coerce
    .number()
    .int()
    .min(readOnly ? 0 : 1)
    .max(5000)
    .parse(env.X_BUDGET_CENTS);
  return async (path, body, singleScan = false) => {
    if (
      readOnly &&
      (body !== undefined || !path.startsWith("tweets/search/recent?"))
    )
      throw Error("read-only search");
    const search = path.startsWith("tweets/search/");
    if (search && !discoveryEnabled(env))
      throw Error("Paid discovery disabled");
    const profiles =
      search && new URLSearchParams(path.split("?")[1]).has("expansions");
    const cost = body ? 20 : profiles ? 15 : search ? 5 : 1;
    if (
      db.get("running") !== true &&
      !(readOnly && singleScan) &&
      !/^tweets\/\d+\?tweet.fields=author_id,entities$/.test(path)
    )
      throw Error("paused");
    db.transaction(() => {
      reserve(
        db,
        budget,
        body
          ? "publish"
          : profiles
            ? "profiles"
            : search
              ? "research"
              : "metrics",
        cost,
        clock(),
      );
    });
    const response = await transport(env, "x")("https://api.x.com/2/" + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error("X unavailable");
    return response.json();
  };
}
