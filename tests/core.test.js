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
  assert.equal(core.rowsFor(library, JSON.stringify(["instagram", "Recipes"])).length, 1);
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
