importScripts("core.js");

let queue = Promise.resolve();

function enqueue(work) {
  const operation = queue.then(work);
  queue = operation.catch(() => {});
  return operation;
}

async function loadLibrary() {
  const stored = await chrome.storage.local.get("library");
  return CollectionLinksCore.migrateLibrary(stored.library);
}

// Upgrade libraries saved by earlier versions as soon as the worker starts.
enqueue(async () => {
  const stored = await chrome.storage.local.get("library");
  if (stored.library && stored.library.version !== CollectionLinksCore.emptyLibrary().version) {
    await chrome.storage.local.set({ library: CollectionLinksCore.migrateLibrary(stored.library) });
  }
}).catch(error => console.error("ReelShelf: library migration failed", error));

const fromLibraryPage = sender => !sender.tab && sender.url === chrome.runtime.getURL("library.html");

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["capture", "clearLibrary", "assignAccount"].includes(message?.action)) return;
  const operation = enqueue(async () => {
    if (message.action === "clearLibrary") {
      if (!fromLibraryPage(sender)) throw new Error("Library deletion must be requested from the library.");
      await chrome.storage.local.set({ library: CollectionLinksCore.emptyLibrary() });
      return {};
    }
    if (message.action === "assignAccount") {
      if (!fromLibraryPage(sender)) throw new Error("Accounts can only be assigned from the library.");
      const library = await loadLibrary();
      const collection = CollectionLinksCore.assignAccount(library, message.collectionId, message.account);
      await chrome.storage.local.set({ library });
      return { collectionId: collection.id };
    }
    const sourceUrl = sender.url;
    if (!sender.tab || !sourceUrl || !CollectionLinksCore.savedPage(sourceUrl)) {
      throw new Error("Capture must come from a supported saved page.");
    }
    const result = CollectionLinksCore.mergeCapture(await loadLibrary(), {
      collectionName: message.collectionName, account: message.account, links: message.links, sourceUrl
    });
    await chrome.storage.local.set({ library: result.library });
    return {
      addedItems: result.addedItems,
      addedMemberships: result.addedMemberships,
      collectionTotal: result.collectionTotal
    };
  });
  operation.then(
    result => sendResponse({ ok: true, ...result }),
    error => {
      console.error("ReelShelf:", error);
      sendResponse({ ok: false, error: error.message });
    }
  );
  return true;
});
