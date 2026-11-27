"use strict";

let library = CollectionLinksCore.emptyLibrary();
let displayed = [];
const select = document.getElementById("collection");
const search = document.getElementById("search");
const statusElement = document.getElementById("status");

function render() {
  const selected = select.value;
  select.replaceChildren(new Option("All collections", ""));
  Object.values(library.collections)
    .sort((a, b) => a.platform.localeCompare(b.platform) || a.name.localeCompare(b.name))
    .forEach(collection => select.add(new Option(`${collection.platform} / ${collection.name} (${collection.itemIds.length})`, collection.id)));
  select.value = library.collections[selected] ? selected : "";
  const query = search.value.trim().toLowerCase();
  displayed = CollectionLinksCore.rowsFor(library, select.value)
    .filter(row => `${row.collection} ${row.url} ${row.platform} ${row.type}`.toLowerCase().includes(query))
    .sort((a, b) => a.platform.localeCompare(b.platform) || a.collection.localeCompare(b.collection) || a.url.localeCompare(b.url));
  const fragment = document.createDocumentFragment();
  for (const row of displayed) {
    const tr = document.createElement("tr");
    for (const field of ["platform", "collection", "type", "url", "firstCapturedAt"]) {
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
      } else {
        td.textContent = field === "firstCapturedAt" ? new Date(row[field]).toLocaleString() : row[field];
      }
      tr.append(td);
    }
    fragment.append(tr);
  }
  document.getElementById("rows").replaceChildren(fragment);
  statusElement.textContent = `${Object.keys(library.items).length} unique items in ${Object.keys(library.collections).length} collections; ${displayed.length} memberships displayed. Capture dates are not original saved dates.`;
  document.getElementById("csv").disabled = !displayed.length;
}

function download(text, mime, name) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

select.addEventListener("change", render);
search.addEventListener("input", render);
document.getElementById("csv").addEventListener("click", () => download(CollectionLinksCore.csvFor(displayed), "text/csv;charset=utf-8", "reelshelf.csv"));
document.getElementById("json").addEventListener("click", () => download(JSON.stringify(library, null, 2), "application/json", "reelshelf.json"));
document.getElementById("clear").addEventListener("click", async () => {
  if (!confirm("Stop all captures first. Delete every locally stored collection and link?")) return;
  try {
    const response = await chrome.runtime.sendMessage({ action: "clearLibrary" });
    if (!response?.ok) throw new Error(response?.error || "No response from extension storage.");
    library = CollectionLinksCore.emptyLibrary();
    render();
  } catch (error) {
    statusElement.textContent = `Unable to clear library: ${error.message}`;
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.library) {
    library = changes.library.newValue || CollectionLinksCore.emptyLibrary();
    render();
  }
});
(async () => {
  try {
    const stored = await chrome.storage.local.get("library");
    library = stored.library || CollectionLinksCore.emptyLibrary();
    render();
  } catch (error) {
    statusElement.textContent = `Unable to load library: ${error.message}`;
  }
})();
