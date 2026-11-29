import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mockPolish, PolishError } from "../src/polish.js";
import { createServer } from "../src/server.js";
import { createUsageTracker } from "../src/usage.js";

const ID = "test-install-0001";
let clock = Date.UTC(2026, 0, 1, 12);
let failNext = false;
let server, base;

before(async () => {
  const polish = async (text, tone) => {
    if (failNext) { failNext = false; throw new PolishError("ai_error", "boom", 502); }
    return mockPolish(text, tone);
  };
  server = createServer({ polish, usage: createUsageTracker({ dailyLimit: 2, now: () => clock }), mock: true });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const post = (body) =>
  fetch(`${base}/v1/polish`, { method: "POST", body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));

test("health reports mock mode", async () => {
  const r = await fetch(`${base}/health`).then((r) => r.json());
  assert.deepEqual(r, { ok: true, mock: true });
});

test("rejects bad input without spending allowance", async () => {
  assert.equal((await post({ text: "hi" })).status, 400);
  assert.equal((await post({ text: "  ", installId: ID })).status, 400);
  assert.equal((await post({ text: "hi", installId: ID, tone: "rude" })).status, 400);
  assert.equal((await post({ text: "x".repeat(4001), installId: ID })).status, 413);
});

test("a failed polish is refunded", async () => {
  failNext = true;
  assert.equal((await post({ text: "hello", installId: ID })).status, 502);
});

test("polishes, counts down, then stops at the daily limit", async () => {
  const first = await post({ text: "hello sir  i can do the job", installId: ID });
  assert.equal(first.status, 200);
  assert.equal(first.body.polished, "Hello sir I can do the job.");
  assert.equal(first.body.remaining, 1);

  assert.equal((await post({ text: "second", installId: ID })).body.remaining, 0);

  const third = await post({ text: "third", installId: ID });
  assert.equal(third.status, 429);
  assert.equal(third.body.error, "limit_reached");

  // Another install has its own allowance.
  assert.equal((await post({ text: "hi", installId: "other-install-02" })).status, 200);
});

test("allowance refills the next day", async () => {
  clock += 24 * 60 * 60 * 1000;
  assert.equal((await post({ text: "new day", installId: ID })).status, 200);
});
