import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildBriefing } from "../src/briefing.js";
import { mockPolish } from "../src/polish.js";
import { createServer } from "../src/server.js";
import { createStore } from "../src/store.js";

const DAY = 24 * 60 * 60 * 1000;
let clock = Date.UTC(2026, 0, 1, 9);
let server, base, store, ada, ben;

before(async () => {
  store = createStore(":memory:");
  server = createServer({ polish: mockPolish, store, limits: { free: 5, full: 5 }, mock: true, now: () => clock });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
  const signup = (email) => call("POST", "/v1/signup", { body: { email, password: "correct horse" } }).then((r) => r.body.token);
  ada = await signup("ada@example.com");
  ben = await signup("ben@example.com");
});
after(() => { server.close(); store.close(); });

async function call(method, path, { body, token } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
const add = (token, name, platform = "Upwork", note) => call("POST", "/v1/clients", { token, body: { name, platform, note } });
const idOf = (overview, name) => overview.clients.find((c) => c.name === name).id;

test("briefing rules: replies first, then follow-ups by longest quiet, capped at three", () => {
  const now = 100 * DAY;
  const c = (id, status, since, last) => ({ id, name: `c${id}`, platform: "Upwork", status, status_since: since * DAY, last_contact_at: last === null ? null : last * DAY });
  const { moves, more } = buildBriefing([
    c(1, "waiting", 98, 98),  // quiet 2 days: too soon
    c(2, "waiting", 97, 97),  // quiet 3 days
    c(3, "waiting", 90, 90),  // quiet 10 days
    c(4, "reply", 99, 95),
    c(5, "reply", 96, null),  // waiting on the user longest
    c(6, "quiet", 50, 50),
  ], now);
  assert.deepEqual(moves.map((m) => [m.kind, m.clientId, m.daysQuiet]), [
    ["reply", 5, undefined], ["reply", 4, undefined], ["follow_up", 3, 10],
  ]);
  assert.equal(more, 1);
});

test("clients need a sign-in and valid input", async () => {
  assert.equal((await call("GET", "/v1/overview")).status, 401);
  assert.equal((await add(ada, "  ")).status, 400);
  assert.equal((await add(ada, "Sara", "MySpace")).status, 400);
  assert.equal((await add(ada, "Sara", "Upwork", "x".repeat(201))).status, 400);
});

test("adding clients; the same name can exist on two platforms but not twice on one", async () => {
  const r = await add(ada, " Sara ", "Upwork", "wants the logo by Friday");
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.clients.map(({ id, ...rest }) => rest), [{ name: "Sara", platform: "Upwork", note: "wants the logo by Friday", status: "quiet" }]);
  assert.deepEqual(r.body.moves, []);

  assert.equal((await add(ada, "Sara", "Upwork")).status, 409);
  assert.equal((await add(ada, "Sara", "WhatsApp")).status, 201);
  assert.equal((await add(ada, "Tunde", "Fiverr")).status, 201);
});

test("a contacted client becomes a follow-up after three quiet days", async () => {
  let o = (await call("GET", "/v1/overview", { token: ada })).body;
  const tunde = idOf(o, "Tunde");
  o = (await call("POST", `/v1/clients/${tunde}/contacted`, { token: ada })).body;
  assert.equal(o.clients.find((c) => c.id === tunde).status, "waiting");
  assert.deepEqual(o.moves, []);

  clock += 2 * DAY;
  assert.deepEqual((await call("GET", "/v1/overview", { token: ada })).body.moves, []);
  clock += 1 * DAY;
  o = (await call("GET", "/v1/overview", { token: ada })).body;
  assert.deepEqual(o.moves, [{ kind: "follow_up", clientId: tunde, name: "Tunde", platform: "Fiverr", daysQuiet: 3 }]);

  // Following up resets the clock.
  o = (await call("POST", `/v1/clients/${tunde}/contacted`, { token: ada })).body;
  assert.deepEqual(o.moves, []);
});

test("a client waiting on the user shows up straight away; 'quiet' clears it", async () => {
  let o = (await call("GET", "/v1/overview", { token: ada })).body;
  const sara = o.clients.find((c) => c.name === "Sara" && c.platform === "Upwork").id;
  o = (await call("POST", `/v1/clients/${sara}`, { token: ada, body: { status: "reply" } })).body;
  assert.deepEqual(o.moves, [{ kind: "reply", clientId: sara, name: "Sara", platform: "Upwork" }]);

  assert.equal((await call("POST", `/v1/clients/${sara}`, { token: ada, body: { status: "gone" } })).status, 400);
  o = (await call("POST", `/v1/clients/${sara}`, { token: ada, body: { status: "quiet" } })).body;
  assert.deepEqual(o.moves, []);
});

test("one account cannot see or change another account's clients", async () => {
  const mine = (await call("GET", "/v1/overview", { token: ada })).body;
  const sara = mine.clients[0].id;
  assert.deepEqual((await call("GET", "/v1/overview", { token: ben })).body.clients, []);
  assert.equal((await call("POST", `/v1/clients/${sara}`, { token: ben, body: { status: "reply" } })).status, 404);
  assert.equal((await call("POST", `/v1/clients/${sara}/contacted`, { token: ben })).status, 404);
  assert.equal((await call("DELETE", `/v1/clients/${sara}`, { token: ben })).status, 404);
  assert.deepEqual((await call("GET", "/v1/overview", { token: ada })).body, mine);
});

test("removing a client", async () => {
  let o = (await call("GET", "/v1/overview", { token: ada })).body;
  const tunde = idOf(o, "Tunde");
  o = (await call("DELETE", `/v1/clients/${tunde}`, { token: ada })).body;
  assert.equal(o.clients.some((c) => c.name === "Tunde"), false);
  assert.equal((await call("DELETE", `/v1/clients/${tunde}`, { token: ada })).status, 404);
  assert.equal((await call("GET", "/v1/clients/abc", { token: ada })).status, 404);
});
