const DEFAULT_SERVER = "http://localhost:8787";
const $ = (id) => document.getElementById(id);
const draft = $("draft"), polished = $("polished");

let serverUrl = DEFAULT_SERVER;
let token = null;

// ---------- talking to the server ----------

class SignedOut extends Error {}

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(serverUrl + path, {
      method,
      headers: {
        ...(body && { "content-type": "application/json" }),
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: body && JSON.stringify(body),
    });
  } catch {
    return { ok: false, body: { message: "Godo can't reach its server. Check that it is running." } };
  }
  const data = response.status === 204 ? {} : await response.json();
  if (response.status === 401 && data.error === "signed_out") throw new SignedOut();
  return { ok: response.ok, body: data };
}

// ---------- signed-in / signed-out views ----------

function setStatus(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle("error", isError);
}
const status = (text, isError) => setStatus($("status"), text, isError);

function showAccount(account) {
  const labels = {
    trial: `Trial: ${account.trialDaysLeft} ${account.trialDaysLeft === 1 ? "day" : "days"} left`,
    free: "Free plan",
    paid: "Full plan",
  };
  $("plan").textContent = labels[account.plan];
  $("plan").hidden = false;
  $("allowance").textContent = `${account.remaining} of ${account.dailyLimit} polishes left today`;
  $("who").textContent = account.email;
}

async function showApp(account) {
  showAccount(account);
  $("auth").hidden = true;
  $("app").hidden = false;
  showTab("today");
  const { ok, body } = await api("GET", "/v1/overview");
  if (ok) renderOverview(body);
  // Suggest the platform of the page the user is on for new clients.
  const site = await askPage({ type: "godo:site" });
  if (site?.platform) $("client-platform").value = site.platform;
}

async function showSignIn(message = "") {
  token = null;
  await chrome.storage.local.remove("token");
  $("app").hidden = true;
  $("plan").hidden = true;
  // Do not leave one person's messages on screen for the next sign-in.
  draft.value = "";
  polished.value = "";
  $("result").hidden = true;
  $("suspect").value = "";
  $("verdict").hidden = true;
  renderOverview({ clients: [], moves: [], more: 0 });
  todayStatus("");
  status("");
  $("auth").hidden = false;
  setStatus($("auth-status"), message);
}

// Any call can discover the sign-in has ended; send the user back to sign in.
function guarded(handler) {
  return async (event) => {
    try {
      await handler(event);
    } catch (error) {
      if (!(error instanceof SignedOut)) throw error;
      await showSignIn("Please sign in again.");
    }
  };
}

let creating = true;
function setAuthMode(isCreating) {
  creating = isCreating;
  $("auth-title").textContent = creating ? "Create your Godo account" : "Sign in to Godo";
  $("auth-lead").hidden = !creating;
  $("auth-submit").textContent = creating ? "Create account" : "Sign in";
  $("auth-switch").textContent = creating ? "I already have an account" : "Create a new account";
  $("password").autocomplete = creating ? "new-password" : "current-password";
  setStatus($("auth-status"), "");
}
$("auth-switch").addEventListener("click", () => setAuthMode(!creating));

$("auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("auth-submit").disabled = true;
  setStatus($("auth-status"), creating ? "Creating your account…" : "Signing in…");
  try {
    const { ok, body } = await api("POST", creating ? "/v1/signup" : "/v1/login", {
      email: $("email").value,
      password: $("password").value,
    });
    if (!ok) return setStatus($("auth-status"), body.message, true);
    token = body.token;
    await chrome.storage.local.set({ token });
    $("password").value = "";
    status("");
    await showApp(body.account);
  } finally {
    $("auth-submit").disabled = false;
  }
});

$("signout").addEventListener("click", async () => {
  await api("POST", "/v1/logout").catch(() => {});
  setAuthMode(false);
  await showSignIn();
});

// ---------- talking to the page ----------

// The tab the user is working in. (?tabId= lets automated tests name it directly.)
async function targetTabId() {
  const fromUrl = new URLSearchParams(location.search).get("tabId");
  if (fromUrl) return Number(fromUrl);
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id;
}

async function askPage(message) {
  const tabId = await targetTabId();
  if (tabId === undefined) return null;
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return null; // Godo is not active on this page
  }
}

const UNSUPPORTED = "Godo can't reach this page. Open WhatsApp Web, Fiverr, Upwork, LinkedIn or Instagram, or refresh the tab.";

$("grab").addEventListener("click", async () => {
  const reply = await askPage({ type: "godo:grab" });
  if (!reply) return status(UNSUPPORTED, true);
  if (!reply.text) return status("Click into the message box on the page and type something first.", true);
  draft.value = reply.text;
  status("Grabbed your message from the page.");
});

$("polish").addEventListener("click", guarded(async () => {
  const text = draft.value.trim();
  if (!text) return status("Type a message to polish first.", true);

  $("polish").disabled = true;
  status("Polishing…");
  try {
    const { ok, body } = await api("POST", "/v1/polish", { text, tone: $("tone").value });
    if (body.account) showAccount(body.account);
    if (!ok) return status(body.message ?? "Godo could not polish this message.", true);

    polished.value = body.polished;
    $("result").hidden = false;
    status(body.mock ? "Demo mode: the AI is not connected, so this is only a basic tidy-up." : "Done. Edit it if you like.");
  } finally {
    $("polish").disabled = false;
  }
}));

$("insert").addEventListener("click", guarded(async () => {
  const reply = await askPage({ type: "godo:insert", text: polished.value });
  if (!reply) return status(UNSUPPORTED, true);
  if (!reply.ok) return status("Click into the message box on the page first, then insert.", true);
  status(`Inserted. Read it over, then send it yourself.${await noteContact()}`);
}));

$("copy").addEventListener("click", guarded(async () => {
  await navigator.clipboard.writeText(polished.value);
  status(`Copied.${await noteContact()}`);
}));

// ---------- tabs ----------

function showTab(name) {
  for (const tab of ["today", "polish", "check"]) {
    $(`tab-${tab}`).setAttribute("aria-selected", String(tab === name));
    $(`view-${tab}`).hidden = tab !== name;
  }
}
$("tab-today").addEventListener("click", () => showTab("today"));
$("tab-polish").addEventListener("click", () => showTab("polish"));
$("tab-check").addEventListener("click", () => showTab("check"));

// ---------- today: briefing and clients ----------

const todayStatus = (text, isError) => setStatus($("today-status"), text, isError);
const STATUS_LABELS = { quiet: "Nothing needed", waiting: "Waiting for their reply", reply: "I need to reply" };
const followUpDraft = (name) =>
  `Hi ${name}, I wanted to follow up on my last message. Is there anything else you need from me to move forward?`;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function renderOverview({ clients, moves, more }) {
  $("moves").replaceChildren(...moves.map((move) => {
    const isReply = move.kind === "reply";
    const detail = isReply
      ? `${move.platform} · they are waiting for you`
      : `${move.platform} · quiet for ${move.daysQuiet} days`;
    const button = el("button", { type: "button", className: "primary" }, isReply ? "Write reply" : "Write follow-up");
    button.addEventListener("click", () => {
      $("for-client").value = String(move.clientId);
      if (!isReply && !draft.value.trim()) draft.value = followUpDraft(move.name);
      showTab("polish");
      draft.focus();
    });
    return el("li", { className: "move" },
      el("strong", {}, `${isReply ? "Reply to" : "Follow up with"} ${move.name}`),
      el("p", { className: "muted" }, detail),
      button);
  }));
  $("moves-empty").textContent =
    moves.length ? (more ? `And ${more} more after these.` : "")
    : clients.length ? "Nothing needs you today."
    : "Add the clients you are talking to, and Godo will tell you each day who needs a message.";

  $("clients").replaceChildren(...clients.map((client) => {
    const select = el("select", { ariaLabel: `Status for ${client.name}` },
      ...Object.entries(STATUS_LABELS).map(([value, label]) => el("option", { value }, label)));
    select.value = client.status;
    select.addEventListener("change", guarded(() =>
      changeClients("POST", `/v1/clients/${client.id}`, { status: select.value })));
    const remove = el("button", { type: "button", className: "link" }, "Remove");
    remove.addEventListener("click", guarded(() => changeClients("DELETE", `/v1/clients/${client.id}`)));
    return el("li", {},
      el("div", { className: "head" }, el("strong", {}, client.name), el("span", { className: "muted small" }, client.platform)),
      ...(client.note ? [el("p", { className: "muted" }, client.note)] : []),
      select,
      remove);
  }));

  const chosen = $("for-client").value;
  $("for-client").replaceChildren(
    el("option", { value: "" }, "No one in particular"),
    ...clients.map((c) => el("option", { value: String(c.id) }, `${c.name} (${c.platform})`)));
  if (clients.some((c) => String(c.id) === chosen)) $("for-client").value = chosen;
}

// Every client change returns the fresh list and briefing.
async function changeClients(method, path, body) {
  const result = await api(method, path, body);
  if (result.ok) {
    renderOverview(result.body);
    todayStatus("");
  } else {
    todayStatus(result.body.message ?? "Godo could not save that.", true);
  }
  return result.ok;
}

$("client-form").addEventListener("submit", guarded(async (event) => {
  event.preventDefault();
  const added = await changeClients("POST", "/v1/clients", {
    name: $("client-name").value,
    note: $("client-note").value,
    platform: $("client-platform").value,
  });
  if (added) {
    $("client-name").value = "";
    $("client-note").value = "";
  }
}));

// After the user has used a message for a client, note that they were contacted.
async function noteContact() {
  const id = $("for-client").value;
  if (!id) return "";
  const { ok, body } = await api("POST", `/v1/clients/${id}/contacted`);
  if (!ok) return "";
  renderOverview(body);
  return " Godo noted that you contacted them.";
}

// ---------- scam check ----------

const checkStatus = (text, isError) => setStatus($("check-status"), text, isError);
const VERDICTS = {
  none: "No common warning signs found.",
  careful: "Be careful with this one.",
  high: "High risk. This looks like a scam.",
};

$("grab-check").addEventListener("click", async () => {
  const reply = await askPage({ type: "godo:grab" });
  if (!reply) return checkStatus(UNSUPPORTED, true);
  if (!reply.text) return checkStatus("Select the job post or message on the page first, then grab it.", true);
  $("suspect").value = reply.text;
  checkStatus("Grabbed the text from the page.");
});

$("check").addEventListener("click", guarded(async () => {
  const text = $("suspect").value.trim();
  if (!text) return checkStatus("Paste a job post or message to check first.", true);

  $("check").disabled = true;
  checkStatus("Checking…");
  try {
    const { ok, body } = await api("POST", "/v1/check", { text });
    if (!ok) return checkStatus(body.message ?? "Godo could not check this.", true);

    $("verdict-level").textContent = VERDICTS[body.level];
    $("verdict-level").className = `verdict ${body.level}`;
    $("verdict-flags").replaceChildren(...body.flags.map((flag) => {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = flag.title;
      item.append(title, flag.why);
      return item;
    }));
    $("verdict").hidden = false;
    checkStatus("");
  } finally {
    $("check").disabled = false;
  }
}));

// ---------- pin tip ----------

(async () => {
  const [{ isOnToolbar }, { pinTipHidden }] = await Promise.all([
    chrome.action.getUserSettings(),
    chrome.storage.local.get("pinTipHidden"),
  ]);
  $("pin-tip").hidden = isOnToolbar || Boolean(pinTipHidden);
})();
$("pin-tip-close").addEventListener("click", async () => {
  $("pin-tip").hidden = true;
  await chrome.storage.local.set({ pinTipHidden: true });
});

// ---------- start ----------

(async () => {
  const stored = await chrome.storage.local.get(["token", "serverUrl"]);
  serverUrl = stored.serverUrl ?? DEFAULT_SERVER;
  token = stored.token ?? null;
  if (!token) return showSignIn();
  try {
    const { ok, body } = await api("GET", "/v1/me");
    if (ok) return await showApp(body.account);
    // Server unreachable: keep the sign-in, and say why nothing loaded.
    $("auth").hidden = false;
    setAuthMode(false);
    setStatus($("auth-status"), body.message, true);
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    setAuthMode(false);
    await showSignIn("Please sign in again.");
  }
})();
