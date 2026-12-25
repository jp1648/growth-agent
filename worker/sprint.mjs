import { client as transport } from "./clients.mjs";
import { operations, discoveryEnabled } from "./operations.mjs";
import { z } from "zod";

const hour = 3600000;
const day = 24 * hour;
const standard = [1, 6, 24, 72, 144];
const counts = z
  .strictObject({
    start: z.int(),
    joins: z.int().nonnegative(),
    matches: z.int().nonnegative(),
  })
  .refine((x) => x.matches <= x.joins);
const tokens = (text) => new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? []);
function similarity(a, b) {
  const x = tokens(a),
    y = tokens(b);
  return (
    [...x].filter((w) => y.has(w)).length /
    Math.max(1, Math.min(x.size, y.size))
  );
}
export function friendly(text) {
  const body = text.normalize("NFKC").toLowerCase();
  return !/[@#]|\b(?:idiot|stupid|losers?|hate|kill|attack|doxx?|scam|troll|nsfw|dm me|nudes?|sexy|sex|kids?|teens?|children|underage|fool|moron|asshole|damn|hell|crap|sucks?|bitch|bastard|piss|jerk|shut up|fight|shame|guaranteed|limited time|act now|must try|go viral)\b|f[u*]ck|sh[i*]t|!!/i.test(
    body,
  );
}
export function shortlist(ideas, history, product) {
  const accepted = [];
  for (const idea of ideas) {
    const t = idea.text;
    if (
      !friendly(t) ||
      [...history, ...accepted].some(
        (p) => similarity(t, p.body ?? p.text) >= 0.73,
      )
    )
      continue;
    const reasons = [];
    if (t.includes("?")) reasons.push("question");
    if (/\b(you|your|we|us)\b/i.test(t)) reasons.push("direct invitation");
    if (t.toLowerCase().includes(product.toLowerCase()))
      reasons.push("product named");
    if (t.length <= 140) reasons.push("concise");
    if (!reasons.length) continue;
    accepted.push({ ...idea, reasons });
  }
  return accepted
    .sort((a, b) => b.reasons.length - a.reasons.length)
    .slice(0, 3);
}

// Narrow interface deliberately has no publish, reply, or approval capability.
export function sprint(
  env,
  db,
  { read, scan, measure, create, insights, connected = () => read().connected },
  clock = Date.now,
) {
  if (!env.SPRINT_START_UTC) return null;
  const start = Date.parse(z.iso.datetime().parse(env.SPRINT_START_UTC));
  const end = start + 14 * day;
  const c = read().campaign;
  if (!c?.tracked) throw Error("Campaign tracking required");
  const key = "sprint:" + c.key + ":" + start;
  const limit = Number(env.X_BUDGET_CENTS);
  const state = () =>
    db.get(key) ?? {
      paused: false,
      attempts: {},
      failures: {},
      ideas: [],
      progress: null,
    };
  const save = (patch) => db.set(key, { ...state(), ...patch });
  const live = () =>
    !db.get("halted") &&
    clock() >= start &&
    clock() < end &&
    !state().paused &&
    connected();
  let busy = false;
  function status() {
    const s = state();
    return {
      start,
      end,
      limit,
      goal: c.goal ?? 10000,
      paused: s.paused,
      running: live(),
      busy,
      progress: s.progress,
      ideas: s.ideas,
      issues: Object.keys(s.failures),
      updated: s.updated,
    };
  }
  async function attempt(job, interval, work) {
    const now = clock();
    const previous = state();
    if (!live() || now - (previous.attempts[job] ?? -Infinity) < interval)
      return;
    save({ attempts: { ...previous.attempts, [job]: now } });
    try {
      const result = await work();
      const failures = state().failures;
      delete failures[job];
      save({ ...result, failures, updated: clock() });
    } catch {
      save({ failures: { ...state().failures, [job]: now } });
    }
  }
  async function tick() {
    if (busy || !live() || read().busy) return;
    busy = true;
    try {
      await attempt("progress", hour / 4, async () => {
        const res = await transport(env, "analytics")(
          c.site + "campaign/progress",
          {
            headers: { Authorization: "Bearer " + env.ATTRIBUTION_KEY },
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          },
        );
        if (!res.ok) throw Error("Progress unavailable");
        const data = counts.parse(await res.json());
        if (data.start !== start) throw Error("Wrong measurement window");
        return { progress: { ...data, at: clock() } };
      });
      const remaining = () => limit - (db.get("spent") ?? 0);
      const current = read();
      const hold =
        current.draft?.scheduledAt &&
        !current.draft.attempted &&
        current.draft.expires > clock()
          ? 21
          : 0;
      const posts = current.posts.filter(
        (p) => p.postId && p.attempted >= start,
      );
      for (const post of posts) {
        if (remaining() <= hold || !live()) break;
        const age = clock() - post.attempted;
        if (age >= 7 * day - hour) continue;
        const checkpoints =
          c.scanCents && remaining() > 43
            ? [0.25, 1, 3, 6, 24, 72, 144, 166]
            : standard;
        const due = checkpoints.filter((n) => age >= n * hour).at(-1);
        if (!due || (post.measured ?? 0) >= post.attempted + due * hour)
          continue;
        await attempt("metrics " + post.postId, hour / 4, async () => {
          await measure(post.postId);
        });
      }
      if (c.distribution && insights && remaining() >= 22)
        await attempt("account", day, async () => {
          await insights();
        });
      if (discoveryEnabled(env)) {
        const scanCost = c.scanCents ?? 5;
        const cadence = (c.scanCents ? 8 : 12) * hour;
        const afford = () => {
          const ops = operations(db, env, clock());
          return (
            remaining() >= 21 + scanCost &&
            (!c.scanCents || ops.todayCents + scanCost <= ops.dailyTargetCents)
          );
        };
        if (afford())
          await attempt("discovery", cadence, async () => {
            const focus = c.distribution
              ? c.strategy[
                  Math.floor((clock() - start) / cadence) % c.strategy.length
                ].topic
              : undefined;
            const snapshot = await scan(focus);
            return {
              focus,
              follow: snapshot?.last?.picks?.length ? clock() + hour / 6 : null,
            };
          });
        const follow = state().follow;
        if (
          follow &&
          clock() >= follow &&
          clock() - follow < hour / 6 &&
          afford()
        ) {
          await attempt("momentum", c.scanCents ? day : hour, async () => {
            save({ follow: null });
            await scan(state().focus);
          });
        }
      }
      await attempt("creative", day, async () => {
        const ranked = read().campaign.strategy;
        const number = Math.floor((clock() - start) / day);
        // Rotate through every audience initially and reserve every third day for exploration.
        const order = state().order ?? ranked.map((r) => r.topic);
        const underTest =
          number < order.length
            ? order[number]
            : number % 3 === 0
              ? order[Math.floor(number / 3) % order.length]
              : null;
        const pick = ranked.find((r) => r.topic === underTest) ?? ranked[0];
        const slot = read().campaign.distribution?.series[0];
        const ideas = await create(
          slot?.audience ?? pick.topic,
          number,
          slot?.name,
        );
        const best = shortlist(ideas, posts, c.name);
        if (!best.length) throw Error("No acceptable drafts");
        return { ideas: best, order, creativeAt: clock() };
      });
    } finally {
      busy = false;
    }
  }
  return { status, tick, pause: (paused) => save({ paused }) };
}
