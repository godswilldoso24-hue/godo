// End-to-end check: loads the real extension in Chromium against the server in
// mock mode, and drives grab -> polish -> insert on a stand-in page.
// Run with: node e2e/run.cjs   (needs Playwright with Chromium installed)
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

const root = path.resolve(__dirname, "..");
const PAGE = `<!doctype html><title>stand-in chat</title>
<p id="post">You are hired! Kindly pay the registration fee and message me on Telegram.</p>
<div id="rich" contenteditable="true" style="border:1px solid;min-height:40px"></div>
<textarea id="plain"></textarea>`;

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "godo-e2e-"));
  const dbFile = path.join(profile, "godo.db");
  const server = spawn("node", ["src/server.js"], {
    cwd: path.join(root, "server"),
    env: { ...process.env, GODO_MOCK: "1", GODO_FREE_LIMIT: "1", GODO_FULL_LIMIT: "2", GODO_DB: dbFile },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve) => server.stdout.once("data", resolve));

  const ext = path.join(root, "extension");
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  try {
    // Serve the stand-in page at a supported address so the content script loads.
    await context.route("https://www.linkedin.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: PAGE }));

    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const extensionId = new URL(worker.url()).host;

    // First install opens the welcome page, which shows how to pin Godo.
    const welcome = context.pages().find((p) => p.url().endsWith("/welcome.html")) ??
      (await context.waitForEvent("page", (p) => p.url().endsWith("/welcome.html")));
    await welcome.waitForFunction(() => /pin Godo/.test(document.getElementById("pin-state").textContent));
    console.log("ok  welcome page opens on install");

    const chat = await context.newPage();
    await chat.goto("https://www.linkedin.com/messaging/");
    await chat.bringToFront();
    const tabId = await worker.evaluate(async () =>
      (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tabId=${tabId}`);

    // A new install starts signed out; create an account.
    await panel.waitForSelector("#auth:not([hidden])");
    await panel.click("#pin-tip-close"); // shown because Godo is not pinned yet
    await panel.fill("#email", "ada@example.com");
    await panel.fill("#password", "correct horse");
    await panel.click("#auth-submit");
    await panel.waitForSelector("#app:not([hidden])");
    assert.equal(await panel.textContent("#plan"), "Trial: 14 days left");
    console.log("ok  sign-up starts the 14-day trial");

    // Today tab: starts empty, suggests the platform of the open page, and takes a client.
    await panel.waitForFunction(() => /Add the clients/.test(document.getElementById("moves-empty").textContent));
    assert.equal(await panel.inputValue("#client-platform"), "LinkedIn");
    await panel.fill("#client-name", "Sara");
    await panel.fill("#client-note", "wants the logo by Friday");
    await panel.click("#client-form button[type=submit]");
    await panel.waitForSelector("#clients li");
    assert.equal(await panel.textContent("#moves-empty"), "Nothing needs you today.");
    await panel.click("#client-form button[type=submit]"); // empty name: the browser blocks it
    await panel.fill("#client-name", "Sara");
    await panel.click("#client-form button[type=submit]");
    await panel.waitForFunction(() => /already in your list/.test(document.getElementById("today-status").textContent));
    await panel.fill("#client-name", "");

    // Marking that Sara is waiting on us makes her today's move, which leads into Polish.
    await panel.selectOption("#clients li select", "reply");
    await panel.waitForSelector("#moves li");
    assert.equal(await panel.textContent("#moves li strong"), "Reply to Sara");
    await panel.click("#moves li button");
    await panel.waitForSelector("#view-polish:not([hidden])");
    assert.equal(await panel.locator("#for-client option:checked").textContent(), "Sara (LinkedIn)");
    console.log("ok  today tab: add a client, see the move, jump to polish");

    for (const field of ["#rich", "#plain"]) {
      await chat.bringToFront();
      await chat.click(field);
      await chat.keyboard.type("hello sir  i can do this job");

      await panel.bringToFront();
      await panel.click("#grab");
      await panel.waitForFunction(() => /Grabbed/.test(document.getElementById("status").textContent));
      assert.equal(await panel.inputValue("#draft"), "hello sir  i can do this job");
      await panel.click("#polish");
      // Wait on the status line: on the second pass the previous result is still showing.
      await panel.waitForFunction(() => /Demo mode/.test(document.getElementById("status").textContent));
      assert.equal(await panel.inputValue("#polished"), "Hello sir I can do this job.");

      await panel.click("#insert");
      await panel.waitForFunction(() => /Inserted.*noted that you contacted/.test(document.getElementById("status").textContent));
      const got = await chat.$eval(field, (el) => ("value" in el ? el.value : el.innerText));
      assert.equal(got.trim(), "Hello sir I can do this job.", `${field} holds the polished text`);
      console.log(`ok  grab, polish and insert on ${field}`);
    }

    assert.equal(await panel.textContent("#allowance"), "0 of 2 polishes left today");

    // Using a message for Sara cleared her move and set her to "waiting for their reply".
    await panel.click("#tab-today");
    assert.equal(await panel.locator("#moves li").count(), 0);
    assert.equal(await panel.inputValue("#clients li select"), "waiting");
    console.log("ok  inserting a message for a client updates the briefing");

    // Scam check: select a suspicious post on the page, grab it, check it.
    await chat.bringToFront();
    await chat.locator("#post").selectText();
    await panel.bringToFront();
    await panel.click("#tab-check");
    await panel.click("#grab-check");
    await panel.waitForFunction(() => /registration fee/.test(document.getElementById("suspect").value));
    await panel.click("#check");
    await panel.waitForSelector("#verdict:not([hidden])");
    assert.match(await panel.textContent("#verdict-level"), /High risk/);
    assert.equal(await panel.locator("#verdict-flags li").count(), 2);
    await panel.fill("#suspect", "We need a logo for our bakery. Budget is $150, paid by milestone.");
    await panel.click("#check");
    await panel.waitForFunction(() => /No common warning signs/.test(document.getElementById("verdict-level").textContent));
    assert.equal(await panel.textContent("#allowance"), "0 of 2 polishes left today");
    console.log("ok  scam check flags a scam, passes a normal post, and costs no allowance");

    await panel.click("#tab-polish");
    await panel.click("#polish");
    await panel.waitForFunction(() => /used today's polishes/.test(document.getElementById("status").textContent));
    console.log("ok  daily limit is enforced by the server");

    // Signing out and back in keeps the account's usage; a wrong password is refused.
    await panel.click("#signout");
    await panel.waitForSelector("#auth:not([hidden])");
    await panel.fill("#email", "ada@example.com");
    await panel.fill("#password", "wrong password");
    await panel.click("#auth-submit");
    await panel.waitForFunction(() => /not right/.test(document.getElementById("auth-status").textContent));
    await panel.fill("#password", "correct horse");
    await panel.click("#auth-submit");
    await panel.waitForSelector("#app:not([hidden])");
    assert.equal(await panel.textContent("#allowance"), "0 of 2 polishes left today");

    // Reopening the panel stays signed in.
    await panel.reload();
    await panel.waitForSelector("#app:not([hidden])");
    assert.equal(await panel.textContent("#who"), "ada@example.com");
    await panel.waitForSelector("#clients li");
    assert.equal(await panel.textContent("#clients li strong"), "Sara", "clients are still there after reopening");
    assert.equal(await panel.isHidden("#pin-tip"), true, "a hidden pin tip stays hidden");
    console.log("ok  sign-out, sign-in and staying signed in");
  } finally {
    await context.close();
    server.kill();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exit(1); });
