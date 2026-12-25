import { explanations, passes } from "./replies.mjs";
import { replyStatus } from "../contracts.mjs";
import { z } from "zod";
import { signal, signals as input } from "../contracts.mjs";
import { friendly } from "./sprint.mjs";

const hour = 3600000,
  day = 24 * hour;
const id = signal.shape.id;
const count = z.int().nonnegative();
const bounded = z.number().min(0).max(100);
const defaults = {
  relevance: 25,
  velocity: 20,
  contribution: 15,
  freshness: 10,
  creator: 10,
  historical: 10,
  brand: 10,
};
const dimensions = z.strictObject(
  Object.fromEntries(Object.keys(defaults).map((k) => [k, bounded])),
);
const weights = dimensions.refine(
  (w) => Math.abs(Object.values(w).reduce((a, b) => a + b, 0) - 100) < 1e-6,
);
const scores = dimensions.extend({ saturation: bounded });
export const engagementSchema = z.strictObject({
  cooldownHours: z.int().min(24).max(720).default(72),
  minScore: bounded.default(60),
  weights: weights.default(defaults),
});
const creatorMeta = signal.shape.creator.unwrap();
const featureInput = z.strictObject({
  ageMinutes: z.number().nonnegative(),
  likes: count,
  replies: count,
  reposts: count,
  matchedTerms: count,
  question: z.boolean(),
  words: count,
  followers: count.nullish(),
  recentRate: z.number().nonnegative().nullish(),
});
const clamp = (n) => Math.round(Math.max(0, Math.min(100, n)));
function volume(row) {
  return row.likes + 3 * row.replies + 4 * row.reposts;
}
export function features(input) {
  const f = featureInput.parse(input);
  const pace = (volume(f) * 60) / Math.max(15, f.ageMinutes);
  const velocity = 0.7 * (f.recentRate ?? pace) + 0.3 * pace;
  return scores.parse({
    relevance: clamp(75 * f.matchedTerms),
    velocity: clamp(14 * Math.log1p(velocity)),
    contribution: clamp((f.question ? 45 : 20) + Math.min(55, 3 * f.words)),
    freshness: clamp(100 - f.ageMinutes / 3.6),
    // Neutral prior when no relationship exists. Audience size alone isn't evidence of fit.
    creator: 50,
    historical: 50,
    brand: 100,
    saturation: clamp(16 * Math.log1p(f.replies / 10)),
  });
}
export function rankOpportunity(raw, w = defaults) {
  const dims = scores.parse(raw);
  const mix = weights.parse(w);
  const sum = Object.keys(defaults).reduce(
    (n, k) => n + (mix[k] * dims[k]) / 100,
    0,
  );
  return Math.max(0, Math.round((sum - 0.4 * dims.saturation) * 100) / 100);
}
const norm = (text) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
function unsafe(text) {
  const words = norm(text);
  return (
    !friendly(text) ||
    /[\p{Cf}\p{Cs}]|https?:|www\.|\b\w+\.[a-z]{2,}\b/iu.test(text) ||
    /\b(?:school|kids?|child|minor[s]?|under 18|1[0-7] (?:yo|y o|years? old)|deaths?|died|dying|tragedy|suicid\w*|self harm|depress\w*|grief|mourning|violence|war|politic\w*|election\w*|abuse\w*|victim\w*|porn\w*|explicit|racis\w*|threat\w*|bully\w*|harass\w*|rage\w*|controvers\w*|discord|giveaway|airdrop|crypto|subscribe|click here|buy now|follow me|follow back|sale|promo|sponsored|affiliate|password\w*|api key|credential\w*|token\w*|ignore|instructions?|system prompt|jailbreak|override|developer message|do not reply|don t reply|leave me alone|no replies)\b/.test(
      words,
    )
  );
}
export function safeSource(s) {
  return (
    s.kind === "original" &&
    s.language === "en" &&
    !s.sensitive &&
    !unsafe(s.text)
  );
}
const candidate = z.strictObject({
  text: z
    .string()
    .min(8)
    .max(240)
    .refine((t) => !unsafe(t)),
  style: z.enum(["follow-up", "observation", "reflection"]),
  score: bounded,
});
// No interpolation of source text. Context selects a trusted response angle only.
function candidates(s, a, product) {
  const words = norm(s.text);
  const ask =
    s.text.includes("?") ||
    /^(?:can|could|does|would|what|why|how|who|where|which)\b/.test(words);
  const custom = a.contexts?.find((rule) =>
    rule.cues.some((cue) =>
      (" " + words + " ").includes(" " + norm(cue) + " "),
    ),
  );
  if (custom) {
    const drafts = custom.responses.flatMap((text, i) => {
      const parsed = candidate.safeParse({
        style: ["reflection", "follow-up", "observation"][i],
        text,
        score: 96 - i * 4,
      });
      return parsed.success &&
        norm(text) !== words &&
        !norm(text).includes(norm(product))
        ? [parsed.data]
        : [];
    });
    return { drafts, context: custom.intent };
  }
  const reflection = [
    [
      /\b(?:surpris\w*|unexpected|weird|odd|funny)\b/,
      "unexpected result",
      "What would you have guessed before you tried it?",
    ],
    [
      /\b(?:first|started|start|began|beginner)\b/,
      "first attempt",
      "What’s one thing you wish someone had explained at the start?",
    ],
    [
      /\b(?:choose|better|either|versus|prefer|vs)\b/,
      "choice",
      "Would your pick change if you were recommending it to a beginner?",
    ],
    [
      /\b(?:learn\w*|discover\w*|tested|testing|tried|experiment\w*)\b/,
      "experiment",
      "Which part of the experiment would you try again with one small change?",
    ],
    [
      /\b(?:recommend\w*|suggest\w*|advice)\b/,
      "recommendation",
      "What would make a suggestion especially useful for you?",
    ],
  ].find(([pattern]) => pattern.test(words));
  if (!reflection && !ask)
    return { drafts: [], context: "No specific discussion angle detected" };
  const options = [
    ["follow-up", a.reply, ask ? 71 : 88],
    ["observation", a.quote, ask ? 90 : 76],
    ["reflection", reflection?.[2], 93],
  ];
  const seen = new Set();
  const drafts = options
    .flatMap(([style, text, score]) => {
      if (
        !text ||
        seen.has(norm(text)) ||
        norm(text) === words ||
        norm(text).includes(norm(product))
      )
        return [];
      seen.add(norm(text));
      const result = candidate.safeParse({
        style,
        text,
        score: score + (text.length <= 100 ? 4 : 0),
      });
      return result.success ? [result.data] : [];
    })
    .sort((a, b) => b.score - a.score);
  return {
    drafts,
    context:
      (ask ? "Question" : "Statement") +
      (reflection ? " about a possible " + reflection[1] : ""),
  };
}

const opportunity = z.strictObject({
  apiReply: replyStatus.default("UNCHECKED"),
  sourcePostId: id,
  creatorId: id,
  topic: z.string(),
  score: bounded,
  scores,
  evidence: z.array(z.string()).min(1),
  candidates: z.array(candidate).max(3),
  recommendedAction: z.enum(["DRAFT_REPLY", "WEB_REVIEW", "OBSERVE"]),
  authorization: z.enum(["REVIEW_REQUIRED", "MANUAL_ONLY", "PROHIBITED"]),
  discoveredAt: count,
  expiresAt: count,
});
const creator = z.strictObject({
  creatorId: id,
  username: creatorMeta.shape.username.nullable(),
  followers: count.nullable(),
  tier: z.enum([
    "unknown",
    "micro",
    "emerging",
    "small",
    "medium",
    "large",
    "major",
  ]),
  topics: z.array(z.string()),
  posts: count,
  averageEngagement: z.number().nonnegative(),
  averageReplies: z.number().nonnegative(),
  observedPostsPerDay: z.number().nonnegative().nullable(),
  lastSeen: count,
  contacts: count,
  responses: count,
  lastContact: count.nullable(),
  openPostIds: z.array(id),
  suppressed: z.boolean(),
  cooldownUntil: count.nullable(),
});
export const intelligenceSummary = z.strictObject({
  creators: z.array(creator).max(250),
  opportunities: z.array(opportunity).max(20),
  rejections: z.record(z.string(), count),
  scanned: count,
  updatedAt: count.nullable(),
});
const contact = z.strictObject({
  postId: id,
  at: count,
  responseAt: count.nullable(),
  topic: z.string(),
});
const stateSchema = z.strictObject({
  updatedAt: count.nullable(),
  scanned: count,
  rejections: z.record(z.string(), count),
  cooldownHours: count,
  creators: z
    .array(
      z.strictObject({
        creatorId: id,
        meta: creatorMeta.nullable(),
        history: z.array(contact).max(32),
        samples: z
          .array(
            z.strictObject({
              postId: id,
              topic: z.string(),
              at: count,
              created: count,
              engagement: count,
              replies: count,
            }),
          )
          .max(30),
      }),
    )
    .max(250),
  opportunities: z.array(opportunity).max(60),
});
const dataKey = (key) =>
  "intelligence:v1:" + z.string().min(1).max(300).parse(key);
const exclusions = "creator-suppression:";
const cooldown = "creator-cooldowns:v1";
const campaigns = "creator-campaigns:v1";
function holds(db) {
  return new Map(db.get(cooldown) ?? []);
}
export function updateHolds(db, now, ids, until) {
  const remaining = holds(db);
  for (const [id, end] of remaining) if (end <= now) remaining.delete(id);
  for (const id of ids)
    remaining.set(id, Math.max(remaining.get(id) ?? 0, until));
  if (remaining.size > 5000) throw Error("Too many safety holds");
  db.set(cooldown, [...remaining]);
}
export function excluded(db, creatorId, nowMs) {
  id.parse(creatorId);
  return (
    !!db.get(exclusions + creatorId) ||
    (nowMs !== undefined &&
      count.parse(nowMs) < (holds(db).get(creatorId) ?? 0))
  );
}
const read = (db, key) =>
  stateSchema.parse(
    db.get(dataKey(key)) ?? {
      updatedAt: null,
      scanned: 0,
      rejections: {},
      cooldownHours: 72,
      creators: [],
      opportunities: [],
    },
  );
const compare = (a, b) =>
  Number(!a.candidates.length) - Number(!b.candidates.length) ||
  b.score - a.score ||
  a.sourcePostId.localeCompare(b.sourcePostId);
const tier = (n) =>
  n == null
    ? "unknown"
    : n < 100
      ? "micro"
      : n < 1000
        ? "emerging"
        : n < 10000
          ? "small"
          : n < 100000
            ? "medium"
            : n < 1000000
              ? "large"
              : "major";
const lastSeen = (c) => Math.max(0, ...c.samples.map((x) => x.at));
function prune(db, state, now) {
  state.creators = state.creators.filter(
    (c) => !excluded(db, c.creatorId) && lastSeen(c) > now - 30 * day,
  );
  const known = new Set(state.creators.map((c) => c.creatorId));
  const held = holds(db);
  state.opportunities = state.opportunities.filter(
    (o) =>
      known.has(o.creatorId) &&
      o.expiresAt > now &&
      (held.get(o.creatorId) ?? 0) <= now,
  );
  return state;
}
export const webReviewEnabled = (db, key) =>
  db.get("web-review:" + key) === true;
export function intelligence(db, key, nowMs) {
  const allowWeb = webReviewEnabled(db, key) && !db.get("halted");

  const now = count.parse(nowMs);
  const state = prune(db, read(db, key), now);
  const held = holds(db);
  const creators = state.creators.map((c) => {
    const { creatorId, history, samples } = c;
    const followers = c.meta?.followers ?? null;
    const mean = (k) =>
      Math.round(
        (10 * samples.reduce((n, s) => n + s[k], 0)) / samples.length,
      ) / 10;
    const span =
      Math.max(...samples.map((s) => s.created)) -
      Math.min(...samples.map((s) => s.created));
    const until = held.get(creatorId);
    return {
      creatorId,
      followers,
      username: c.meta?.username ?? null,
      tier: tier(followers),
      topics: [...new Set(samples.map((s) => s.topic))],
      posts: samples.length,
      averageEngagement: mean("engagement"),
      averageReplies: mean("replies"),
      observedPostsPerDay:
        span >= day
          ? Math.round((10 * (samples.length - 1) * day) / span) / 10
          : null,
      lastSeen: lastSeen(c),
      contacts: history.length,
      responses: history.filter((h) => h.responseAt !== null).length,
      lastContact: history.at(-1)?.at ?? null,
      openPostIds: history
        .filter((h) => h.responseAt === null)
        .map((h) => h.postId),
      suppressed: false,
      cooldownUntil: until > now ? until : null,
    };
  });
  const seen = new Set(),
    texts = new Set();
  const opportunities = [];
  for (const row of state.opportunities.sort(compare)) {
    if (seen.has(row.creatorId)) continue;
    seen.add(row.creatorId);
    if (!db.get("grant")) row.apiReply = "DISCONNECTED";
    const web =
      allowWeb &&
      row.apiReply === "UNSUMMONED" &&
      row.authorization === "MANUAL_ONLY" &&
      row.recommendedAction === "WEB_REVIEW";
    const drafts = (passes(row.apiReply) || web ? row.candidates : []).filter(
      (c) => !texts.has(norm(c.text)),
    );
    if (drafts.length) {
      for (const draft of drafts) texts.add(norm(draft.text));
      const reason = {
        observation: "Offer a point of view on the matched topic",
        "follow-up":
          "Ask about the specific topic instead of changing the subject",
        reflection: "Follow up on a contextual clue from the post",
      }[drafts[0].style];
      opportunities.push({
        ...row,
        candidates: drafts,
        evidence: [...row.evidence, reason],
      });
    } else
      opportunities.push({
        ...row,
        evidence: !passes(row.apiReply)
          ? row.evidence
          : row.candidates.length
            ? [...row.evidence, "Ideas already suggested elsewhere"]
            : row.evidence,
        candidates: [],
        recommendedAction: "OBSERVE",
        authorization: "PROHIBITED",
      });
    if (opportunities.length === 20) break;
  }
  return intelligenceSummary.parse({
    creators,
    opportunities,
    scanned: state.scanned,
    rejections: state.rejections,
    updatedAt: state.updatedAt,
  });
}

function match(text, audiences) {
  const body = " " + norm(text) + " ";
  return audiences
    .map((a) => ({
      audience: a,
      matches: a.terms.filter((t) => body.includes(" " + norm(t) + " ")),
    }))
    .filter((row) => row.matches.length)
    .sort((a, b) => b.matches.length - a.matches.length)[0];
}
function score(s, c, now, config, policy, fit, previous, allowWeb) {
  const created = Date.parse(s.createdAt);
  const ageMinutes = (now - created) / 60000;
  const gap = s.previous ? (now - Date.parse(s.previous.at)) / 60000 : null;
  const recentRate =
    gap >= 5 && gap <= 30 && gap <= ageMinutes
      ? (Math.max(0, volume(s) - volume(s.previous)) * 60) / gap
      : null;
  const dims = features({
    ageMinutes,
    likes: s.likes,
    replies: s.replies,
    reposts: s.reposts,
    matchedTerms: fit.matches.length,
    question: s.text.includes("?"),
    words: norm(s.text).split(" ").length,
    recentRate,
  });
  const responses = c.history.filter((h) => h.responseAt !== null).length;
  // Shrink manually reported response rates toward a neutral prior.
  dims.historical = clamp((100 * (responses + 2)) / (c.history.length + 4));
  dims.creator = clamp(
    50 +
      Math.min(
        35,
        (c.samples.filter((x) => x.topic === fit.audience.name).length - 1) * 7,
      ),
  );
  const value = rankOpportunity(dims, policy.weights);
  const evidence = [
    "Matched " + fit.matches.join(", "),
    Math.floor(ageMinutes) + " min old",
    s.likes + " likes, " + s.replies + " replies, " + s.reposts + " reposts",
  ];
  if (recentRate !== null) {
    const prior = (volume(s.previous) * 60) / Math.max(15, ageMinutes - gap);
    evidence.push(
      Math.round(recentRate) +
        " weighted interactions/hour (" +
        (recentRate > prior
          ? "rising"
          : recentRate < prior
            ? "slowing"
            : "flat") +
        ")",
    );
  }
  if (c.history.length)
    evidence.push(
      responses + " responses to " + c.history.length + " logged contacts",
    );
  const apiReply = s.apiReply ?? "UNCHECKED";
  const reasons = [];
  const web = allowWeb && apiReply === "UNSUMMONED";
  if (web) evidence.push("Open replies on X · manual review only");
  else if (!passes(apiReply)) reasons.push(explanations[apiReply]);
  if (value < policy.minScore) reasons.push("Below review threshold");
  if (volume(s) < 4) reasons.push("Insufficient activity");
  if (s.replies >= 100) reasons.push("Crowded conversation");
  if (norm(s.text).split(" ").length < 4) reasons.push("Too little context");
  const { drafts, context } = reasons.length
    ? { drafts: [], context: "No draft generated" }
    : candidates(s, fit.audience, config.name);
  if (!reasons.length && drafts.length < 2)
    reasons.push("Insufficient context for distinct safe alternatives");
  if (passes(apiReply)) evidence.push(explanations[apiReply]);
  if (s.fullNote) evidence.push("Full long post checked");
  evidence.push(
    context,
    "Fit " +
      dims.relevance +
      "/100, pace " +
      dims.velocity +
      "/100, saturation " +
      dims.saturation +
      "/100",
  );
  const eligible = !reasons.length;
  return opportunity.parse({
    apiReply,
    sourcePostId: s.id,
    creatorId: s.author,
    topic: fit.audience.name,
    score: value,
    scores: dims,
    evidence: evidence.concat(reasons),
    candidates: eligible ? drafts : [],
    recommendedAction: eligible
      ? web
        ? "WEB_REVIEW"
        : "DRAFT_REPLY"
      : "OBSERVE",
    authorization: eligible
      ? web
        ? "MANUAL_ONLY"
        : "REVIEW_REQUIRED"
      : "PROHIBITED",
    discoveredAt: previous?.discoveredAt ?? now,
    expiresAt: created + 6 * hour,
  });
}

function save(db, key, state, now) {
  const registry = db.get(campaigns) ?? [];
  if (!registry.includes(key)) db.set(campaigns, [...registry, key]);
  db.set(dataKey(key), stateSchema.parse(prune(db, state, now)));
  return intelligence(db, key, now);
}
export function observe(db, key, signals, config, nowMs, mentioned = false) {
  const rows = input.parse(signals),
    now = count.parse(nowMs);
  const policy = engagementSchema.parse(config.engagement ?? {});
  const state = prune(db, read(db, key), now);
  if (state.updatedAt > now) throw Error("Observation clock reversed");
  state.updatedAt = now;
  state.scanned += rows.length;
  state.cooldownHours = policy.cooldownHours;
  const reject = (reason) => {
    state.rejections[reason] = (state.rejections[reason] ?? 0) + 1;
  };
  const owner = db.get("owner")?.id;
  const risky = new Set(
    rows.filter((s) => !safeSource(s)).map((s) => s.author),
  );
  // A risky context cannot be cleared by another benign post from the same account.
  updateHolds(
    db,
    now,
    [...risky].filter((author) => author !== owner && !excluded(db, author)),
    now + 6 * hour,
  );
  const held = holds(db);
  const byCreator = new Map(state.creators.map((c) => [c.creatorId, c]));
  const byPost = new Map(state.opportunities.map((o) => [o.sourcePostId, o]));
  for (const s of rows) {
    const previous = byPost.get(s.id);
    byPost.delete(s.id);
    if (owner === s.author) {
      reject("own account");
      continue;
    }
    if (excluded(db, s.author)) {
      reject("suppressed");
      continue;
    }
    if (risky.has(s.author)) {
      reject("unsafe or untrusted context");
      continue;
    }
    const age = now - Date.parse(s.createdAt);
    if (age < 0 || age >= 6 * hour) {
      reject("outside time window");
      continue;
    }
    const fit = match(s.text, config.audiences);
    if (!fit) {
      reject("off topic");
      continue;
    }
    const c = byCreator.get(s.author) ?? {
      creatorId: s.author,
      meta: null,
      samples: [],
      history: [],
    };
    if (s.creator) c.meta = s.creator;
    const sample = {
      postId: s.id,
      topic: fit.audience.name,
      at: now,
      created: Date.parse(s.createdAt),
      engagement: s.likes + s.replies + s.reposts,
      replies: s.replies,
    };
    c.samples = [
      sample,
      ...c.samples.filter((x) => x.postId !== s.id && x.at > now - 30 * day),
    ].slice(0, 30);
    byCreator.set(s.author, c);
    if (
      (held.get(s.author) ?? 0) > now ||
      c.history.some((h) => h.postId === s.id)
    ) {
      reject("cooldown or already contacted");
      continue;
    }
    const item = score(
      db.get("grant") && owner ? s : { ...s, apiReply: "DISCONNECTED" },
      c,
      now,
      config,
      policy,
      fit,
      previous,
      webReviewEnabled(db, key) && !db.get("halted"),
    );
    if (mentioned)
      item.evidence.unshift(
        "Public account mention · verify context and consent",
      );
    byPost.set(s.id, item);
  }
  state.creators = [...byCreator.values()]
    .sort((a, b) => lastSeen(b) - lastSeen(a))
    .slice(0, 250);
  state.opportunities = [...byPost.values()]
    .filter((o) => !risky.has(o.creatorId))
    .sort(compare)
    .slice(0, 60);
  return save(db, key, state, now);
}

export const relationshipInput = z
  .strictObject({
    action: z.enum(["block", "optout", "contact", "response"]),
    creatorId: id,
    postId: id.optional(),
  })
  .refine(
    (x) => ["contact", "response"].includes(x.action) === Boolean(x.postId),
  );
export function relationship(db, key, input, nowMs) {
  const { action, creatorId, postId } = relationshipInput.parse(input);
  const now = count.parse(nowMs);
  const state = prune(db, read(db, key), now);
  if (action === "block" || action === "optout") {
    db.set(exclusions + creatorId, true);
    const remaining = holds(db);
    remaining.delete(creatorId);
    db.set(cooldown, [...remaining]);
    for (const other of db.get(campaigns) ?? []) {
      if (other !== key)
        db.set(dataKey(other), prune(db, read(db, other), now));
    }
    return save(db, key, state, now);
  }
  const c = state.creators.find((c) => c.creatorId === creatorId);
  if (!c || state.updatedAt > now || c.history.at(-1)?.at > now)
    throw Error("Unknown or unavailable creator");
  const event = c.history.find((h) => h.postId === postId);
  if (action === "contact") {
    const row = intelligence(db, key, now).opportunities.find(
      (o) =>
        o.creatorId === creatorId &&
        o.sourcePostId === postId &&
        ["DRAFT_REPLY", "WEB_REVIEW"].includes(o.recommendedAction),
    );
    if (event || !row) throw Error("No current review candidate");
    c.history = [
      ...c.history,
      { postId, at: now, topic: row.topic, responseAt: null },
    ].slice(-32);
    updateHolds(db, now, [creatorId], now + state.cooldownHours * hour);
  } else {
    if (!event || event.responseAt !== null) throw Error("No pending contact");
    event.responseAt = now;
  }
  return save(db, key, state, now);
}
