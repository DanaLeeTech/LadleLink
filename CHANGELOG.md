# Changelog

All notable changes to LadleLink are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Recipe-card QR codes now use a compact, versioned binary payload (short keys, empty fields
  omitted, deflate-compressed, QR byte mode at error correction M, version 18, at most 540 bytes
  per part with a 20-byte header) split across up to 20 parts, with a set id, part numbers, length
  and part/whole CRC32 checksums. Parts import in any order (duplicate identical parts ignored,
  corrupt/conflicting parts unreadable); missing parts are named, mixed card sets are rejected and
  whole-payload corruption reports damaged card data. Every PNG in a set keeps the full recipe in
  its `tEXt` metadata, and old `LL1:`/`LL1Z:` QR cards and old `tEXt` cards still import.
- Recipe-card export now offers three sizes in an accessible radio group: Portrait 9:16
  (1080×1920, default), Square 1:1 (1080×1080) and Portrait 4:5 (1080×1350), with a scaled preview
  that updates as the size or colours change. Long recipes split between ingredients and steps into
  a numbered set of up to 20 images (`1/N` … `N/N`): breaks fall only between ingredients and only
  between steps, so a step or ingredient is never cut across images and a whole item that does not
  fit the remaining space moves to the next image. Content fills each image before the next,
  flowing beside the footer QR code on single-QR images as well as across the full width above it;
  an item that fits in the remaining space of an earlier image, including beside its single QR
  code, stays there rather than being rebalanced onto a later image; the QR stays at error
  correction level M (version 18, unchanged module size) in the footer with
  its quiet zone and the "Import into LadleLink" caption, and text never overlaps it or its
  caption. When the recipe text fits on fewer images than the QR data needs, up to two QR codes sit
  side by side in the footer (40 px gap, caption centred under the pair) and text stays above that
  full-width footer; two-QR images may shrink body text only down to the same 80% readable floor to
  fit, otherwise a page is added with one QR per image and side flow. A heading (including repeated
  "Ingredients"/"Steps" labels and "(continued)" headings) always keeps at least 3 body text rows
  of space beneath it on that image, or its whole section starts on the next image, and no image
  ends on an orphaned heading. A single step or ingredient alone too tall for one image shrinks
  only that item, no lower than 80% (28 px to 22.4 px body text at 1080 wide); past that readable
  minimum the export fails with a clear message naming the step instead of shrinking further or
  splitting it. Images are filled first and driven by the recipe text, not the QR part count;
  sets with more parts than text pages distribute parts two per image (extra pages only when more
  parts are needed than two per image, never dropping a part; extra QR-only images carry those
  codes without moving text that fits earlier images), and items are never rebalanced onto a later
  image when they fit in the remaining space of the earlier image, including beside its single QR
  code. Cover-only-plus-QR and heading-only images are avoided, and no image ends on an orphaned
  heading. Continued section headings and labels
  repeat with "(continued)", later images repeat the recipe title in a smaller header, the cover
  banner stays on the first image only, and a recipe needing more than 20 images at readable sizes
  shows a clear message and exports nothing. Every QR part is placed (one or two per image) and
  every PNG keeps the full recipe in its `tEXt` metadata. A single card downloads as
  `<slug>-card.png`; a set downloads as a store-only `<slug>-cards.zip` of
  `<slug>-card-1-of-N.png` files, with per-image downloads, a scrollable preview strip with
  Previous/Next, and a Share button only where `navigator.canShare({ files })` supports sharing
  files. Cards draw no URLs, domains or link text and the modal no longer mentions a source link.
  Exported card data keeps the authored ingredients and region (scaled to the chosen servings)
  rather than display-converted values, so cards round-trip back to the same recipe; old single-QR
  cards and old `tEXt` cards still import.
- Saved recipe-card colour themes on the full app: beside the colour pickers, save the current five
  colours as a named theme, apply saved themes, rename them, or delete one after a confirmation.
  The default colours remain a built-in "Default" option that cannot be renamed or deleted. Themes
  are stored server-side in the existing settings table (`cardThemes`, no migration) through
  `GET`/`PUT /api/settings/card-themes` behind the API auth: names are trimmed to 1–40 characters
  and unique ignoring case, colours must be `#rrggbb`, at most 30 themes are kept, and invalid
  input gets a clear 400 error. Server errors show a short message and export still works with the
  current colours. Themes travel in JSON backup export/import (older backups without them still
  import) and never touch recipe data or measurement settings. The demo hides the theme controls
  completely and makes no theme requests.
- Image import now accepts up to 20 images at once (up from 5). Each image is capped at 25 MB
  and 25 megapixels before decoding with a message naming the image; images are processed one at
  a time and canvases, image data and object URLs are released after each. QR scanning reads every
  QR code on an image, not just the first: it searches the full frame, targeted footer halves and
  band, and an overlapping grid of crops at a few scales, masks each decoded code on a working
  copy and rescans (up to 6 codes per image), deduplicating identical parts, so side-by-side codes
  on one image and a card QR anywhere on square or 4:5 cards all decode.
- Blocked-site URL imports now fall back through a chain on the full app server: direct fetch,
  browser-like desktop Chrome headers, optional FlareSolverr when `FLARESOLVERR_URL` is set, then
  the r.jina.ai reader. The URL guard runs before every step, each step is logged to the server log
  with the host only, unsafe URLs stop the chain, and an all-fail error names the steps tried.
  The import UI shows "This site is blocked; trying a browser fetch, this can take a few seconds"
  after 3 seconds and allows about 120 seconds for the chain. Optional on-demand FlareSolverr
  helper container (`deploy/flaresolverr-waker/`) runs on the compose network only with no host
  ports, no Docker socket and no sudo. Its pinned image is limited to 1 GB memory with 256 MB
  shared memory; when idle only a tiny listener runs, the first blocked-site import starts
  FlareSolverr and Chromium on loopback (about a 5 second cold start), and both stop after 5 idle
  minutes. The repo compose sets `FLARESOLVERR_URL=http://flaresolverr:8191`; removing the helper
  service, its `depends_on` entry and that line leaves LadleLink working unchanged without it.
- Named ingredient and method sections, independently per recipe: JSON-LD `HowToSection`, WP
  Recipe Maker and Tasty Recipes groups and headings in pasted text become sections on import only
  when the source is laid out in sections, and pasted sub-headings are no longer saved as
  ingredients. Import review and the editor share one section editor to add, remove, rename and
  reorder sections and move ingredients or steps between them; removing a section asks for
  confirmation first and keeps its items. Sections appear in the reader, cooking mode (with the
  current method section beside "Step X of Y"), the exported recipe card, backups, sync and the
  demo. Method sections store their own starting step number: WPRM instruction groups restart at
  1, HowToStep positions or leading step numbers are kept, unnumbered sources continue from the
  previous section, and the reader/cooking mode/card render each section's numbers. Edit and
  review steps boxes show the stored numbers and save the first number typed. See README
  "Ingredient and method sections".
- Import adds compound amounts into one amount using the recipe's measurement region:
  `⅓ cup + 2 tbsp`, `plus`/`+`/`and`, `minus`, chains, `(plus 2 tbsp)` and adjacent pairs such as
  `1 cup 2 tbsp` combine when all parts share a dimension (volume + volume or mass + mass), using
  each region's cup and spoon sizes; awkward results fall back to ml or g. Review shows
  "Combined from …", Show original shows the original parts text, and editing quantity or unit
  drops the stored `combinedFrom`. Mixed dimensions, countable items, plus-extra notes and
  non-positive subtractions stay as before.
- Per-recipe measurement regions (Australian, Metric, UK & Ireland, US, Japan) stored with each
  recipe and used to convert amounts, cups, spoons, pints, sticks of butter, gō rice cups and US °F
  temperatures when viewing in another region. The reader shows a conversion badge and a
  "Show original" toggle; cooking mode shows the same converted amounts. Authored amounts are never
  changed on save, export or edit.
- Automatic region detection on URL, pasted-text, image and recipe-card import from country domains,
  a short known-site list, page locale and ingredient/step words; the import review shows the
  detected region and lets you change it.
- Settings now has **Show recipes in** (replacing "Cup standard" and "Australian measures") and a
  **Default recipe region** setting for new recipes and undetected imports. Saved settings and old
  backups/sync payloads migrate automatically.
- Server database migration `004_measurement_region.sql` adds recipe region and country columns and
  backfills existing recipes with the measures they were already displayed in; server tests were
  added and run in `npm test`.
- Migration `005_photos.sql` adds an ordered `photos` list per recipe while old `photo_path` and
  `image_url` rows keep their cover unchanged. Recipes can now keep multiple photos: the reader
  shows the cover plus a thumbnail strip when there is more than one, and the editor/review can add
  from the page, upload, set any photo as cover, reorder and remove individual photos.
- Reimport from URL in the recipe editor refreshes ingredients and method through the import
  pipeline and review screen, updating the same recipe id on Save. It keeps the recipe's title
  (using the site's title only if the existing title is empty, with the site title shown as a
  hint when it differs), notes, tags, manually set measurement region/country and existing photos,
  adds the page's new photos deduped by normalised remote URL (scheme, query/fragment, WordPress
  `-scaled`/`-rotated`/size suffixes) or by image content for local copies of site photos, badges
  them "New", and leaves the recipe unchanged on Cancel or errors. Reloading the reimport review
  keeps the draft from session storage; if it has expired the editor opens with a short notice.
- Recipe photos can be uploaded from the editor (and replaced or removed at any time). Uploads are
  shrunk in the browser and stored in `data/photos`; the server caps each file at 8 MB and the
  folder at 500 MB, and a startup sweep deletes photos no recipe points at.
- The full app now serves remote recipe photos through a same-origin image proxy
  (`GET /api/photo-proxy?url=…`) so the browser can read their pixels for image comparison and
  recipe-card export without CORS headers. It reuses the URL import guard: http/https only,
  private/loopback/metadata addresses blocked after DNS and on every redirect, redirect/timeout
  caps, a 15 MB limit and raster image content types only, returning a 4xx status for rejected
  URLs. The public demo has no server and skips the proxy.
- Import review now offers every photo found on the page as a choice (the same photo in different
  sizes or crops appears once), plus "remove photo" and "upload a photo instead".
- Temperatures written in steps or notes (`200c`, `400F`, `200 °C`, `180–200C`, `300K`) are now
  tappable in the reader and cooking mode: one tap switches between °C and °F, and back. A Settings
  option adds Kelvin to the cycle; temperatures written in K always cycle all three. A small ⓘ next
  to the editor's Steps and Notes labels lists the formats.
- Per-ingredient notes can now be reviewed and edited during import review and in the editor,
  and the row preview shows them (for example "2 tbsp butter (melted)").
- ESLint and Prettier config, with a `npm run lint` script.
- CI workflow that lints, tests, and builds on every push to `main` and every pull request.
- Social preview image for shared links, and screenshots in the README.
- Contributor docs: `CONTRIBUTING.md` and a bug report issue template.

### Changed

- Recipe-card export no longer trims recipe details from the QR code or exports without a QR
  code when a recipe is long. The full data is always carried losslessly: split across QR parts
  up to 20 images, with the complete recipe also kept in the PNG `tEXt` metadata on every image;
  data that cannot fit in 20 parts fails the export with a clear message instead of dropping
  anything. The current single card shows part 1 of the set.
- The unshipped systemd socket-activation FlareSolverr design was dropped and removed; the
  helper container replaces it, so no systemd units, host services or sudo commands are needed.
- The recipe list is now ordered by when each recipe was first added (newest first) on the
  server and in browser/demo storage. Editing a recipe, reimporting it in place or changing its
  photos keeps its original position, while search and tag filters keep the same order.

- Ingredients now show in the Settings default dry and wet units on every recipe (reader,
  cooking mode, servings scaling and recipe-card export): dry volumes convert to mass with the
  density table, spices, dried herbs, yeast, cocoa, chocolate chips and similar dry goods are
  treated as dry even when the density row is ambiguous, and a dry ingredient with no known
  density falls back to volume with a "Density unknown — shown by volume" hint. A conversion key
  that points at an unrelated density row (such as pepper for red pepper flakes) no longer wins
  over the ingredient name. Show original and per-ingredient unit choices win.
- °F temperatures written without a degree sign or as ranges (`380F`, `350-375F`) now show as °C
  by default in Australian, Metric, UK & Ireland and Japanese displays, whatever the recipe's
  region; the recipe-card export follows the reader.
- Region detection caps a locale signal on its own at medium confidence, expands known sites
  (including RecipeTin Eats, Jamie Oliver and New Zealand sites), and lets Australian/UK words,
  spellings and metric-only measures override a lone en-US locale; a known site beats a lone
  locale, and metric measures or shared Australian/UK terms agree with a known site or domain in
  a metric-using region instead of conflicting with it.
- Region option labels and hints are generated from the shared region table, so the US option
  shows 14.8 ml tbsp.
- A recipe without a photo no longer shows an empty photo box; the reader starts with the title.
- The public demo keeps no photos at all, including photos offered by an imported page.
- When a parsed note is exactly a unit from the unit menu ("to taste", "garnish"), it becomes
  that unit instead of a note, so lines like "Salt, to taste" now show a unit you can change.
- Settings text now uses plain English instead of internal terms.
- The sign-in token is stored under a new local storage key so it matches the project name.
  An existing token is migrated automatically the first time the app loads, so saved sign-ins
  keep working.

### Fixed

- Blocked-site imports now also treat HTTP 402 and 451 as blocked responses, so the fetch chain
  continues to the browser-like headers, FlareSolverr and the reader instead of stopping with the
  HTTP error.
- The blocked-site fetch chain now stops only on a page that parses as a recipe. Cookie walls,
  consent walls, "No Cookies" and "enable JavaScript" interstitials and normal pages with no
  recipe are logged as blocked and continue to the next step. If a step returned a real page with
  no recipe and no later step succeeded, the import says "Could not extract a recipe from this
  page" instead of claiming the site blocked it.
- FlareSolverr errors (HTTP errors including crash messages such as "tab crashed", invalid JSON,
  timeouts and refused connections) are logged and the import moves on to the reader without
  showing a FlareSolverr error to the user.
- Reimport from URL now keeps the recipe's existing servings when the page states no yield,
  instead of replacing them with the fallback 1; a page with a real yield still updates them. New
  imports with no yield stay at 1 and the review says so before saving.
- Reimport now keeps stored tags exactly as they are, including tags containing commas. Editing
  tags on the edit screen still splits typed commas, and saving a recipe without touching its tags
  no longer splits a stored comma tag.
- Imported sections now also come from WPZOOM group lists (including the untitled leading
  group), BBC Good Food card headings, Mediavine Create group headings, and generic group
  headings or bold-only rows inside a list. Ingredient alignment tolerates preparation notes
  after a comma, bracketed notes and small wording differences while still rejecting lists with
  different counts or clearly different ingredients, and a single group no longer creates a
  section. Reimporting a page keeps its parsed sections through review and save.
- When a site refuses a direct import with 401, 403, 429 or 503 (or serves a challenge page), the
  full app retries once through r.jina.ai with the same URL guard, size and timeout limits. The
  reader response is only accepted as HTML when it is real HTML, never a challenge or error page,
  and the original error is returned if the fallback also fails.

- Uploading a photo that duplicates one already on the recipe now removes the rejected new upload
  straight away, so it leaves no unused file in `data/photos`; the "already in this recipe" message
  stays the same, and only an upload no saved recipe references can be removed. Deleting a recipe
  or removing its photo also keeps the existing clean-up when no other recipe still uses the file.
- Reimport from URL now keeps the recipe's title (renamed recipes stay renamed); the site's title
  appears as a hint on the review when it differs and is used only when the existing title is
  empty. Reimport photo dedupe also ignores WordPress `-scaled`/`-rotated` and combined size
  suffixes, and compares image content so a local upload of a site photo is not added again as
  "New". The "Add this photo" choices apply the same normalisation.
- Recipe-card exports now load remote cover photos through the same-origin photo proxy, so the
  downloaded PNG includes the cover for both remote and local covers and the preview matches the
  file. Download PNG stays enabled and the card still exports without a photo if it cannot load.
- Reimport photo comparison loads remote images through the photo proxy, so a local upload of a
  site photo is recognised and not added again as "New"; if the proxy fails it falls back to
  URL/hash matching. Uploaded photo files are deleted when a recipe is saved without them or
  deleted, unless another recipe still references the same file.
- Recipes with a photo now show a small cover thumbnail beside the title in the recipe list; a
  remote image that fails to load simply shows no thumbnail. The exported recipe card now draws
  the cover photo as a banner under the title (or omits it if the photo cannot be loaded), while
  ingredients, steps and the QR code stay readable and Download PNG stays enabled.
- The reader's source link now wraps long addresses instead of widening the page.
- Reloading `/import?reimport=<id>` restores the reimport review draft from session storage. If
  there is no draft, the recipe editor opens with a short notice instead of an empty Import page.
- The recipe-card export no longer fails or disables Download PNG when a recipe is too large for
  a QR code. The full payload is always kept in the PNG `tEXt` metadata; the QR copy first trims
  non-essential fields (notes, source link, combined-amount original parts, sections) and retries,
  then the card exports without a QR with a friendly notice while Download PNG stays enabled.
- Combined import amounts below one of the largest input unit now keep tidy cooking fractions
  (`½ cup + ¼ cup` → `¾ cup`, `¼ cup + ¼ cup` → `½ cup`, `⅓ cup + ⅓ cup` → `⅔ cup`) while awkward
  sums such as `⅓ cup + 2 tbsp` still fall back to ml; metric ml and g values display as clean
  decimals in the review quantity field and preview instead of mixed fractions.
- Melting chocolate and other solid chocolate forms (chocolate melts, wafers, buttons, chunks,
  chopped or grated chocolate, dark/milk/white/semi-sweet chocolate, choc chips) now use the
  existing chocolate chips density (0.9375 g/ml) and the dry default unit (grams), even when the
  ingredient name would otherwise match milk, chips or another unrelated conversion key. Cocoa
  powder, cacao powder, drinking chocolate, hot chocolate powder, chocolate powder and Milo stay
  on the cocoa density; chocolate milk, syrup, spread and hot chocolate drinks do not become
  solid chocolate.
- Method section headings render outside the step and ingredient list items, so the first step of
  each method section shows its number beside its text like every other step instead of being
  displaced below the heading; reader, cooking mode and recipe card all follow this layout.
- Butter and solid fats now follow the dry/mass default unit, so butter authored in grams stays in
  grams (for example 43 g, not 47.2 ml); butter written in tablespoons or sticks also shows in
  grams, while Show original and a per-row unit choice still win.
- Rice Bubbles, Rice Krispies and puffed rice cereals use a puffed-rice density (~30 g per
  Australian cup) even when stored with the conversion key "rice"; cornflakes now show in grams
  rather than millilitres.
- Coriander powder (and other ground spices such as ground ginger) use a realistic ground-spice
  density of about 2 g per teaspoon instead of the fresh-herb row.
- Garam masala and unlisted ground spice blends (such as chaat masala or a named spice blend) now
  show in grams on recipes using the dry default unit, at about 2 g per teaspoon, instead of
  falling back to volume with a "Density unknown" hint. Cocoa powder, baking powder, icing sugar
  and other non-spice powders keep their own densities.
- Proper-noun ingredient names such as "Weet-Bix" keep their capitalisation in the reader, cooking
  mode and recipe-card export instead of showing "weet-Bix".
- The editor no longer clears method sections when the number of steps changes.
- Removing an ingredient row no longer drops a section heading or a neighbouring section's heading.
- Pasted sub-headings such as "Wet ingredients" and "Dry Ingredients" become sections instead of
  being saved as ingredient rows.
- Pasted method sub-headings such as "Make the batter" and "Bake" now become method sections
  instead of steps; plain methods stay one section and short steps such as "Serve." are not
  mistaken for headings.

### Removed

- The default Capacitor template tests from the Android app.
- Test files named after an old internal codename were renamed after what they test.
