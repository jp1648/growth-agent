// A symbol cannot be injected through environment variables or dashboard input.
// A test or replay supplies all three boundaries together. No network fallback.
import { z } from "zod";
const injected = Symbol("transports");
const channel = z.enum(["x", "model", "analytics"]);
const event = z.strictObject({
  service: channel,
  method: z.enum(["GET", "POST", "PUT", "DELETE"]),
  path: z.string().startsWith("/"),
  status: z.int().min(200).max(599),
  data: z.json(),
});
export function offline(env, clients) {
  const parsed = z
    .strictObject(
      Object.fromEntries(
        channel.options.map((k) => [
          k,
          z.custom((f) => typeof f === "function"),
        ]),
      ),
    )
    .parse(clients);
  return { ...env, [injected]: parsed };
}
export function replay(env, events) {
  const queue = z.array(event).parse(events);
  let index = 0;
  const connect =
    (service) =>
    async (url, options = {}) => {
      const current = queue[index];
      const { pathname, search } = new URL(url);
      if (
        !current ||
        current.service !== service ||
        current.path !== pathname + search ||
        current.method !== (options.method ?? "GET")
      )
        throw Error("Unexpected replay request");
      index++;
      return new Response(
        current.status === 204 ? null : JSON.stringify(current.data),
        {
          status: current.status,
          headers: { "content-type": "application/json" },
        },
      );
    };
  return {
    env: offline(
      env,
      Object.fromEntries(channel.options.map((k) => [k, connect(k)])),
    ),
    remaining: () => queue.length - index,
  };
}
export function client(env, service) {
  channel.parse(service);
  if (env[injected]) return env[injected][service];
  if (["simulation", "historical_replay"].includes(env.AGENT_MODE))
    return async () => {
      throw Error("Offline only");
    };
  return (url, options) => globalThis.fetch(url, options);
}
