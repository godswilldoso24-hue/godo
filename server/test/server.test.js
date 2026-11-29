import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mockPolish, PolishError } from "../src/polish.js";
import { createServer } from "../src/server.js";
import { createStore } from "../src/store.js";

const DAY = 24 * 60 * 60 * 1000;
let clock = Date.UTC(2026, 0, 1, 12);
let failNext = false;
let server, base, store;

before(async () => {
  const polish = async (text) => {
    if (failNext) { failNext = false; throw new PolishError("ai_error", "boom", 502); }
    return mockPolish(text);
  };
  store = createStore(":memory:");
  server = createServer({ polish, store, limits: { free: 1, full: 2 }, mock: true, now: () => clock });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.close(); store.close(); });

async function call(method, path, { body, token } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
}
const polish = (token, text = "hello") => call("POST", "/v1/polish", { token, body: { text } });

let token;

test("sign-up validates input and starts a 14-day trial", async () => {
  assert.equal((await call("POST", "/v1/signup", { body: { email: "nope", password: "longenough" } })).status, 400);
  assert.equal((await call("POST", "/v1/signup", { body: { email: "ada@example.com", password: "short" } })).status, 400);

  const r = await call("POST", "/v1/signup", { body: { email: " Ada@Example.com ", password: "correct horse" } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.account, { email: "ada@example.com", plan: "trial", trialDaysLeft: 14, dailyLimit: 2, remaining: 2 });
  token = r.body.token;
});

test("the same email cannot sign up twice", async () => {
  const r = await call("POST", "/v1/signup", { body: { email: "ADA@example.com", password: "another pass" } });
  assert.equal(r.status, 409);
});

test("polish needs a valid sign-in", async () => {
  assert.equal((await polish(undefined)).status, 401);
  assert.equal((await polish("made-up-token")).status, 401);
  assert.equal((await call("GET", "/v1/me")).status, 401);
});

test("bad input and failed polishes do not spend allowance", async () => {
  assert.equal((await call("POST", "/v1/polish", { token, body: { text: " " } })).status, 400);
  assert.equal((await call("POST", "/v1/polish", { token, body: { text: "hi", tone: "rude" } })).status, 400);
  assert.equal((await call("POST", "/v1/polish", { token, body: { text: "x".repeat(4001) } })).status, 413);
  failNext = true;
  assert.equal((await polish(token)).status, 502);
  assert.equal((await call("GET", "/v1/me", { token })).body.account.remaining, 2);
});

test("the scam check needs sign-in and does not spend allowance", async () => {
  assert.equal((await call("POST", "/v1/check", { body: { text: "hi" } })).status, 401);
  assert.equal((await call("POST", "/v1/check", { token, body: { text: "" } })).status, 400);
  const r = await call("POST", "/v1/check", { token, body: { text: "Pay the registration fee first" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.level, "high");
  assert.equal((await call("GET", "/v1/me", { token })).body.account.remaining, 2);
});

test("polishes count down and stop at the plan's daily limit", async () => {
  const first = await polish(token, "hello sir  i can do the job");
  assert.equal(first.body.polished, "Hello sir I can do the job.");
  assert.equal(first.body.account.remaining, 1);
  assert.equal((await polish(token)).body.account.remaining, 0);

  const third = await polish(token);
  assert.equal(third.status, 429);
  assert.equal(third.body.error, "limit_reached");
});

test("signing in again gives a new session with the same usage", async () => {
  assert.equal((await call("POST", "/v1/login", { body: { email: "ada@example.com", password: "wrong pass" } })).status, 401);
  assert.equal((await call("POST", "/v1/login", { body: { email: "nobody@example.com", password: "whatever1" } })).status, 401);

  const r = await call("POST", "/v1/login", { body: { email: "ada@example.com", password: "correct horse" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.account.remaining, 0);
  assert.notEqual(r.body.token, token);
});

test("sign-out ends that session only", async () => {
  const other = (await call("POST", "/v1/login", { body: { email: "ada@example.com", password: "correct horse" } })).body.token;
  assert.equal((await call("POST", "/v1/logout", { token: other })).status, 204);
  assert.equal((await call("GET", "/v1/me", { token: other })).status, 401);
  assert.equal((await call("GET", "/v1/me", { token })).status, 200);
});

test("after the trial the account drops to the free limit and keeps working", async () => {
  clock += 13 * DAY;
  let me = (await call("GET", "/v1/me", { token })).body.account;
  assert.deepEqual([me.plan, me.trialDaysLeft, me.remaining], ["trial", 1, 2]);

  clock += 2 * DAY;
  me = (await call("GET", "/v1/me", { token })).body.account;
  assert.deepEqual([me.plan, me.trialDaysLeft, me.dailyLimit], ["free", 0, 1]);
  assert.equal((await polish(token)).status, 200);
  assert.equal((await polish(token)).status, 429);
});

test("repeated wrong passwords are locked out for a while", async () => {
  const attempt = (password) => call("POST", "/v1/login", { body: { email: "ada@example.com", password } });
  for (let i = 0; i < 8; i++) assert.equal((await attempt("wrong pass")).status, 401);
  assert.equal((await attempt("correct horse")).status, 429);
  clock += 16 * 60 * 1000;
  assert.equal((await attempt("correct horse")).status, 200);
});

test("sessions expire after 30 days", async () => {
  clock += 31 * DAY;
  assert.equal((await call("GET", "/v1/me", { token })).status, 401);
});
