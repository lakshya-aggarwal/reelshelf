"use strict";

const statusElement = document.getElementById("status");
const startButton = document.getElementById("start");
const stopButton = document.getElementById("stop");
const nameInput = document.getElementById("collection");
const autoScrollInput = document.getElementById("autoscroll");
const consent = document.getElementById("consent");
const nameHint = document.getElementById("name-hint");
const NAME_HINTS = {
  library: "Matches your earlier capture of this page. New links will be added to it.",
  page: "Detected from the page. Check it before starting.",
  url: "Detected from the URL. Capitalization or punctuation may differ from the original name.",
  none: "Couldn't detect the collection name. Enter it manually."
};
let tabId;
let supported = false;
let running = false;

function updateControls() {
  startButton.disabled = !supported || running || !consent.checked || !nameInput.value.trim();
  stopButton.disabled = !supported || !running;
  nameInput.disabled = running;
  autoScrollInput.disabled = running;
}

async function send(action) {
  const response = await chrome.tabs.sendMessage(tabId, {
    action, collectionName: nameInput.value.trim(), autoScroll: autoScrollInput.checked
  });
  if (!response?.ok) throw new Error(response?.error || "The page did not respond.");
  return response;
}

function showState(state) {
  running = state.running;
  if (state.collectionName) nameInput.value = state.collectionName;
  if (running) autoScrollInput.checked = state.autoScroll;
  statusElement.textContent = state.error || (running
    ? `Capturing ${state.collectionName}. ${state.total} links stored. ${state.autoScroll ? "Auto-scrolling; keep the tab visible." : "Scroll the page manually."}`
    : state.notice || "Ready. Captures may be partial; open the library to view stored links.");
  updateControls();
}

async function suggestName(state, url) {
  if (state.running || nameInput.value.trim()) return;
  let suggestion = state.detectedName;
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
    await chrome.scripting.executeScript({ target: { tabId }, files: ["core.js", "content.js"] });
    supported = true;
    const state = await send("status");
    showState(state);
    await suggestName(state, tab.url);
  } catch (error) {
    statusElement.textContent = `Unable to connect: ${error.message}`;
    supported = false;
    updateControls();
  }
}

async function act(action) {
  startButton.disabled = true;
  stopButton.disabled = true;
  try {
    showState(await send(action));
  } catch (error) {
    statusElement.textContent = `Capture error: ${error.message}`;
    updateControls();
  }
}

nameInput.addEventListener("input", () => {
  nameHint.textContent = "";
  updateControls();
});
consent.addEventListener("change", updateControls);
startButton.addEventListener("click", () => act("start"));
stopButton.addEventListener("click", () => act("stop"));
document.getElementById("library").addEventListener("click", async () => {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL("library.html") });
  } catch (error) {
    statusElement.textContent = `Unable to open library: ${error.message}`;
  }
});
initialize();
