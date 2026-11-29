import http from "node:http";
import { fileURLToPath } from "node:url";
import { buildBriefing } from "./briefing.js";
import { checkText } from "./check.js";
import { hashPassword, hashToken, newSessionToken, verifyPassword } from "./auth.js";
import { createPolisher, mockPolish, PolishError as ApiError, TONES } from "./polish.js";
import { createStore } from "./store.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_MS = 30 * DAY_MS;
const MAX_BODY_BYTES = 20_000;
const MAX_TEXT_CHARS = 4_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLATFORMS = ["WhatsApp", "Fiverr", "Upwork", "LinkedIn", "Instagram", "Other"];
const CLIENT_STATUSES = ["quiet", "waiting", "reply"];
const MAX_CLIENTS = 500;
const MAX_FAILED_SIGN_INS = 8;
const FAILED_SIGN_IN_WINDOW_MS = 15 * 60 * 1000;

function send(res, status, body, origin) {
  const headers = { "content-type": "application/json; charset=utf-8" };
  // Only the extension calls this API from a browser.
  if (origin?.startsWith("chrome-extension://")) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "content-type, authorization";
    headers["access-control-allow-methods"] = "POST, GET, DELETE, OPTIONS";
    headers.vary = "origin";
  }
  res.writeHead(status, headers);
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ApiError("too_long", "This request is too large.", 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object") return body;
  } catch { /* fall through */ }
  throw new ApiError("bad_request", "The request was not valid JSON.", 400);
}

export function createServer({ polish, store, limits, trialDays = 14, followUpDays = 3, mock = false, now = () => Date.now() }) {
  const utcDay = () => new Date(now()).toISOString().slice(0, 10);
  const failedSignIns = new Map(); // email -> { count, resetAt }

  // What the extension shows about the signed-in user.
  function account(user) {
    const plan = user.paid ? "paid" : now() < user.trial_ends_at ? "trial" : "free";
    const dailyLimit = plan === "free" ? limits.free : limits.full;
    return {
      email: user.email,
      plan,
      trialDaysLeft: plan === "trial" ? Math.ceil((user.trial_ends_at - now()) / DAY_MS) : 0,
      dailyLimit,
      remaining: Math.max(0, dailyLimit - store.used(user.id, utcDay())),
    };
  }

  function credentials(body) {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!EMAIL.test(email) || email.length > 254) throw new ApiError("bad_request", "Enter a valid email address.", 400);
    return { email, password };
  }

  function startSession(user) {
    const token = newSessionToken();
    store.createSession(hashToken(token), user.id, now() + SESSION_MS, now());
    return { token, account: account(user) };
  }

  function bearer(req) {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    return match ? match[1] : null;
  }

  function requireUser(req) {
    const token = bearer(req);
    const user = token && store.userBySession(hashToken(token), now());
    if (!user) throw new ApiError("signed_out", "Please sign in again.", 401);
    return user;
  }

  // The client list plus today's briefing: everything the Today tab shows.
  function overview(user) {
    const clients = store.clients(user.id);
    const { moves, more } = buildBriefing(clients, now(), followUpDays);
    return {
      clients: clients.map(({ id, name, platform, note, status }) => ({ id, name, platform, note, status })),
      moves,
      more,
    };
  }

  const notFound = () => new ApiError("not_found", "That client no longer exists.", 404);

  // Routes for one client: /v1/clients/<id> and /v1/clients/<id>/contacted
  async function clientRoute(req, id, action) {
    const user = requireUser(req);
    if (req.method === "POST" && action === "contacted") {
      if (!store.markContacted(user.id, id, now())) throw notFound();
    } else if (req.method === "POST" && !action) {
      const { status } = await readJson(req);
      if (!CLIENT_STATUSES.includes(status)) throw new ApiError("bad_request", "Unknown status.", 400);
      if (!store.setClientStatus(user.id, id, status, now())) throw notFound();
    } else if (req.method === "DELETE" && !action) {
      if (!store.deleteClient(user.id, id)) throw notFound();
    } else {
      return null;
    }
    return [200, overview(user)];
  }

  const routes = {
    "GET /health": async () => [200, { ok: true, mock }],

    "POST /v1/signup": async (req) => {
      const { email, password } = credentials(await readJson(req));
      if (password.length < 8 || password.length > 200) {
        throw new ApiError("bad_request", "Use a password of at least 8 characters.", 400);
      }
      const user = store.createUser(email, await hashPassword(password), now() + trialDays * DAY_MS, now());
      if (!user) throw new ApiError("email_taken", "This email already has an account. Sign in instead.", 409);
      return [201, startSession(user)];
    },

    "POST /v1/login": async (req) => {
      const { email, password } = credentials(await readJson(req));
      const failures = failedSignIns.get(email);
      if (failures && failures.resetAt <= now()) failedSignIns.delete(email);
      else if (failures?.count >= MAX_FAILED_SIGN_INS) {
        throw new ApiError("too_many_attempts", "Too many attempts. Try again in a few minutes.", 429);
      }
      const user = store.userByEmail(email);
      if (!user || !(await verifyPassword(password, user.password_hash))) {
        const entry = failedSignIns.get(email) ?? { count: 0, resetAt: now() + FAILED_SIGN_IN_WINDOW_MS };
        entry.count += 1;
        failedSignIns.set(email, entry);
        throw new ApiError("wrong_credentials", "That email or password is not right.", 401);
      }
      failedSignIns.delete(email);
      return [200, startSession(user)];
    },

    "POST /v1/logout": async (req) => {
      const token = bearer(req);
      if (token) store.deleteSession(hashToken(token));
      return [204, undefined];
    },

    "GET /v1/me": async (req) => [200, { account: account(requireUser(req)) }],

    "GET /v1/overview": async (req) => [200, overview(requireUser(req))],

    "POST /v1/clients": async (req) => {
      const user = requireUser(req);
      const body = await readJson(req);
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const note = typeof body.note === "string" ? body.note.trim() : "";
      if (!name || name.length > 80) throw new ApiError("bad_request", "Give the client a name of up to 80 characters.", 400);
      if (note.length > 200) throw new ApiError("bad_request", "Keep the note under 200 characters.", 400);
      if (!PLATFORMS.includes(body.platform)) throw new ApiError("bad_request", "Unknown platform.", 400);
      if (store.clientCount(user.id) >= MAX_CLIENTS) {
        throw new ApiError("too_many", `You can keep up to ${MAX_CLIENTS} clients.`, 409);
      }
      if (!store.addClient(user.id, name, body.platform, note, now())) {
        throw new ApiError("duplicate", `${name} on ${body.platform} is already in your list.`, 409);
      }
      return [201, overview(user)];
    },

    // Rule-based, so it costs nothing to run and does not use the daily allowance.
    "POST /v1/check": async (req) => {
      requireUser(req);
      const body = await readJson(req);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) throw new ApiError("bad_request", "There is nothing to check.", 400);
      return [200, checkText(text)];
    },

    "POST /v1/polish": async (req) => {
      const user = requireUser(req);
      const body = await readJson(req);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const tone = body.tone ?? "professional";
      if (!text) throw new ApiError("bad_request", "There is no message to polish.", 400);
      if (text.length > MAX_TEXT_CHARS) {
        throw new ApiError("too_long", `Messages can be up to ${MAX_TEXT_CHARS} characters.`, 413);
      }
      if (typeof tone !== "string" || !Object.hasOwn(TONES, tone)) throw new ApiError("bad_request", "Unknown tone.", 400);

      const day = utcDay();
      const { plan, dailyLimit } = account(user);
      if (!store.tryConsume(user.id, day, dailyLimit)) {
        const message = plan === "free"
          ? "You have used today's free polishes. They refill tomorrow."
          : "You have used today's polishes. They refill tomorrow.";
        return [429, { error: "limit_reached", message, account: account(user) }];
      }
      let polished;
      try {
        polished = await polish(text, tone);
      } catch (error) {
        store.refund(user.id, day); // a failed polish should not cost the user one
        throw error;
      }
      return [200, { polished, mock, account: account(user) }];
    },
  };

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    try {
      if (req.method === "OPTIONS") return send(res, 204, undefined, origin);
      const { pathname } = new URL(req.url, "http://localhost");
      const client = /^\/v1\/clients\/(\d{1,15})(?:\/(contacted))?$/.exec(pathname);
      const route = routes[`${req.method} ${pathname}`];
      const result = client ? await clientRoute(req, Number(client[1]), client[2]) : route ? await route(req) : null;
      if (!result) return send(res, 404, { error: "not_found", message: "Not found." }, origin);
      send(res, result[0], result[1], origin);
    } catch (error) {
      if (error instanceof ApiError) {
        return send(res, error.status, { error: error.code, message: error.message }, origin);
      }
      console.error(error);
      send(res, 500, { error: "server_error", message: "Something went wrong on the server." }, origin);
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const mock = env.GODO_MOCK === "1" || process.argv.includes("--mock");
  const port = Number(env.PORT ?? 8787);
  const model = env.GODO_MODEL ?? "claude-opus-5-5";
  const limits = { free: Number(env.GODO_FREE_LIMIT ?? 10), full: Number(env.GODO_FULL_LIMIT ?? 100) };
  const store = createStore(env.GODO_DB ?? "data/godo.db");
  const polish = mock ? mockPolish : createPolisher({ model });
  createServer({ polish, store, limits, trialDays: Number(env.GODO_TRIAL_DAYS ?? 14), followUpDays: Number(env.GODO_FOLLOW_UP_DAYS ?? 3), mock }).listen(port, () => {
    console.log(`Godo server on http://localhost:${port} (${mock ? "mock mode, no AI" : `model ${model}`}; free ${limits.free}/day, trial and paid ${limits.full}/day)`);
  });
}
