import { readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { contracts, failure, request, scenario } from "./contracts.mjs";
import { mockClients } from "./clients.mjs";
import { cycle, store } from "./engine.mjs";
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const print = (x) => console.log(JSON.stringify(x, null, 2));
let db;
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "schemas") {
    print(
      Object.fromEntries(
        Object.entries(contracts).map(([k, v]) => [k, z.toJSONSchema(v)]),
      ),
    );
  } else if (args.length === 2 && args[0] === "replay") {
    const steps = scenario.parse(read(args[1]));
    db = store();
    let clients;
    const reports = [];
    for (const step of steps) {
      if (step.feed) clients = mockClients(step.feed);
      reports.push(await cycle(step.request, clients, db));
    }
    print(reports);
  } else {
    if (args.length !== 2) throw Error("USAGE");
    const input = request.parse(read(args[0]));
    const clients = mockClients(read(args[1]));
    const dir = new URL("./.growth/", import.meta.url);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    db = store(fileURLToPath(new URL("mock.sqlite", dir)));
    print(await cycle(input, clients, db));
  }
} catch (e) {
  const known = failure.safeParse({ error: e.message });
  print(
    known.success
      ? known.data
      : {
          error:
            e instanceof z.ZodError ||
            e instanceof SyntaxError ||
            e.code === "ENOENT"
              ? "INVALID_INPUT"
              : "STATE_FAILURE",
        },
  );
  process.exitCode = 1;
} finally {
  db?.close();
}
