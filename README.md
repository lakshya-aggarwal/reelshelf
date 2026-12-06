# ReelShelf

An experimental, local-only Manifest V3 extension for Chrome, Edge, Firefox, and Firefox-based browsers such as Zen. It captures loaded post and reel links from a saved collection, with optional paced auto-scrolling. No build step, runtime dependencies, backend, credentials, cookie access, or private API calls. One codebase and one `manifest.json` serve every browser.

## Install

ReelShelf is written in TypeScript (`src/`). Build it once before loading it, and again after each code change:

```sh
npm install
npm run build
```

This writes `core.js`, `background.js`, `content.js`, `popup.js` and `library.js` next to `manifest.json`. They are build output and are not committed.

### Chrome / Edge

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select this directory.
4. Pin **ReelShelf** to the toolbar.

Chrome shows warnings for the Firefox-only manifest keys (`background.scripts`, `browser_specific_settings`). They are expected and harmless: Chrome ignores those keys and runs `background.js` as a service worker.

### Firefox / Zen (Firefox 140 or later)

Zen is built on Firefox, so the steps are the same in both. Zen's address bar accepts the same `about:` pages.

#### Option A: quick test (removed when the browser restarts)

1. Get the code: `git clone https://github.com/lakshya-aggarwal/reelshelf.git` (or download the ZIP from GitHub and unzip it), then run `npm install` and `npm run build` in that folder.
2. In Zen, open `about:debugging#/runtime/this-firefox`.
3. Choose **Load Temporary Add-on…** and select `manifest.json` inside the `reelshelf` folder.
4. Pin it: open the extensions (puzzle-piece) menu in the toolbar, then choose the gear next to **ReelShelf** → **Pin to Toolbar**.
5. After editing the code, run `npm run build`, choose **Reload** next to ReelShelf on the same `about:debugging` page, then reload any open Instagram or Facebook tabs.

A temporary add-on is removed when Zen restarts, and its stored library is removed with it. Export a JSON or CSV backup before restarting, or use Option B.

#### Option B: permanent install (signed by Mozilla)

Release builds of Firefox and Firefox-based browsers like Zen only keep add-ons signed by Mozilla. Signing for personal use is free and doesn't publish the add-on (the *unlisted* channel).

1. Sign in at [addons.mozilla.org](https://addons.mozilla.org/) (a free Firefox account) and open [Manage API Keys](https://addons.mozilla.org/developers/addon/api/key/). Choose **Generate new credentials** and copy the **JWT issuer** and **JWT secret**.
2. In a terminal, from the `reelshelf` folder:

   ```bash
   npm install
   export WEB_EXT_API_KEY="<JWT issuer>"
   export WEB_EXT_API_SECRET="<JWT secret>"
   npm run sign:firefox
   ```

   Signing usually takes a few minutes. Keep the credentials out of the repository and out of shell history files you share.
3. The signed file appears in `web-ext-artifacts/` (for example `reelshelf-0.1.0.xpi`). Drag it into a Zen window, or open `about:addons` → gear menu → **Install Add-on From File…**, select the `.xpi`, and confirm.
4. Pin ReelShelf to the toolbar as in Option A, step 4.

To install an update, increase `version` in `manifest.json` (for example `0.1.0` → `0.1.1`), sign again, and install the new `.xpi` over the old one. Mozilla rejects a version that was already signed. Updating keeps the stored library; removing the add-on deletes it, so export a JSON backup first.

#### Check it works in Zen

1. Open one of your saved collections, for example `https://www.instagram.com/<username>/saved/<collection>/<id>/`.
2. Open ReelShelf. The **Collection name** and **Account** fields should be filled in (Instagram username from the URL; on Facebook, your name as Facebook shows it).
3. Choose **Start capture** and confirm links are counted in the overlay, and that auto-scroll stops with "Reached the end".
4. Choose **Open library**: rows show the account and collection. If any collections are listed under **Collections without an account**, assign one and confirm it moves out of that list.
5. Try **Export displayed CSV** and **Export full JSON backup**, and, if you no longer need the data, **Clear library**.

If any step behaves differently from Chrome, open `about:debugging#/runtime/this-firefox` → **Inspect** next to ReelShelf to see background errors, and the page's web console (`Cmd+Option+K` on macOS) for content-script errors.

#### Notes for Firefox and Zen

- The background code runs as an event page from `background.scripts` (with `core.js` loaded first) instead of a service worker.
- Data is stored per browser profile, so Chrome and Zen keep separate libraries; use the CSV/JSON exports (which include account columns) to combine them.

### Firefox tooling

- `npm run lint:firefox` checks the extension with Mozilla's add-on linter. One warning is expected: Firefox ignores `background.service_worker`, which is there for Chrome.
- `npm run build:firefox` writes a zip to `web-ext-artifacts/` (tests and tooling files are excluded).

## Capture

1. Sign in normally and open **one specific collection** under Saved on Facebook or Instagram.
2. Open the extension. The collection name and account are filled in automatically when they can be detected (see below); check them and edit if needed.
3. Leave **Auto-scroll** checked to let ReelShelf scroll for you, or uncheck it to scroll manually.
4. Read the policy notice, check the collection, and choose **Start capture**. The policy checkbox is checked by default; uncheck it to disable Start.
5. Keep the tab visible. The status overlay shows the stored link count.
6. Capture stops by itself when auto-scroll reaches the end, or choose **Stop capture** / press **Esc**. Then choose **Open library** to browse or export.

### Auto-scroll behavior

- Scrolls the page (or the inner scrolling container holding the links) to the bottom, then waits a randomized 1.5–3 seconds for new items.
- If nothing new loads, it nudges up slightly and retries. After 2 consecutive attempts with no new links and no page growth, it stops and reports "Reached the end".
- Pauses while the tab is hidden and resumes when it becomes visible again.
- Stops after 400 scroll steps as a safety cap. Start again with the same collection name to continue; items merge into the same collection.
- "Reached the end" is a heuristic: a slow network or a loading failure can end it early. Compare the count with the collection before relying on it.

Only HTTPS saved-page routes containing a `saved` path segment are supported. This is a route guard, not proof that the page is an individual collection. Do not start on All Saved unless you deliberately want that entire view filed under one name. Collection identity is the platform, the account, and the exact, case-sensitive name: the same name on the same account merges captures, while the same name on different accounts stays separate.

### Accounts

Every collection is filed under the account it was captured from, so one library can hold exports from several Instagram and Facebook accounts.

- **Instagram:** the username comes from the saved-page URL (`/{username}/saved/...`). It is shown read-only in the popup because the URL decides where links are filed.
- **Facebook:** the signed-in account's numeric ID and name are read locally from the data Facebook embeds in the page. If they can't be found, enter the account's name exactly as shown on Facebook and use the same name every time. A typed name is matched (case-insensitively) to the same name detected later, so both end up under one account.
- Switching accounts in the same browser profile is fine: each capture is filed under whichever account the page shows at that moment.

### Data captured before accounts were recorded

Libraries saved by earlier versions are upgraded automatically the next time the extension starts or the library opens:

- **Instagram** collections get their account from their saved-page URLs. A collection that earlier versions merged across several accounts (same name on different accounts) can't be split, so it stays unassigned.
- **Facebook** collections are assigned automatically the next time you capture the same collection page with the same name while the account is detected.
- Anything still unassigned is listed in the library under **Collections without an account**. Enter an account name (suggestions list existing accounts) and choose **Assign**. Picking an existing account merges the links into that account's collection of the same name.

### Collection name detection

The name field is prefilled using the first match below. A note under the field says which source was used.

1. **Earlier capture:** if this exact page URL was captured before, its stored name is reused so new links merge into the same collection.
2. **Page text:** on Instagram, visible text whose slug matches the collection part of the URL (`/{user}/saved/{slug}/{id}/`), which preserves original capitalization and punctuation. On Facebook, in order: the visible navigation link for the same `list_id` as the current URL, the "Saved to &lt;name&gt;" label shared by at least 60% of visible saved items, a visible non-generic `h1` or main-area heading, then the tab title (for example `(3) Recipes | Facebook`).
3. **URL slug (Instagram only):** `weekend-trips` becomes "Weekend trips". Capitalization and punctuation may differ from the original name.

Facebook collection URLs only contain an ID, so Facebook detection depends on page text. The "Saved to" signal matches English labels only. The Instagram All Saved root (`/{user}/saved/`) gets no suggestion. Detection is a heuristic: always check the name before starting.

Navigation stops capture; reloading requires restarting it. An in-flight batch may finish saving after Stop. Capture watches links added to the visible main content areas, not private application state or network responses. Hidden content kept mounted from previously visited pages is ignored. Instagram links are recognized as `/p/`, `/reel/`, `/reels/`, or `/tv/` paths, with or without a leading username. If a capture ends with zero links, the overlay reports how many post-like links were on the page and how many were inside the scanned area, to help diagnose layout changes. If a platform does not expose a collection on desktop or uses a different route, this prototype cannot capture it.

## Library and exports

- Data stays in extension local storage in this browser profile, not Chrome Sync.
- Items are deduplicated by normalized URL. Membership in multiple collections and accounts is preserved.
- Filter by account, collection, or search text.
- CSV exports the currently filtered rows, one row per collection membership, with columns `platform, account, accountId, collection, collectionUrl, url, type, firstCapturedAt, lastCapturedAt`. `account` is the Instagram username or Facebook name; `accountId` is the Instagram username or Facebook numeric ID (empty for a typed Facebook name). `collectionUrl` is the saved-collection page the links were captured from (the most recent one if the collection was captured from several URL variants); JSON keeps all of them in `sourceUrls`. When an account filter is selected, the file is named after that account, for example `reelshelf-instagram-_laggarwal.csv`.
- JSON exports the full versioned library (version 2): items plus collections, each with its `account` (`id`, `name`) and membership IDs. Restore/import is not implemented yet.
- First/last captured timestamps are **not** original saved dates.
- Stop captures in every tab before clearing the library. Active captures may add data again.
- Uninstalling the extension removes its storage. Export a backup first.

## Limitations and policy

This is a prototype, not a verified complete crawler. Only recognized links present in the main content DOM are captured. Virtualized/unloaded items, linkless cards, share redirects, photos using unsupported URL forms, and changed platform layouts can be missed. Facebook URL aliases may remain separate items. A zero count is not proof of an empty collection. Unrelated links rendered in the same main region may be included. Review exports before relying on them.

The extension has not yet been validated against live authenticated Facebook or Instagram collections. It does not infer collection privacy, bypass access controls, download media, or grant recipients access to private posts.

Meta's automated data collection rules may require prior permission even for logged-in, user-initiated capture. Auto-scroll automates page loading and makes the capture more clearly automated; it may also trigger rate limits or account restrictions. Local processing, pacing, manual scrolling, or acknowledgment of a notice does not establish authorization. Review the applicable terms and obtain necessary permission before use or distribution:

- [Meta automated data collection guidance](https://developers.secure.facebook.com/documentation/development/terms-and-policies/automated-data-collection.md)
- [Chrome Web Store user data requirements](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq/)
- [Firefox add-on policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)

## Privacy

The extension stores collection names, account names and IDs (Instagram usernames; Facebook numeric user IDs and names), normalized content URLs, source saved-page URLs, content types, and capture timestamps locally. Facebook account details are read from data the page itself embeds for the signed-in user; no cookies or credentials are read. It sends no data to a developer server and includes no analytics. Opening an exported link makes a normal request to the destination site. Only `activeTab`, `scripting`, and `storage` permissions are requested. Capture begins only after an explicit Start action.

This development README is not a substitute for a hosted privacy policy and store disclosures before publication.

## Validation

Run `npm run typecheck` for TypeScript errors and `npm test` (which builds first) with Node.js 22 or later. Tests cover URL recognition, context restrictions, URL deduplication, membership preservation, CSV escaping, concurrent writes, explicit storage errors, collection name detection, account detection, per-account separation, migration of libraries saved without accounts, and manual account assignment.

Browser checks using synthetic saved-page fixtures and mocked extension APIs passed for dynamically loaded links, deduplication, Stop/restart, navigation shutdown, collection filtering, search, and CSV/JSON downloads. Auto-scroll fixture checks passed for document scrolling (30/30 items, stopped at end), an inner scrolling container with virtualization that removes old items (60/60 captured with only 12 left in the DOM), pausing while the tab is hidden, and stopping with Esc. These checks ran in Chromium and do not establish compatibility with live Meta pages or replace loading the extension in Chrome, Edge, Firefox, or Zen. For Firefox and Zen, `npm run lint:firefox` passes with 0 errors and a unit test covers the event-page background (no `importScripts`); the extension has not yet been run in a live Firefox or Zen browser.

For live acceptance testing, use two known collections, a post saved to both, an unfiled item, and enough items to require scrolling. Compare every exported URL and membership against the source. Test Stop, page navigation, reload, and a changed/unsupported layout. Do not claim completeness until these checks pass.
