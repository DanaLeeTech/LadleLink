# LadleLink

**Self-hosted recipe manager that scales with you.**

Try it at **<https://danaleetech.github.io/LadleLink/>** — nothing to install. The demo keeps your recipes in your browser only.

LadleLink is a local-first recipe manager you run yourself — one Docker container, a SQLite file you own. Save a recipe, drag the serving slider, and every ingredient re-scales live, with unit conversions that respect what you're measuring:

1. **Portion scaling.** One slider (or the ½× / 1× / 2× / 3× buttons) keeps every ingredient in step.
2. **Density-aware unit conversion.** Cups ⇄ grams ⇄ ml with a per-ingredient density table, so a cup of flour and a cup of water both convert correctly. Cup size is metric 250 ml by default; US 240 ml is a setting. Any ingredient's unit can be switched in the reader.
3. **Import your way.** Paste a recipe URL (structured data, microdata and a plain-text fallback tried in order), paste the recipe text, or pick up to 20 photos or screenshots (each up to 25 MB and 25 megapixels) and let the OCR do it. The review step shows every photo the page offered so you can keep the right ones. Reimport from URL in the editor refreshes an imported recipe while keeping your title, notes, manual region and photos.
4. **Per-recipe measurement regions.** Every recipe remembers the measures it was written in — Australian, Metric, UK & Ireland, US or Japan — and is converted when you view it in the group you choose. Import detection is deterministic; no AI.
5. **Tappable temperatures.** Write `200c` or `400F` in a step or note and the reader turns it into a one-tap C ⇄ F converter. A setting adds Kelvin.
6. **Cooking mode.** Full-screen, one step at a time, with tickable ingredients and the screen kept awake.
7. **Photos your way.** Keep the page's photos in any order (the first is the cover), upload your own from the editor, reorder, set a cover or remove any photo. The cover appears as a thumbnail in the recipe list and on the exported recipe card; a recipe with no photo simply shows none.
8. **Ingredient and method sections.** Split either list into named groups (for example "Wet ingredients" and "Dry ingredients"), review and edit them, and keep them in the reader, cooking mode and exported recipe card.
9. **Everything else.** Tags, notes, source links, search, undo delete, a recipe-card image export, dark mode, and JSON backup/import. The recipe list is ordered by when each recipe was first added (newest first), so editing or reimporting never moves it.

## Screenshots

One recipe through the app — imported, reviewed, scaled, cooked.

![Import review: the page's photo offered as a choice, with upload and remove](docs/screenshots/import-review.png)

![The same recipe scaled to 2× servings, with unit pickers, per-ingredient notes, tags and tappable temperatures](docs/screenshots/scaled-recipe.png)

![Cooking mode of the same recipe, with ingredients ticked off and a converted step temperature](docs/screenshots/cooking-mode.png)

## Your recipes stay on your machine

Self-host it and everything — the SQLite database and photos — lives in a folder on your machine. There is no account and no cloud service. It runs anywhere Docker does: a home server, NAS, or Raspberry Pi.

The public demo is the same app built with browser-only storage: recipes live in that visitor's browser (IndexedDB), and the demo stores nothing.

## Run your own copy (Docker)

Docker only — no Node needed:

```sh
docker run -d --name ladlelink -p 8080:8080 -v "$PWD/data:/data" \
  ghcr.io/danaleetech/ladlelink:latest
```

Then open <http://localhost:8080>.

Or clone and use compose (adds `.env` handling):

```sh
git clone https://github.com/DanaLeeTech/LadleLink.git
cd LadleLink
cp .env.example .env          # optional AUTH_TOKEN
docker compose up -d --build
```

Set a strong `AUTH_TOKEN` in `.env` before exposing it beyond your own machine.

| Variable           | Default                               | Notes                                                                                         |
| ------------------ | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `PORT`             | `8080`                                | Server port                                                                                   |
| `DATA_DIR`         | `./data`                              | SQLite + photos (in the container: `/data`)                                                   |
| `AUTH_TOKEN`       | unset                                 | If set, require `Authorization: Bearer …`                                                     |
| `FLARESOLVERR_URL` | `http://flaresolverr:8191` in compose | Optional FlareSolverr base URL for blocked-site imports (remove or clear it to skip the step) |

## Import

Import is user-initiated. On your own instance the server fetches the page behind a guard (private-network block, size and time caps, HTML only, optional ClamAV scan). When a site refuses the direct fetch (401/403/429/503) or serves a challenge page, the server falls back through the steps below with the same URL guard, size and timeout limits. In the demo the page is fetched through public reader services from your browser and parsed locally. Pasting the recipe text or uploading photos/screenshots works without relying on the recipe site (the OCR model downloads and caches on first use).

The review step lists every photo found on the page (the same photo in several crops or sizes appears once) and lets you keep several in order: the first is the cover. Add more from the page, upload your own, set any photo as cover, reorder or remove individual photos. Uploaded photos are shrunk in the browser, stored in `data/photos`, and capped at 8 MB each; the folder is capped at 500 MB. Replacing or removing a photo, or deleting a recipe, deletes the old file unless another recipe still uses it, and a startup sweep clears anything left behind by an abandoned review.

**Remote photo proxy.** On the full app, remote recipe photos are read through a same-origin endpoint (`GET /api/photo-proxy?url=…`) so image comparison and recipe-card export can use their pixels even when the site sends no CORS headers. The proxy reuses the URL import guard: only http/https addresses, private/loopback/link-local/metadata addresses blocked after DNS and on every redirect, redirect and timeout caps, a 15 MB size limit and raster image content types only; unsafe or non-image targets are rejected with a 4xx status. The public demo has no server, so it skips the proxy and keeps the existing fallbacks.

**Reimport from URL.** On the edit screen, a small refresh button appears beside Source URL when the address is a valid `http://` or `https://` URL. It asks for confirmation first; Cancel changes nothing. Reimport fetches and parses the page through the same import pipeline (URL guard, region detection, sections, combined amounts and step numbering), then opens the review screen prefilled for that recipe. Saving updates the same recipe id rather than creating a duplicate; cancelling or a failed/blocked/non-recipe URL shows a friendly message and leaves the recipe unchanged. Reimport keeps the recipe's title (using the site's title only when the existing title is empty, and showing the site title as a review hint when it differs), notes, tags exactly as stored (including tags that contain commas), existing servings when the page states no yield (a real yield updates them), manually chosen measurement region and country, and all existing photos, while adding the page's new photos with duplicates removed. A new import with no yield stays at 1 and the review says so before saving. Remote photo URLs match regardless of `http`/`https`, query strings, fragments and WordPress suffixes such as `-300x200`, `-1024x683`, `-scaled` or `-rotated` (including combinations), and local `/api/photos/` copies are compared by SHA-256 and by a small perceptual image hash so a re-encoded local copy of a site photo is not added again; if a remote image cannot be read for comparison, URL matching is used. Added photos are badged **New** in the review so you can remove or reorder them before saving; the freshly detected region is shown as a hint. The review draft survives a page reload from session storage; if it has expired, the editor opens with a short notice.

Compound amounts on the page are added up into one amount using the recipe's measurement region: `⅓ cup + 2 tbsp`, `1/3 cup + 2 tbsp`, `plus`/`+`/`and`, `minus`, chains like `1 cup + 2 tbsp + 1 tsp`, parenthetical `(plus 2 tbsp)` / `(+ 2 tbsp)` and adjacent pairs such as `1 lb 4 oz`, `1 kg 200 g` or `1 cup 2 tbsp` combine when every part is volume + volume or mass + mass. Parts use the recipe's own cup and spoon sizes (a US cup is 240 ml and US tbsp 14.8 ml; an Australian cup is 250 ml and tbsp 20 ml), so ⅓ cup + 2 tbsp is 109.6 ml US, 123.3 ml AU and 113.3 ml metric. The result uses the largest input unit when it gives a tidy value within 0.5% of exact — any whole amount of 1 or more, or a common cooking fraction of at least ¼ (¼, ⅓, ½, ⅔, ¾, ⅛, ⅜, ⅝, ⅞), so ½ cup + ¼ cup becomes ¾ cup, ¼ cup + ¼ cup becomes ½ cup and ⅓ cup + ⅓ cup becomes ⅔ cup. Awkward sums otherwise fall back to ml for volume or g for mass, rounded to one decimal. Metric ml and g values show as clean decimals in the review quantity field and preview, never mixed fractions like `187 ½ ml`. Mixed dimensions (`1 cup plus 50 g`), countables (`2 eggs plus 1 yolk`), `plus extra for frying` and a zero/negative `minus` stay as written. The review row shows a subtle "Combined from ⅓ cup + 2 tbsp" line; Show original shows those parts; editing quantity or unit drops the hint. Existing saved recipes are left exactly as stored.

The public demo keeps no photos at all, including the ones a page offers.

**Image import.** Choose up to 20 images for one recipe (previously five), read in the order you pick them. Each image is capped at 25 MB and 25 megapixels before it is decoded, with a clear message naming the image; images are processed one at a time and canvases, image data and object URLs are released after each. A LadleLink card PNG carries the full recipe in its metadata and wins from any image. Otherwise every QR code on each image is read — the full frame, targeted footer halves and band, and an overlapping grid of crops at a few scales, so side-by-side codes on one card and a card QR anywhere on square or 4:5 cards all decode. Each decoded code is masked with a small padded white box on a working pixel copy and rescanned (up to 6 codes per image), identical parts are deduplicated, old single-QR cards (`LL1:` / `LL1Z:`) and new multi-part binary cards both import, in any image order. New parts are reassembled with duplicate identical parts ignored; a corrupt checksum or conflicting copy makes that part unreadable, parts from two different card sets are rejected, missing parts are listed by number ("part 2 of 4 is missing"), and a wrong whole-payload checksum says the card data is damaged and asks you to re-download the set. Non-card photos still use on-device OCR, including stitching several images into one recipe. Image import is entirely client-side; no server upload path is involved.

## Blocked-site imports

Some recipe sites block the server's direct fetch (for example a Cloudflare 403). The full app tries four fetch steps in order, but only when the direct request is blocked (HTTP 401/402/403/429/451/503, a challenge page, or a page with no recipe); other errors such as 404, too large or not HTML are returned without starting the chain:

1. **Direct:** the normal request with the LadleLink user agent.
2. **Browser-like headers:** the same guarded request with a current desktop Chrome `User-Agent` and the usual browser `Accept`, `Accept-Language: en-AU,en;q=0.9` and `Sec-Fetch-*` headers.
3. **FlareSolverr (optional):** only when `FLARESOLVERR_URL` is set; otherwise this step is skipped and the app behaves exactly as it does without it. It sends `request.get` for the validated user URL with `maxTimeout` 55000 and allows about 60 seconds for a cold start. An HTTP error (including a crash message such as "tab crashed"), invalid JSON, an error status, a timeout, a connection failure, a non-200 page or a challenge page is logged and moves on to the next step; a FlareSolverr error is never shown to the user.
4. **r.jina.ai reader:** the last resort, using the fixed reader host.

The URL guard (syntax, IP literals, DNS resolution, private/loopback/link-local/metadata addresses) runs on the user's URL before every step, and a FlareSolverr final URL on a different host is checked too; an unsafe URL stops the chain immediately and is never sent to FlareSolverr or the reader. A step only succeeds when the page parses as a recipe with ingredients or steps; challenge pages, cookie or consent walls, "enable JavaScript" pages and pages with no recipe are logged as blocked and move on to the next step. If every step fails, the import says which steps were tried and suggests pasting the recipe text instead; if a step returned a normal page that simply had no recipe, it says "Could not extract a recipe from this page" instead. While a URL import or reimport is still waiting after 3 seconds, the UI shows "This site is blocked; trying a browser fetch, this can take a few seconds"; the request allows about 120 seconds so the full chain can finish.

**Seeing which step was used.** The server logs one line per step to stdout (`docker logs` on the full app), for example:

```
[import-fetch] step 1 direct cookieandkate.com: blocked (HTTP 403)
[import-fetch] step 2 browser-headers cookieandkate.com: blocked (HTTP 403)
[import-fetch] step 3 flaresolverr cookieandkate.com: ok in 12.4 s
```

Skipped steps are logged too (`skipped (FLARESOLVERR_URL not configured)`), and only the host is logged, never the full URL with its query.

**Optional on-demand FlareSolverr helper.** LadleLink works fine without it; the fourth step or text/image import still works when a site blocks the others. The repo `docker-compose.yml` runs an optional helper container built from `deploy/flaresolverr-waker/` on the compose network only (no host ports, no Docker socket, no sudo). Its image is pinned (`flaresolverr/flaresolverr:v3.5.2@sha256:…`) and limited to 1 GB memory and 256 MB shared memory. When idle only a tiny listener runs — no FlareSolverr and no Chromium. The first blocked-site import connects to it, starts FlareSolverr and Chromium inside the same container on loopback, waits for a cold start of about 5 seconds, and proxies the request; after 5 idle minutes with no active connections it stops FlareSolverr and Chromium and returns to listener-only (the idle period is `WAKER_IDLE_SECONDS`, default 300 seconds). LadleLink reaches it at `http://flaresolverr:8191` (`FLARESOLVERR_URL` in `docker-compose.yml`). If the helper crashes or fails to start, the step is logged and the import moves on to the reader; the next import tries again. To turn it off, remove or comment the `flaresolverr` service, the `depends_on` entry in `ladlelink`, and the `FLARESOLVERR_URL` line, then run `docker compose up -d`; LadleLink works unchanged with the step unset.

## Photos

A recipe can keep an ordered list of photos; the first is its cover. The reader shows the cover photo as before, and when there is more than one photo a small thumbnail strip below it lets you switch between them. Existing recipes that stored a single `photoPath` or `imageUrl` keep that photo as their cover without rewriting the row; the old columns stay synced with the cover for older exports and clients.

The editor and import review use the same photo picker: add photos from the page or upload your own, set any photo as cover (moving it to the front), reorder with the arrows, or remove individual photos. A recipe without a photo shows no placeholder — the reader simply starts with the title.

The full app stores uploaded files in `data/photos` with per-file and folder caps, and deletes a removed or deleted recipe's files only when no other recipe still references them. An upload that duplicates a photo already on the recipe is removed straight away, so a rejected duplicate leaves no new file behind. The public demo never stores photos.

## Recipe-card export

**Sizes and look.** Export image offers three card sizes: **Portrait 9:16** (1080×1920, the default), **Square 1:1** (1080×1080) and **Portrait 4:5** (1080×1350). The preview shows the chosen size scaled to fit and updates as you change the size or colours (background, card, title, body text and section labels). Every size keeps the same design: dark background, rounded white card, Fraunces title and headings, Source Sans 3 body, ingredient and method headings, and the cover photo as a banner on the first image only. On the full app remote covers load through the same-origin photo proxy, so they appear for remote and local covers alike and the preview matches the download; if the photo cannot be loaded the card exports without it rather than failing.

**Numbered sets.** Text drives the image count, and a recipe that does not fit on one image splits into a numbered set of up to 20 images with `1/N` … `N/N` in a consistent footer corner on every image (a single-image export shows no number). Splits fall only between ingredients and only between steps: a step or an ingredient is never cut across images, and a whole item that does not fit the remaining space moves to the next image. Content fills each image before the next starts, using both the full width above the footer and, on images with one QR code, the space beside it; an item that fits in the remaining space of an earlier image, including beside its single QR code, stays there rather than being rebalanced onto a later image. A single QR code stays bottom right at the same size (version 18, error correction M, unchanged module size) with its quiet zone and the "Import into LadleLink" caption, and text never overlaps it or its caption. When the recipe text fits on fewer images than the QR data needs, up to two QR codes sit side by side in the footer (40 px apart, at least 4 modules of quiet gap) with the caption centred under the pair; text on a two-QR image stays above the full-width footer rather than flowing beside it. If the text would collide with a two-QR footer, body text on two-QR images may shrink only down to the same 0.8 readable floor (28 px to 22.4 px at 1080 wide); if it still cannot fit, the export adds a page and puts one QR code per page with side-by-side flow. Sets with more QR parts than text pages distribute the parts two per image, adding pages only when more parts are needed than two per image and never dropping a QR part; extra images added only for QR parts carry those codes without pulling text off earlier images. A section or group heading — including the repeated "Ingredients"/"Steps" labels and "(continued)" headings — always keeps at least 3 body text rows of space beneath it on the same image; if it would land nearer the bottom, that whole section starts on the next image, and no image ends on an orphaned heading. When a single step or ingredient alone is too tall for one image (with its title and repeated headings), only that item uses a slightly smaller text size, down to a factor of 0.8 (28 px to 22.4 px body text at 1080 wide); beyond that readable minimum the export stops with a clear message naming the step instead of shrinking further or splitting it. Images are filled first and are not rebalanced by moving items off an earlier image, including off the space beside a single QR code: a short final image is preferred to emptying space that already holds content. Images with only a cover photo and QR codes, or with only headings, are avoided. When an ingredient or method section continues on the next image its heading is repeated with "(continued)", and the "Ingredients" / "Steps" labels are repeated with "(continued)" on later images as appropriate. Later images repeat the recipe title in a smaller header so each image stands alone on social media. Square cards usually need several images. If a recipe would need more than 20 images at readable sizes, the modal shows a clear message and exports nothing rather than a partial set.

**QR codes and embedded data.** Every image carries at least one QR code at error correction level M (version 18, byte mode) in the footer with a quiet zone and the "Import into LadleLink" caption, never over text: one bottom-right on single-QR images, or two side by side (40 px apart, caption centred under the pair) when the recipe text needs fewer images than the QR parts. Each QR code keeps the same module size. The QR part uses the compact versioned binary payload: short keys, empty/null fields omitted, UTF-8 JSON compressed with deflate into binary bytes (never base64 text), up to 540 payload bytes per part plus a 20-byte header, fitting the 560-byte byte-mode capacity. A recipe is split into equal-ish parts across the QR slots the text-driven layout provides (extra pages are added only when two codes per image are not enough, capped at 20 parts and 20 images, with no part dropped and no empty image when content can sit on it). The payload carries everything needed to rebuild the recipe exactly: title, servings, authored ingredients (quantity, range, unit, name, size, notes, conversion key, kind, density and combined-amount original parts), steps, notes, source URL, ingredient and method sections including method start numbers, and measurement region/country. The card shows the reader's converted/scaled amounts but the embedded data keeps the authored recipe (scaled for the chosen servings) so a card imports back as the same recipe. Display-only fields such as `displayUnit` are recomputed on import; conversion keys, kinds and densities are kept because they can change conversions and are not always re-derivable from the name. Every image also embeds the full recipe in its PNG `tEXt` metadata, so a single PNG imports exactly even when a social app strips the metadata.

Each part starts with the binary magic `LLC` (distinct from old `LL1:` / `LL1Z:` text QR codes), format version 1, a random set id, 1-based part number and total, the part data length, its own CRC32 and the CRC32 of the whole compressed payload. Parts import in any order; duplicate identical parts are ignored, a corrupt checksum or conflicting copy of a part is treated as unreadable, parts from two different set ids are rejected with a clear message, missing parts are named ("This recipe card set is incomplete: part 2 of 4 is missing. Add the missing image and try again."), and a wrong whole-payload checksum says the card data is damaged and which card images to re-download. Nothing is trimmed to fit: a recipe that cannot fit in 20 parts fails the export with a clear message instead of dropping data or exporting without a QR.

**Downloads, sharing and no links.** A single image downloads as `<slug>-card.png`. A set offers **Download all (.zip)** as `<slug>-cards.zip` (a tiny store-only ZIP of `<slug>-card-1-of-N.png` … written in the app with no new dependency) plus a per-image download button under each preview image. The preview is a scrollable strip with Previous/Next buttons and an "Image x of N" label. Where the browser supports sharing files (`navigator.canShare({ files })`) a **Share** button shares the PNG files with other apps; it is hidden otherwise and nothing is uploaded anywhere. The card and modal contain no links at all: no URL, domain or link text is drawn on any card, and sharing never needs a publicly reachable LadleLink instance. Old single-QR cards (`LL1:` / `LL1Z:`) and old `tEXt` metadata cards still import.

**Saved colour themes (full app only).** Beside the colour pickers, the full app can save the current five colours as a named theme, apply a saved theme, rename it, or delete it after a confirmation. The default colours are always available as a built-in "Default" option that cannot be renamed or deleted. Themes are stored server-side as a JSON list in the existing settings table (`cardThemes`) through `GET`/`PUT /api/settings/card-themes` behind the same API auth, with no database migration: names are trimmed to 1–40 characters and unique ignoring case, colours must be `#rrggbb`, at most 30 themes can be saved, and invalid input gets a clear 400 error. Names are shown as text only. If themes fail to load or save, the modal shows a short message and the card still exports with the current colours. Saved themes ride along in JSON backup export/import (older backups without themes still import), and they are never part of recipe data or measurement settings. The public demo hides the theme controls completely and makes no theme requests; its colour pickers stay as they are.

## Measurement regions

Recipes are stored exactly as written. Each recipe carries a **measurement region** (one of five groups) and, when known, the country it came from. A separate setting, **Show recipes in**, chooses the group you read in; amounts are converted only for display, so editing a recipe's region never changes its stored quantities.

| Group        | Countries in the picker                                                           | Cup                    | Tbsp    | Tsp    | Fl oz          | Pint          |
| ------------ | --------------------------------------------------------------------------------- | ---------------------- | ------- | ------ | -------------- | ------------- |
| Australian   | Australia                                                                         | 250 ml                 | 20 ml   | 5 ml   | 28.4 ml (imp.) | 568 ml (imp.) |
| Metric       | New Zealand, Canada, South Africa, most of Europe and Asia; fallback when unknown | 250 ml                 | 15 ml   | 5 ml   | metric         | metric        |
| UK & Ireland | United Kingdom, Ireland                                                           | 250 ml (rare, flagged) | 15 ml   | 5 ml   | 28.4 ml (imp.) | 568 ml (imp.) |
| US           | United States                                                                     | 240 ml                 | 14.8 ml | 4.9 ml | 29.6 ml        | 473 ml (US)   |
| Japan        | Japan                                                                             | 200 ml                 | 15 ml   | 5 ml   | metric         | metric        |

Quart and gallon follow the same row: Australian/UK imperial, US customary, Japanese/metric metric. The US cup is the 240 ml FDA labelling cup. Japanese rice cups (gō, 合) are 180 ml.

**Detection on import.** URL import looks at the source site's country domain (`.com.au`, `.co.uk`, `.co.jp`, …), a short list of well-known Australian, UK, New Zealand, US and Japanese sites on generic domains, the page locale (`inLanguage`, `<html lang>`, `og:locale`), then measures and words such as sticks of butter, quarts, °F temperatures, caster sugar, courgette, capsicum, bicarb, coriander, plain flour, Australian/UK spellings, metric-only measures, 大さじ and 合. A locale signal on its own gives at most medium confidence; a known site beats a lone locale, as do Australian/UK words or spellings and metric-only measures against a lone en-US locale. Metric-only measures and shared Australian/UK words agree with a known site or country domain in a metric-using region (Australian, UK & Ireland, Metric, Japan) instead of conflicting with it. Agreeing strong signals give high confidence; one strong signal gives medium; other conflicting signals use the locale only when unit evidence agrees with it, otherwise the result is low and the default recipe region is used. Pasted text and image import detect from units and words only; a source URL typed in review adds site signals. Detection never makes an import fail. The review screen shows the detected region (or "Not detected — using your default recipe region") and lets you change it before saving.

**Settings.** **Show recipes in** replaces the old "Cup standard" and "Australian measures" controls; it writes the matching legacy fields for older clients. Saved settings migrate automatically the first time they load on the server or in browser storage (Australian measures on → Australian; US cup → US; metric with Australian measures off → Metric). **Default recipe region** is used to prefill new recipes and imports where detection is low or missing. Old-format backups, sync payloads and PUTs that send only the old cup fields are still accepted; an older client cannot wipe the saved default recipe region.

**Viewing.** When a recipe's group differs from your display group, the reader shows a badge such as "US recipe, converted to Australian measures" and a **Show original** toggle (labelled "Show converted" while on). Cooking mode uses the same converted amounts and a compact badge. The editor always shows authored amounts.

Every recipe (same group or converted, including cooking mode and the exported recipe card) shows ingredients in the Settings default units: dry ingredients in **Default dry unit** and wet ingredients in **Default wet unit**. Dry volumes convert to grams or kilograms using the density table where a density is known; spices, dried herbs, yeast, cocoa, chocolate chips, butter and similar dry or solid-fat goods count as dry even when the density table marks them ambiguous. Solid chocolate forms — melting chocolate, chocolate melts, wafers, buttons, chunks, chopped or grated chocolate, dark/milk/white/semi-sweet chocolate and choc chips — use the chocolate chips density (0.94 g/ml) and the dry default unit; cocoa powder, cacao powder, drinking chocolate, hot chocolate powder, chocolate powder and Milo use the cocoa density (0.41 g/ml); chocolate milk, syrup, spread and hot chocolate drinks do not become solid chocolate. Butter (including softened or melted butter) follows the dry/mass default, so butter written in grams stays in grams; liquid oils such as coconut oil stay wet. Your chosen Default dry and Default wet units are used as selected even if they differ from Mass system or Volume system (the same preference logic as before); those systems still decide the fallback volume unit and region conversion for other units. Count and ambiguous units stay as written, and a dry ingredient with no known density falls back to volume in the display region's units with a "Density unknown — shown by volume" hint. **Show original** shows authored quantities and units, including the original parts of a combined import amount ("⅓ cup + 2 tbsp") when one is stored; a per-row unit pick or saved display unit wins over the defaults.

Conversion rules:

- Region conversion comes first: region-dependent volume units (cup, tbsp, tsp, fl oz, pint, quart, gallon) are read using the recipe group's size. On **Metric** volume display they become ml (l from 1000 ml); on **Customary** display they keep the same unit, rounded to the nearest kitchen fraction, or fall back to ml if the rounded value is more than about 8% off or below ¼ of the unit. The preferred-unit conversion then expresses the result in your default unit.
- Same-group recipes keep their authored units through region conversion, then also follow the Default dry and Default wet units.
- **Show original** shows authored quantities and units, with no region or preferred-unit conversion.
- Ranges convert both ends. Sticks of butter show grams (113 g per stick) on metric display, or the display group's cups/tbsp on customary display before preferred units. Gō, 合 and "go" next to rice in a Japanese recipe become millilitres. A UK cup is treated as 250 ml and gets an info note on the ingredient.
- Mass units (oz/lb) convert to your chosen default unit. Eggs, cloves, pieces, pinch, dash, handful, cans, slices, empty units, to taste, garnish and unknown units are never converted.
- In Australian, Metric, UK & Ireland and Japanese display regions, °F temperatures in steps and notes show as °C by default (still tap-to-switch), whatever the recipe group; US display keeps the authored unit, and Show original restores the authored °F for a converted recipe.
- Per-row unit switches and saved display units read the authored unit in the recipe's region, then convert to the chosen unit, winning over the defaults. `POST /api/scale` and `POST /api/convert` accept an optional `recipeRegion`; without it they behave as before.
- Recipes with no stored region (from old backups or older clients) are treated as the default recipe region.

The public demo supports all of this with browser storage, and existing recipes are set to the display group they had before the upgrade so nothing changes on screen until you choose another display group.

## Ingredient and method sections

Ingredients and method steps can each be split into named sections, independently of each other. A recipe has one ingredient section and one method section by default. A single section can be untitled or have an optional title; when there is more than one section of a kind, every section needs a title so the reader can tell them apart.

**Import** creates sections only when the source recipe is actually laid out in sections: JSON-LD `HowToSection` headings, WP Recipe Maker, Tasty Recipes, WPZOOM, Mediavine Create and BBC Good Food ingredient/instruction groups and headings (matched against the parsed list by order, count and names, tolerating preparation notes, bracketed notes and small wording differences), plain headings or bold-only/group rows inside lists, and clear sub-headings in pasted text or OCR (ingredient headings such as "Wet ingredients", "Dry ingredients" or "For the sauce", and method headings such as "Make the batter", "Bake" or "To serve" before numbered steps). A plain recipe stays one untitled section, a single group does not create a section, pasted headings are no longer saved as ingredient rows or steps, and short imperative steps such as "Serve." are not treated as headings. If a card's groups do not line up with the parsed ingredients or steps, no sections are added rather than guessing.

**Review and editing.** Import review and the recipe editor share the same section editor. You can add an ingredient or method section, rename one (or add a title to a single section), move a section up or down, and remove a section. Removing a section asks for confirmation first and never deletes its items: they move to the end of the previous section, or to the start of the next one if it was the first. Each ingredient row can be moved up or down within a section, crossing into the neighbouring section at a boundary; method sections each have their own steps box, with buttons to move the first or last step across a boundary. Empty sections are allowed while editing and dropped on save. Removing an ingredient row no longer drops a section heading, and changing the number of steps no longer clears method sections. The title rule is checked before saving, with the error shown next to the untitled section, and the server rejects a multi-section recipe with a blank title with the same message.

**Reading and export.** The reader and cooking mode show ingredient and method headings; step numbers follow each method section's stored starting number (restarting at 1 or continuing, depending on what the source or the editor typed), and cooking mode shows the current step's section name next to "Step X of Y" using the displayed number while keeping the total step count. Servings scaling, region conversion and Settings default units keep headings attached to the same ingredients. The recipe-card image draws both kinds of headings and its QR/data payload carries the sections, while old cards without sections still import. Backup export/import, Android sync and the browser-storage demo keep sections; old files without sections import as one untitled section each, and odd section data is normalised rather than rejected.

**Step numbering.** Each method section may store an optional `start` (a positive integer). The reader, cooking mode, recipe card and edit/review boxes number a section from its `start`; a section without one starts at 1 if it is first, otherwise it continues from the previous section's last number, so old recipes keep their continuous 1…n numbering. Import sets starts from the source: WPRM instruction groups are separate lists and restart at 1, HowToStep `position` or leading numbers in step text are used where present, pasted/OCR leading step numbers are kept when they restart or continue, and sources with no numbering information default to continuing. In the editor and review screen each steps box displays the numbers as stored; changing the first number typed in a box saves that section's new start, and unnumbered steps are still accepted.

## Temperatures

Write temperatures in a step or note as a number plus `c`, `f` or `k` — `200c`, `400F`, `200 °C`, a range like `180–200C`, or `300K`. In the reader they become tappable: one tap converts (C ⇄ F, or C → F → K when the Kelvin option is on in Settings), and tapping again returns to how you wrote it. The ⓘ next to the editor's Steps and Notes labels has the formats.

In Australian, Metric, UK & Ireland and Japanese display regions, °F temperatures (including `380F`, `350f`, `350 °F` and ranges such as `350-375F`) start as °C whatever the recipe's region; US display keeps the authored unit. **Show original** restores the authored unit for a converted recipe. The reader, cooking mode and exported recipe card use the same default, while the card's QR and metadata keep the authored steps and notes.

## Local development

Requires Node 20+.

```sh
npm install
npm test
npm run build
npm run dev          # API http://127.0.0.1:8080, Vite UI http://127.0.0.1:5173
```

The demo build is the same UI with browser storage:

```sh
npm run build:demo -w @ladlelink/web
```

## Android

An Android app (Capacitor) is in development and will be released later.

## Known limits

- Some recipe sites block direct fetches, browser-like headers and the public import readers, so URL import can still fail there. The full app tries browser-like headers, optional local FlareSolverr (the helper container) and r.jina.ai automatically (see "Blocked-site imports"); pasting the recipe text or importing images still works either way.
- Temperature conversion understands `200c` / `400F` / `300K` style text; gas mark ("gas mark 6") is not converted.
- The Android app is in development and not released.
- JSON backup/export does not include uploaded photo files; back up the `data` folder (the whole data directory) to keep them. Photos saved as web addresses are just links.
- The demo keeps no photos, and its recipes never leave the visitor's browser.
- Metric and Japanese rows have no traditional pint or fluid ounce; when a customary display shows one, this table uses 500 ml pint / 30 ml fl oz (1000 ml quart, 4000 ml gallon).

## Layout

| Path                 | Role                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `apps/server`        | Express + SQLite API                                                   |
| `apps/web`           | React UI (full app and demo builds)                                    |
| `apps/mobile`        | Capacitor shell (in development)                                       |
| `packages/`          | shared TypeScript: types, units, scaling, parser, url-guard, ll-bridge |
| `docker-compose.yml` | self-host stack                                                        |

MIT licensed.
