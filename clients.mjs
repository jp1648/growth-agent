import * as c from "./contracts.mjs";
export function mockClients(input) {
  const data = c.fixture.parse(input);
  const calls = [];
  const metrics = new Map(
    data.results.map((result) => [result.postId, result.metrics]),
  );
  return {
    kind: "mock",
    calls,
    async search(query) {
      c.discovery.parse(query);
      return structuredClone(data.signals);
    },
    async publish(request) {
      const { idempotencyKey } = c.publish.parse(request);
      calls.push(request);
      return { idempotencyKey, postId: "mock_" + idempotencyKey.slice(0, 16) };
    },
    async measure(input) {
      const { postId } = c.measurement.parse(input);
      return metrics.get(postId) ?? null;
    },
  };
}
