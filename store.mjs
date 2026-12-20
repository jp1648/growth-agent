import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { instant, record } from "./contracts.mjs";
import { fingerprint } from "./planner.mjs";

const savedState = z.strictObject({
  now: instant.nullable(),
  rows: z.array(record),
});

export function store(file = ":memory:") {
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, value TEXT NOT NULL)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  const setting = db.prepare("SELECT value FROM settings WHERE key=?");
  const save = db.prepare("INSERT OR REPLACE INTO settings VALUES (?,?)");
  const read = db.prepare("SELECT value FROM state WHERE id=1");
  const write = db.prepare("INSERT OR REPLACE INTO state VALUES (1,?)");

  function snapshot() {
    const saved = read.get();
    if (!saved) return { now: null, rows: [] };
    try {
      const state = savedState.parse(JSON.parse(saved.value));
      for (const { draft } of state.rows) {
        if (fingerprint(draft) !== draft.id) throw Error("Draft mismatch");
      }
      return state;
    } catch (cause) {
      throw Error("STATE_FAILURE", { cause });
    }
  }

  return {
    snapshot,
    get(key) {
      const row = setting.get(key);
      return row && JSON.parse(row.value);
    },
    set(key, value) {
      save.run(key, JSON.stringify(value));
    },
    close: () => db.close(),
    transaction(update) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const state = snapshot();
        const result = update(state);
        write.run(JSON.stringify(state));
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
