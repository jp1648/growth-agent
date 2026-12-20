import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { store } from "../store.mjs";
import { runner, modes } from "./runner.mjs";

const assets = new Map(
  [
    ["/", "index.html"],
    ["/app.js", "app.js"],
    ["/style.css", "style.css"],
  ].map(([url, file]) => [url, readFileSync(new URL(file, import.meta.url))]),
);
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
};

function boot() {
  const env = process.env;
  const kind = modes.parse(env.AGENT_MODE);
  const secret = Buffer.from(
    "Bearer " + z.string().min(32).parse(env.ADMIN_KEY),
  );
  const dir = env.RAILWAY_VOLUME_MOUNT_PATH || env.STATE_DIR;
  if (!dir) throw Error("persistent volume required");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = store(join(dir, kind + ".sqlite"));
  const worker = runner(env, db);
  const timer = setInterval(async () => {
    try {
      const state = worker.status();
      if (
        state.running &&
        !state.busy &&
        (!state.last ||
          Date.parse(state.now) - Date.parse(state.last.now) >= 900000)
      ) {
        await worker.execute({ action: "tick" });
        console.log("scheduled cycle", kind, worker.status().last.action);
      }
    } catch {
      console.error("Scheduled cycle failed");
    }
  }, 30000);
  const server = createServer(async (req, res) => {
    const send = (code, data, type = "application/json") => {
      res.writeHead(code, { ...headers, "Content-Type": type });
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    };
    try {
      if (req.method === "GET" && req.url === "/health") {
        worker.status();
        return send(200, { ok: true, mode: kind });
      }
      if (req.method === "GET" && assets.has(req.url))
        return send(
          200,
          assets.get(req.url),
          req.url === "/"
            ? "text/html; charset=utf-8"
            : req.url === "/app.js"
              ? "text/javascript"
              : "text/css",
        );
      const token = Buffer.from(req.headers.authorization ?? "");
      if (token.length !== secret.length || !timingSafeEqual(token, secret))
        return send(401, { error: "Access key required" });
      if (req.method === "GET" && req.url === "/status")
        return send(200, worker.status());
      if (req.method !== "POST" || req.url !== "/command")
        return send(404, { error: "Unknown route" });
      if (req.headers["content-type"] !== "application/json")
        return send(415, { error: "JSON required" });
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 512) return send(413, { error: "Too large" });
      }
      const result = await worker.execute(JSON.parse(body));
      console.log(
        "operator command",
        kind,
        result.last?.action ?? "idle",
        result.running,
      );
      return send(200, result);
    } catch {
      return send(409, {
        error: "Command refused. Refresh status and inspect the queue.",
      });
    }
  });
  server.listen(Number(env.PORT ?? 8080), "0.0.0.0", () =>
    console.log("Worker ready", kind),
  );
  process.on("SIGTERM", () => {
    clearInterval(timer);
    server.close(() => db.close());
  });
}
try {
  boot();
} catch {
  console.error("Cannot start worker. Check mode, credentials and storage.");
  process.exitCode = 1;
}
