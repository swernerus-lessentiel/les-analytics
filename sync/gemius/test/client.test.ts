import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "../src/client.js";

/** A client on a fake clock: sleeping moves the clock; `starts` are the times requests were sent. */
function clocked(minIntervalMs: number, statuses: number[] = []) {
  let now = 1_000_000;
  const starts: number[] = [];
  const sleeps: number[] = [];
  const client = new Client("k", {
    minIntervalMs,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    fetch: async () => {
      starts.push(now);
      now += 300; // the request takes 0.3 s
      const status = statuses.shift() ?? 200;
      return new Response(status === 200 ? "{}" : '{"message":"busy"}', { status });
    },
  });
  return { client, starts, sleeps, advance: (ms: number) => (now += ms) };
}

test("client: at most one request per interval, counted from the previous start", async () => {
  const c = clocked(5000);
  await c.client.post("/a");
  await c.client.post("/b");
  await c.client.post("/c");
  assert.deepEqual(c.starts.map((t) => t - c.starts[0]!), [0, 5000, 10000]);
  assert.deepEqual(c.sleeps, [4700, 4700]);

  c.advance(8000); // the interval has already passed: no wait
  await c.client.post("/d");
  assert.equal(c.sleeps.length, 2);
});

test("client: retries keep the interval too", async () => {
  const c = clocked(5000, [503, 200]);
  await c.client.post("/a"); // 503, back-off 2 s, then the interval's remaining 2.7 s
  assert.deepEqual(c.starts.map((t) => t - c.starts[0]!), [0, 5000]);
  assert.equal(c.client.calls, 2);
});

test("client: interval 0 never waits", async () => {
  const c = clocked(0);
  await c.client.post("/a");
  await c.client.post("/b");
  assert.deepEqual(c.sleeps, []);
});
