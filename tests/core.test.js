const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../core.js");

test("recognizes saved pages but rejects feeds, impostor domains and HTTP", () => {
  assert.equal(core.savedPage("https://www.instagram.com/alex/saved/travel/"), "instagram");
  assert.equal(core.savedPage("https://www.facebook.com/saved/?collection_id=123"), "facebook");
  for (const url of ["https://www.instagram.com/", "https://facebook.com.evil.test/saved/", "http://facebook.com/saved/"]) {
    assert.equal(core.savedPage(url), null);
  }
});

test("canonicalizes Instagram links and excludes navigation and CDN resources", () => {
  assert.deepEqual(core.normalizeLink("/reels/ABC_123/?igsh=tracking", "https://www.instagram.com/user/saved/"), {
    platform: "instagram", type: "reel", url: "https://www.instagram.com/reel/ABC_123/"
  });
  assert.equal(core.normalizeLink("https://instagram.com/p/ABC/#fragment").type, "post");
  assert.deepEqual(core.normalizeLink("/creator.name_1/reel/XYZ/", "https://www.instagram.com/u/saved/"), {
    platform: "instagram", type: "reel", url: "https://www.instagram.com/reel/XYZ/"
  });
  assert.equal(core.normalizeLink("https://instagram.com/creator/p/ABC/").url, "https://www.instagram.com/p/ABC/");
  assert.equal(core.normalizeLink("https://instagram.com/tv/OLD/").type, "video");
  for (const url of ["https://instagram.com/user/", "https://cdn.instagram.com/reel/123/", "javascript:alert(1)", "https://instagram.com/reel/123/extra", "https://instagram.com/reels/audio/123/", "https://instagram.com/a/b/p/ABC/"]) {
    assert.equal(core.normalizeLink(url), null);
  }
});

test("retains Facebook identity parameters and rejects unresolvable share links", () => {
  assert.equal(core.normalizeLink("https://m.facebook.com/story.php?story_fbid=pfbid123&id=42&tracking=x").url,
    "https://www.facebook.com/permalink.php?story_fbid=pfbid123&id=42");
  assert.equal(core.normalizeLink("https://facebook.com/watch/?v=123&ref=saved").url,
    "https://www.facebook.com/watch/?v=123");
  assert.equal(core.normalizeLink("https://facebook.com/groups/travel/permalink/123/").url,
    "https://www.facebook.com/groups/travel/posts/123/");
  assert.equal(core.normalizeLink("https://facebook.com/user/posts/pfbidABC/?ref=saved").type, "post");
  assert.equal(core.normalizeLink("https://facebook.com/reel/123/").type, "reel");
  for (const url of ["https://facebook.com/share/r/abc/", "https://facebook.com/story.php?story_fbid=123", "https://facebook.com/watch/?v=abc"]) {
    assert.equal(core.normalizeLink(url), null);
  }
});

test("deduplicates items while preserving multiple collection memberships and capture dates", () => {
  const library = core.emptyLibrary();
  const sourceUrl = "https://instagram.com/user/saved/1/";
  const links = ["https://instagram.com/reel/ABC/", "https://instagram.com/reel/ABC/?tracking=1"];
  const first = core.mergeCapture(library, { sourceUrl, collectionName: "Recipes", links }, "2026-01-01T00:00:00Z");
  assert.equal(first.addedItems, 1);
  assert.equal(first.addedMemberships, 1);
  const second = core.mergeCapture(library, { sourceUrl, collectionName: "Recipes", links }, "2026-01-02T00:00:00Z");
  assert.equal(second.addedMemberships, 0);
  core.mergeCapture(library, { sourceUrl, collectionName: "Weekend", links }, "2026-01-03T00:00:00Z");
  assert.equal(Object.keys(library.items).length, 1);
  assert.equal(core.rowsFor(library).length, 2);
  assert.equal(core.rowsFor(library)[0].firstCapturedAt, "2026-01-01T00:00:00Z");
  assert.equal(core.rowsFor(library)[0].lastCapturedAt, "2026-01-03T00:00:00Z");
  assert.equal(core.rowsFor(library, JSON.stringify(["instagram", "user", "Recipes"])).length, 1);
});

test("rejects invalid capture contexts and ignores cross-platform content links", () => {
  assert.throws(() => core.mergeCapture(core.emptyLibrary(), { sourceUrl: "https://instagram.com/", collectionName: "Test", links: [] }));
  assert.throws(() => core.mergeCapture(core.emptyLibrary(), { sourceUrl: "https://instagram.com/user/saved/", collectionName: " ", links: [] }));
  const result = core.mergeCapture(core.emptyLibrary(), {
    sourceUrl: "https://instagram.com/user/saved/", collectionName: "__proto__",
    links: ["https://facebook.com/reel/123/", "https://instagram.com/p/ABC/"]
  });
  assert.equal(result.collectionTotal, 1);
});

test("CSV preserves membership rows, escapes quotes and neutralizes formulas", () => {
  const csv = core.csvFor([
    { platform: "instagram", collection: 'Travel, "ideas"\nLater', url: "https://www.instagram.com/p/ABC/", type: "post" },
    { platform: "instagram", collection: " =HYPERLINK(\"bad\")", url: "https://www.instagram.com/p/ABC/", type: "post" }
  ]);
  assert.ok(csv.includes('"Travel, ""ideas""\nLater"'));
  assert.ok(csv.includes('"\' =HYPERLINK(""bad"")"'));
  assert.equal(csv.match(/https:\/\/www.instagram.com\/p\/ABC\//g).length, 2);
});

test("Instagram name detection prefers page text matching the URL slug", () => {
  const url = "https://www.instagram.com/alex/saved/weekend-trips/17900000000/";
  assert.deepEqual(core.collectionNameFromPage({ url, headings: ["alex"], texts: ["Saved", "Weekend Trips!", "Weekend"] }),
    { name: "Weekend Trips!", source: "page" });
  assert.deepEqual(core.collectionNameFromPage({ url, texts: ["alex", "Unrelated"] }),
    { name: "Weekend trips", source: "url" });
  assert.deepEqual(core.collectionNameFromPage({
    url: "https://www.instagram.com/alex/saved/%E0%A4%96%E0%A4%BE%E0%A4%A8%E0%A4%BE/1/", texts: ["खाना"]
  }), { name: "खाना", source: "page" });
  assert.equal(core.collectionNameFromPage({ url: "https://www.instagram.com/alex/saved/" }), null);
  assert.equal(core.collectionNameFromPage({ url: "https://www.instagram.com/saved/saved/" }), null);
});

test("Facebook name detection skips generic headings and overlong text", () => {
  const url = "https://www.facebook.com/saved/?list_id=123";
  assert.deepEqual(core.collectionNameFromPage({ url, headings: ["Saved", " All ", "x".repeat(121), "  Recipes   to try "] }),
    { name: "Recipes to try", source: "page" });
  assert.equal(core.collectionNameFromPage({ url, headings: ["Saved", "Your collections"] }), null);
  assert.equal(core.collectionNameFromPage({ url: "https://example.com/saved/", headings: ["Recipes"] }), null);
});

test("Facebook name detection uses the matching collection link before weaker signals", () => {
  const url = "https://www.facebook.com/saved/?list_id=111&referrer=SAVE_DASHBOARD";
  const links = [
    { href: "https://www.facebook.com/saved/?list_id=222", texts: ["Travel", "Public"] },
    { href: "/saved/?list_id=111&ref=nav", texts: ["Only me", "Recipes", "4 items"] }
  ];
  assert.deepEqual(core.collectionNameFromPage({ url, links, headings: ["Wrong heading"], savedTo: ["Saved to Other"] }),
    { name: "Recipes", source: "page" });
  assert.equal(core.collectionNameFromPage({ url: "https://www.facebook.com/saved/?list_id=999", links, headings: ["Fallback"] }).name,
    "Fallback");
});

test("Facebook name detection uses the dominant Saved to label, then the tab title", () => {
  const url = "https://www.facebook.com/saved/?list_id=5";
  const savedTo = ["Saved to Weekend Trips", "Saved to  Weekend Trips · Video", "Saved to Weekend Trips", "Saved to Other"];
  assert.equal(core.collectionNameFromPage({ url, savedTo, headings: ["Heading"] }).name, "Weekend Trips");
  assert.equal(core.collectionNameFromPage({ url, savedTo: ["Saved to A", "Saved to B"], headings: ["Heading"] }).name, "Heading");
  assert.equal(core.collectionNameFromPage({ url, title: "(3) Recipes to try | Facebook" }).name, "Recipes to try");
  assert.equal(core.collectionNameFromPage({ url, title: "Saved | Facebook" }), null);
});

test("finds the most recent collection previously captured from the same page", () => {
  const library = core.emptyLibrary();
  const sourceUrl = "https://www.instagram.com/alex/saved/trips/1/";
  core.mergeCapture(library, { sourceUrl, collectionName: "Trips", links: [] }, "2026-01-01T00:00:00Z");
  core.mergeCapture(library, { sourceUrl, collectionName: "Weekend Trips", links: [] }, "2026-01-02T00:00:00Z");
  assert.equal(core.findCollectionForSource(library, sourceUrl + "#top").name, "Weekend Trips");
  assert.equal(core.findCollectionForSource(library, "https://www.instagram.com/alex/saved/other/2/"), null);
  assert.equal(core.findCollectionForSource(undefined, sourceUrl), null);
});

test("migrates libraries saved without accounts, deriving Instagram usernames from saved-page URLs", () => {
  const v1 = {
    version: 1,
    items: {
      "instagram:https://www.instagram.com/p/A/": { id: "instagram:https://www.instagram.com/p/A/", platform: "instagram", url: "https://www.instagram.com/p/A/", type: "post" },
      "facebook:https://www.facebook.com/reel/1/": { id: "facebook:https://www.facebook.com/reel/1/", platform: "facebook", url: "https://www.facebook.com/reel/1/", type: "reel" }
    },
    collections: {
      '["instagram","Recipes"]': { id: '["instagram","Recipes"]', platform: "instagram", name: "Recipes", updatedAt: "2026-01-01",
        itemIds: ["instagram:https://www.instagram.com/p/A/"], sourceUrls: ["https://www.instagram.com/_laggarwal/saved/recipes/1/"] },
      '["instagram","Shared name"]': { id: '["instagram","Shared name"]', platform: "instagram", name: "Shared name", updatedAt: "2026-01-01",
        itemIds: [], sourceUrls: ["https://www.instagram.com/alice/saved/x/1/", "https://www.instagram.com/bob/saved/x/2/"] },
      '["facebook","Videos"]': { id: '["facebook","Videos"]', platform: "facebook", name: "Videos", updatedAt: "2026-01-01",
        itemIds: ["facebook:https://www.facebook.com/reel/1/"], sourceUrls: ["https://www.facebook.com/saved/?list_id=9"] }
    }
  };
  const migrated = core.migrateLibrary(v1);
  assert.equal(migrated.version, 2);
  assert.deepEqual(Object.keys(migrated.items), Object.keys(v1.items));
  const rows = core.rowsFor(migrated);
  assert.deepEqual(rows.map(row => [row.platform, row.account, row.accountId, row.collection]).sort(), [
    ["facebook", "", "", "Videos"],
    ["instagram", "_laggarwal", "_laggarwal", "Recipes"]
  ]);
  assert.deepEqual(migrated.collections[JSON.stringify(["instagram", "", "Shared name"])].account, { id: "", name: "" });
  assert.equal(core.migrateLibrary(migrated), migrated);
  assert.equal(core.findCollectionForSource(v1, "https://www.instagram.com/_laggarwal/saved/recipes/1/").account.name, "_laggarwal");
});

test("keeps collections with the same name separate per account and exports account columns", () => {
  const library = core.emptyLibrary();
  const links = ["https://www.instagram.com/reel/SAME/"];
  core.mergeCapture(library, { sourceUrl: "https://www.instagram.com/alice/saved/recipes/1/", collectionName: "Recipes", links,
    account: { id: "spoofed", name: "spoofed" } });
  core.mergeCapture(library, { sourceUrl: "https://www.instagram.com/bob/saved/recipes/2/", collectionName: "Recipes", links });
  const rows = core.rowsFor(library);
  assert.deepEqual(rows.map(row => row.account).sort(), ["alice", "bob"]);
  assert.equal(Object.keys(library.items).length, 1);
  const csv = core.csvFor(rows);
  assert.ok(csv.startsWith("platform,account,accountId,collection,collectionUrl,url,type,firstCapturedAt,lastCapturedAt"));
  assert.ok(csv.includes('"instagram","alice","alice","Recipes","https://www.instagram.com/alice/saved/recipes/1/","https://www.instagram.com/reel/SAME/"'));
});

test("Facebook accounts adopt matching unassigned collections and unify typed names with detected IDs", () => {
  const library = core.emptyLibrary();
  const sourceUrl = "https://www.facebook.com/saved/?list_id=9";
  core.mergeCapture(library, { sourceUrl, collectionName: "Videos", links: ["https://www.facebook.com/reel/1/"] });
  core.mergeCapture(library, { sourceUrl: "https://www.facebook.com/saved/?list_id=10", collectionName: "Typed",
    account: { id: "", name: "lakshya aggarwal" }, links: ["https://www.facebook.com/reel/3/"] });
  core.mergeCapture(library, { sourceUrl, collectionName: "Videos", account: { id: "1000123", name: "Lakshya Aggarwal" },
    links: ["https://www.facebook.com/reel/2/"] });
  const rows = core.rowsFor(library);
  assert.equal(Object.keys(library.collections).length, 2);
  assert.ok(rows.every(row => row.accountId === "1000123" && row.account === "Lakshya Aggarwal"));
  assert.equal(rows.filter(row => row.collection === "Videos").length, 2);
  core.mergeCapture(library, { sourceUrl, collectionName: "Videos", account: { id: "", name: "LAKSHYA AGGARWAL" },
    links: ["https://www.facebook.com/reel/4/"] });
  assert.equal(Object.keys(library.collections).length, 2);
  assert.equal(core.mergeCapture(library, { sourceUrl, collectionName: "Videos", account: { id: "not-numeric", name: "Other" }, links: [] })
    .library.collections[JSON.stringify(["facebook", "other", "Videos"])].account.id, "");
});

test("assigns an account to an unassigned collection, merging into that account's collection", () => {
  const library = core.emptyLibrary();
  core.mergeCapture(library, { sourceUrl: "https://www.facebook.com/saved/?list_id=1", collectionName: "Videos",
    account: { id: "42", name: "Work Profile" }, links: ["https://www.facebook.com/reel/1/"] });
  core.mergeCapture(library, { sourceUrl: "https://www.facebook.com/saved/?list_id=2", collectionName: "Videos",
    links: ["https://www.facebook.com/reel/1/", "https://www.facebook.com/reel/2/"] });
  const unassignedId = JSON.stringify(["facebook", "", "Videos"]);
  assert.ok(library.collections[unassignedId]);
  const merged = core.assignAccount(library, unassignedId, { name: "work profile" });
  assert.equal(merged.id, JSON.stringify(["facebook", "42", "Videos"]));
  assert.equal(library.collections[unassignedId], undefined);
  assert.deepEqual(merged.itemIds.sort(), ["facebook:https://www.facebook.com/reel/1/", "facebook:https://www.facebook.com/reel/2/"]);
  assert.deepEqual(merged.sourceUrls.sort(), ["https://www.facebook.com/saved/?list_id=1", "https://www.facebook.com/saved/?list_id=2"]);
  assert.throws(() => core.assignAccount(library, merged.id, { name: "Other" }), /already has an account/);
  assert.throws(() => core.assignAccount(library, "missing", { name: "Other" }), /not found/);
});

test("assignAccount requires a name", () => {
  const library = core.emptyLibrary();
  core.mergeCapture(library, { sourceUrl: "https://www.facebook.com/saved/?list_id=1", collectionName: "Videos", links: [] });
  assert.throws(() => core.assignAccount(library, JSON.stringify(["facebook", "", "Videos"]), { name: "  " }), /Enter an account name/);
});

test("reads the signed-in Facebook account from embedded page data", () => {
  const blob = 'x["CurrentUserInitialData",[],{"ACCOUNT_ID":"1000123","USER_ID":"1000123","NAME":"Lakshya \\u00c0ggarwal","SHORT_NAME":"Lakshya"},270]y';
  assert.deepEqual(core.facebookAccountFromScripts(["unrelated", blob]), { id: "1000123", name: "Lakshya Àggarwal" });
  assert.equal(core.facebookAccountFromScripts(['["CurrentUserInitialData",[],{"USER_ID":"0","NAME":""}]']), null);
  assert.equal(core.facebookAccountFromScripts(['"USER_ID":"5"']), null);
  assert.deepEqual(core.instagramAccountFromUrl("https://www.instagram.com/_laggarwal/saved/ai-based-development/1/"),
    { id: "_laggarwal", name: "_laggarwal" });
  assert.equal(core.instagramAccountFromUrl("https://www.facebook.com/x/saved/"), null);
});
