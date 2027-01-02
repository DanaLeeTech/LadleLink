# Features in detail

The README has the short version. This page keeps the fuller description of each feature, with links to the detailed guides.

LadleLink is a local-first recipe manager you run yourself — one Docker container, a SQLite file you own. Save a recipe, drag the serving slider, and every ingredient re-scales live, with unit conversions that respect what you're measuring:

1. **Portion scaling.** One slider (or the ½× / 1× / 2× / 3× buttons) keeps every ingredient in step.
2. **Density-aware unit conversion.** Cups ⇄ grams ⇄ ml with a per-ingredient density table, so a cup of flour and a cup of water both convert correctly. Cup size is metric 250 ml by default; US 240 ml is a setting. Any ingredient's unit can be switched in the reader.
3. **Import your way.** Paste a recipe URL (structured data, microdata and a plain-text fallback tried in order), paste the recipe text, or pick up to 20 photos or screenshots (each up to 25 MB and 25 megapixels) and let the OCR do it. The review step shows every photo the page offered so you can keep the right ones. Reimport from URL in the editor refreshes an imported recipe while keeping your title, notes, manual region and photos.
4. **Per-recipe measurement regions.** Every recipe remembers the measures it was written in — Australian, Metric, UK & Ireland, US or Japan — and is converted when you view it in the group you choose. Import detection is deterministic; no AI.
5. **Tappable temperatures.** Write `200c` or `400F` in a step or note and the reader turns it into a one-tap C ⇄ F converter. A setting in **Settings → General → Units and display** adds Kelvin.
6. **Cooking mode.** Full-screen, one step at a time, with tickable ingredients and the screen kept awake.
7. **Photos your way.** Keep the page's photos in any order (the first is the cover), upload your own from the editor, reorder, set a cover or remove any photo. The cover appears as a thumbnail in the recipe list and on the exported recipe card; a recipe with no photo simply shows none.
8. **Ingredient and method sections.** Split either list into named groups (for example "Wet ingredients" and "Dry ingredients"), review and edit them, and keep them in the reader, cooking mode and exported recipe card.
9. **Everything else.** Tags, notes, source links, search, delete confirmation with a few seconds to undo, a recipe-card image export, dark mode, and JSON backup/import. The recipe list is ordered by when each recipe was first added (newest first), so editing or reimporting never moves it.
10. **Thermomix (optional).** Off by default in the full self-hosted app: convert steps for TM31, TM5, TM6 or TM7 using one AI provider, with separate converter and optional reviewer models and **Find best models**. Each provider keeps its own saved key (and the reviewer's own key is per provider too), so switching provider uses that provider's key and removing one key leaves the others. Conversions respect the accessories you own, and dough proves outside the machine. Includes a Thermomix view and cooking mode, an editor, Regenerate, learned overrides and optional unofficial Cookidoo sending from your server. See [Thermomix](thermomix.md). Hidden in the demo.

See also: [Importing recipes and photos](importing.md), [Units, measurement regions, sections and temperatures](units-and-display.md), [Recipe-card export](card-export.md) and [Thermomix (optional)](thermomix.md).
