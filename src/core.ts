// Shared rules for every ReelShelf script. Loaded as a classic script, it exposes CollectionLinksCore
// on the global object (and as module.exports under Node, for the tests).

export type Platform = "instagram" | "facebook";
export type LinkType = "post" | "reel" | "video";
export interface Link { platform: Platform; type: LinkType; url: string }
export interface Account { id: string; name: string }
export interface Item extends Link { id: string; firstCapturedAt: string; lastCapturedAt?: string }
export interface Collection {
  id: string; platform: Platform; account: Account; name: string;
  itemIds: string[]; sourceUrls: string[]; updatedAt: string;
}
export interface Library { version: number; items: Record<string, Item>; collections: Record<string, Collection> }
export interface Capture { sourceUrl: string; collectionName: unknown; account?: unknown; links: unknown }
export interface Row {
  platform: Platform; account: string; accountId: string; collection: string; collectionUrl: string;
  url: string; type: LinkType; firstCapturedAt: string; lastCapturedAt?: string;
}
export interface PageLink { href: string; texts?: string[] }
export interface PageSignals {
  url: string; headings?: string[]; texts?: string[]; links?: PageLink[]; savedTo?: string[]; title?: string;
}
export interface NameSuggestion { name: string; source: "page" | "url" }
// What the content script reports to the popup.
export interface CaptureState {
  running: boolean; autoScroll: boolean; collectionName: string; account: Account;
  total: number; error: string; notice: string; sourceUrl: string;
}
export interface StatusResponse extends CaptureState {
  ok: boolean; version?: number; error: string;
  detectedName?: NameSuggestion | null; detectedAccount?: (Account & { source: string }) | null;
}
type MaybeAccount = { id?: unknown; name?: unknown } | null | undefined;
type LegacyCollection = Omit<Collection, "account" | "itemIds" | "sourceUrls"> & Partial<Pick<Collection, "account" | "itemIds" | "sourceUrls">>;

function platformFor(hostname: string): Platform | null {
  if (hostname === "instagram.com" || hostname === "www.instagram.com") return "instagram";
  if (["facebook.com", "www.facebook.com", "m.facebook.com", "web.facebook.com"].includes(hostname)) return "facebook";
  return null;
}

function savedPage(rawUrl: string): Platform | null {
  const url = new URL(rawUrl);
  const platform = platformFor(url.hostname);
  return url.protocol === "https:" && platform && /(^|\/)saved(\/|$)/.test(url.pathname)
    ? platform
    : null;
}

function normalizeLink(rawUrl: string, baseUrl?: string): Link | null {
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
    const type: LinkType = segment === "p" ? "post" : segment === "tv" ? "video" : "reel";
    return { platform, type, url: `https://www.instagram.com/${segment}/${match[2]}/` };
  }
  let canonicalPath;
  let query = "";
  let type: LinkType = "post";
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

const LIBRARY_VERSION = 2;

function emptyLibrary(): Library {
  return { version: LIBRARY_VERSION, items: {}, collections: {} };
}

const emptyAccount = (): Account => ({ id: "", name: "" });

function instagramAccountFromUrl(rawUrl: string): Account | null {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (platformFor(url.hostname) !== "instagram") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  return parts[1] === "saved" && /^[A-Za-z0-9._]{1,30}$/.test(parts[0]) ? { id: parts[0], name: parts[0] } : null;
}

// Facebook embeds the signed-in user's ID and name in the page's own data blobs.
function facebookAccountFromScripts(texts: unknown[]): Account | null {
  for (const text of texts) {
    if (typeof text !== "string") continue;
    const start = text.indexOf('"CurrentUserInitialData"');
    if (start < 0) continue;
    const chunk = text.slice(start, start + 4000);
    const id = chunk.match(/"USER_ID":"(\d{1,30})"/)?.[1];
    if (!id || id === "0") continue;
    let name = "";
    try {
      name = cleanName(JSON.parse(chunk.match(/"NAME":("(?:[^"\\]|\\.)*")/)?.[1] ?? ""));
    } catch {
      name = "";
    }
    return { id, name: name || id };
  }
  return null;
}

// Instagram's account is authoritative in the URL; Facebook's comes from the page or the user.
function normalizeAccount(platform: Platform, sourceUrl: string, rawAccount: unknown): Account {
  const account = rawAccount as MaybeAccount;
  if (platform === "instagram") return instagramAccountFromUrl(sourceUrl) || emptyAccount();
  return {
    id: typeof account?.id === "string" && /^\d{1,30}$/.test(account.id) ? account.id : "",
    name: cleanName(account?.name)
  };
}

const accountKey = (account: Partial<Account> | null | undefined): string => account?.id || (account?.name || "").toLowerCase();
const sameName = (a: string | undefined, b: string | undefined): boolean => (a || "").toLowerCase() === (b || "").toLowerCase();

function collectionKey(platform: Platform, account: Account, name: string): string {
  return JSON.stringify([platform, accountKey(account), name]);
}

// Adds a collection under its account key, merging into an existing collection with the same key.
function addCollection(library: Library, collection: Omit<Collection, "id">): Collection {
  const id = collectionKey(collection.platform, collection.account, collection.name);
  const existing = library.collections[id];
  if (!existing) {
    library.collections[id] = {
      ...collection, id, itemIds: [...collection.itemIds], sourceUrls: [...collection.sourceUrls]
    };
    return library.collections[id];
  }
  for (const itemId of collection.itemIds) if (!existing.itemIds.includes(itemId)) existing.itemIds.push(itemId);
  for (const url of collection.sourceUrls) if (!existing.sourceUrls.includes(url)) existing.sourceUrls.push(url);
  if (collection.updatedAt > existing.updatedAt) existing.updatedAt = collection.updatedAt;
  return existing;
}

function rekey(library: Library, collection: Collection, account: Account): Collection {
  delete library.collections[collection.id];
  return addCollection(library, { ...collection, account });
}

// A label typed for an account that has since been detected with an ID refers to the same account.
function resolveAccount(library: Library, platform: Platform, account: Account): Account {
  if (account.id || !account.name) return account;
  for (const collection of Object.values(library.collections)) {
    const known = collection.account;
    if (collection.platform === platform && known?.id && sameName(known.name, account.name)) return { ...known };
  }
  return account;
}

// Libraries saved before accounts were recorded: Instagram accounts come from the saved-page URLs.
// A collection whose URLs span several accounts (merged by name in v1) stays unassigned.
function migrateLibrary(stored: unknown): Library {
  if (!stored || typeof stored !== "object") return emptyLibrary();
  // Earlier versions stored collections without an account.
  const library = stored as Partial<Omit<Library, "collections">> & { collections?: Record<string, LegacyCollection> };
  if (library.version === LIBRARY_VERSION) return library as Library;
  const migrated = { version: LIBRARY_VERSION, items: library.items || {}, collections: {} };
  for (const collection of Object.values(library.collections || {})) {
    const sourceUrls = collection.sourceUrls || [];
    let account = emptyAccount();
    if (collection.platform === "instagram") {
      const accounts = [...new Map(sourceUrls.map(instagramAccountFromUrl).filter(a => a !== null).map(a => [a.id, a])).values()];
      if (accounts.length === 1) account = accounts[0];
    }
    addCollection(migrated, { ...collection, itemIds: collection.itemIds || [], sourceUrls, account });
  }
  return migrated;
}

function mergeCapture(library: Library, capture: Capture, now = new Date().toISOString()) {
  const platform = savedPage(capture.sourceUrl);
  const name = typeof capture.collectionName === "string" ? capture.collectionName.trim() : "";
  if (!platform || !name || name.length > 120 || !Array.isArray(capture.links)) {
    throw new Error("Invalid collection capture.");
  }
  const account = resolveAccount(library, platform, normalizeAccount(platform, capture.sourceUrl, capture.account));
  const source = new URL(capture.sourceUrl);
  source.hash = "";
  if (account.id && account.name) {
    for (const other of Object.values(library.collections)) {
      if (other.platform === platform && !other.account?.id && other.account?.name && sameName(other.account.name, account.name)) {
        rekey(library, other, account);
      }
    }
  }
  const collectionId = collectionKey(platform, account, name);
  let collection = library.collections[collectionId];
  if (!collection && accountKey(account)) {
    // The same collection page captured before its account was known.
    const unassigned = Object.values(library.collections).find(other =>
      other.platform === platform && !accountKey(other.account) && other.name === name && other.sourceUrls.includes(source.href));
    if (unassigned) collection = rekey(library, unassigned, account);
  }
  if (!collection) {
    collection = addCollection(library, { platform, account, name, itemIds: [], sourceUrls: [], updatedAt: now });
  }
  if (account.name) collection.account = { ...account };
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

// Assigns an account to a collection captured without one (for example, Facebook data from before accounts were recorded).
function assignAccount(library: Library, collectionId: string, rawAccount: MaybeAccount): Collection {
  const collection = library.collections[collectionId];
  if (!collection) throw new Error("Collection not found.");
  if (accountKey(collection.account)) throw new Error("This collection already has an account.");
  const account = resolveAccount(library, collection.platform, {
    id: "", name: cleanName(rawAccount?.name)
  });
  if (!account.name) throw new Error("Enter an account name (1-120 characters).");
  return rekey(library, collection, account);
}

function rowsFor(library: Library, collectionId = ""): Row[] {
  const rows: Row[] = [];
  for (const collection of Object.values(library.collections)) {
    if (collectionId && collection.id !== collectionId) continue;
    for (const id of collection.itemIds) {
      const item = library.items[id];
      if (item) rows.push({
        platform: item.platform, account: collection.account?.name || "", accountId: collection.account?.id || "",
        collection: collection.name, collectionUrl: collection.sourceUrls.at(-1) || "", url: item.url,
        type: item.type, firstCapturedAt: item.firstCapturedAt, lastCapturedAt: item.lastCapturedAt
      });
    }
  }
  return rows;
}

function csvFor(rows: Row[]): string {
  const fields: (keyof Row)[] = ["platform", "account", "accountId", "collection", "collectionUrl", "url", "type", "firstCapturedAt", "lastCapturedAt"];
  function cell(value: unknown) {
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

function slugify(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
}

function cleanName(text: unknown): string {
  if (typeof text !== "string") return "";
  const name = text.replace(/\s+/g, " ").trim();
  return name.length <= 120 ? name : "";
}

function usableName(text: unknown): string {
  const name = cleanName(text);
  return name && !GENERIC_HEADINGS.has(name.toLowerCase()) && !FACEBOOK_META.test(name) ? name : "";
}

function facebookCollectionId(url: URL): string {
  const params = url.searchParams;
  return params.get("list_id") || params.get("collection_id") || "";
}

// Facebook URLs carry only a collection ID, so the name comes from page signals, strongest first:
// the navigation link for the same ID, the "Saved to <name>" line most items agree on,
// headings, then the tab title.
function facebookName(url: string, { headings, links, savedTo, title }: Required<Omit<PageSignals, "url" | "texts">>): string {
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
  const counts = new Map<string, number>();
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
function collectionNameFromPage({ url, headings = [], texts = [], links = [], savedTo = [], title = "" }: PageSignals): NameSuggestion | null {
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

function findCollectionForSource(library: unknown, rawUrl: string): Collection | null {
  const platform = savedPage(rawUrl);
  if (!platform) return null;
  const source = new URL(rawUrl);
  source.hash = "";
  let match: Collection | null = null;
  for (const collection of Object.values(migrateLibrary(library).collections)) {
    if (collection.platform !== platform || !collection.sourceUrls.includes(source.href)) continue;
    if (!match || collection.updatedAt > match.updatedAt) match = collection;
  }
  return match;
}

const api = {
  CONTENT_VERSION: 4,
  platformFor, savedPage, normalizeLink, emptyLibrary, migrateLibrary, mergeCapture, assignAccount, rowsFor, csvFor,
  collectionNameFromPage, findCollectionForSource, instagramAccountFromUrl, facebookAccountFromScripts
};
export type Core = typeof api;

declare global {
  var CollectionLinksCore: Core;
}
globalThis.CollectionLinksCore = api;
// Node's CommonJS loader (the tests) reads the API from module.exports.
declare const module: { exports: unknown } | undefined;
if (typeof module !== "undefined") module.exports = api;
