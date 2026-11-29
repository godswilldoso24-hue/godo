import http from "node:http";
import { fileURLToPath } from "node:url";
import { createPolisher, mockPolish, PolishError, TONES } from "./polish.js";
import { createUsageTracker } from "./usage.js";

const MAX_BODY_BYTES = 20_000;
const MAX_TEXT_CHARS = 4_000;
const INSTALL_ID = /^[A-Za-z0-9-]{8,64}$/;

function send(res, status, body, origin) {
  const headers = { "content-type": "application/json; charset=utf-8" };
  // Only the extension calls this API from a browser.
  if (origin?.startsWith("chrome-extension://")) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "content-type";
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
    if (size > MAX_BODY_BYTES) throw new PolishError("too_long", "This message is too long.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PolishError("bad_request", "The request was not valid JSON.", 400);
  }
}

export function createServer({ polish, usage, mock = false }) {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const { pathname } = new URL(req.url, "http://localhost");
    try {
      if (req.method === "OPTIONS") return send(res, 204, undefined, origin);

      if (req.method === "GET" && pathname === "/health") {
        return send(res, 200, { ok: true, mock }, origin);
      }

      if (req.method === "POST" && pathname === "/v1/polish") {
        const body = await readJson(req);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        const tone = body.tone ?? "professional";
        const installId = body.installId;

        if (typeof installId !== "string" || !INSTALL_ID.test(installId)) {
          throw new PolishError("bad_request", "Missing or invalid install id.", 400);
        }
        if (!text) throw new PolishError("bad_request", "There is no message to polish.", 400);
        if (text.length > MAX_TEXT_CHARS) {
          throw new PolishError("too_long", `Messages can be up to ${MAX_TEXT_CHARS} characters.`, 413);
        }
        if (!Object.hasOwn(TONES, tone)) throw new PolishError("bad_request", "Unknown tone.", 400);

        if (!usage.tryConsume(installId)) {
          return send(res, 429, {
            error: "limit_reached",
            message: "You have used today's free polishes. They refill tomorrow.",
            remaining: 0,
            resetsAt: usage.resetsAt(),
          }, origin);
        }

        let polished;
        try {
          polished = await polish(text, tone);
        } catch (error) {
          usage.refund(installId); // a failed polish should not cost the user one
          throw error;
        }
        return send(res, 200, { polished, remaining: usage.remaining(installId), mock }, origin);
      }

      send(res, 404, { error: "not_found", message: "Not found." }, origin);
    } catch (error) {
      if (error instanceof PolishError) {
        return send(res, error.status, { error: error.code, message: error.message }, origin);
      }
      console.error(error);
      send(res, 500, { error: "server_error", message: "Something went wrong on the server." }, origin);
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mock = process.env.GODO_MOCK === "1";
  const port = Number(process.env.PORT ?? 8787);
  const dailyLimit = Number(process.env.GODO_DAILY_LIMIT ?? 20);
  const model = process.env.GODO_MODEL ?? "claude-opus-5-5";
  const polish = mock ? mockPolish : createPolisher({ model });
  createServer({ polish, usage: createUsageTracker({ dailyLimit }), mock }).listen(port, () => {
    console.log(`Godo server on http://localhost:${port} (${mock ? "mock mode, no AI" : `model ${model}`}, ${dailyLimit} polishes a day)`);
  });
}
