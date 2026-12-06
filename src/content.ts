import type { CaptureState, PageLink } from "./core";
import { messageOf } from "./dom";

declare global {
  // Survives re-injection into the same tab, so a newer build can retire an older copy.
  var reelShelfContent: { version: number; teardown(): void } | undefined;
  var collectionLinksCapture: CaptureState | undefined;
}

(function () {
  "use strict";
  const VERSION = CollectionLinksCore.CONTENT_VERSION;
  if (globalThis.reelShelfContent?.version === VERSION) return;
  // A newer build was injected into a tab that still runs an older copy: retire the old one.
  globalThis.reelShelfContent?.teardown();

  const IDLE_LIMIT = 2;
  const MAX_STEPS = 400;
  const state: CaptureState = {
    running: false, autoScroll: false, collectionName: "", account: { id: "", name: "" },
    total: 0, error: "", notice: "", sourceUrl: ""
  };
  globalThis.collectionLinksCapture = state;
  let observer: MutationObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let routeTimer: ReturnType<typeof setInterval> | undefined;
  let inflight: Promise<void> | null = null;
  let generation = 0;
  const seen = new Set<string>();
  let panel: HTMLDivElement | undefined;

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  // Single-page apps can keep previous routes mounted but hidden, so only scan visible regions.
  function mainScopes() {
    const visible = [...document.querySelectorAll("main, [role='main']")]
      .filter(element => element.getClientRects().length > 0);
    return visible.filter(element => !visible.some(other => other !== element && other.contains(element)));
  }

  function scopeAnchors(scopes: Element[]): HTMLAnchorElement[] {
    return scopes.flatMap(scope => [...scope.querySelectorAll<HTMLAnchorElement>("a[href]")]);
  }

  // Explains an empty capture so unsupported page layouts or link formats are easier to report.
  function emptyCaptureHint() {
    const scopes = mainScopes();
    let postLike = 0;
    let inScope = 0;
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      let path;
      try {
        path = new URL(anchor.href, location.href).pathname;
      } catch {
        continue;
      }
      if (!/\/(p|reels?|tv|posts|videos|watch)\b/.test(path)) continue;
      postLike++;
      if (scopes.some(scope => scope.contains(anchor))) inScope++;
    }
    return `No post or reel links were recognized. The page has ${postLike} post-like links, ${inScope} in the ${scopes.length} visible content area(s) scanned.`;
  }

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
    panel.querySelector<HTMLElement>("[data-capture-status]")!.textContent = statusText();
    panel.querySelector("button")!.hidden = !state.running;
  }

  function setNotice(notice: string) {
    if (state.notice === notice) return;
    state.notice = notice;
    draw();
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === "Escape" && state.running) stop("", "Stopped with Esc.");
  }

  function stop(error = "", notice = "") {
    if (state.running && !error && state.total === 0) {
      notice = [notice, emptyCaptureHint()].filter(Boolean).join(" ");
    }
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
    const scopes = mainScopes();
    if (!scopes.length) {
      stop("No visible main content region found. This page layout is not supported.");
      return;
    }
    const platform = CollectionLinksCore.savedPage(location.href);
    const links = new Set<string>();
    for (const anchor of scopeAnchors(scopes)) {
      const link = CollectionLinksCore.normalizeLink(anchor.href, location.href);
      if (link && link.platform === platform && !seen.has(link.url)) links.add(link.url);
    }
    if (!links.size) return;
    const token = generation;
    try {
      const response: { ok: boolean; error?: string; collectionTotal: number } | undefined = await chrome.runtime.sendMessage({
        action: "capture", collectionName: state.collectionName, account: state.account, links: [...links]
      });
      if (token !== generation) return;
      if (!response?.ok) throw new Error(response?.error || "No response from extension storage.");
      links.forEach(link => seen.add(link));
      state.total = response.collectionTotal;
      draw();
      schedule();
    } catch (error) {
      if (token === generation) stop(messageOf(error));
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

  function isScrollable(element: Element) {
    return /(auto|scroll|overlay)/.test(getComputedStyle(element).overflowY)
      && element.scrollHeight > element.clientHeight + 50;
  }

  // Pages may scroll the document or an inner container; prefer the one holding the links.
  function findScroller(scopes: Element[]): Element {
    const page = document.scrollingElement || document.documentElement;
    if (page.scrollHeight > window.innerHeight + 50) return page;
    const anchors = scopeAnchors(scopes);
    for (let element = anchors[anchors.length - 1]?.parentElement; element && element !== document.body; element = element.parentElement) {
      if (isScrollable(element)) return element;
    }
    return page;
  }

  async function autoScroll(token: number) {
    let idle = 0;
    for (let step = 0; step < MAX_STEPS; step++) {
      while (document.hidden && token === generation) {
        setNotice("paused while this tab is hidden");
        await sleep(1000);
      }
      if (token !== generation) return;
      const scopes = mainScopes();
      if (!scopes.length) return;
      const scroller = findScroller(scopes);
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

  const isVisible = (element: Element) => element.getClientRects().length > 0;

  function leafTexts(element: Element): string[] {
    const leaves = [...element.querySelectorAll("*")].filter(child => !child.childElementCount);
    return (leaves.length ? leaves : [element]).map(child => child.textContent ?? "").filter(text => text.trim());
  }

  // Facebook marks each saved item with "Saved to <collection>"; the label and name may be split across elements.
  function savedToLines(scopes: Element[]): string[] {
    const lines: string[] = [];
    for (const scope of scopes) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let scanned = 0;
      for (let node = walker.nextNode(); node && scanned < 20000 && lines.length < 200; node = walker.nextNode(), scanned++) {
        if (!/^\s*saved to\b/i.test(node.nodeValue ?? "")) continue;
        let element = node.parentElement;
        for (let depth = 0; element && depth < 3 && /^saved to$/i.test((element.textContent ?? "").trim()); depth++) {
          element = element.parentElement;
        }
        if (element) lines.push(element.textContent ?? "");
      }
    }
    return lines;
  }

  function detectAccount() {
    if (CollectionLinksCore.savedPage(location.href) === "instagram") {
      const account = CollectionLinksCore.instagramAccountFromUrl(location.href);
      return account && { ...account, source: "url" };
    }
    for (const script of document.querySelectorAll("script")) {
      const text = script.textContent ?? "";
      if (!text.includes("CurrentUserInitialData")) continue;
      const account = CollectionLinksCore.facebookAccountFromScripts([text]);
      if (account) return { ...account, source: "page" };
    }
    return null;
  }

  function detectName() {
    const scopes = mainScopes();
    const headings = [
      ...[...document.querySelectorAll("h1")].filter(isVisible),
      ...scopes.flatMap(scope => [...scope.querySelectorAll("h1, h2, h3, [role='heading']")])
    ].slice(0, 50).map(element => element.textContent ?? "");
    const texts: string[] = [];
    let links: PageLink[] = [];
    let savedTo: string[] = [];
    if (CollectionLinksCore.savedPage(location.href) === "instagram") {
      let scanned = 0;
      for (const element of document.querySelectorAll("h1, h2, h3, [role='heading'], span, div")) {
        if (++scanned > 5000) break;
        if (!element.childElementCount) texts.push(element.textContent ?? "");
      }
    } else {
      links = [...document.querySelectorAll<HTMLAnchorElement>("a[href*='saved']")]
        .filter(isVisible)
        .slice(0, 200)
        .map(anchor => ({ href: anchor.href, texts: leafTexts(anchor) }));
      savedTo = savedToLines(scopes.length ? scopes : [document.body]);
    }
    return CollectionLinksCore.collectionNameFromPage({
      url: location.href, headings, texts, links, savedTo, title: document.title
    });
  }

  interface ContentMessage { action?: string; collectionName?: unknown; autoScroll?: unknown; account?: { id?: unknown; name?: unknown } }

  function onMessage(message: ContentMessage | undefined, _sender: chrome.runtime.MessageSender, sendResponse: (response: object) => void) {
    if (message?.action === "status") {
      sendResponse({
        ok: true, ...state, version: VERSION,
        detectedName: state.running ? null : detectName(),
        detectedAccount: state.running ? null : detectAccount()
      });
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
        account: {
          id: typeof message.account?.id === "string" ? message.account.id : "",
          name: typeof message.account?.name === "string" ? message.account.name.trim() : ""
        },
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
      }).catch((error: unknown) => {
        if (token === generation) stop(messageOf(error));
      });
      sendResponse({ ok: true, ...state });
    }
  }

  const onPageHide = () => stop();
  chrome.runtime.onMessage.addListener(onMessage);
  window.addEventListener("pagehide", onPageHide);
  globalThis.reelShelfContent = {
    version: VERSION,
    teardown() {
      stop();
      chrome.runtime.onMessage.removeListener(onMessage);
      window.removeEventListener("pagehide", onPageHide);
      panel?.remove();
    }
  };
})();
