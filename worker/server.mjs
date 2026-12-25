import { savedPool } from "./pool.mjs";
import { stop, operations, discoveryEnabled } from "./operations.mjs";
import { sprint } from "./sprint.mjs";
import { accountManager } from "./account.mjs";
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
  const reviewOnly = env.AGENT_MODE === "review";
  const managed = reviewOnly || env.AGENT_MODE === "managed";
  const kind = modes.parse(managed ? "shadow" : env.AGENT_MODE);
  const secret = Buffer.from(
    "Bearer " + z.string().min(32).parse(env.ADMIN_KEY),
  );
  const dir = env.RAILWAY_VOLUME_MOUNT_PATH || env.STATE_DIR;
  if (!dir) throw Error("persistent volume required");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = store(join(dir, kind + ".sqlite"));
  const worker = runner({ ...env, AGENT_MODE: kind }, db);
  const manager = managed ? accountManager(env, db) : null;
  const plan = manager
    ? sprint(env, db, {
        read: manager.status,
        connected: manager.connected,
        measure: (postId) => manager.execute({ action: "measure", postId }),
        create: manager.create,
        insights: () => manager.execute({ action: "insights" }),
        scan: (audience) =>
          worker.execute({ action: "scan", ...(audience ? { audience } : {}) }),
      })
    : null;
  if (plan) db.set("running", false);
  const pool = plan ? savedPool(db, manager.status().campaign.key) : null;
  const status = () => ({
    paidDiscovery: discoveryEnabled(env),
    pool: pool?.status(plan.status().running) ?? null,
    reviewOnly,
    sprint: plan?.status() ?? null,
    ops: operations(db, env, Date.now()),
    ...worker.status(),
    management: manager?.status() ?? null,
  });
  const timer = setInterval(async () => {
    try {
      if (db.get("halted")) return;
      if (plan) {
        if (!reviewOnly) await manager.dispatch(() => plan.status().running);
        await plan.tick();
        return;
      }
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
        return send(200, { ok: true, mode: managed ? env.AGENT_MODE : kind });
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
      if (
        manager &&
        req.method === "GET" &&
        req.url.startsWith("/oauth/callback?")
      ) {
        if (db.get("halted")) return send(409, { error: "Halted" });
        const cookie = req.headers.cookie?.match(
          /(?:^|; *)__Host-xstate=([A-Za-z0-9_-]+)/,
        )?.[1];
        let location = "/#connection-failed";
        try {
          await manager.finish(
            new URLSearchParams(req.url.slice(req.url.indexOf("?") + 1)),
            cookie,
          );
          location = "/#connected";
        } catch {}
        res.writeHead(303, {
          ...headers,
          Location: location,
          "Set-Cookie":
            "__Host-xstate=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",
        });
        return res.end();
      }
      const token = Buffer.from(req.headers.authorization ?? "");
      if (token.length !== secret.length || !timingSafeEqual(token, secret))
        return send(401, { error: "Access key required" });
      if (req.method === "GET" && req.url === "/status")
        return send(200, status());
      if (
        req.method !== "POST" ||
        !(
          req.url === "/command" ||
          (pool && req.url === "/pool") ||
          (manager && ["/account", "/oauth/start"].includes(req.url))
        )
      )
        return send(404, { error: "Unknown route" });
      if (req.headers["content-type"] !== "application/json")
        return send(415, { error: "JSON required" });
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > (req.url === "/pool" ? 131072 : 4096))
          return send(413, { error: "Too large" });
      }
      if (req.url === "/pool") {
        pool.execute(JSON.parse(body), plan.status().running);
        return send(200, status());
      }
      if (req.url === "/command") {
        const control = JSON.parse(body);
        if (
          !discoveryEnabled(env) &&
          ["scan", "mentions"].includes(control.action)
        )
          return send(409, { error: "Paid discovery disabled" });
        if (["halt", "resume"].includes(control.action)) {
          z.strictObject({ action: z.enum(["halt", "resume"]) }).parse(control);
          stop(db, control.action === "halt", Date.now());
          return send(200, status());
        }
      }
      if (
        db.get("halted") &&
        !(
          req.url === "/account" &&
          ["disconnect", "discard", "relationship"].includes(
            JSON.parse(body).action,
          )
        )
      )
        throw Error("Halted");
      if (req.url === "/oauth/start") {
        const { url, cookie } = manager.begin();
        res.setHeader(
          "Set-Cookie",
          "__Host-xstate=" +
            cookie +
            "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600",
        );
        return send(200, { url });
      }
      if (req.url === "/account") {
        const command = JSON.parse(body);
        if (
          reviewOnly &&
          ["schedule", "publish", "feature", "unfeature"].includes(
            command.action,
          )
        )
          throw Error("Review only");
        if (command.action === "schedule" && !plan?.status().running)
          throw Error("Inactive");
        await manager.execute(command);
        return send(200, status());
      }
      const command = JSON.parse(body);
      if (plan) {
        if (command.action === "pause" || command.action === "start") {
          z.strictObject({ action: z.enum(["pause", "start"]) }).parse(command);
          plan.pause(command.action === "pause");
          return send(200, status());
        }
        if (command.action !== "scan" && command.action !== "mentions")
          throw Error("Scheduled campaign");
      }
      const result = await worker.execute(command);
      console.log(
        "operator command",
        kind,
        result.last?.action ?? "idle",
        result.running,
      );
      return send(200, status());
    } catch {
      return send(409, {
        error: "Command refused. Refresh status and inspect the queue.",
      });
    }
  });
  server.listen(Number(env.PORT ?? 8080), "0.0.0.0", () =>
    console.log("Worker ready", kind, server.address().port),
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
