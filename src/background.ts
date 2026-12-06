// Chrome runs this as a service worker; Firefox and Zen run it as an event page after loading core.js from the manifest.
import type { Account } from "./core";

declare const importScripts: ((...urls: string[]) => void) | undefined;
if (typeof importScripts === "function") importScripts("core.js");

interface Message { action?: string; collectionName?: unknown; collectionId?: string; account?: Partial<Account>; links?: unknown }

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(work: () => Promise<T>): Promise<T> {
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
  const stored = await chrome.storage.local.get<{ library?: { version?: unknown } }>("library");
  if (stored.library && stored.library.version !== CollectionLinksCore.emptyLibrary().version) {
    await chrome.storage.local.set({ library: CollectionLinksCore.migrateLibrary(stored.library) });
  }
}).catch(error => console.error("ReelShelf: library migration failed", error));

// Extension pages opened in a tab (like the library) also carry sender.tab, so identify them by URL.
// Content scripts report the web page's URL, so they can't match an extension page.
function fromLibraryPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id
    && typeof sender.url === "string"
    && sender.url.split(/[?#]/)[0] === chrome.runtime.getURL("library.html");
}

chrome.runtime.onMessage.addListener((message: Message | undefined, sender, sendResponse) => {
  if (!["capture", "clearLibrary", "assignAccount"].includes(message?.action ?? "")) return;
  const operation = enqueue(async (): Promise<object> => {
    if (!message) throw new Error("Missing message.");
    if (message.action === "clearLibrary") {
      if (!fromLibraryPage(sender)) throw new Error("Library deletion must be requested from the library.");
      await chrome.storage.local.set({ library: CollectionLinksCore.emptyLibrary() });
      return {};
    }
    if (message.action === "assignAccount") {
      if (!fromLibraryPage(sender)) throw new Error("Accounts can only be assigned from the library.");
      const library = await loadLibrary();
      const collection = CollectionLinksCore.assignAccount(library, message.collectionId ?? "", message.account);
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
    (error: Error) => {
      console.error("ReelShelf:", error);
      sendResponse({ ok: false, error: error.message });
    }
  );
  return true;
});
