import { createHash } from "node:crypto";
import { candidate, draft } from "./contracts.mjs";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SUPPRESSION_WINDOW = 7 * 24 * HOUR;
const DRAFT_DELAY = 15 * MINUTE;
const DRAFT_LIFETIME = 3 * HOUR;
export const MAX_AGE_MINUTES = 360;
export const MIN_SCORE = 35;
export const VELOCITY_CAP = 40;

const library = {
  memory: {
    terms: [
      "chatgpt memory",
      "chatgpt knows",
      "claude knows",
      "ai memory",
      "my chatgpt",
    ],
    posts: [
      "Your AI has heard some of your weirdest questions. Would you let it help pick a stranger to talk to?",
      "Ask your AI what kind of person you would talk to until 2am. Now imagine that person is also looking for you.",
    ],
    reply:
      "What did it get wrong about you? I built Oddpair around the idea that people should get to edit their AI's first impression.",
  },
  strangers: {
    terms: [
      "chat with strangers",
      "talk to strangers",
      "random chat",
      "omegle",
      "meet strangers",
    ],
    posts: [
      "Random stranger chat, except you both picked dry humor and a hatred of small talk. What do you say first?",
      "What if the stranger on the other end of a random chat shared your most specific pet peeve?",
    ],
    reply:
      "Would knowing one shared interest make that first message easier? That's the premise of Oddpair, a stranger chat I built.",
  },
  personality: {
    terms: [
      "personality quiz",
      "personality test",
      "ai personality",
      "ai roast",
      "roast me",
    ],
    posts: [
      "Most personality tests give you a label. I wanted one that gives you someone to argue with about pineapple on pizza.",
      "Which tells you more about a stranger: their favorite film or the one thing they refuse to make small talk about?",
    ],
    reply:
      "Which part felt accurate? I built Oddpair to turn the traits you actually agree with into conversation starters.",
  },
  builders: {
    terms: [
      "side project",
      "indie hacker",
      "build in public",
      "weekend project",
      "vibe coding",
    ],
    posts: [
      "I built a chat site where your AI suggests your interests, you veto the embarrassing ones, and a real stranger gets to say hello.",
      "Oddpair weighs shared interests more than shared pet peeves. Did I get that backwards?",
    ],
    reply:
      "How are you testing whether people want a second session? I'm working on that question for my own chat project, Oddpair.",
  },
};
export const queries = Object.values(library).map(({ terms }) => {
  const phrases = terms.map((term) => `"${term}"`).join(" OR ");
  return `(${phrases}) lang:en -is:retweet -is:reply`;
});
export const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const hash = (s) => createHash("sha256").update(s).digest("hex");
export function performance(rows) {
  return Object.keys(library).map((topic) => {
    const totals = { topic, clicks: 0, matches: 0, bonus: 0 };
    for (const { draft, metrics } of rows) {
      if (draft.topic !== topic || !metrics) continue;
      totals.clicks += metrics.clicks;
      totals.matches += metrics.matches;
    }
    // Shrink small samples toward a 10% prior. A score can lose its baseline bonus.
    totals.bonus = Math.round(
      (30 * (totals.matches + 2)) / (totals.clicks + 20),
    );
    return totals;
  });
}
export function momentum(s, age) {
  const rate =
    (60 * (s.likes + 3 * s.replies + 4 * s.reposts)) / Math.max(15, age);
  return {
    rate,
    velocity: Math.min(VELOCITY_CAP, Math.floor(rate / 10)),
    freshness: Math.floor((MAX_AGE_MINUTES - age) / 18),
  };
}
function engagementPace(signal, now, ageMinutes) {
  const hours = Math.max(0.25, ageMinutes / 60);
  const weight = Math.min(1, 0.25 + 0.75 * Math.max(0, hours - 2));
  const volume = ({ likes, replies, reposts }) =>
    likes + weight * (replies + reposts);
  const lifetime = volume(signal) / hours;
  const { previous } = signal;
  let recent = lifetime;
  if (previous) {
    const minutes = (Date.parse(now) - Date.parse(previous.at)) / MINUTE;
    if (!(minutes > 0 && minutes <= ageMinutes))
      throw Error("invalid prior snapshot");
    if (minutes >= 5 && minutes <= 30)
      recent = (Math.max(0, volume(signal) - volume(previous)) * 60) / minutes;
  }
  return (0.7 * recent + 0.3 * lifetime) * hours ** 0.4;
}

function textTieBreaker(text) {
  const body = text.replace(/https?:\/\/\S+/gi, "").replace(/@\w+/g, "");
  const illustrated = /\p{Extended_Pictographic}/u.test(body);
  const numberBonus = /\d/.test(body) ? (illustrated ? 0.2 : -0.2) : 0;
  return numberBonus + Number(illustrated) + Number(/https?:\/\//i.test(text));
}

// Continuous priority distinguishes fast posts above the eligibility score's cap.
export function priority(signal, now, age, relevance = 15, bonus = 3) {
  const pace = engagementPace(signal, now, age);
  const activity =
    pace === 0 ? textTieBreaker(signal.text ?? "") : 12 * Math.log1p(pace);
  return bonus + relevance + activity;
}

function matchTopic(rawText, catalog) {
  const text = " " + rawText.toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
  if (
    /\b(minors?|teens?|underage|suicide|self harm|nsfw|tragedy|died|death)\b/.test(
      text,
    )
  )
    return null;
  let best = null;
  for (const [topic, { terms }] of Object.entries(catalog)) {
    const evidence = terms.filter((term) => text.includes(` ${term} `));
    if (evidence.length > (best?.evidence.length ?? 0))
      best = { topic, evidence };
  }
  return best;
}

export function rankSignals(signals, now, catalog, stats) {
  const results = [];
  const current = Date.parse(now);
  for (const signal of signals) {
    const age = (current - Date.parse(signal.createdAt)) / MINUTE;
    if (
      age < 0 ||
      age >= MAX_AGE_MINUTES ||
      signal.kind !== "original" ||
      signal.sensitive ||
      signal.language !== "en"
    )
      continue;
    const match = matchTopic(signal.text, catalog);
    if (!match) continue;
    const { topic, evidence } = match;
    const { velocity, freshness } = momentum(signal, age);
    const relevance = Math.min(30, evidence.length * 15);
    const { bonus } = stats.find((stat) => stat.topic === topic);
    results.push({
      signalId: signal.id,
      author: signal.author,
      topic,
      ageMinutes: Math.floor(age),
      priority: priority(signal, now, age, relevance, bonus),
      score: relevance + freshness + velocity + bonus,
      evidence,
      velocity,
      performance: bonus,
    });
  }
  results.sort(
    (a, b) => b.priority - a.priority || (a.signalId < b.signalId ? -1 : 1),
  );
  const authors = new Set();
  const picks = [];
  for (const result of results) {
    if (authors.has(result.author)) continue;
    authors.add(result.author);
    picks.push(result);
    if (picks.length === 10) break;
  }
  return picks;
}
/**
 * @param {import("zod").infer<typeof import("./contracts.mjs").signals>} signals
 * @param {string} now
 * @param {ReturnType<typeof performance>} stats
 */
export function rank(signals, now, stats) {
  return rankSignals(signals, now, library, stats).map((result) =>
    candidate.parse({
      ...result,
      replyForReview: library[result.topic].reply,
    }),
  );
}

export function fingerprint({ signalId, topic, variant, text, due, expires }) {
  return hash(JSON.stringify({ signalId, topic, variant, text, due, expires }));
}
export function propose(
  opportunities,
  rows,
  now,
  destination = "https://oddpair.example/",
) {
  const ms = Date.parse(now);
  const recent = rows.filter(
    (r) => ms - Date.parse(r.draft.due) < SUPPRESSION_WINDOW,
  );
  for (const opportunity of opportunities) {
    if (
      opportunity.score < MIN_SCORE ||
      recent.some((r) => r.draft.signalId === opportunity.signalId)
    )
      continue;
    const variant = library[opportunity.topic].posts.findIndex(
      (_, v) =>
        !recent.some(
          (r) => r.draft.topic === opportunity.topic && r.draft.variant === v,
        ),
    );
    if (variant < 0) continue;
    const due = iso(ms + DRAFT_DELAY),
      expires = iso(ms + DRAFT_LIFETIME);
    const campaign = hash(
      [opportunity.signalId, opportunity.topic, variant, due].join("|"),
    ).slice(0, 16);
    const text =
      library[opportunity.topic].posts[variant] +
      "\n\nOddpair · Anonymous chat for adults (18+)\n" +
      destination +
      "?utm_source=x&utm_medium=organic&utm_campaign=" +
      campaign;
    const body = {
      signalId: opportunity.signalId,
      topic: opportunity.topic,
      variant,
      text,
      due,
      expires,
    };
    return draft.parse({ id: fingerprint(body), ...body });
  }
  return null;
}
