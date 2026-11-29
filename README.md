# Godo

Godo helps freelancers and small sellers polish their client messages before sending them, on the platforms they already use. It is a browser extension with a small server behind it.

This is the first working slice: **language polish**. You type or grab a rough message, Godo rewrites it clearly, and you insert it back into the page. Godo never sends a message for you.

## What is here

| Folder | What it is |
| --- | --- |
| `extension/` | Chrome extension (side panel). Active on WhatsApp Web, Fiverr, Upwork, LinkedIn and Instagram. |
| `server/` | Small Node server. Holds the AI call and enforces the daily allowance. |
| `e2e/` | Browser test that loads the real extension against the server. |

The extension holds nothing valuable. The AI prompt, the AI key and the usage limits all live on the server.

## Run it

Start the server. Mock mode needs no AI key and only tidies spacing and capitals, so you can try the whole flow:

```bash
cd server
npm install
npm run dev:mock
```

For real polishing, set an Anthropic API key and start it normally:

```bash
cd server
ANTHROPIC_API_KEY=your-key npm start
```

Then load the extension in Chrome:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/` folder.
3. Open one of the five platforms, click the Godo icon, and the panel opens beside the page.

## Server settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Port the server listens on |
| `GODO_MOCK` | off | Set to `1` to run without an AI key |
| `GODO_MODEL` | `claude-opus-5-5` | Claude model used for polishing. `claude-haiku-5-5` is far cheaper per message. |
| `GODO_DAILY_LIMIT` | `20` | Free polishes per install per day |

## Tests

```bash
cd server
npm test
```

```bash
node e2e/run.cjs
```

The second command needs Playwright with Chromium installed.

## Known limits of this slice

- **No accounts yet.** The daily allowance is tied to a random id the extension creates on install, so reinstalling resets it. Real sign-in and one-trial-per-account come next.
- **Usage counts are kept in memory** and reset when the server restarts.
- **The extension points at `http://localhost:8787`.** It needs a hosted server address before anyone else can use it.
- **Insert is tested on a plain text box and a basic rich-text box**, not yet on each platform's real message box.
