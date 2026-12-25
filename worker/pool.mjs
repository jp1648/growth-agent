import { z } from "zod";
import {
  excluded,
  webReviewEnabled,
  safeSource,
  relationship,
  updateHolds,
} from "./intelligence.mjs";
import { enabled } from "./operations.mjs";

const id = z.string().regex(/^[1-9][0-9]{0,19}$/);
const text = z
  .string()
  .trim()
  .min(15)
  .max(240)
  .refine(
    (t) =>
      !/[\p{Cc}\p{Cf}]/u.test(t) &&
      safeSource({
        text: t,
        kind: "original",
        language: "en",
        sensitive: false,
      }),
  );
const row = z.strictObject({
  creatorId: id,
  postId: id,
  topic: z.string().trim().min(1).max(60),
  score: z.number().min(0).max(100),
  reply: z.boolean(),
  engaged: z.boolean(),
});
const rule = z.strictObject({
  cue: z.string().trim().toLowerCase().min(6).max(80),
  draft: text,
});
const input = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("import"),
    campaign: z.string().min(1),
    rows: z.array(row).min(1).max(500),
    rules: z.array(rule).max(20).default([]),
  }),
  z.strictObject({
    action: z.literal("review"),
    creatorId: id,
    postId: id,
    checked: z.literal(true),
    source: z.string().trim().min(15).max(2000),
    draft: text.optional(),
  }),
  z.strictObject({ action: z.literal("skip"), creatorId: id }),
  z.strictObject({ action: z.literal("block"), creatorId: id }),
  z.strictObject({
    action: z.literal("contact"),
    creatorId: id,
    postId: id,
    receipt: id,
  }),
  z.strictObject({ action: z.literal("response"), creatorId: id, receipt: id }),
]);
const hour = 3600000;
// Snowflake time prevents stale seed links from becoming fresh merely by reimport.
const posted = (id) => Number(BigInt(id) >> 22n) + 1288834974657;
export function savedPool(db, key, clock = Date.now) {
  const prefix = "saved:v1:" + key;
  const read = () => db.get(prefix) ?? { rows: [], rules: [], notes: {} };
  const available = (r, now) =>
    r.creatorId !== db.get("owner")?.id && !excluded(db, r.creatorId, now);
  function status(running) {
    const { rows, notes } = read(),
      now = clock();
    const contacts = Object.values(notes).filter((n) => n.receipt);
    const active = !!(
      running &&
      webReviewEnabled(db, key) &&
      !db.get("halted") &&
      db.get("grant")
    );
    const queue = [],
      drafts = [];
    for (const r of rows) {
      const note = notes[r.creatorId];
      if (note?.receipt || note?.skip || !available(r, now)) continue;
      if (note?.expires > now) {
        if (active)
          drafts.push({ ...r, ...note, authorization: "MANUAL_ONLY" });
        continue;
      }
      queue.push({ ...r, at: posted(r.postId) });
    }
    // Prefer recent sources, then rotate through the ranked roster for fresh profile reviews.
    queue.sort(
      (a, b) =>
        Number(b.at > now - 48 * hour) - Number(a.at > now - 48 * hour) ||
        Number(b.reply && b.engaged) - Number(a.reply && a.engaged) ||
        b.score - a.score ||
        a.postId.localeCompare(b.postId),
    );
    const fresh = queue.filter((r) => r.at > now - 48 * hour);
    const older = queue.slice(fresh.length);
    const start = older.length
      ? (Math.floor(now / (24 * hour)) * 8) % older.length
      : 0;
    const picks = [
      ...fresh.slice(0, 6),
      ...older.slice(start),
      ...older.slice(0, start),
      ...fresh.slice(6),
    ].slice(0, 8);
    return {
      total: rows.length,
      active,
      picks,
      drafts,
      contacts: contacts.length,
      responses: contacts.filter((n) => n.response).length,
      receipts: contacts
        .slice()
        .sort((a, b) => b.at - a.at)
        .slice(0, 20),
      skipped: Object.values(notes).filter((n) => n.skip).length,
    };
  }
  function execute(raw, running) {
    const cmd = input.parse(raw),
      now = clock();
    db.transaction(() => {
      enabled(db);
      const data = read(),
        { rows, notes } = data;
      if (cmd.action === "import") {
        if (
          cmd.campaign !== key ||
          rows.length ||
          new Set(cmd.rows.map((r) => r.creatorId)).size !== cmd.rows.length ||
          new Set(cmd.rows.map((r) => r.postId)).size !== cmd.rows.length
        )
          throw Error("Duplicate or wrong campaign");
        db.set(prefix, { rows: cmd.rows, rules: cmd.rules, notes });
        return;
      }
      const creatorId = cmd.creatorId,
        r = rows.find((r) => r.creatorId === creatorId),
        old = notes[creatorId];
      if (!r) throw Error("Unknown creator");
      if (cmd.action === "block") {
        relationship(db, key, { action: "block", creatorId }, now);
        if (!old?.receipt) notes[creatorId] = { skip: true };
      } else if (cmd.action === "response") {
        if (
          !old?.receipt ||
          old.response ||
          posted(cmd.receipt) <= posted(old.receipt) ||
          posted(cmd.receipt) > now ||
          cmd.receipt === old.receipt ||
          Object.values(notes).some(
            (n) => n.response === cmd.receipt || n.receipt === cmd.receipt,
          )
        )
          throw Error("Check response");
        old.response = cmd.receipt;
      } else {
        if (old?.skip || old?.receipt || !available(r, now))
          throw Error("Unavailable");
        if (cmd.action === "skip") notes[creatorId] = { skip: true };
        else {
          if (!running || !webReviewEnabled(db, key) || !db.get("grant"))
            throw Error("Inactive");
          if (cmd.action === "review") {
            const at = posted(cmd.postId);
            const clean = cmd.source
              .replace(/@\w+/g, " ")
              .replace(/#(?=\w)/g, "")
              .replace(/\s+/g, " ")
              .trim();
            if (
              at > now ||
              clean.length < 15 ||
              /\b(?:follow for follow|follow4follow|crypto|casino|forex|giveaway|gambling|pump|onlyfans|engagement pod)\b/i.test(
                clean,
              ) ||
              now - at >= 48 * hour ||
              /…$|\.\.\.$/.test(clean) ||
              !safeSource({
                text: clean,
                kind: "original",
                language: "en",
                sensitive: false,
              }) ||
              rows.some(
                (x) => x.postId === cmd.postId && x.creatorId !== creatorId,
              )
            )
              throw Error("Unusable source");
            const draft =
              cmd.draft ??
              data.rules.find((rule) => clean.toLowerCase().includes(rule.cue))
                ?.draft;
            if (
              !draft ||
              Object.entries(notes).some(
                ([other, n]) =>
                  other !== creatorId &&
                  (n.postId === cmd.postId ||
                    n.draft?.toLowerCase() === draft.toLowerCase()),
              )
            )
              throw Error("Need a distinct reply");
            notes[creatorId] = {
              postId: cmd.postId,
              draft,
              expires: Math.min(at + 48 * hour, now + 12 * hour),
            };
          } else {
            if (
              !old ||
              old.expires <= now ||
              old.postId !== cmd.postId ||
              posted(cmd.receipt) <= posted(cmd.postId) ||
              posted(cmd.receipt) > now ||
              Object.values(notes).some(
                (n) => n.receipt === cmd.receipt || n.response === cmd.receipt,
              )
            )
              throw Error("Check receipt");
            notes[creatorId] = {
              ...old,
              creatorId,
              receipt: cmd.receipt,
              at: now,
            };
            updateHolds(db, now, [creatorId], now + 72 * hour);
          }
        }
      }
      db.set(prefix, data);
    });
  }
  return { status, execute };
}
