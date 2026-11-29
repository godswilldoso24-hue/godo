import http from "node:http";
import { fileURLToPath } from "node:url";
import { checkText } from "./check.js";
import { hashPassword, hashToken, newSessionToken, verifyPassword } from "./auth.js";
import { createPolisher, mockPolish, PolishError as ApiError, TONES } from "./polish.js";
import { createStore } from "./store.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_MS = 30 * DAY_MS;
const MAX_BODY_BYTES = 20_000;
const MAX_TEXT_CHARS = 4_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FAILED_SIGN_INS = 8;
const FAILED_SIGN_IN_WINDOW_MS = 15 * 60 * 1000;

function send(res, status, body, origin) {
  const headers = { "content-type": "application/json; charset=utf-8" };
  // Only the extension calls this API from a browser.
  if (origin?.startsWith("chrome-extension://")) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "content-type, authorization";
    headers["access-control-allow-methods"] = "POST, GET, OPTIONS";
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

export function createServer({ polish, store, limits, trialDays = 14, mock = false, now = () => Date.now() }) {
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
      const route = routes[`${req.method} ${pathname}`];
      if (!route) return send(res, 404, { error: "not_found", message: "Not found." }, origin);
      const [status, body] = await route(req);
      send(res, status, body, origin);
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
  const mock = env.GODO_MOCK === "1";
  const port = Number(env.PORT ?? 8787);
  const model = env.GODO_MODEL ?? "claude-opus-5-5";
  const limits = { free: Number(env.GODO_FREE_LIMIT ?? 10), full: Number(env.GODO_FULL_LIMIT ?? 100) };
  const store = createStore(env.GODO_DB ?? "data/godo.db");
  const polish = mock ? mockPolish : createPolisher({ model });
  createServer({ polish, store, limits, trialDays: Number(env.GODO_TRIAL_DAYS ?? 14), mock }).listen(port, () => {
    console.log(`Godo server on http://localhost:${port} (${mock ? "mock mode, no AI" : `model ${model}`}; free ${limits.free}/day, trial and paid ${limits.full}/day)`);
  });
}
