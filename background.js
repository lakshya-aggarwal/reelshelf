importScripts("core.js");

let queue = Promise.resolve();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["capture", "clearLibrary"].includes(message?.action)) return;
  const operation = queue.then(async () => {
    if (message.action === "clearLibrary") {
      if (sender.tab || sender.url !== chrome.runtime.getURL("library.html")) {
        throw new Error("Library deletion must be requested from the library.");
      }
      await chrome.storage.local.set({ library: CollectionLinksCore.emptyLibrary() });
      return {};
    }
    const sourceUrl = sender.url;
    if (!sender.tab || !sourceUrl || !CollectionLinksCore.savedPage(sourceUrl)) {
      throw new Error("Capture must come from a supported saved page.");
    }
    const stored = await chrome.storage.local.get("library");
    const result = CollectionLinksCore.mergeCapture(
      stored.library || CollectionLinksCore.emptyLibrary(),
      { collectionName: message.collectionName, links: message.links, sourceUrl }
    );
    await chrome.storage.local.set({ library: result.library });
    return {
      addedItems: result.addedItems,
      addedMemberships: result.addedMemberships,
      collectionTotal: result.collectionTotal
    };
  });
  queue = operation.catch(() => {});
  operation.then(
    result => sendResponse({ ok: true, ...result }),
    error => {
      console.error("ReelShelf:", error);
      sendResponse({ ok: false, error: error.message });
    }
  );
  return true;
});
