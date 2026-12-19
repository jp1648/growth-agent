import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { evaluate, archive } from "./evaluate.mjs";

const fields = ["bestSharePct", "winnerPct", "avgGain"];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const local = (path) => new URL(path, import.meta.url);
export function comparisons({ methods }) {
  return fields.map((metric) => {
    const [name, score] = Object.entries(methods)
      .filter(([k]) => k !== "agent")
      .map(([k, v]) => [k, v[metric]])
      .sort((a, b) => b[1] - a[1])[0];
    return {
      metric,
      benchmark: name,
      score,
      agent: methods.agent[metric],
      passed: methods.agent[metric] > score,
    };
  });
}
export function verifyBaseline(r, b) {
  for (const [k, v] of Object.entries(b))
    if (k !== "methods" && r[k] !== v) throw Error("sample drift: " + k);
  for (const [name, m] of Object.entries(b.methods)) {
    const check = r.methods[name === "agent" ? "original" : name];
    if (!check || fields.some((k) => m[k] !== check[k]))
      throw Error("benchmark drift: " + name);
  }
}
function reserved(post) {
  return (
    createHash("sha256")
      .update("group:" + post.id)
      .digest("hex")[0] >= "c"
  );
}
export function run(dir, write = false) {
  const checks = {};
  for (const sample of ["mixed", "1", "2", "3", "4", "5", "text"]) {
    const input = archive.parse(read(join(dir, sample + ".json")));
    const all = evaluate(input);
    verifyBaseline(all, read(local("baseline/" + sample + ".json")));
    const later = input.windows.filter((w) =>
      input.kind === "text" ? w.now >= "2023-02-01" : w.items.every(reserved),
    );
    const validation = evaluate({ ...input, windows: later });
    const { kind, windows } = input;
    const priorCount = windows
      .flatMap((w) => w.items)
      .filter((x) => x.previous).length;
    const single =
      kind === "trajectory"
        ? evaluate({
            ...input,
            windows: windows.map((w) => ({
              ...w,
              items: w.items.map(({ previous, ...post }) => post),
            })),
          }).methods.agent
        : null;
    checks[sample] = {
      priorCount,
      single,
      validation,
      allChecks: comparisons(all),
      validationChecks: comparisons(validation),
    };
    const path = local("results/" + sample + ".json");
    if (write) writeFileSync(path, JSON.stringify(all, null, 2) + "\n");
    else if (!isDeepStrictEqual(all, read(path)))
      throw Error("stale report: " + sample);
  }
  const audit = local("results/audit.json");
  if (write) writeFileSync(audit, JSON.stringify(checks, null, 2) + "\n");
  else if (!isDeepStrictEqual(checks, read(audit))) throw Error("stale audit");
  return checks;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const checks = run(
    process.argv[2] || ".history-data",
    process.argv.includes("--write"),
  );
  for (const field of ["allChecks", "validationChecks"]) {
    const rows = Object.entries(checks).flatMap(([sample, r]) =>
      r[field].map((x) => ({ sample, ...x })),
    );
    const misses = rows.filter((r) => !r.passed);
    console.log(
      JSON.stringify({
        field,
        total: rows.length,
        passed: rows.length - misses.length,
        misses,
      }),
    );
    if (misses.length) process.exitCode = 1;
  }
}
