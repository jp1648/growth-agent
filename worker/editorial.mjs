import { z } from "zod";
import { MIN_SCORE, rankSignals } from "../planner.mjs";
import { discover } from "../engine.mjs";
import { instant } from "../contracts.mjs";

const phrase = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9]+(?: [a-z0-9]+)*$/);
export const topics = z
  .array(phrase)
  .min(1)
  .max(10)
  .refine((values) => new Set(values).size === values.length);
const starters = [
  [
    "movie night",
    "Picking a movie together should count as the first 40 minutes of the movie.",
    "Which movie would you pay to watch for the first time again, and who would you bring?",
  ],
  [
    "football",
    "The most persuasive argument in football is still a slow-motion replay with the sound of 60,000 people disagreeing.",
    "What’s the one football opinion you refuse to discuss with your own family?",
  ],
  [
    "group chat",
    "The highest form of friendship is sending a screenshot to the group chat with no context and getting six correct responses.",
    "If your group chat had a museum, what’s the first screenshot going on the wall?",
  ],
  [
    "airport",
    "You can tell a lot about a relationship by how early each person thinks they should leave for the airport.",
    "Your flight leaves at 8. The airport is 30 minutes away. What time are you leaving the house?",
  ],
  [
    "live music",
    "A song you barely liked can become your favorite because 800 strangers knew exactly when to come in.",
    "Which song did you only understand after hearing it live?",
  ],
  [
    "rent",
    "Every apartment listing should include a ten-second audio clip recorded at 11pm on a Friday.",
    "What’s the weirdest thing a landlord has tried to pass off as a luxury amenity?",
  ],
  [
    "video games",
    "The real final boss of multiplayer is finding a night when four adults are free.",
    "What game would you reinstall tonight if the old crew was online?",
  ],
  [
    "cooking",
    "A recipe that starts with two chopped onions has already lied to me about the prep time.",
    "What ingredient do you measure exactly even though you eyeball everything else?",
  ],
  [
    "my chatgpt",
    "If you had to show a stranger one thing, would you pick your search history or the titles of your last ten AI chats?",
    "What’s the most embarrassingly specific thing you’ve asked an AI to explain?",
  ],
  [
    "work from home",
    "Working from home taught me the difference between a meeting that could have been an email and a meeting that could have been a nod.",
    "What’s a work-from-home habit you’d be embarrassed to bring back to the office?",
  ],
];
const originals = new Map(
  starters.map(([term, observation, question]) => [
    term,
    { observation, question },
  ]),
);
export const defaults = topics.parse([...originals.keys()]);
const formats = z.enum(["observation", "question", "series"]);
const count = z.int().nonnegative().max(1e10);
export const outcome = z.strictObject({
  postId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  format: formats,
  impressions: count.positive(),
  reposts: count,
  follows: count.nullable(),
});
export const rates = z.array(
  z.strictObject({
    format: formats,
    posts: count,
    impressions: count,
    measuredFollows: count,
    repostsPerThousand: z.number().nonnegative(),
    followsPerThousand: z.number().nonnegative().nullable(),
  }),
);
export function summarize(input) {
  const rows = z.array(outcome).parse(input);
  const perThousand = (n, d) =>
    d ? Number(((1000 * n) / d).toFixed(2)) : null;
  const totals = [];
  for (const format of formats.options) {
    const group = rows.filter((row) => row.format === format);
    if (!group.length) continue;
    const measured = group.filter((row) => row.follows !== null);
    const sum = (list, field) =>
      list.reduce((total, row) => total + row[field], 0);
    const impressions = sum(group, "impressions");
    totals.push({
      format,
      posts: group.length,
      impressions,
      measuredFollows: measured.length,
      repostsPerThousand: perThousand(sum(group, "reposts"), impressions),
      followsPerThousand: perThousand(
        sum(measured, "follows"),
        sum(measured, "impressions"),
      ),
    });
  }
  return rates.parse(totals);
}

const suggestion = z.strictObject({
  format: formats,
  text: z.string().min(1).max(280),
});
const pick = z.strictObject({
  topic: phrase,
  score: count,
  ageMinutes: count,
  reposts: count,
  signalId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
});
const report = z.strictObject({
  action: z.literal("explore"),
  now: instant,
  scanned: count,
  top: count.nullable(),
  picks: z.array(pick).max(3),
  ideas: z.array(suggestion).max(3),
});
export async function explore(client, now, input) {
  const terms = topics.parse(input);
  const query =
    "(" +
    terms.map((term) => '"' + term + '"').join(" OR ") +
    ") lang:en -is:retweet -is:reply";
  const posts = await discover(client, now, [query]);
  const catalog = Object.fromEntries(
    terms.map((term) => [term, { terms: [term] }]),
  );
  // Keep the original neutral prior so website conversions never affect editorial picks.
  const stats = terms.map((topic) => ({ topic, bonus: 3 }));
  const ranked = rankSignals(posts, now, catalog, stats);
  const picks = [];
  for (const { topic, score, ageMinutes, signalId } of ranked) {
    if (score < MIN_SCORE || picks.some((pick) => pick.topic === topic))
      continue;
    const { reposts } = posts.find((post) => post.id === signalId);
    picks.push({ topic, score, ageMinutes, signalId, reposts });
    if (picks.length === 3) break;
  }
  const topic = picks[0]?.topic;
  const ideas = ideasFor(topic);
  return report.parse({
    action: "explore",
    now,
    scanned: posts.length,
    top: picks[0]?.score ?? null,
    picks,
    ideas,
  });
}

export function ideasFor(topic) {
  const ideas = [];
  if (topic) {
    const starter = originals.get(topic);
    if (starter)
      ideas.push({ format: "observation", text: starter.observation });
    ideas.push({
      format: "question",
      text:
        starter?.question ??
        `Today’s topic is “${topic}”. What’s one thing everyone gets wrong until they experience it themselves?`,
    });
    ideas.push({
      format: "series",
      text: `Sounds fake, checks out · ${topic}\n\n[Add one surprising, verified example and its source.]`,
    });
  }
  return ideas;
}
