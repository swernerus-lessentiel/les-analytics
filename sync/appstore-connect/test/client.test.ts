import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { ApiError, Client, RateLimited } from "../src/client.js";
import { testCredentials } from "./sim.js";

function fakeFetch(responses: (() => Response)[], seen: { url: string; auth: string | null }[] = []): typeof fetch {
  return async (input, init) => {
    seen.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next();
  };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers });
const noSleep = async () => {};

test("team key token: ES256, kid, issuer, audience, 15 minutes", async () => {
  const client = new Client(testCredentials("issuer-1"), fakeFetch([]), noSleep);
  const token = await client.bearer();
  assert.deepEqual(decodeProtectedHeader(token), { alg: "ES256", kid: "TESTKEY", typ: "JWT" });
  const claims = decodeJwt(token);
  assert.equal(claims.iss, "issuer-1");
  assert.equal(claims.aud, "appstoreconnect-v1");
  assert.equal(claims.sub, undefined);
  assert.equal(claims.exp! - claims.iat!, 900);
  assert.equal(await client.bearer(), token, "token reused while valid");
});

test("individual key token: sub=user, no issuer", async () => {
  const claims = decodeJwt(await new Client(testCredentials(null), fakeFetch([]), noSleep).bearer());
  assert.equal(claims.sub, "user");
  assert.equal(claims.iss, undefined);
});

test("getAll follows links.next, sending the query only on the first page", async () => {
  const seen: { url: string; auth: string | null }[] = [];
  const client = new Client(
    testCredentials(),
    fakeFetch(
      [
        json(200, { data: [{ id: "1", attributes: {} }], links: { next: "https://api.appstoreconnect.apple.com/v1/x?cursor=1&filter=a" } }),
        json(200, { data: [{ id: "2", attributes: {} }], links: {} }),
      ],
      seen,
    ),
    noSleep,
  );
  const items = await client.getAll("/x", { filter: "a" });
  assert.deepEqual(items.map((i) => i.id), ["1", "2"]);
  assert.equal(seen[0]!.url, "https://api.appstoreconnect.apple.com/v1/x?filter=a");
  assert.equal(seen[1]!.url, "https://api.appstoreconnect.apple.com/v1/x?cursor=1&filter=a");
  assert.ok(seen.every((s) => s.auth?.startsWith("Bearer ")));
});

test("server errors are retried", async () => {
  const client = new Client(testCredentials(), fakeFetch([json(503, {}), json(500, {}), json(200, { data: [] })]), noSleep);
  assert.deepEqual(await client.request("GET", "/x"), { data: [] });
  assert.equal(client.calls, 3);
});

test("a persistent 429 raises RateLimited with Apple's limit detail", async () => {
  const limited = json(429, { errors: [] }, { "x-rate-limit": "user-hour-lim:3600;user-hour-rem:0;" });
  const client = new Client(testCredentials(), fakeFetch(Array(5).fill(limited)), noSleep);
  await assert.rejects(client.request("GET", "/x"), (err: Error) => err instanceof RateLimited && /user-hour-rem:0/.test(err.message));
});

test("client errors are not retried and carry Apple's error detail", async () => {
  const client = new Client(
    testCredentials(),
    fakeFetch([json(403, { errors: [{ code: "FORBIDDEN_ERROR", detail: "role not allowed" }] })]),
    noSleep,
  );
  await assert.rejects(client.request("POST", "/x", { body: {} }), (err: Error) =>
    err instanceof ApiError && !(err instanceof RateLimited) && /FORBIDDEN_ERROR: role not allowed/.test(err.message));
  assert.equal(client.calls, 1);
});
