// Runs on the supported platforms. It does nothing until the Godo panel asks:
// it reads the message box only when the user clicks "Grab", and writes only
// when they click "Insert". It never sends a message.

const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", ""]);
let lastEditable = null;

function isEditable(el) {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(el.getAttribute("type") ?? "");
  return el.isContentEditable;
}

// For rich editors, the element that owns the whole message box.
function editableRoot(el) {
  let root = el;
  while (root.parentElement?.isContentEditable) root = root.parentElement;
  return root;
}

function remember(target) {
  if (isEditable(target)) lastEditable = target.isContentEditable ? editableRoot(target) : target;
}
document.addEventListener("focusin", (event) => remember(event.target), true);
remember(document.activeElement);

function currentField() {
  return lastEditable?.isConnected ? lastEditable : null;
}

function readField(el) {
  // Rich editors store some spaces as non-breaking spaces; hand back plain ones.
  return ("value" in el ? el.value : el.innerText).replace(/\u00a0/g, " ");
}

function writeField(el, text) {
  el.focus();
  if ("value" in el) {
    // Use the native setter so frameworks such as React notice the change.
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  // Rich editors: replace the contents through the browser's own editing
  // commands, which is what these editors listen for.
  const selection = getSelection();
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
  document.execCommand("insertText", false, text);
}

const PLATFORMS = {
  "web.whatsapp.com": "WhatsApp",
  "www.fiverr.com": "Fiverr",
  "www.upwork.com": "Upwork",
  "www.linkedin.com": "LinkedIn",
  "www.instagram.com": "Instagram",
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "godo:site") {
    sendResponse({ platform: PLATFORMS[location.hostname] ?? null });
    return;
  }
  if (message?.type === "godo:grab") {
    const selected = getSelection()?.toString().trim();
    const field = currentField();
    const text = selected || (field ? readField(field).trim() : "");
    sendResponse({ text, hasField: Boolean(field) });
  } else if (message?.type === "godo:insert") {
    const field = currentField();
    if (field) writeField(field, message.text);
    sendResponse({ ok: Boolean(field) });
  }
});
