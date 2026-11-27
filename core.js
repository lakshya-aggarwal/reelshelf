(function (root) {
  "use strict";

  function platformFor(hostname) {
    if (hostname === "instagram.com" || hostname === "www.instagram.com") return "instagram";
    if (["facebook.com", "www.facebook.com", "m.facebook.com", "web.facebook.com"].includes(hostname)) return "facebook";
    return null;
  }

  function savedPage(rawUrl) {
    const url = new URL(rawUrl);
    const platform = platformFor(url.hostname);
    return url.protocol === "https:" && platform && /(^|\/)saved(\/|$)/.test(url.pathname)
      ? platform
      : null;
  }

  function normalizeLink(rawUrl, baseUrl) {
    let url;
    try {
      url = new URL(rawUrl, baseUrl);
    } catch {
      return null;
    }
    if (url.protocol !== "https:") return null;
    const platform = platformFor(url.hostname);
    if (!platform) return null;
    const path = url.pathname;
    if (platform === "instagram") {
      // Grids may link as /{code}/ paths or prefixed with the owner's username.
      const match = path.match(/^\/(?:[A-Za-z0-9._]{1,30}\/)?(p|reel|tv)\/([A-Za-z0-9_-]+)\/?$/)
        || path.match(/^\/(reels)\/([A-Za-z0-9_-]+)\/?$/);
      if (!match) return null;
      const segment = match[1] === "reels" ? "reel" : match[1];
      const type = segment === "p" ? "post" : segment === "tv" ? "video" : "reel";
      return { platform, type, url: `https://www.instagram.com/${segment}/${match[2]}/` };
    }
    let canonicalPath;
    let query = "";
    let type = "post";
    const reel = path.match(/^\/reel\/(\d+)\/?$/);
    const post = path.match(/^\/([^/]+)\/posts\/([A-Za-z0-9_-]+)\/?$/);
    const groupPost = path.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/(\d+)\/?$/);
    const video = path.match(/^\/([^/]+)\/videos\/(\d+)\/?$/);
    if (reel) {
      canonicalPath = `/reel/${reel[1]}/`;
      type = "reel";
    } else if (groupPost) {
      canonicalPath = `/groups/${groupPost[1]}/posts/${groupPost[2]}/`;
    } else if (post) {
      canonicalPath = `/${post[1]}/posts/${post[2]}/`;
    } else if (video) {
      canonicalPath = `/${video[1]}/videos/${video[2]}/`;
      type = "video";
    } else if (["/story.php", "/permalink.php"].includes(path)) {
      const story = url.searchParams.get("story_fbid");
      const owner = url.searchParams.get("id");
      if (!story || !owner || !/^[A-Za-z0-9_-]+$/.test(story) || !/^\d+$/.test(owner)) return null;
      canonicalPath = "/permalink.php";
      query = `?story_fbid=${encodeURIComponent(story)}&id=${owner}`;
    } else if (["/watch", "/watch/", "/video.php"].includes(path)) {
      const id = url.searchParams.get("v");
      if (!id || !/^\d+$/.test(id)) return null;
      canonicalPath = "/watch/";
      query = `?v=${id}`;
      type = "video";
    } else {
      return null;
    }
    return { platform, type, url: `https://www.facebook.com${canonicalPath}${query}` };
  }

  function emptyLibrary() {
    return { version: 1, items: {}, collections: {} };
  }

  function mergeCapture(library, capture, now = new Date().toISOString()) {
    const platform = savedPage(capture.sourceUrl);
    const name = typeof capture.collectionName === "string" ? capture.collectionName.trim() : "";
    if (!platform || !name || name.length > 120 || !Array.isArray(capture.links)) {
      throw new Error("Invalid collection capture.");
    }
    const collectionId = JSON.stringify([platform, name]);
    let collection = library.collections[collectionId];
    if (!collection) {
      collection = { id: collectionId, platform, name, itemIds: [], sourceUrls: [], updatedAt: now };
      library.collections[collectionId] = collection;
    }
    const source = new URL(capture.sourceUrl);
    source.hash = "";
    if (!collection.sourceUrls.includes(source.href)) collection.sourceUrls.push(source.href);
    const membership = new Set(collection.itemIds);
    let addedItems = 0;
    let addedMemberships = 0;
    for (const raw of capture.links) {
      if (typeof raw !== "string") continue;
      const link = normalizeLink(raw, capture.sourceUrl);
      if (!link || link.platform !== platform) continue;
      const id = `${platform}:${link.url}`;
      if (!library.items[id]) {
        library.items[id] = { id, ...link, firstCapturedAt: now };
        addedItems++;
      }
      library.items[id].lastCapturedAt = now;
      if (!membership.has(id)) {
        collection.itemIds.push(id);
        membership.add(id);
        addedMemberships++;
      }
    }
    collection.updatedAt = now;
    return { library, addedItems, addedMemberships, collectionTotal: collection.itemIds.length };
  }

  function rowsFor(library, collectionId = "") {
    const rows = [];
    for (const collection of Object.values(library.collections)) {
      if (collectionId && collection.id !== collectionId) continue;
      for (const id of collection.itemIds) {
        const item = library.items[id];
        if (item) rows.push({
          platform: item.platform, collection: collection.name, url: item.url,
          type: item.type, firstCapturedAt: item.firstCapturedAt, lastCapturedAt: item.lastCapturedAt
        });
      }
    }
    return rows;
  }

  function csvFor(rows) {
    const fields = ["platform", "collection", "url", "type", "firstCapturedAt", "lastCapturedAt"];
    function cell(value) {
      let text = String(value ?? "");
      // Neutralize spreadsheet formulas in user-controlled collection names.
      if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
      return `"${text.replace(/"/g, '""')}"`;
    }
    return [fields.join(","), ...rows.map(row => fields.map(field => cell(row[field])).join(","))].join("\r\n");
  }

  const GENERIC_HEADINGS = new Set([
    "saved", "saved items", "all", "all saved", "collections", "your collections", "my collections",
    "recent", "see all", "facebook", "instagram", "notifications", "chats", "menu", "messenger", "home"
  ]);
  const FACEBOOK_META = /^(only me|public|friends|contributors|contributors only|shared|private|\d+\s+items?|[·•])$/i;

  function slugify(text) {
    return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
  }

  function cleanName(text) {
    if (typeof text !== "string") return "";
    const name = text.replace(/\s+/g, " ").trim();
    return name.length <= 120 ? name : "";
  }

  function usableName(text) {
    const name = cleanName(text);
    return name && !GENERIC_HEADINGS.has(name.toLowerCase()) && !FACEBOOK_META.test(name) ? name : "";
  }

  function facebookCollectionId(url) {
    const params = url.searchParams;
    return params.get("list_id") || params.get("collection_id") || "";
  }

  // Facebook URLs carry only a collection ID, so the name comes from page signals, strongest first:
  // the navigation link for the same ID, the "Saved to <name>" line most items agree on,
  // headings, then the tab title.
  function facebookName(url, { headings, links, savedTo, title }) {
    const page = new URL(url);
    const id = facebookCollectionId(page);
    if (id) {
      for (const link of links) {
        let target;
        try {
          target = new URL(link.href, url);
        } catch {
          continue;
        }
        if (platformFor(target.hostname) !== "facebook" || facebookCollectionId(target) !== id) continue;
        for (const text of link.texts || []) {
          const name = usableName(text);
          if (name) return name;
        }
      }
    }
    const counts = new Map();
    let total = 0;
    for (const line of savedTo) {
      const match = cleanName(line).match(/^saved to\s+(.+)$/i);
      const name = match && usableName(match[1].split(/\s+[·•]\s+/)[0]);
      if (!name) continue;
      total++;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    const [best, count] = [...counts].sort((a, b) => b[1] - a[1])[0] || [];
    if (best && count / total >= 0.6) return best;
    for (const heading of headings) {
      const name = usableName(heading);
      if (name) return name;
    }
    return usableName(String(title || "").replace(/^\(\d+\)\s*/, "").replace(/\s*[|·•–-]\s*Facebook\s*$/i, ""));
  }

  // Suggests a collection name from the page. Instagram encodes the name as a URL slug
  // (/{user}/saved/{slug}/{id}/), so page text is only trusted when it matches that slug.
  function collectionNameFromPage({ url, headings = [], texts = [], links = [], savedTo = [], title = "" }) {
    const platform = savedPage(url);
    if (!platform) return null;
    if (platform === "instagram") {
      const parts = new URL(url).pathname.split("/").filter(Boolean);
      const raw = parts[1] === "saved" ? parts[2] : undefined;
      if (!raw) return null;
      let slug;
      try {
        slug = decodeURIComponent(raw);
      } catch {
        slug = raw;
      }
      const target = slugify(slug);
      if (!target) return null;
      for (const candidate of [...headings, ...texts]) {
        const name = cleanName(candidate);
        if (name && slugify(name) === target) return { name, source: "page" };
      }
      const words = slug.replace(/[-_]+/g, " ").trim();
      const name = cleanName(words.charAt(0).toUpperCase() + words.slice(1));
      return name ? { name, source: "url" } : null;
    }
    const name = facebookName(url, { headings, links, savedTo, title });
    return name ? { name, source: "page" } : null;
  }

  function findCollectionForSource(library, rawUrl) {
    const platform = savedPage(rawUrl);
    if (!platform) return null;
    const source = new URL(rawUrl);
    source.hash = "";
    let match = null;
    for (const collection of Object.values(library?.collections || {})) {
      if (collection.platform !== platform || !collection.sourceUrls.includes(source.href)) continue;
      if (!match || collection.updatedAt > match.updatedAt) match = collection;
    }
    return match;
  }

  const api = {
    CONTENT_VERSION: 2,
    platformFor, savedPage, normalizeLink, emptyLibrary, mergeCapture, rowsFor, csvFor,
    collectionNameFromPage, findCollectionForSource
  };
  root.CollectionLinksCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
