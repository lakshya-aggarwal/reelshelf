const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const core = require("../core.js");

function worker() {
  let library = core.emptyLibrary();
  let listener;
  let failWrite = false;
  const errors = [];
  const context = {
    CollectionLinksCore: core,
    URL,
    importScripts() {},
    console: { error(...args) { errors.push(args); } },
    chrome: {
      runtime: {
        id: "test",
        getURL: name => `chrome-extension://test/${name}`,
        onMessage: { addListener(fn) { listener = fn; } }
      },
      storage: {
        local: {
          async get() { return { library: structuredClone(library) }; },
          async set(value) {
            if (failWrite) throw new Error("Storage quota exceeded");
            library = structuredClone(value.library);
          }
        }
      }
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../background.js"), "utf8"), context);
  return {
    send(message, sender = { id: "test", tab: { id: 1 }, url: "https://www.instagram.com/user/saved/recipes/" }) {
      return new Promise(resolve => listener(message, sender, resolve));
    },
    library: () => library,
    failWrites(value) { failWrite = value; },
    errors
  };
}

test("concurrent capture batches preserve every item and collection membership", async () => {
  const background = worker();
  const results = await Promise.all([
    background.send({ action: "capture", collectionName: "Recipes", links: ["https://instagram.com/reel/ABC/"] }),
    background.send({ action: "capture", collectionName: "Recipes", links: ["https://instagram.com/p/SECOND/"] }),
    background.send({ action: "capture", collectionName: "Weekend", links: ["https://instagram.com/reel/ABC/"] })
  ]);
  assert.ok(results.every(result => result.ok));
  assert.equal(Object.keys(background.library().items).length, 2);
  assert.equal(core.rowsFor(background.library()).length, 3);
});

test("storage failures are reported and subsequent batches can recover", async () => {
  const background = worker();
  const capture = { action: "capture", collectionName: "Recipes", links: ["https://instagram.com/reel/ABC/"] };
  background.failWrites(true);
  const failed = await background.send(capture);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "Storage quota exceeded");
  assert.equal(background.errors.length, 1);
  assert.equal(Object.keys(background.library().items).length, 0);
  background.failWrites(false);
  assert.equal((await background.send(capture)).ok, true);
  assert.equal(Object.keys(background.library().items).length, 1);
});

test("only supported page senders can capture and only the library can delete", async () => {
  const background = worker();
  const capture = { action: "capture", collectionName: "Recipes", links: ["https://instagram.com/reel/ABC/"] };
  assert.equal((await background.send(capture, { id: "test", tab: { id: 1 }, url: "https://example.com/saved/" })).ok, false);
  await background.send(capture);
  assert.equal((await background.send({ action: "clearLibrary" })).ok, false);
  assert.equal((await background.send({ action: "clearLibrary" }, { id: "test", tab: { id: 2 }, url: "chrome-extension://test/popup.html" })).ok, false);
  assert.equal((await background.send({ action: "clearLibrary" }, { id: "other", tab: { id: 2 }, url: "chrome-extension://test/library.html" })).ok, false);
  assert.equal(Object.keys(background.library().items).length, 1);
  // The library runs in a regular tab, so Chrome includes sender.tab for it.
  assert.equal((await background.send({ action: "clearLibrary" }, { id: "test", tab: { id: 2 }, url: "chrome-extension://test/library.html#top" })).ok, true);
  assert.equal(Object.keys(background.library().items).length, 0);
});

test("migrates a stored v1 library at startup and assigns accounts only from the library page", async () => {
  let library = {
    version: 1, items: {},
    collections: {
      '["facebook","Videos"]': { id: '["facebook","Videos"]', platform: "facebook", name: "Videos", itemIds: [],
        sourceUrls: ["https://www.facebook.com/saved/?list_id=9"], updatedAt: "2026-01-01" }
    }
  };
  let listener;
  const context = {
    CollectionLinksCore: core, URL, importScripts() {}, console: { error() {} },
    chrome: {
      runtime: { id: "test", getURL: name => `chrome-extension://test/${name}`, onMessage: { addListener(fn) { listener = fn; } } },
      storage: { local: { async get() { return { library: structuredClone(library) }; }, async set(value) { library = structuredClone(value.library); } } }
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../background.js"), "utf8"), context);
  const send = (message, sender) => new Promise(resolve => listener(message, sender, resolve));
  const unassignedId = JSON.stringify(["facebook", "", "Videos"]);
  assert.equal((await send({ action: "assignAccount", collectionId: unassignedId, account: { name: "Personal" } },
    { id: "test", tab: { id: 1 }, url: "https://www.facebook.com/saved/" })).ok, false);
  assert.equal(library.version, 2);
  assert.ok(library.collections[unassignedId]);
  const assigned = await send({ action: "assignAccount", collectionId: unassignedId, account: { name: "Personal" } },
    { id: "test", tab: { id: 2 }, url: "chrome-extension://test/library.html" });
  assert.equal(assigned.ok, true);
  assert.deepEqual(library.collections[assigned.collectionId].account, { id: "", name: "Personal" });
});

test("runs as a Firefox/Zen event page, where core.js is preloaded and importScripts doesn't exist", async () => {
  let listener;
  let library;
  const context = {
    CollectionLinksCore: core, URL, console: { error() {} },
    chrome: {
      runtime: { id: "test", getURL: name => `moz-extension://uuid/${name}`, onMessage: { addListener(fn) { listener = fn; } } },
      storage: { local: { async get() { return { library }; }, async set(value) { library = structuredClone(value.library); } } }
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../background.js"), "utf8"), context);
  const response = await new Promise(resolve => listener(
    { action: "capture", collectionName: "Recipes", links: ["https://www.instagram.com/reel/ABC/"] },
    { id: "test", tab: { id: 1 }, url: "https://www.instagram.com/user/saved/recipes/1/" }, resolve));
  assert.equal(response.ok, true);
  assert.equal(core.rowsFor(library)[0].account, "user");
  const cleared = await new Promise(resolve => listener({ action: "clearLibrary" },
    { id: "test", tab: { id: 2 }, url: "moz-extension://uuid/library.html" }, resolve));
  assert.equal(cleared.ok, true);
});
