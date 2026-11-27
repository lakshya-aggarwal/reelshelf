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
  for (const url of ["https://instagram.com/user/", "https://cdn.instagram.com/reel/123/", "javascript:alert(1)", "https://instagram.com/reel/123/extra"]) {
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
