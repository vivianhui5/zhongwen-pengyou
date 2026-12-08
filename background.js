// Clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "translate-selection",
    title: "Translate “%s” with 中文朋友",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "translate-selection" || !tab) return;
  // open() must be called synchronously inside the user gesture.
  chrome.sidePanel.open({ windowId: tab.windowId });
  chrome.storage.session.set({ pending: { text: info.selectionText || "", ts: Date.now() } });
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "open-panel" && tab) chrome.sidePanel.open({ windowId: tab.windowId });
});
