import { test } from "node:test";
import assert from "node:assert/strict";
import { replay, replayReport, scoreWindow } from "./distribution.mjs";

const now = "2026-02-01T05:00:00Z";
function fixture() {
  const post = (id, h, likes, gain) => ({
    id,
    createdAt: "2026-02-01T0" + h + ":00:00Z",
    observedAt: now,
    counts: { likes, reposts: 0, replies: 0 },
    outcome: {
      at: "2026-02-02T05:00:00Z",
      counts: { likes: likes + gain, reposts: 0, replies: 0 },
    },
  });
  return {
    version: 1,
    kind: "trajectory",
    windows: [{ now, items: [post("a", 4, 3, 3), post("b", 2, 5, 12)] }],
  };
}
test("opportunity replay separates archived followers and future labels from decision features", () => {
  const input = fixture();
  const before = scoreWindow(input.windows[0].items, now, "trajectory");
  const r = replay(input, { a: 5, b: 200 });
  assert.equal(r.methods.newest.gainShare, 25);
  assert.equal(r.methods.engagement.gainShare, 100);
  assert.equal(r.methods.velocity.gainShare, 25);
  assert.equal(r.methods.random.gainShare, 62.5);
  assert.equal(r.methods.random.precisionAt1, 50);
  assert.equal(r.methods.followers.precisionAt1, 100);
  assert.equal(r.methods.keywords, null);
  assert.equal(replay(input, { a: 7 }).methods.followers, null);
  const other = replay(input, { a: 300, b: 1 });
  assert.equal(other.methods.followers.precisionAt1, 0);
  assert.deepEqual(other.methods.distribution, r.methods.distribution);
  input.windows[0].items.reverse();
  assert.deepEqual(replay(input, { a: 5, b: 200 }), r);
  input.windows[0].items[0].outcome.counts.likes = 5;
  assert.deepEqual(
    scoreWindow(input.windows[0].items, now, "trajectory"),
    before,
  );
  assert.equal(replay(input).methods.engagement.gainShare, 0);
  assert.throws(() => replayReport.parse({ ...r, raw: "private" }));
});
test("reject malformed horizons, future snapshots and unmeasured inputs", () => {
  const bad = fixture();
  bad.windows[0].items[0].previous = {
    at: now,
    likes: 3,
    reposts: 0,
    replies: 0,
  };
  assert.throws(() => replay(bad));
  const future = fixture();
  future.windows[0].items[0].observedAt = "2026-02-02T01:00:00Z";
  assert.throws(() => replay(future));
  assert.throws(() => replay(fixture(), { b: -1 }));
});
