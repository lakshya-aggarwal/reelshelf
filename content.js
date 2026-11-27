(function () {
  "use strict";
  if (globalThis.collectionLinksCapture) return;

  const state = { running: false, collectionName: "", total: 0, error: "", sourceUrl: "" };
  globalThis.collectionLinksCapture = state;
  let observer;
  let timer;
  let routeTimer;
  let pending = false;
  let generation = 0;
  const seen = new Set();
  let panel;

  function draw() {
    if (!panel) {
      panel = document.createElement("div");
      panel.setAttribute("role", "status");
      panel.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:2147483647;background:#172033;color:white;padding:16px;border:2px solid #6aa8ff;border-radius:10px;max-width:320px;font:14px/1.5 system-ui;box-shadow:0 4px 20px #0005";
      const text = document.createElement("div");
      text.dataset.captureStatus = "";
      const stopButton = document.createElement("button");
      stopButton.textContent = "Stop capture";
      stopButton.style.cssText = "margin-top:8px;padding:6px 12px;cursor:pointer";
      stopButton.addEventListener("click", () => stop());
      panel.append(text, stopButton);
      document.documentElement.append(panel);
    }
    panel.querySelector("[data-capture-status]").textContent = state.error
      ? `Capture stopped: ${state.error}`
      : `${state.running ? "Capturing" : "Stopped"}: ${state.collectionName} - ${state.total} links. Scroll manually; completeness is not verified.`;
    panel.querySelector("button").hidden = !state.running;
  }

  function stop(error = "") {
    state.running = false;
    state.error = error;
    generation++;
    observer?.disconnect();
    clearTimeout(timer);
    timer = undefined;
    clearInterval(routeTimer);
    if (panel) draw();
  }

  async function scan() {
    timer = undefined;
    if (!state.running || pending) return;
    if (location.href !== state.sourceUrl) {
      stop("The page changed. Open the extension to start a new collection.");
      return;
    }
    const scope = document.querySelector("main, [role='main']");
    if (!scope) {
      stop("No main content region found. This page layout is not supported.");
      return;
    }
    const links = [];
    for (const anchor of scope.querySelectorAll("a[href]")) {
      const link = CollectionLinksCore.normalizeLink(anchor.href, location.href);
      if (link && link.platform === CollectionLinksCore.savedPage(location.href) && !seen.has(link.url)) {
        links.push(link.url);
      }
    }
    if (!links.length) return;
    pending = true;
    const token = generation;
    try {
      const response = await chrome.runtime.sendMessage({
        action: "capture", collectionName: state.collectionName, links
      });
      if (token !== generation) return;
      if (!response?.ok) throw new Error(response?.error || "No response from extension storage.");
      links.forEach(link => seen.add(link));
      state.total = response.collectionTotal;
      draw();
    } catch (error) {
      if (token === generation) stop(error.message);
    } finally {
      pending = false;
      if (state.running) schedule();
    }
  }

  function schedule() {
    if (timer) return;
    timer = setTimeout(scan, 500);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.action === "status") {
      sendResponse({ ok: true, ...state });
    } else if (message?.action === "stop") {
      stop();
      sendResponse({ ok: true, ...state });
    } else if (message?.action === "start") {
      const name = typeof message.collectionName === "string" ? message.collectionName.trim() : "";
      if (!CollectionLinksCore.savedPage(location.href) || !name || name.length > 120) {
        sendResponse({ ok: false, error: "Open a saved collection and enter its name (1-120 characters)." });
        return;
      }
      stop();
      seen.clear();
      Object.assign(state, { running: true, collectionName: name, total: 0, error: "", sourceUrl: location.href });
      observer = new MutationObserver(schedule);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
      routeTimer = setInterval(() => {
        if (location.href !== state.sourceUrl) stop("The page changed. Start a new collection explicitly.");
      }, 1000);
      draw();
      schedule();
      sendResponse({ ok: true, ...state });
    }
  });
  window.addEventListener("pagehide", () => stop());
})();
