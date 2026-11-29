// Clicking the Godo icon opens the side panel next to the page.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// Chrome does not let an extension pin itself to the toolbar, so on first
// install we open a short welcome page that shows the user how.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.tabs.create({ url: "welcome.html" });
});
