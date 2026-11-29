const DEFAULT_SERVER = "http://localhost:8787";
const $ = (id) => document.getElementById(id);
const draft = $("draft"), polished = $("polished"), statusEl = $("status");

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}

function showAllowance(remaining) {
  $("allowance").textContent = `${remaining} left today`;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(["installId", "serverUrl"]);
  if (!stored.installId) {
    stored.installId = crypto.randomUUID();
    await chrome.storage.local.set({ installId: stored.installId });
  }
  return { installId: stored.installId, serverUrl: stored.serverUrl ?? DEFAULT_SERVER };
}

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
  if (!reply) return setStatus(UNSUPPORTED, true);
  if (!reply.text) return setStatus("Click into the message box on the page and type something first.", true);
  draft.value = reply.text;
  setStatus("Grabbed your message from the page.");
});

$("polish").addEventListener("click", async () => {
  const text = draft.value.trim();
  if (!text) return setStatus("Type a message to polish first.", true);

  const button = $("polish");
  button.disabled = true;
  setStatus("Polishing…");
  try {
    const { installId, serverUrl } = await getSettings();
    const response = await fetch(`${serverUrl}/v1/polish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, tone: $("tone").value, installId }),
    });
    const body = await response.json();
    if (typeof body.remaining === "number") showAllowance(body.remaining);
    if (!response.ok) return setStatus(body.message ?? "Godo could not polish this message.", true);

    polished.value = body.polished;
    $("result").hidden = false;
    setStatus(body.mock ? "Demo mode: the AI is not connected, so this is only a basic tidy-up." : "Done. Edit it if you like.");
  } catch {
    setStatus("Godo can't reach its server. Check that it is running.", true);
  } finally {
    button.disabled = false;
  }
});

$("insert").addEventListener("click", async () => {
  const reply = await askPage({ type: "godo:insert", text: polished.value });
  if (!reply) return setStatus(UNSUPPORTED, true);
  if (!reply.ok) return setStatus("Click into the message box on the page first, then insert.", true);
  setStatus("Inserted. Read it over, then send it yourself.");
});

$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText(polished.value);
  setStatus("Copied.");
});
