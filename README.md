# Godo

Godo helps freelancers and small sellers polish their client messages before sending them, on the platforms they already use. It is a browser extension with a small server behind it.

What works so far:

- **Language polish.** You type or grab a rough message, Godo rewrites it clearly, and you insert it back into the page. Godo never sends a message for you.
- **Today.** You keep a list of the clients you are talking to, across all platforms. Each day Godo shows up to three moves: clients waiting on your reply, and clients who have been quiet for three days since you last wrote. Using a polished message for a client updates this automatically.
- **Scam check.** Paste or grab a job post or message, and Godo lists common warning signs: upfront fees, requests for codes or bank details, overpayment tricks, moving off the platform and more. It runs on fixed rules, so it needs no AI and costs nothing per use.
- **Accounts.** People create an account with an email and password. A new account gets 14 days of the full version, then drops to the free plan and keeps working.
- **Daily limits.** Each plan has a daily number of polishes, counted on the server and saved, so it survives restarts and sign-outs.

## What is here

| Folder | What it is |
| --- | --- |
| `extension/` | Chrome extension (side panel). Active on WhatsApp Web, Fiverr, Upwork, LinkedIn and Instagram. |
| `server/` | Small Node server. Holds the AI call, the accounts and the daily limits. |
| `e2e/` | Browser test that loads the real extension against the server. |

The extension holds nothing valuable. The AI prompt, the AI key, the accounts and the usage limits all live on the server.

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
| `GODO_FREE_LIMIT` | `10` | Polishes per day on the free plan |
| `GODO_FULL_LIMIT` | `100` | Polishes per day during the trial and on the paid plan |
| `GODO_TRIAL_DAYS` | `14` | Length of the trial for a new account |
| `GODO_FOLLOW_UP_DAYS` | `3` | Quiet days before Godo suggests a follow-up |
| `GODO_DB` | `data/godo.db` | Where accounts and usage are saved (a SQLite file) |

The server needs Node 22.13 or newer, for its built-in SQLite.

## Tests

```bash
cd server
npm test
```

```bash
node e2e/run.cjs
```

The second command needs Playwright with Chromium installed.

## Publishing to the Chrome Web Store

Not done yet. Before the extension can be listed:

1. **Host the server** at a public HTTPS address.
2. **Point the extension at it:** change `DEFAULT_SERVER` in `extension/panel.js` and `host_permissions` in `extension/manifest.json` from `http://localhost:8787` to that address.
3. **Finish the privacy policy** in `docs/privacy-policy.md` and publish it at a public link. The store requires one because Godo handles message text and email addresses.
4. **Build the upload file:**

   ```bash
   ./scripts/package.sh
   ```

5. **Upload** `dist/godo-extension-<version>.zip` in the Chrome Web Store developer dashboard and submit it for review.

Chrome does not allow an extension to pin itself to the toolbar. Godo opens a welcome page on first install that shows how to pin it and confirms once it is pinned, and the panel shows a tip until then.

## How accounts are protected

- Passwords are stored salted and hashed (scrypt), never as plain text.
- The browser holds a sign-in token; the database holds only a hash of it. Sign-ins last 30 days.
- Eight wrong passwords for one email lock sign-in for that email for 15 minutes.

## Known limits

- **Emails are not verified.** Nothing checks that an email is real, so someone can start a new trial with a made-up address. Email verification and one-trial-per-platform-account are the fix.
- **No password reset yet.** That also needs the server to send email.
- **No way to pay yet.** The paid plan exists in the server, but nothing sets it.
- **The extension points at `http://localhost:8787`.** It needs a hosted server address, served over HTTPS, before anyone else can use it.
- **Insert is tested on a plain text box and a basic rich-text box**, not yet on each platform's real message box.
- **The client list is filled in by hand.** Godo does not yet read conversations to learn who your clients are or notice when they reply; you add clients and set "I need to reply" yourself.
- **The briefing shows when you open the panel.** There are no notifications yet.
- **The scam check only knows its rules.** It works on English text and can miss a scam that uses different wording, or flag an honest message that happens to match.
- **The database is a file on the server's disk.** A host that wipes the disk on restart (many free plans do) would lose every account. Use a host with a persistent disk, or move to a hosted database first.
- **The real AI call has not been run.** Everything so far was tested in mock mode.
