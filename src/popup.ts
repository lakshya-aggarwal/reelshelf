"use strict";

import type { NameSuggestion, Platform, StatusResponse } from "./core";
import { byId, messageOf } from "./dom";

const statusElement = byId("status");
const startButton = byId<HTMLButtonElement>("start");
const stopButton = byId<HTMLButtonElement>("stop");
const nameInput = byId<HTMLInputElement>("collection");
const autoScrollInput = byId<HTMLInputElement>("autoscroll");
const consent = byId<HTMLInputElement>("consent");
const nameHint = byId("name-hint");
const accountInput = byId<HTMLInputElement>("account");
const accountHint = byId("account-hint");
const NAME_HINTS: Record<"library" | NameSuggestion["source"] | "none", string> = {
  library: "Matches your earlier capture of this page. New links will be added to it.",
  page: "Detected from the page. Check it before starting.",
  url: "Detected from the URL. Capitalization or punctuation may differ from the original name.",
  none: "Couldn't detect the collection name. Enter it manually."
};
let tabId: number;
let platform: Platform | null;
let accountId = "";
let supported = false;
let running = false;

function updateControls() {
  startButton.disabled = !supported || running || !consent.checked || !nameInput.value.trim() || !accountInput.value.trim();
  stopButton.disabled = !supported || !running;
  nameInput.disabled = running;
  accountInput.disabled = running;
  autoScrollInput.disabled = running;
}

async function send(action: string): Promise<StatusResponse> {
  const response: StatusResponse | undefined = await chrome.tabs.sendMessage(tabId, {
    action, collectionName: nameInput.value.trim(), autoScroll: autoScrollInput.checked,
    account: { id: accountId, name: accountInput.value.trim() }
  });
  if (!response?.ok) throw new Error(response?.error || "The page did not respond.");
  return response;
}

function showState(state: StatusResponse) {
  running = state.running;
  // A stopped capture's name belongs to whichever collection was open then; Instagram changes
  // collections without reloading, so only show it while that capture is still running.
  if (running && state.collectionName) nameInput.value = state.collectionName;
  if (running && state.account?.name) accountInput.value = state.account.name;
  if (running) autoScrollInput.checked = state.autoScroll;
  statusElement.textContent = state.error || (running
    ? `Capturing ${state.collectionName} (${state.account?.name || "unknown account"}). ${state.total} links stored. ${state.autoScroll ? "Auto-scrolling; keep the tab visible." : "Scroll the page manually."}`
    : state.notice || "Ready. Captures may be partial; open the library to view stored links.");
  updateControls();
}

function suggestAccount(state: StatusResponse) {
  if (state.running) return;
  const detected = state.detectedAccount;
  accountId = detected?.id || "";
  accountInput.value = detected?.name || "";
  // Instagram's account comes from the URL and decides where links are filed, so it isn't editable.
  accountInput.readOnly = platform === "instagram";
  if (platform === "instagram") {
    accountHint.textContent = detected ? "Instagram username from the URL." : "Couldn't read the Instagram username from the URL.";
  } else {
    accountHint.textContent = detected
      ? "Facebook account signed in on this page."
      : "Couldn't detect the Facebook account. Enter its name exactly as shown on Facebook, and use the same name every time.";
  }
  updateControls();
}

async function suggestName(state: StatusResponse, url: string) {
  if (state.running || nameInput.value.trim()) return;
  let suggestion: { name: string; source: keyof typeof NAME_HINTS } | null | undefined = state.detectedName;
  try {
    const stored = await chrome.storage.local.get("library");
    const previous = CollectionLinksCore.findCollectionForSource(stored.library, url);
    if (previous) suggestion = { name: previous.name, source: "library" };
  } catch (error) {
    console.error("ReelShelf:", error);
  }
  if (suggestion?.name) nameInput.value = suggestion.name;
  nameHint.textContent = NAME_HINTS[suggestion?.name ? suggestion.source : "none"];
  updateControls();
}

async function initialize() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || !CollectionLinksCore.savedPage(tab.url)) {
      statusElement.textContent = "Open a collection under Saved on facebook.com or instagram.com. Other pages are not supported.";
      return;
    }
    tabId = tab.id;
    platform = CollectionLinksCore.savedPage(tab.url);
    await chrome.scripting.executeScript({ target: { tabId }, files: ["core.js", "content.js"] });
    supported = true;
    const state = await send("status");
    if (state.version !== CollectionLinksCore.CONTENT_VERSION) {
      supported = false;
      updateControls();
      statusElement.textContent = "ReelShelf was updated while this tab was open. Reload the tab, then open ReelShelf again.";
      return;
    }
    showState(state);
    suggestAccount(state);
    await suggestName(state, tab.url);
  } catch (error) {
    statusElement.textContent = `Unable to connect: ${messageOf(error)}`;
    supported = false;
    updateControls();
  }
}

async function act(action: string) {
  startButton.disabled = true;
  stopButton.disabled = true;
  try {
    showState(await send(action));
  } catch (error) {
    statusElement.textContent = `Capture error: ${messageOf(error)}`;
    updateControls();
  }
}

nameInput.addEventListener("input", () => {
  nameHint.textContent = "";
  updateControls();
});
accountInput.addEventListener("input", () => {
  // A typed name is a label; it is matched to a detected Facebook account by name when saved.
  accountId = "";
  accountHint.textContent = "";
  updateControls();
});
consent.addEventListener("change", updateControls);
startButton.addEventListener("click", () => act("start"));
stopButton.addEventListener("click", () => act("stop"));
byId("library").addEventListener("click", async () => {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL("library.html") });
  } catch (error) {
    statusElement.textContent = `Unable to open library: ${messageOf(error)}`;
  }
});
initialize();
