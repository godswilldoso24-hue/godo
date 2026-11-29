// Chrome tells us whether the icon is on the toolbar, so the page can confirm
// the moment the user pins it.
const step = document.getElementById("pin-step");
const state = document.getElementById("pin-state");

async function check() {
  const { isOnToolbar } = await chrome.action.getUserSettings();
  step.classList.toggle("done", isOnToolbar);
  state.textContent = isOnToolbar ? "Pinned. Godo is now one click away." : "Waiting for you to pin Godo…";
}

check();
setInterval(check, 1000);
