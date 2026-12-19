import { createHash } from "node:crypto";
import { candidate, draft } from "./contracts.mjs";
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
export const queries = Object.values(library).map(
  (x) =>
    "(" +
    x.terms.map((t) => '"' + t + '"').join(" OR ") +
    ") lang:en -is:retweet -is:reply",
);
export const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const hash = (s) => createHash("sha256").update(s).digest("hex");
export function performance(rows) {
  return Object.keys(library).map((topic) => {
    const totals = { topic, clicks: 0, matches: 0, bonus: 0 };
    for (const r of rows)
      if (r.draft.topic === topic && r.metrics) {
        totals.clicks += r.metrics.clicks;
        totals.matches += r.metrics.matches;
      }
    // Shrink small samples toward a 10% prior. A score can lose its baseline bonus.
    totals.bonus = Math.round(
      (30 * (totals.matches + 2)) / (totals.clicks + 20),
    );
    return totals;
  });
}
// Shared by the production planner and the historical evaluator.
export function momentum(s, age) {
  const rate =
    (60 * (s.likes + 3 * s.replies + 4 * s.reposts)) / Math.max(15, age);
  return {
    rate,
    velocity: Math.min(40, Math.floor(rate / 10)),
    freshness: Math.floor((360 - age) / 18),
  };
}
// The existing policy score still controls eligibility. This separate continuous
// priority preserves differences among posts beyond the policy's velocity cap.
export function priority(s, now, age, relevance = 15, bonus = 3) {
  const hours = Math.max(0.25, age / 60);
  const weight = Math.min(1, 0.25 + 0.75 * Math.max(0, hours - 2));
  const volume = (m) => m.likes + weight * (m.replies + m.reposts);
  const lifetime = volume(s) / hours;
  let recent = lifetime;
  if (s.previous) {
    const minutes = (Date.parse(now) - Date.parse(s.previous.at)) / 60000;
    if (!(minutes > 0 && minutes <= age)) throw Error("invalid prior snapshot");
    if (minutes >= 5 && minutes <= 30)
      recent = (Math.max(0, volume(s) - volume(s.previous)) * 60) / minutes;
  }
  const pace = (0.7 * recent + 0.3 * lifetime) * hours ** 0.4;
  const text = s.text ?? "";
  // Treat numbers in the content as a weak tie-breaker. Ignore URL and handle digits.
  const body = text.replace(/https?:\/\/\S+/gi, "").replace(/@\w+/g, "");
  const illustrated = /\p{Extended_Pictographic}/u.test(body);
  const cold =
    0.2 * Number(/\d/.test(body)) * (illustrated ? 1 : -1) +
    Number(illustrated) +
    Number(/https?:\/\//i.test(text));
  return bonus + relevance + 12 * Math.log1p(pace) + (pace === 0 ? cold : 0);
}
export function rank(signals, now, stats) {
  const results = [];
  for (const s of signals) {
    const age = (Date.parse(now) - Date.parse(s.createdAt)) / 60000;
    if (
      age < 0 ||
      age >= 360 ||
      s.kind !== "original" ||
      s.sensitive ||
      s.language !== "en"
    )
      continue;
    const text = " " + s.text.toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
    if (
      /\b(minors?|teens?|underage|suicide|self harm|nsfw|tragedy|died|death)\b/.test(
        text,
      )
    )
      continue;
    const [topic, evidence] = Object.entries(library)
      .map(([k, v]) => [k, v.terms.filter((t) => text.includes(" " + t + " "))])
      .sort((a, b) => b[1].length - a[1].length)[0];
    if (!evidence.length) continue;
    const { velocity, freshness } = momentum(s, age);
    const performance = stats.find((x) => x.topic === topic).bonus;
    results.push(
      candidate.parse({
        signalId: s.id,
        author: s.author,
        topic,
        ageMinutes: Math.floor(age),
        priority: priority(
          s,
          now,
          age,
          Math.min(30, evidence.length * 15),
          performance,
        ),
        score:
          Math.min(30, evidence.length * 15) +
          freshness +
          velocity +
          performance,
        evidence,
        velocity,
        performance,
        replyForReview: library[topic].reply,
      }),
    );
  }
  const seen = new Set();
  return results
    .sort(
      (a, b) => b.priority - a.priority || (a.signalId < b.signalId ? -1 : 1),
    )
    .filter((x) => !seen.has(x.author) && seen.add(x.author))
    .slice(0, 10);
}
export function fingerprint({ signalId, topic, variant, text, due, expires }) {
  return hash(JSON.stringify({ signalId, topic, variant, text, due, expires }));
}
export function propose(opportunities, rows, now) {
  const ms = Date.parse(now);
  const recent = rows.filter(
    (r) => ms - Date.parse(r.draft.due) < 7 * 86400000,
  );
  for (const o of opportunities) {
    if (o.score < 35 || recent.some((r) => r.draft.signalId === o.signalId))
      continue;
    const variant = library[o.topic].posts.findIndex(
      (_, v) =>
        !recent.some((r) => r.draft.topic === o.topic && r.draft.variant === v),
    );
    if (variant < 0) continue;
    const due = iso(ms + 15 * 60000),
      expires = iso(ms + 3 * 3600000);
    const campaign = hash([o.signalId, o.topic, variant, due].join("|")).slice(
      0,
      16,
    );
    const text =
      library[o.topic].posts[variant] +
      "\n\nOddpair · Anonymous chat for adults (18+)\nhttps://oddpair.example/?utm_source=x&utm_medium=organic&utm_campaign=" +
      campaign;
    const body = {
      signalId: o.signalId,
      topic: o.topic,
      variant,
      text,
      due,
      expires,
    };
    return draft.parse({ id: fingerprint(body), ...body });
  }
  return null;
}
