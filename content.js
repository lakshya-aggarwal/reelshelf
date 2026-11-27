(function () {
  "use strict";
  if (globalThis.collectionLinksCapture) return;

  const IDLE_LIMIT = 4;
  const MAX_STEPS = 400;
  const state = {
    running: false, autoScroll: false, collectionName: "", total: 0, error: "", notice: "", sourceUrl: ""
  };
  globalThis.collectionLinksCapture = state;
  let observer;
  let timer;
  let routeTimer;
  let inflight = null;
  let generation = 0;
  const seen = new Set();
  let panel;

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const mainScope = () => document.querySelector("main, [role='main']");

  function statusText() {
    if (state.error) return `Capture stopped: ${state.error}`;
    if (!state.running) {
      return `Stopped: ${state.collectionName} - ${state.total} links.${state.notice ? ` ${state.notice}` : ""}`;
    }
    const mode = state.autoScroll
      ? `Auto-scrolling${state.notice ? ` (${state.notice})` : ""}. Keep this tab visible; press Esc or Stop to end.`
      : "Scroll manually.";
    return `Capturing: ${state.collectionName} - ${state.total} links. ${mode} Completeness is not verified.`;
  }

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
    panel.querySelector("[data-capture-status]").textContent = statusText();
    panel.querySelector("button").hidden = !state.running;
  }

  function setNotice(notice) {
    if (state.notice === notice) return;
    state.notice = notice;
    draw();
  }

  function onKey(event) {
    if (event.key === "Escape" && state.running) stop("", "Stopped with Esc.");
  }

  function stop(error = "", notice = "") {
    state.running = false;
    state.error = error;
    state.notice = notice;
    generation++;
    observer?.disconnect();
    clearTimeout(timer);
    timer = undefined;
    clearInterval(routeTimer);
    window.removeEventListener("keydown", onKey, true);
    if (panel) draw();
  }

  async function collect() {
    if (!state.running) return;
    if (location.href !== state.sourceUrl) {
      stop("The page changed. Open the extension to start a new collection.");
      return;
    }
    const scope = mainScope();
    if (!scope) {
      stop("No main content region found. This page layout is not supported.");
      return;
    }
    const platform = CollectionLinksCore.savedPage(location.href);
    const links = new Set();
    for (const anchor of scope.querySelectorAll("a[href]")) {
      const link = CollectionLinksCore.normalizeLink(anchor.href, location.href);
      if (link && link.platform === platform && !seen.has(link.url)) links.add(link.url);
    }
    if (!links.size) return;
    const token = generation;
    try {
      const response = await chrome.runtime.sendMessage({
        action: "capture", collectionName: state.collectionName, links: [...links]
      });
      if (token !== generation) return;
      if (!response?.ok) throw new Error(response?.error || "No response from extension storage.");
      links.forEach(link => seen.add(link));
      state.total = response.collectionTotal;
      draw();
      schedule();
    } catch (error) {
      if (token === generation) stop(error.message);
    }
  }

  function scan() {
    timer = undefined;
    if (!inflight) inflight = collect().finally(() => { inflight = null; });
    return inflight;
  }

  function schedule() {
    if (timer || !state.running) return;
    timer = setTimeout(scan, 500);
  }

  function isScrollable(element) {
    return /(auto|scroll|overlay)/.test(getComputedStyle(element).overflowY)
      && element.scrollHeight > element.clientHeight + 50;
  }

  // Pages may scroll the document or an inner container; prefer the one holding the links.
  function findScroller(scope) {
    const page = document.scrollingElement || document.documentElement;
    if (page.scrollHeight > window.innerHeight + 50) return page;
    const anchors = scope.querySelectorAll("a[href]");
    for (let element = anchors[anchors.length - 1]?.parentElement; element && element !== document.body; element = element.parentElement) {
      if (isScrollable(element)) return element;
    }
    return page;
  }

  async function autoScroll(token) {
    let idle = 0;
    for (let step = 0; step < MAX_STEPS; step++) {
      while (document.hidden && token === generation) {
        setNotice("paused while this tab is hidden");
        await sleep(1000);
      }
      if (token !== generation) return;
      const scope = mainScope();
      if (!scope) return;
      const scroller = findScroller(scope);
      const before = { links: seen.size, height: scroller.scrollHeight };
      if (idle > 0) {
        // Scrolling back slightly re-triggers intersection-based loaders that missed the first pass.
        scroller.scrollTop = Math.max(0, scroller.scrollTop - 400);
        await sleep(300);
        if (token !== generation) return;
      }
      scroller.scrollTop = scroller.scrollHeight;
      setNotice(idle ? `waiting for more items, attempt ${idle + 1} of ${IDLE_LIMIT}` : "");
      await sleep(1500 + Math.random() * 1500);
      if (token !== generation) return;
      if (inflight) await inflight;
      await scan();
      if (token !== generation) return;
      const grew = seen.size > before.links || scroller.scrollHeight > before.height;
      idle = grew ? 0 : idle + 1;
      if (idle >= IDLE_LIMIT) {
        stop("", `Reached the end: no new items loaded after ${IDLE_LIMIT} attempts.`);
        return;
      }
    }
    stop("", `Stopped after ${MAX_STEPS} scroll steps. Start again with the same name to continue.`);
  }

  function detectName() {
    const scope = mainScope();
    const headings = scope
      ? [...scope.querySelectorAll("h1, h2, h3, [role='heading']")].slice(0, 50).map(element => element.textContent)
      : [];
    const texts = [];
    if (CollectionLinksCore.savedPage(location.href) === "instagram") {
      let scanned = 0;
      for (const element of document.querySelectorAll("h1, h2, h3, [role='heading'], span, div")) {
        if (++scanned > 5000) break;
        if (!element.childElementCount) texts.push(element.textContent);
      }
    }
    return CollectionLinksCore.collectionNameFromPage({ url: location.href, headings, texts });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.action === "status") {
      sendResponse({ ok: true, ...state, detectedName: state.running ? null : detectName() });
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
      Object.assign(state, {
        running: true, autoScroll: message.autoScroll === true, collectionName: name,
        total: 0, error: "", notice: "", sourceUrl: location.href
      });
      observer = new MutationObserver(schedule);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
      routeTimer = setInterval(() => {
        if (location.href !== state.sourceUrl) stop("The page changed. Start a new collection explicitly.");
      }, 1000);
      window.addEventListener("keydown", onKey, true);
      draw();
      const token = generation;
      scan().then(() => {
        if (state.autoScroll && token === generation) return autoScroll(token);
      }).catch(error => {
        if (token === generation) stop(error.message);
      });
      sendResponse({ ok: true, ...state });
    }
  });
  window.addEventListener("pagehide", () => stop());
})();
