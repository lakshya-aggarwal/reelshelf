"use strict";

import type { Library, Platform, Row } from "./core";
import { byId, messageOf } from "./dom";

let library: Library = CollectionLinksCore.emptyLibrary();
let displayed: Row[] = [];
const accountSelect = byId<HTMLSelectElement>("account");
const select = byId<HTMLSelectElement>("collection");
const search = byId<HTMLInputElement>("search");
const statusElement = byId("status");

const accountKeyOf = (platform: Platform, id: string | undefined, name: string | undefined): string => JSON.stringify([platform, id || (name || "").toLowerCase()]);
const accountLabel = (name: string | undefined): string => name || "Unknown account";

function renderFilters() {
  const accounts = new Map<string, string>();
  for (const collection of Object.values(library.collections)) {
    const key = accountKeyOf(collection.platform, collection.account?.id, collection.account?.name);
    if (!accounts.has(key)) accounts.set(key, `${collection.platform} / ${accountLabel(collection.account?.name)}`);
  }
  const selectedAccount = accountSelect.value;
  accountSelect.replaceChildren(new Option("All accounts", ""));
  [...accounts].sort((a, b) => a[1].localeCompare(b[1])).forEach(([key, label]) => accountSelect.add(new Option(label, key)));
  accountSelect.value = accounts.has(selectedAccount) ? selectedAccount : "";

  const selected = select.value;
  select.replaceChildren(new Option("All collections", ""));
  Object.values(library.collections)
    .filter(collection => !accountSelect.value || accountKeyOf(collection.platform, collection.account?.id, collection.account?.name) === accountSelect.value)
    .sort((a, b) => a.platform.localeCompare(b.platform) || accountLabel(a.account?.name).localeCompare(accountLabel(b.account?.name)) || a.name.localeCompare(b.name))
    .forEach(collection => select.add(new Option(
      `${collection.platform} / ${accountLabel(collection.account?.name)} / ${collection.name} (${collection.itemIds.length})`, collection.id)));
  select.value = [...select.options].some(option => option.value === selected) ? selected : "";
}

function render() {
  renderFilters();
  const query = search.value.trim().toLowerCase();
  displayed = CollectionLinksCore.rowsFor(library, select.value)
    .filter(row => !accountSelect.value || accountKeyOf(row.platform, row.accountId, row.account) === accountSelect.value)
    .filter(row => `${row.account} ${row.collection} ${row.url} ${row.platform} ${row.type}`.toLowerCase().includes(query))
    .sort((a, b) => a.platform.localeCompare(b.platform) || a.account.localeCompare(b.account) || a.collection.localeCompare(b.collection) || a.url.localeCompare(b.url));
  const fragment = document.createDocumentFragment();
  for (const row of displayed) {
    const tr = document.createElement("tr");
    for (const field of ["platform", "account", "collection", "type", "url", "firstCapturedAt"] as const) {
      const td = document.createElement("td");
      if (field === "url") {
        const validated = CollectionLinksCore.normalizeLink(row.url);
        if (validated) {
          const link = document.createElement("a");
          link.href = validated.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = row.url;
          td.append(link);
        } else {
          td.textContent = "Unsupported URL";
        }
      } else if (field === "account") {
        td.textContent = accountLabel(row.account);
      } else {
        td.textContent = field === "firstCapturedAt" ? new Date(row[field]).toLocaleString() : row[field];
      }
      tr.append(td);
    }
    fragment.append(tr);
  }
  byId("rows").replaceChildren(fragment);
  statusElement.textContent = `${Object.keys(library.items).length} unique items in ${Object.keys(library.collections).length} collections; ${displayed.length} memberships displayed. Capture dates are not original saved dates.`;
  byId<HTMLButtonElement>("csv").disabled = !displayed.length;
}

// Rebuilt only when the library changes, so typing in these fields isn't interrupted by filtering.
function renderUnassigned() {
  const unassigned = Object.values(library.collections).filter(collection => !collection.account?.id && !collection.account?.name);
  byId("unassigned").hidden = !unassigned.length;
  const namesByPlatform = new Map<Platform, Set<string>>();
  for (const collection of Object.values(library.collections)) {
    if (!collection.account?.name) continue;
    if (!namesByPlatform.has(collection.platform)) namesByPlatform.set(collection.platform, new Set());
    namesByPlatform.get(collection.platform)?.add(collection.account.name);
  }
  // One suggestion list per platform, so Facebook collections only suggest Facebook accounts.
  byId("account-suggestions").replaceChildren(...[...namesByPlatform].map(([platform, names]) => {
    const datalist = document.createElement("datalist");
    datalist.id = `known-accounts-${platform}`;
    datalist.append(...[...names].sort().map(name => new Option(name)));
    return datalist;
  }));
  const list = byId("unassigned-list");
  list.replaceChildren(...unassigned.map(collection => {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `${collection.platform} / ${collection.name} (${collection.itemIds.length} links)`;
    const input = document.createElement("input");
    input.setAttribute("list", `known-accounts-${collection.platform}`);
    input.maxLength = 120;
    input.placeholder = "Account name";
    input.setAttribute("aria-label", `Account for ${collection.platform} / ${collection.name}`);
    const button = document.createElement("button");
    button.textContent = "Assign";
    button.addEventListener("click", async () => {
      const name = input.value.trim();
      if (!name) {
        statusElement.textContent = `Enter an account name for ${collection.name}.`;
        input.focus();
        return;
      }
      button.disabled = true;
      try {
        const response = await chrome.runtime.sendMessage({ action: "assignAccount", collectionId: collection.id, account: { name } });
        if (!response?.ok) throw new Error(response?.error || "No response from extension storage.");
        statusElement.textContent = `Assigned ${collection.name} to ${name}.`;
      } catch (error) {
        statusElement.textContent = `Unable to assign account: ${messageOf(error)}`;
        button.disabled = false;
      }
    });
    item.append(label, input, button);
    return item;
  }));
}

function setLibrary(value: unknown) {
  library = CollectionLinksCore.migrateLibrary(value);
  render();
  renderUnassigned();
}

function download(text: string, mime: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvFileName() {
  if (!accountSelect.value) return "reelshelf.csv";
  const [platform, key]: [string, string] = JSON.parse(accountSelect.value);
  const slug = `${platform}-${key}`.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `reelshelf-${slug || "account"}.csv`;
}

accountSelect.addEventListener("change", render);
select.addEventListener("change", render);
search.addEventListener("input", render);
byId("csv").addEventListener("click", () => download(CollectionLinksCore.csvFor(displayed), "text/csv;charset=utf-8", csvFileName()));
byId("json").addEventListener("click", () => download(JSON.stringify(library, null, 2), "application/json", "reelshelf.json"));
byId("clear").addEventListener("click", async () => {
  if (!confirm("Stop all captures first. Delete every locally stored collection and link?")) return;
  try {
    const response = await chrome.runtime.sendMessage({ action: "clearLibrary" });
    if (!response?.ok) throw new Error(response?.error || "No response from extension storage.");
    setLibrary(CollectionLinksCore.emptyLibrary());
  } catch (error) {
    statusElement.textContent = `Unable to clear library: ${messageOf(error)}`;
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.library) setLibrary(changes.library.newValue);
});
(async () => {
  try {
    const stored = await chrome.storage.local.get("library");
    setLibrary(stored.library);
  } catch (error) {
    statusElement.textContent = `Unable to load library: ${messageOf(error)}`;
  }
})();
