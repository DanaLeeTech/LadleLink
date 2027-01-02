# Changelog

All notable changes to LadleLink are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Thermomix AI: each AI provider now remembers its own saved converter model and reviewer model in Settings. Switching back to a provider restores its saved models, a provider with nothing saved yet uses its default models, and switching providers without saving leaves every provider's saved models untouched. Saving stores the models for the provider currently shown without wiping other providers' saved models; existing saved settings keep working and seed the saved provider's entry automatically.
- Recipe-card export: a **Hide QR codes** checkbox sits directly under the colour pickers. The choice is remembered in browser storage only (never in server settings) and applies to the preview and every exported image. When it is on, QR codes and the "Import into LadleLink" caption are left off every image and their space is given to recipe text, so fewer pages may be needed; turning it off restores QR codes. While it is on, a short note directly under the checkbox says: “Without QR codes, copies shared through apps that strip file data import by reading the text and may lose servings, quantities or the title.” Card sizes, colours, saved themes, multi-image rules, page numbers, filenames, downloads, sharing and the PNG embedded metadata stay the same.
- Thermomix AI: each AI provider now keeps its own saved key, shared by the converter and the reviewer. Switching provider uses that provider's saved key automatically, adding or replacing one provider's key never changes or deletes another provider's key, and removing one key leaves the others saved. The Settings page shows **Key saved ••••1234** or **No key saved for <Provider>** for the shown provider, a **Keys saved for** summary, and asks for confirmation before removing a saved key; changing the provider dropdown before saving updates the shown provider's status and sends key saves/removals to that shown provider. Every conversion, reviewer, connection test, Find best models estimate and run, Ask for a change and golden run reads the key for the provider actually being called. The separate reviewer key option, field, endpoints and API state are removed, and previously saved separate reviewer keys are ignored and left untouched in storage. On startup the old single AI key is moved to the saved provider's slot (idempotent, never overwrites an existing slot, and the old row is kept for rollback). API responses still show only the saved flag and last 4 characters, never key values.
- Settings: **Find best models** is now collapsible. It starts expanded the first time you view it on a browser or device and collapsed on every later visit, remembers that in browser storage, and toggles with a 44 px accessible title button whose chevron shows the state. Collapsing does not stop a running test. When expanded it shows the last completed test time in local Australian time, for example **Last run 2 Jan 2027, 10:06 am**, or **Not run yet**; the time persists across reloads and updates when a running test finishes, while a later failed or cancelled run keeps the previous completed time.
- Background jobs: finished, info, success and error bottom notices now dismiss themselves 30 seconds after they appear. A running job's notice stays until the job finishes, then dismisses 30 seconds later; changing the message restarts the wait, **Dismiss** still clears it straight away, and timers are cleaned up on dismissal and unmount.
- Thermomix AI: Settings now offers Google Gemini, xAI Grok, DeepSeek, Mistral, Groq, Together AI and Fireworks alongside OpenAI, Anthropic, OpenRouter, Abacus.AI and OpenAI-compatible, in popularity order. Each provider has a preset base URL, a cheap default model and a short **Get a key** link. Anthropic keeps its native Messages API; the others use the OpenAI-compatible client with provider-specific request compatibility (OpenAI reasoning models use `max_completion_tokens` and omit temperature; DeepSeek gets JSON instructions in the prompt instead of an unsupported schema parameter; schema `strict` is only sent where supported). Existing saved settings and write-only keys keep working, keys are never echoed, and the reviewer inherits the same provider choices and compatibility. **Find best models** now uses a curated list of up to six cheap/fast and mid models per provider while always including the user's current converter and reviewer models, filters out models the key cannot access when the provider's `/models` endpoint works (a failed, unsupported, malformed or empty response never blocks a run), and prices estimates from live OpenRouter and Abacus `/models` data or the static 2 January 2027 USD-per-1M-token table in `@ladlelink/types`. Estimates cover both search stages for every provider and show "Prices as of 2 January 2027" beside the cost; unknown tool prices stay unknown.
- Background jobs: **Find best models** and **Sync now** now run through an app-level job manager mounted at the root, so leaving the page no longer cancels or loses them. A small global indicator shows running progress (for example "Finding best models…" with "x of y" and a progress bar) and a finished or failed state with a **Dismiss** button. Returning to Settings shows the running job or the finished result, and **Use this pair** still needs Save before anything is saved. In the full web app, Find best models runs as a server-side job: it returns straight away, reports progress and the result through a status endpoint, reattaches to the running or finished job on reload, and restores the latest finished result after a reload. Only one job runs at a time (a second start returns the existing job without starting another run or calling the AI again), the latest job is saved on the server, a server restart marks a running job interrupted instead of rerunning it, and keys never appear in job responses, stored jobs or logs. The static demo keeps Find best models hidden as before.
- Recipes list: the empty list now shows a first-run guide instead of the old "No recipes yet" line. Under the search box and **Import** / **Add recipe** buttons, a semibold note reads "Import or add your / first recipe here!" with two hand-drawn curved arrows rising to the underside of each button, and a smaller line below reads "Setup options are in / the ☰ menu" (the demo build says "Units and backup options are in / the ☰ menu"). The ☰ is the header hamburger icon inline with the text. A third hand-drawn arrow runs from the setup note left to the card edge, up along the left side and into the header, ending under the hamburger icon. Arrow paths are measured from the live element positions and redraw on resize, font load, scroll and layout changes, so they stay aligned at phones, tablets and desktop widths, in light and dark mode. On phones the two button arrows are long outward-bowing curves that start just above the note and turn upright into each button, while on desktop the main note sits lower under the buttons, the setup note sits to its left inset to line up with the card content, and the button arrows are tall outward-bowing curves rising from just above the main note; the left-edge arrow stops with a clear gap before the setup text. The guide only shows with zero recipes when not searching; it never flashes while loading, hides once a recipe is added, and search-with-no-results keeps its existing message and **Clear search** button.
- Settings: a new **Devices** tab holds **Connect a phone**, showing a black-on-white QR code with a quiet zone in both light and dark mode. The QR carries compact JSON `{"ladlelink":1,"url":"..."}` with the server address, and adds `"token":"..."` only when the server requires a password and the saved password is accepted; it never includes AI keys or any other fields. On a loopback address you can enter the server's network address, invalid or empty addresses show a plain error, and changing the address clears the old QR before showing the new one. The password hints point to the **General** tab where **Server password** lives.
- Thermomix editor: an **Ask for a change** button in the Save bar opens a plain-English request sheet (bottom sheet on phones, centred dialog on desktop). In the review, each affected step is replaced in place by a colour-coded review card: a modified, split, moved, added or removed badge, a short step-number summary, and a Before / After toggle showing the step card with its times, temperature, speed, direction, text and collapsible original step. Undecided cards show "Will be applied" and have Accept and Reject; once a card is accepted or rejected it collapses back into normal editable step(s) with no card frame or buttons, while other cards stay in place, and when every card is decided the review header goes away. Accept all, Reject all and Ask again sit above the steps. Accepted changes only update the edit form and still need **Save Thermomix version**; rejected changes and manual edits stay as they were, unchanged steps stay byte-identical and unrelated step changes are trimmed. A split, added or removed step can be saved as a user-edited Thermomix version with a different step count from the recipe. On phones the Save bar is one compact row with **Save Thermomix version**, **Ask for a change**, **⋯** and **Cancel** at 390 px wide. The new request and review UI passes WCAG AA text (4.5:1) and border (3:1) contrast in both themes.

### Documentation and CI

- Docs: shortened the README Thermomix section to a short summary linking to the Thermomix guide, and moved its screenshots and remaining detail into `docs/thermomix.md`.
- Docs: the Thermomix guide, README, features and self-hosting pages now describe the shared main key for the reviewer, no separate reviewer key, the collapsible **Find best models** section with its last-run time, and the 30-second auto-dismiss for bottom job notices.
- Docs: the Thermomix guide and README now describe the Settings order: **AI provider**, then the key entry (**Keys saved for** summary, saved-key status, key field with the **Get a key** link directly under it, **Save key** / **Replace key** and **Remove key**), then **Base URL** when Abacus.AI or OpenAI-compatible is selected, then **Find best models**, **Converter model** and the reviewer options.
- Docs: corrected the Thermomix guide, README and related docs to match current code (all twelve AI providers with base URLs, defaults and key links; two-stage Find best models with sorting, pricing and the server background job; the Thermomix options menu, Ask for a change and bowl card shown only in Thermomix view; delete confirmation; the Devices Settings tab; retryable import statuses 402 and 451).
- Docs: the delete confirmation is now described with the short Undo window in the README and features page, and the Thermomix connection test description matches the saved per-provider keys and the provider, model and base URL currently shown on screen.
- Docs: added a Thermomix section and screenshots to the README, refreshed the existing recipe screenshots, and updated the Thermomix, features and self-hosting docs for the current settings and behaviour.
- CI: fixed Prettier formatting in nine files, made a source-text test independent of line wrapping, and updated GitHub Actions to versions that run on Node 24.

### Changed

- Settings: the **General**, **Thermomix**, **Backup** and **Devices** tabs now stay on one row at narrow phone widths instead of wrapping onto a second line, with full labels on one line and 44 px tap targets. On narrow screens the tab row scrolls horizontally inside itself when needed, and wider screens look the same as before.
- Settings: in **Settings → Thermomix → AI provider and models**, the fields now appear in this order: **AI provider**, then directly below it the key entry (**Keys saved for** summary, saved-key status, key field with the **Get a key** link directly under it, **Save key** / **Replace key** and **Remove key**), then the **Base URL** field when Abacus.AI or OpenAI-compatible is selected, then **Find best models**, **Converter model** and the reviewer options. Per-provider key status, replace, remove confirmation, summary, unsaved provider selection, status messages and connection tests work as before; keys are unchanged.
- Settings: **Find best models** now compares model pairs in two stages. Stage 1 tests up to six candidate models with each model converting and reviewing with itself, as before. Stage 2 takes the top three converters from stage 1 and pairs each with the two best other models as reviewer (up to six mixed pairs, never the same model in both roles), on the same recipes. All stage 1 and stage 2 rows are ranked together with the shared score, cost and time ordering and the first row is recommended; the selected converter model and reviewer model are used for every call, including cost recording. The pre-run estimate counts both stages at their maximum (12 pairs and 72 AI calls with six candidates, adjusted for fewer), prices stage 2 with the most expensive possible mixed pair, and progress finishes at its total. Resume and duplicate starts still never re-run completed calls or AI for saved results, and converter and reviewer output stays hidden apart from the results table.
- Global job notice: the fixed background job notice no longer covers page content. While any notice is visible, every page reserves bottom space equal to the notice's measured height plus a small gap, using a shared CSS variable for page padding and focus scroll padding/margin, and updates when the notice changes size or more notices appear. The notice stays clear of the bottom safe-area inset and stacks above the bottom-docked bars: the phone cooking mode **Back** / **Next** bar, the recipe edit sticky **Save recipe** bar and the Thermomix editor Save bar. Modals sit above the notice so they stay usable, and dismissing or clearing the notice removes the extra space straight away.
- Recipe view: the bowl warning now appears only in the Thermomix view, in both the normal recipe view and cooking mode; it is gone from the normal recipe view and normal cooking mode. In the Thermomix view the bowl volume estimate and the overflow warning are now one compact card: within capacity it shows the plain estimate ("About 1.6 L in the bowl"); over capacity it shows one warning with the model name, the estimated volume and bowl size, and either "N or fewer servings fits, or cook in batches." with a **Set to N servings** button or "cook in batches" alone when even 1 serving is too big. A servings warning without a volume estimate still shows its warning and **Set** button, and the separate "Scaled servings: Thermomix settings are not scaled automatically…" note stays as it was.
- Recipe view: the **⋯** More actions menu and the Thermomix options popover now stay fully inside the viewport with at least an 8px margin on every side, wherever their button sits or wraps, and follow the button on resize and scroll; the Thermomix editor's **⋯** menu shares the same positioning. Deleting a recipe now always asks **Delete this recipe?** with "You’ll have a few seconds to undo it." in an in-app modal offering Cancel and a red Delete button, from the **⋯** menu on phones and desktop and the damaged-recipe Delete button; after deleting, a 5-second **Undo** button restores the recipe. Cancel, Escape and the backdrop leave the recipe untouched, initial focus is on Cancel, Tab and Shift+Tab stay inside the dialog, focus returns to the trigger afterwards, and a fast double tap deletes only once.
- Recipes list: the intro under **Your recipes** now shows only on the first-run empty list. Once a recipe exists it is removed completely, so the search box and **Import** / **Add recipe** buttons move up with no gap left behind. It stays hidden while loading, on a load error and when a search finds no matches, and returns when the last recipe is deleted. The first-run empty state and other pages are unchanged.
- Thermomix editor: Ask for a change review card headings stay 12.48 px (0.78rem) on phones and wrap in full with no line clamp, ellipsis or clipping on phones and desktop, so a summary such as "Step 2 becomes step 3, text edited and speed changed" is fully visible. The badge, summary and Before / After pill stay on one row, top-aligned.
- Thermomix editor: warning flags on Ask for a change review cards always show inline, in both Before and After, on phones and desktop in dark and light mode, so real safety warnings stay visible.
- Thermomix editor: the Before / After pill on Ask for a change review cards now matches the mockup at about 112 × 27 px on phones and desktop, with 4 px 10 px padding and system-ui text. Each half keeps a 44 px tall touch area via a transparent wrapper and invisible extended hit area, without overlapping headings, content or neighbouring controls, and the joined rounded ends, focus ring and colours are unchanged.
- Thermomix editor: the Before / After toggle on Ask for a change review cards is now one joined rounded segmented pill on phones and desktop, with the selected half filled in the accent colour and readable contrasting text. Each half keeps a 44 px touch target and a visible focus ring in both states and themes.
- Thermomix editor: while a change review is open, **Save Thermomix version** now applies every undecided and accepted change and leaves rejected changes out; **Save as copy** does the same so the copy matches the review. Manual edits made during the review are kept, a failed apply shows the usual error without saving part of the result, and Cancel still drops pending proposals. In review, unchanged steps show as compact dashed rows (Step N, one truncated line, Unchanged) and return to full editor panels when the review ends. Phone cards are tighter, with compact chips and controls, 44 px touch targets, heading summaries wrapped in full, and per-change chips such as "Step 2 time: 3 s → 5 s" on Split cards; a Split card and a Modified card fit on one 390×844 screen. On phones the Save bar labels are 13 px, with **Save** shown on the button and "Save Thermomix version" kept as its accessible name. The warning flag accent now meets 3:1 in dark mode too.
- Thermomix ask-change fixtures and prompt: the split fixtures now give garlic 3 s / speed 7 (Chop finely) and onion 5 s / speed 5 (Chop coarsely) with no temperature or Reverse, and divide ingredient references per new step (deriving them by name when the original step had none). The real-AI prompt now tells the model to give each split step settings that suit its action and reassign ingredientRefs to the ingredients each step uses.
- Thermomix conversion: the converter prompt and reviewer rubric now track bowl contents across steps (each ingredient added once, chopped once, set-aside or reserved items re-added only as reserved, batches only with half or remaining wording, and each step's settings matching the action it describes). A deterministic check after conversion removes duplicate additions and chops where safe and adds a missing "Place …" when an ingredient is used before it is added; genuine set-aside re-adds and legitimate batch adding are kept, and ambiguous cases are flagged for the reviewer with a hidden `reviewer_check` flag so reviewer-only messages stay invisible while real safety warnings remain visible.
- Recipes list: the intro under **Your recipes** now reads "Scale portions, convert units, and import from a URL or pasted text — all on here!"
- Settings: the Default dry unit and Default wet unit dropdowns now show short unit labels only (`fl oz` instead of `fl oz (fluid ounces)`, `g` instead of `grams (g)`). Option values, order, saved settings and conversions are unchanged, and **None (as entered)** is unchanged.
- Settings: Settings always opens on the **General** tab unless a `?tab=` link is used. The last selected tab is no longer remembered between visits, and an old stored tab value is ignored.
- Thermomix conversion: proving, rising and resting bread dough is now a manual step outside the Thermomix on every model, written as "Transfer the dough to a lightly oiled bowl, cover and leave in a warm spot until doubled, about X min", with no Fermentation mode or machine settings. Fermentation mode turns the blade, which does not work for thick dough. This also applies to the rests between stretch-and-fold sets and to bread-machine proving. Fermentation mode is still used for liquid ferments such as yoghurt.
- Settings: the Settings page is now split into **General**, **Thermomix**, **Backup** and **Devices** tabs. **General** holds **Units and display** plus the server password (and data source or demo data when present); **Thermomix** holds **Thermomix and accessories**, **AI provider and models**, **Cookidoo (optional)** and **Learned techniques (advanced)**; **Backup** holds **Back up and restore**; **Devices** holds **Connect a phone**. The tab list is defined in one place for future tabs. Tabs work with the keyboard (Left/Right arrows wrap, Home/End jump to the first or last), accept deep links such as `/settings?tab=thermomix`, and keep typed but unsaved fields when you switch tabs. Tab text meets 4.5:1 and tab borders and the active indicator meet 3:1 contrast in light and dark mode.
- Settings: the AI section now has one "AI provider" selector shared by the converter and the reviewer, with separate "Converter model" and "Reviewer model" pickers. "Find best models" sits directly under the provider selector, above the model pickers, and the separate "Second reviewer model (advanced)" section and its reviewer provider and base URL fields are gone. Existing settings are migrated safely: if the two stored providers differed, the converter's provider is used and both stored models are kept unless a model is not valid for that provider. API keys are stored separately and are not changed or shown; they stay write-only as "Saved (ends in xxxx)".
- Settings: the page is grouped as "Units and display", "Thermomix and accessories", "AI provider and models", Cookidoo, learned techniques, server password, and back up and restore, with tighter, consistent spacing between sections, fields and helper text, and shorter helper text. "Save Thermomix settings" and "Test AI connection" sit side by side, including on a 390 px phone.
- Settings: "Accessories I own" is collapsible. Its button has aria-expanded, works with Enter and Space, and shows a chevron; when collapsed it shows how many accessories are selected, such as "7 selected". It starts collapsed and remembers whether it was open or closed for the browser session. Saved accessory choices are unchanged.
- Thermomix editor: on phones the sticky Save bar is now a single row of about 61 px (it was about 276 px) with "Save Thermomix version", a ⋯ "More save options" button holding "Save as copy", "Send to Cookidoo" and "Regenerate", and "Cancel". The explanation of Save and Save as copy moved into the page above the steps, and a short note about Save as copy is in the ⋯ menu. The menu closes with Esc or a tap outside and returns focus to the ⋯ button. Regenerate still asks for confirmation, and Esc cancels that confirmation. On wider screens the bar is one row with all the buttons.
- Recipe view: the unit dropdowns on ingredients now use the stronger control border, so their outline meets the 3:1 contrast minimum in light and dark mode.

### Fixed

- Thermomix conversion: step text and times now stay aligned after review. A leftover longer duration is rewritten to the step setting (for example Butter Chicken's old "Browning mode for 8 min" becomes 3 minutes), creamed butter and sugar wording matches its 20 second mix, a blend sub-step speed inside a simmer step no longer looks like a speed mismatch, and a long step split by the timer keeps its remaining chunk time through review with clean whole-minute wording such as "Repeat for 20 min." instead of "Repeat for 20 min 1 sec.". Rewriting the next same-bowl step also drops a leftover "the reserved" modifier so it no longer creates a false set-aside warning.
- Thermomix conversion: battery regressions are fixed without weakening the checks. The missing-ingredient check now uses the ingredient's real head noun (so a descriptive name such as "pack coriander trimmed but still with most of the stalks on" is matched by "coriander", not "most", and a truly missing coriander is still flagged). A sauté step with a sub-step that cooks the liquid (for example a simmer sub-step) is no longer flagged as having too much liquid, while a genuine wet sauté without one stays flagged. Set-aside warnings ignore negated notes such as "do not set aside as unused", count an ingredient as used when its transferred intermediate (for example herb oil) appears later, and count "scatter … over … to finish" as serving in the same step. A finishing step such as grating parmesan and scattering it over pasta to finish is no longer treated as prep that can be moved to the start, and a finishing step placed at the start without the flag is no longer moved or told to set aside.
- Thermomix conversion: retained battery regressions are fixed. A blend sub-step now stays with the continued same-bowl simmer that follows it (for example Broccoli Cheese Soup steps 7 and 8 become one simmer step with the 30 sec blend sub-step); oven, baking, roasting and grilling times in a step no longer count against a mixing setting's time (for example Vegan chocolate cake bake/cool wording beside the 20 sec mix); pan, pot and stove wording is rewritten to Thermomix wording on machine steps that run in the bowl, while manual off-machine steps keep their own wording (greasing a pan, baking, tilting or shaking a pan); and "per batch" duration wording is aligned with the step setting (for example 1 minute per batch becomes 5 min per batch when the setting is 5 min).
- Thermomix conversion: the missing-placement check no longer adds a second "Place …" for ingredients that are already placed in the same step, including later in the same sentence or ingredient list (for example salt and pepper in a pesto chop). The Tomato Soup duplicate onion-chop repair and reserved garlic re-add are unchanged.
- Thermomix conversion: a rewritten duration is now written once even when the deterministic text pass runs again after review. Durations such as "1 h 40 min" and "2 h" written by the sync are recognised as a single hour-and-minute duration (and compound durations such as "1 hour 30 minutes" are replaced whole), so a step no longer ends up with text such as "1 h 1 h 40 min 30 minutes" or "2 h 2 h".
- Thermomix conversion: baking-pan wording is kept when a mixture is pressed, spread, poured or transferred into a baking tin, slice pan or tray (for example Caramel Slice keeps "press into a pan" instead of "press into the bowl"); only a bare "pan" used as a true cooking vessel is rewritten to "bowl".
- Thermomix conversion: "dissolve bicarbonate of soda … until foamy" is no longer split into a mix step plus a 1 hour fermentation rest or repeated when the deterministic pass runs again after review, so the ANZAC Biscuits conversion keeps one dissolve step and no duplicate step text.
- Settings and save bars: save confirmations and status or error messages now appear below the buttons instead of beside them, inside the card or bar width. In **Settings → Thermomix**, **Thermomix settings saved.** shows as a single line directly below **Save Thermomix settings**, and save or test errors appear in the same place. Long error messages, including long unbroken strings, wrap inside the card or sticky Save bar instead of running off the screen. The same layout applies to General, Thermomix, Backup, Devices and the Thermomix editor Save bar, with no horizontal overflow at 360, 390 or 1440 px wide. Existing 30-second auto-dismiss timers are unchanged.
- Thermomix AI: **Find best models** now lists valid model IDs for two providers. OpenRouter's curated DeepSeek candidate is `deepseek/deepseek-v4.1-flash` instead of the non-existent `deepseek/deepseek-flash`, and Fireworks' is `accounts/fireworks/models/deepseek-v4p1-flash` instead of `accounts/fireworks/models/deepseek-v4p1-flash-1214`. The Fireworks static price entry uses the corrected key with the same prices. Existing saved settings, including ones that still name an old model ID, keep loading unchanged.
- Settings: **Find best models** results are now ordered by quality score (highest first), then known cost (cheapest first; a cost of 0 counts as known, and unknown costs come after known ones at the same score), then time (fastest first). Exact ties keep their original order. The "Best result" recommendation is always the first row, even if that row had failures, and is only missing when there are no results. The same shared ordering applies to new jobs, restored saved results on the server (including `/models/find/jobs/:id` and `/models/find/jobs/latest`), the old synchronous find route, and the Settings display. Reordering old stored results reruns no AI calls and leaves job status, dismissed/saved state and saved model settings unchanged. On phones, result card borders now use the stronger control border and meet 3:1 contrast in light and dark mode.
- Background jobs: **Find best models** now keeps checking a server-side job through phone network drops and backgrounding instead of marking it failed with a raw error. Polling pauses while the app is hidden or offline, retries with backoff, and on return immediately checks the job again so a finished result appears and can still be used and saved. After a sustained outage while the screen is visible, the global notice gently says "Can't reach your server right now — we'll keep checking" and the job stays alive; a real failure reported by the server still shows its error. If the start request loses its response, the app checks the server's latest job first and never starts a duplicate AI run, while a definite server rejection such as a missing key still shows an error. Opening Settings also reattaches to the latest server job even if the screen showed a stale failure, keeps an unsaved or dismissed result's state, and a server-side job never needs the phone foreground service. Background and manual sync now suppress transient network errors while the app is hidden, retry once on resume or online, and show friendly network messages while keeping real provider errors visible.
- Sticky save bars: the recipe editor and Thermomix editor save bars keep only their compact padding inside the bordered box and no longer grow a blank gap below the buttons when a browser reports a bottom safe-area inset. Any bottom safe-area inset now lifts the sticky bar outside its box, with the page background filling the transparent strip below it so scrolled form content does not show through; the box sits above the phone's navigation area while stuck, and at the end of the page it returns to its normal spacing. The previous `viewport-fit=cover` gating is removed and the same behaviour applies whether or not the page sets it.
- Thermomix: saving an accepted ask-change split, insertion or removal no longer fails with "Expected at most … steps" or a missing-coverage error. User-edited saves may now have more or fewer steps than the recipe, while source step indexes, ingredient references, duplicate step indexes, technique and setting validation stay strict.
- Thermomix: a combined chop that preps an aromatic added later and another ingredient cooked first is now split even when both share one chop verb (for example "Chop 50 g garlic finely and 300 g onions into dice and set aside." becomes "Chop 50 g garlic finely and set aside." then "Chop 300 g onions into dice."). It also handles the reversed naming order, keeps quantities, descriptors, ingredient references, source step indexes and useful notes, keeps an already-split output unchanged, and still leaves ingredients cooked together straight away (such as cream of onion soup, garlic butter or pumpkin soup onion and leek), `together` wording and non-aromatic deferred ingredients unsplit.
- Thermomix: removing occupied-bowl dry-prep wording no longer leaves a truncated or dangling step such as "Spoon the cooked." or "Peel and.". A rewrite only goes ahead when it starts at a complete clause boundary, leaves clean text and keeps the prep instruction on the earlier set-aside step (for example the broccoli florets chop stays in the prep step); otherwise the complete original step text is kept. Already-truncated steps are restored to the complete original recipe wording when the original step matches the step's ingredients.
- Thermomix: step text with a metric amount followed by a parenthetical unit (such as "7.5 g (1/2 tbsp) flour") is no longer given a second metric amount before the ingredient (previously "7.5 g (1/2 tbsp) 10 g flour"), and amounts with a decimal point are no longer split at the decimal point when matched to an ingredient.
- Thermomix: a needless "set aside" is removed again when the very next bowl step uses the chopped food straight away, even when the next step keeps the ingredient names (for example "Heat 40 ml olive oil, add the chopped onion and leek, and sauté…"). If the rewrite cannot safely drop the chopped names, the next step text stays unchanged and only the set-aside wording, "for later use" note, false "Prep first" flag and "No need to clean the bowl" note are removed from the prep step. Genuine deferred set-asides (garlic added after the onions soften, or an aromatic added in a later step) stay, and no ingredient names or garbled joins are introduced.
- Thermomix: a genuine "set aside" is now kept when the chopped food is added back only after other cooking (for example garlic added after the onions have softened), and the same-bowl repair never drops an ingredient name or leaves a garbled join such as "and add and" or a dangling "add". The converter and reviewer prompts now separate the garlic chop and set-aside from the onions chop when garlic is added only after the onions soften.
- Thermomix: when a chopped or prepped ingredient is used straight away in the next bowl step, including when that step mixes, stirs or combines it with other ingredients (for example chopped garlic mixed into butter), the prep step no longer says "set aside", "reserve" or "transfer to a bowl", drops a "for later use" note and a false "Prep first" flag, and the next step drops a needless "No need to clean the bowl" note. Mixing-step text is kept intact (the garlic stays named), genuine set-asides and rinse notes stay, and the converter and reviewer prompts now cover this case.
- Thermomix: removing chopped food from the next same-bowl step now only keeps a rewrite that passes a clean-text check (whole words including accented names such as "jalapeños", no stray capitalised "Add", no "until are" or "and and", no leftover descriptors or quantities, and no dropped non-chopped ingredients, times or temperatures). If the result is not clean, the next step stays unchanged and only the set-aside wording is removed from the prep step, so broken text like "Add ños and garlic" or "Add celery" no longer appears.
- Thermomix warnings: "Set-aside ingredient never returned" warnings now only come from steps whose text, sub-steps or note actually sets food aside (set aside, reserve, or transfer to a bowl/plate/container), not every reordered step; later sub-steps and references count as using the ingredient, and the warning stays for a genuine set-aside that is never used. A missing source ingredient (such as tomato paste omitted from a merged step) now gets a visible warning on the step mapped to that original step; optional, garnish and alternative ingredients are skipped.
- Thermomix warnings: the missing-ingredient warning now checks the whole converted recipe's step and sub-step text (not ingredient references or notes), matches Unicode-aware singular/plural head nouns (for example "jalapeños"/"jalapeno" and "tomato"/"tomatoes"), and treats an ingredient as present when a later step refers to an intermediate made earlier, such as "marinated chicken" or "the sauce".
- Thermomix: chopped food that the very next bowl step uses straight away now stays in the bowl instead of saying "set aside", and the next step adds the oil or fat and continues without re-adding or re-quantifying the chopped ingredients (for example Tomato Soup step 1 chop then step 2 "Add 15–30 ml oil and sauté for 2 min."). A prep step that stayed in its original position is no longer marked "Prep first", and stored conversions no longer show "You'll need this in step N" / "From step N" chips for an immediate same-bowl use. Real set-asides still stay when the bowl is needed for something else first, the food is used later, or it is reserved for garnish, serving, marinating or cooling. Prompt and reviewer guidance updated; golden set now 123 recipes × 4 models.
- Performance: piece-weight lookups (grams per piece, clove and so on) are now cached like density lookups, which removes most of the remaining delay on recipe view buttons after the density cache.
- Thermomix conversion: a dough proving step moved outside the Thermomix no longer keeps an earlier note saying a Fermentation mode rest was added.
- Performance: recipe view buttons were slow to respond, especially in the Thermomix view, because each re-render looked up ingredient densities by comparing every ingredient name against the whole density table and compiled a new pattern for every comparison. Lookups are now cached and patterns reused, with the same results. With 4× CPU slowdown, Thermomix view buttons went from about 5–10 seconds to under 0.8 seconds.

### Fixed

- Thermomix editor: Technique is now the only picker for a step. Choosing a technique sets the Thermomix program (mode) from the technique library, and the separate Mode dropdown is gone. When a mode is set, a small read-only note such as "Uses Blend mode" shows it. Saved steps keep their stored mode, even if it differs from the technique, and validation and Cookidoo export still use both the stored mode and the technique. Turbo stays a speed ("Pulse chop (Turbo)"), not a mode choice.
- Thermomix techniques: added techniques for built-in programs that had none, so each program can be chosen through Technique: Brown in Browning mode (TM7), Thicken (Thicken mode), Cook rice (Rice Cooker mode), Sous-vide (Sous-vide mode), Warm up (Warm Up mode), Heat water (Kettle mode) and Boil eggs (Egg Boiler mode) on TM6 and TM7, and Open cooking (Open Cooking mode) on TM7. The converter and reviewer are told when to use them. Custom techniques and remembered settings are unchanged.
- Text import: a bold servings line such as "**Serves:** about 4–6" is now read, taking the lower number of a range (4), as are "Makes", "Yield" and "Servings" lines. Markdown emphasis such as "**Prepare the vegetables.**" is removed from imported steps, and leftover asterisks are removed from ingredient notes. Recipes imported earlier are shown without the asterisks, without changing the stored recipe.
- Thermomix: a by-hand prep step no longer repeats chopping that the next Thermomix step does. For example, "Peel and finely chop the garlic, and dice the onions" becomes "By hand: Peel the garlic and the onions." before the Thermomix chop step. Ingredient notes such as "peeled and finely chopped" are sent to the converter without the chopping words.
- Cookidoo: sending a recipe now creates a complete created recipe. Since 16 December 2026 Cookidoo rejects one update that combines ingredients, steps, portions and other fields, so LadleLink now saves each part separately: ingredients (with section headings as their own lines), the Thermomix steps including sub-steps such as a blend, portions, the device from the Thermomix model being sent, total time, tips/notes, and the cover image. If any part fails or is not kept, the app says "Sent to Cookidoo, but <part> failed: <reason>" and names the recipe instead of reporting success. Ingredient lines are sent in the default units from Settings (for example g and ml for Australian metric), using the same conversion and kitchen rounding as the Thermomix steps, and "to taste" and "garnish" are written as words.
- Cookidoo: "Test Cookidoo login" now saves the Cookidoo settings on screen first, so a ticked "Enable Cookidoo" box and a newly typed email are no longer treated as off or missing. The test's error messages now say whether Cookidoo rejected the login, blocked the request (including a Cloudflare check), could not be reached, or changed its login page.
- Settings: the saved "Cookidoo password" label and its "Saved…" line now match the other fields.

### Changed

- Unit dropdowns are back to how they looked before: the ingredient unit dropdowns on the recipe page and in the Thermomix view have their earlier, lighter border again, and the "Measure as" dropdown in the recipe editor is back to its earlier text size on mobile.

### Changed

- Servings at low values: the servings slider now has − and + buttons (44 px) beside it, so 1 or 2 servings are easy to pick on mobile and desktop. On a recipe that serves 1, the ½× button no longer shows as selected next to 1×; a quick-scale button that would give the same number of servings as another button is disabled.

### Fixed

- "2 lb broccoli" and similar pound amounts of produce now convert to grams when recipes are shown in metric (Australian) measures. Produce catalogued as neither dry nor wet was keeping its original unit.

- Settings: save and error messages now appear next to the button that triggered them, not at the bottom of the page. Hints use the muted colour at 15 px. The Measurement controls are grouped in a bordered box with "Regions" and "Units and temperatures" parts. The advanced Thermomix cards (second reviewer model, Cookidoo and learned techniques) are collapsed by default, and "Find best models" stays above the first model picker. The access token is now called the server password, with plain wording, and is write-only: it shows only "Saved" or the last 4 characters. The intro line now says what the page is for.
- Delete is in the ⋯ menu at every screen size, and the separate Delete button is gone.
- Thermomix step text is limited to about 70 characters per line. Recipes without a picture show a thumbnail placeholder in the list, so all titles line up.
- Import: the image option and its button are labelled "Import images", and the help text uses plain wording. The Thermomix editor briefly explains "Save Thermomix version" versus "Save as copy", and the profile and library version line is hidden.

- Cooking mode: the screen-timeout note now sits under the title, so the pinned Back/Next bar never covers it.
- In the Thermomix popover, "Edit" is now "Edit conversion", and "Open Thermomix view" is the main highlighted action.
- Thermomix steps show only one "Original steps" section; the repeated "Original steps" badge is removed. The ingredients for each step are collapsed by default behind a toggle.
- Larger text and tap targets: Thermomix chip labels are 13 px, and on mobile tags, badges, Show original, hints, the editor's Measure as label and placeholders are at least 14 px. The menu and theme buttons, Show original, the Regenerate link, checkboxes and export options are at least 44 px, and the recipe action-row buttons stay 44 px and level.

- Cooking mode shows the current step first. On mobile the ingredients sit behind a Show ingredients toggle, and Back/Next stay pinned to the bottom of the screen. Back and Next scroll back to the current step.
- "Remaining machine time" in cooking mode shows only in the Thermomix view, not on ordinary recipes.
- Converted gram and millilitre amounts are rounded to kitchen-friendly numbers: whole numbers from 10 up, halves from 2 to 10, and one decimal below 2 so small spice amounts stay usable (for example 40.4 g becomes 40 g, 6.78 g becomes 7 g, and 0.62 g becomes 0.6 g).
- Unit dropdown borders on the recipe page now meet 3:1 contrast in both light and dark mode. The inline dropdowns stay.
- The recipe editor and the Thermomix editor have a Save bar that stays pinned to the bottom of the screen while you scroll, replacing the bar that only appeared at the end.

### Added

- Settings: **Default dry unit** and **Default wet unit** now offer **None (as entered)**. With it selected, ingredients of that kind show in the unit the recipe was entered with, with no preferred-unit or region conversion, while scaling still works. New setups default to None for both; existing saved settings keep their chosen units.
- Settings: **Default wet unit** now offers **grams (g)**. When selected, wet ingredients show in grams using their known density, or 1 ml = 1 g when no density is known; dry units and the Thermomix view are unchanged.
- The Thermomix view shows an estimated bowl volume beside the portion slider, for example "About 1.6 L in the bowl". It updates as the portions change and appears only in the Thermomix view, including Thermomix cooking mode. If the estimate is over the selected model's bowl maximum, a warning suggests fewer portions or cooking in batches.

- **Find best models** in Thermomix settings: shows a cost estimate and asks you to confirm,
  then runs a small built-in recipe set against candidate converter and reviewer models with
  your saved key. Results list quality score, cost and time. **Use this pair** fills the
  converter and reviewer fields; nothing is saved until you press Save. The saved key is never
  returned.

### Fixed

- Thermomix reviewer reconciliation pairs steps by index again when the step count is unchanged, so ordinary recipes keep the draft text and setting alignment. When inserted steps change the count, steps are paired by their source steps so stretch-and-fold sets are not jumbled or duplicated.
- After the reviewer merge, the deterministic text and setting alignment runs again, including blend speed wording and time wording.
- A combined time such as "3 min 15 sec" is read as one duration, and a repeated "15 sec" left by an earlier rewrite is removed.
- TM5/TM31 proofing no longer repeats the closed-bowl warming sentence when repairs run again.
- Generated stretch-and-fold bursts keep Dough mode speed if the reviewer changes the speed.
- Repeated sentences in step notes and cleaning notes are removed.

- Thermomix conversion keeps manual-only prep (peeling, trimming, discarding ends, separating
  florets) as a **By hand** step before the Thermomix prep step.
- A mix that was merged with a rest or yeast bloom is split, so the rest keeps the source
  duration (Fermentation mode at 37 °C on TM6/TM7) and the mix time is not written as the rest.
- "Remove the soup from the heat" and a dangling "then immediately." are rewritten in
  Thermomix wording.
- Demo builds no longer include the Thermomix accessory catalogue text.

### Changed

- Thermomix conversion turns by-hand stretch-and-fold and coil-fold sets on dough into short 30 sec Dough mode bursts, with a rest in the closed bowl between sets. The source set count and rest time are kept. The dough blade is used only when it is enabled, stays fitted through the sets and rests, and is swapped back once afterwards. Shaping, dimpling and transferring to a dish stay by hand.
- **Find best models** now appears above the **Model and AI connection** card in Thermomix settings, before the default Thermomix model and the converter AI model.
- Recipe editor button order: in the Ingredients section, **Add ingredient** now sits above
  **Add ingredient section**, and in the Steps section **Add step** sits above **Add method
  section**, in the same DOM and tab order as the visual order (no CSS reordering).
- Thermomix Regenerate now opens the editor: on the recipe page, confirming Regenerate from the
  Thermomix options menu or from the Thermomix view replaces the version through the mocked AI
  and, on success, navigates to `/recipes/:id/thermomix?model=<model>` with the regenerated
  conversion loaded and keyboard focus on the editor heading (only when arriving from a
  regeneration). On failure the recipe page stays put, the popover closes and the error message is
  shown. Regenerate inside the editor still stays in the editor and shows the new content.
  Duplicate taps on Regenerate / Replace Thermomix version send only one request.
- Thermomix accessory badges: approved line icons now sit beside the text labels on every
  accessory reminder in the Thermomix view and cooking mode (butterfly whisk, simmering basket,
  Varoma, spatula and the remove-butterfly reminder). The inline SVGs are loaded from the
  approved icon files, inherit the badge text colour via `currentColor`, are decorative
  (`aria-hidden`, `focusable="false"`) and the remove-butterfly mask id is unique per rendered
  instance; the badges keep their text labels and layout in both themes.
- Thermomix editor action bar: the Save Thermomix version / Save as copy / Cancel /
  Regenerate bar is back at the end of the editor in normal page flow after the last step
  (not sticky or fixed), and the inner scroll area is removed so the page scrolls normally
  and full-page screenshots show the whole editor again; checks cover both themes and
  viewports with unclipped on-screen rects.
- Thermomix reviewer UI hidden: the Thermomix view and editor now show only the final
  reviewed settings and genuine safety warnings, with no Reviewed badges, reviewer reason
  notes, Undo buttons or skipped/failed status notice. The optional reviewer still runs
  server-side and its outcome, changes and draft values stay stored with the conversion;
  saving an edit leaves that stored reviewer data unchanged. The Settings help text no longer
  promises undo; docs updated.
- Dark-mode controls: secondary and action-row buttons now use a theme `--control-border` token
  with at least 3:1 non-text contrast against the adjacent dark background (light mode stays
  subtle), and all text inputs, selects and textareas (including the servings number input, the
  Thermomix menu model select, the Thermomix editor and Settings) use the theme background, text
  and border tokens instead of bright native controls; `color-scheme` follows the active theme.
  The verifier checks dark-mode button border contrast, input backgrounds and WCAG AA text contrast
  in both themes.
- Thermomix icon button and menu: the separate caret is gone; the icon button always opens the
  Thermomix menu (aria-label "Thermomix options", tooltip, popover attributes, 44×44 px hit area,
  visible focus ring) whether or not a conversion exists, and no longer toggles Thermomix view
  directly. The icon now uses Dana's traced drawing at 34 px inside the same 44 px button (cropped
  viewBox, path data/transform/fill unchanged). With a saved conversion the menu shows **Edit**
  (opens the conversion editor without a regenerate prompt) and **Regenerate** side by side on one
  row, with **Open Thermomix view** below; Convert stays for recipes without a conversion. The
  Thermomix view now has its own **Regenerate** control (same confirmation, loading and error
  handling). Dark-mode Thermomix setting pills now use theme tokens, and the verifier checks
  WCAG AA contrast in both themes.
- Thermomix icon: the recipe page's Thermomix button now shows Dana's own traced drawing (filled with currentColor), replacing the earlier outline icon.
- Recipe action-row buttons (Edit, Export image, Cooking mode, the Thermomix icon button, More
  actions and Delete) now share the same 44 px height and alignment at 390 and 1440 px in both
  light and dark themes.

### Added

- Thermomix B26b conversion repairs: a deterministic bowl-state model (`empty`, `dry_only`, `occupied`, `emptied`) moves dry prep for later/set-aside ingredients (chop, grate, mince, grind, mill, crush, short dry pulses) out of an occupied bowl to the start marked set aside, or adds an empty-and-rinse step before prep that depends on an earlier cooked output; unsafe cases get a clear warning. Step text is rewritten to Thermomix-native wording with no pot/pan/saucepan/stovetop/blender/vessel wording (genuine oven, separate-component pan and serving-bowl steps stay), times/temperatures/speeds align with settings, range times become the exact setting time, and hot blends say to increase speed gradually and keep the measuring cup on. Proofing/rising becomes Fermentation mode on TM6/TM7 (37–70 °C, up to 12 h), a warm 37 °C then closed-bowl rest on TM31/TM5, or a large greased bowl when dough volume × 2 exceeds capacity; yoghurt uses culture-safe temperatures and stretch-and-fold follows the dough-blade setting. A physical-plausibility audit and safe repairs cover butterfly risk, Varoma water, kneading temperature/mode, reverse on risotto/delicate pieces, simmering-basket chopping, heavy-liquid sauté, bowl cleaning between savoury and sweet stages, serving steps without machine settings and set-aside links. New `accessories` settings (all standard and optional accessories toggleable, optional extras default off, migration `008_thermomix_accessories.sql` with a pre-migration DB backup) drive prompt/reviewer context and safe fallbacks (simmering basket as splash guard without the measuring cup, hand whisk without butterfly, stovetop without Varoma/basket, regular spatula), and the dough blade (enabled only) kneads with swap-back reminders and converts gentle stretch-and-fold bursts. Prompt/reviewer versions are `2026-12-25.1`; golden set is 120 recipes × 4 models (B26 regression case added; intended outputs changed for stovetop wording/time alignment, hot-blend wording, proofing and the new B26 case). In the Settings Thermomix card, standard accessories start on and every accessory can be turned off; the Reviewer key radio group is a compact left-aligned 44 px hanging-indent group. Existing golden changes are limited to the intended B26b repairs listed in the b26b session log.
- Thermomix inline unit dropdowns: in the Thermomix view and cooking mode, measurements inside
  converted step text, sub-step text and the per-step "Ingredients for this step" checklist
  (for example `40 g butter`, `1–2 tbsp olive oil`, `½ cup milk`) show the unit in a compact
  inline dropdown. They use the same unit options and conversion logic as the ingredient list,
  start from the Settings default units, scale with the selected servings, and update the
  number inline when converted (ranges, fractions and several units in one sentence work).
  Non-convertible amounts (`2 medium onions`, `2 cloves garlic`) stay as text; temperatures,
  times, speeds and letters inside words are never treated as units. Conversions are
  display-only (no stored recipe or Thermomix conversion changes), keyboard and screen-reader
  labels use the ingredient name (`Unit for butter`), pill text and borders pass contrast in
  both themes, and the Thermomix editor keeps plain text.

- Thermomix duplicate split steps (B24b): a converted step whose recipe-step mapping is already claimed is no longer dropped when it adds instructions (for example B04 risotto split into sauté + rice/risotto, B03 sour cream and S01 green beans). When consecutive and in the same phase it merges into the claiming step with the more specific cooking technique (such as risotto or simmer over sauté), the longer stated time, combined ingredient references, notes and sub-steps; otherwise it stays as its own step directly after the claiming step. Resulting `post_process_fix` flags say **Merged** or **Kept** (not Dropped); only genuine duplicate instructions are dropped. Merged risotto rice-in-stock steps still become `risotto` at 100 °C spoon speed reverse even when drafted sauté, simmer, manual or untagged and even when the source mapping also included a pan-fry step. Prompt and reviewer prompt versions stay `2026-12-24.3`; golden set now 119 recipes × 4 models; docs updated.
- Thermomix view and cooking-mode readability (B24): set-aside prep steps link to the later
  steps that use them (`You'll need this in step N` / `From step M`); original recipe
  instructions sit in a collapsed one-tap `Original step` / `Original steps N-M` disclosure under
  each converted step; a top time summary shows machine time and estimated hands-on time; each
  step has a local, UI-only per-step ingredient checklist scaled to the selected servings (44 px
  rows, checkmark and strikethrough, no database or API calls when ticking, kept while switching
  between Thermomix view and cooking mode); cooking mode shows `Step X of Y`, remaining machine
  time for the current and later machine steps, and larger high-contrast settings; steps show
  text-only accessory reminders (butterfly whisk, simmering basket, Varoma, spatula) with a
  ready icon slot and no new icon art, a `Remove butterfly whisk` reminder on the next bowl step,
  and lid cues (`Measuring cup on`, or `Basket on lid instead of measuring cup` for reductions,
  evaporating or thickening sauces, skipped for Varoma steaming and manual off-machine steps).
  The light-mode control border token is slightly darker so all new bordered elements keep at
  least 3:1 non-text contrast.
- Thermomix bowl capacity, Varoma advice and cleaning notes (B23): a shared bowl-capacity
  estimator now uses real usable capacities (TM31 2.0 L; TM5/TM6/TM7 2.2 L), tracks cumulative
  bowl volume per active bowl step (ignoring oven/manual-only steps and resetting on transfers),
  and warns with a batch-splitting suggestion when the selected model would overflow. The reader
  and cooking-mode servings selector shows a live accessible overflow warning with the highest
  servings that fit and a one-tap **Set to N servings** button that clears the warning
  immediately. Converted steps can carry optional `varomaSuggestion` and `cleaningNote` fields
  (prompt, reviewer prompt and deterministic post-processing fill and guard them), rendered as
  accessible callouts in Thermomix view and cooking mode.
- Manual-mode timer clamp and roast-before-grind reorder guard (B23): steps over the selected
  model's hardware manual timer cap are clamped to TM31 3600 s or TM5/TM6/TM7 5940 s with a clear
  split-timer note and `post_process_fix` flag (long-duration guided modes keep their times), and
  post-cooking processing steps such as grinding roasted nuts are never reordered before the
  earlier cooking or roasting step of the same ingredient. Prompt and reviewer prompt versions
  are `2026-12-24.3`; golden set expanded to 115 recipes × 4 models.
- Thermomix battery 20 regressions fixed (B22b): extracting a prep step into a moved step
  never drops the cooking step that shares its `sourceStepIndexes` (converted sequences may
  have more steps than the recipe when every step maps to a valid recipe step), moved prep
  steps are checked for prep-only wording against their converted `text` only and never
  inherit a long cooking time from the original step, and the marinating/refrigerating rule
  no longer overrides active cooking. Combining dry and wet dough or batter ingredients in a
  bowl stays `mix_combine` (20 s, speed 3) even when two steps are combined, the doneness and
  seasoning rule never fires on a combined step with cooking actions, and a combined kneading
  plus proving step is split so proving/rising stays `ferment` on TM6/TM7 or manual on
  TM31/TM5; the prompt now limits combining to 2–3 closely related consecutive steps from the
  same cooking phase (never distinct phases, alternative method sections or kneading with
  proving). Metric step amounts are never inserted inside a phrase with an existing metric
  amount, and partial or prepped references (half of, remaining, reserved, rest of, chopped,
  grated, prepped, cooked) never repeat the full-recipe weight in parentheses after an
  earlier step already quantified that ingredient. Prompt and reviewer prompt versions are
  `2026-12-24.2`; golden set now 108 recipes × 4 models; docs updated.
- Thermomix specialist round (B22): converted steps are now a flexible Cookidoo-style sequence
  with stored converted `text`, `sourceStepIndexes` mapping and `reordered` flag for prep-only
  steps moved to the start ("Prep first", ending "set aside"), and consecutive recipe steps may
  be combined into one step where sensible (keeping every original step covered). Drift is
  repaired deterministically (cooking-step reorders restored, non-consecutive combined steps
  split, omitted steps kept as manual with repair flags), existing b10–b21 guards inspect both
  converted and mapped original text, and reviewer corrections work on converted steps 0..M-1
  without dropping or changing step structure. User measurement settings now drive metric
  ingredient amounts in the prompt and inside each converted step (missing amounts inserted,
  unconverted imperial cups/oz/lb replaced when metric is configured, no duplicates) and are
  part of the conversion cache hash. The Thermomix view, cooking mode and editor show converted
  steps with badges and readable Original step / Original steps reference blocks in both themes.
  Prompt and reviewer prompt versions are `2026-12-24.1`; golden set now 99 recipes × 4 models;
  docs updated.
- Thermomix battery 19 fixes: stirring cream, half-and-half or other liquid into an
  already-hot soup, sauce or stew becomes `mix_combine` about 20 s / 90 °C / speed 2 /
  reverse after draft and review, never `warm_milk` for 5 minutes, while genuine warm-milk
  steps and cream reheats stay unchanged; condensed-milk caramel steps hold as
  `cook_caramel` (110 °C, speed 2, reverse, stated time kept) whatever the draft technique
  (including `emulsify`) even when another step mentions an egg flip, with mayonnaise
  unchanged; cooking chicken or meat in fat in a fry pan becomes `saute`, not
  `melt_butter`; and a sauté with a stated 8 to 10 minute range keeps the stated time.
  Prompt and reviewer prompt versions stay `2026-12-21.9`; golden set now 91 recipes × 4
  models; docs updated.
- Thermomix battery 20 fixes: a step that states simmer or boil stays `simmer` at 100 °C,
  reverse, speed 1, keeping the stated time after draft and review, instead of becoming
  `slow_cook`; Slow Cook remains for explicit slow-cook/slow-cooker wording or long gentle
  cooking over the model manual time cap. Combining wet ingredients into dry dough or
  batter in the bowl becomes `mix_combine` (20 s, speed 3), never `manual_offmachine`, while
  kneading, shaping, resting, oven and oiling steps stay manual and dry-bowl mixing still
  becomes `mix_combine`. Prompt and reviewer prompt versions stay `2026-12-21.9`; golden set
  now 93 recipes × 4 models; docs updated.
- Thermomix battery 21 fixes: narrowed the wet-into-dry mix guard so it only fires on plain
  combine steps with no heat, cooking verb, rice, grains, stock, broth or ladle wording;
  risotto, rice pudding, stock absorption and cooking steps containing "well", "stir" or
  "bowl" are never turned into a cold mix, and cooking techniques such as `risotto`, `saute`
  and `simmer` are never overridden. B04 risotto drafted manual or with no technique stays
  `risotto` (960 s, 100 °C, spoon, reverse), while "Meanwhile" pan-frying stays manual. B13
  "Add wet" still becomes `mix_combine` (20 s, speed 3) and "Mix dry" still becomes
  `mix_combine`. Prompt and reviewer prompt versions stay `2026-12-21.9`; golden set now 96
  recipes × 4 models; docs updated.
- Thermomix battery 18 fixes: a risotto recipe step that cooks the rice in stock stays
  `risotto` (960 s, 100 °C, spoon, reverse) even when the AI drafts a short `saute`, and a
  "Meanwhile" pan-frying step in a frying pan stays `manual_offmachine` in every
  configuration; stirring cream or dairy into a hot soup gets 90 °C, reverse, speed 2 while
  cold mixing stays cold. Prompt and reviewer prompt versions stay `2026-12-21.9`; golden
  set now 87 recipes × 4 models; docs updated.
- Thermomix editor action bar: the Save Thermomix version / Save as copy / Cancel /
  Regenerate bar now sticks to the bottom of the viewport while the step fields scroll above
  it with bottom padding, so it never covers an input, select, checkbox or label at 390 and
  1440 px in both themes; checks updated.
- Thermomix battery 17 fixes: narrowed the béchamel/white-sauce rule so the ragu
  doneness/seasoning check stays `manual_offmachine`, warming milk in a saucepan stays
  `warm_milk` (90 °C, speed 2, keeping the stated time) and a genuine béchamel stir still
  becomes `bechamel_white_sauce` (90 °C, speed 4); condensed-milk caramel drafted as custard
  becomes `cook_caramel` (110 °C or TM31 100 °C, speed 2, reverse) while real custard stays
  custard; and mixing dry ingredients in a bowl with a wooden spoon becomes `mix_combine`
  (20 s, speed 3). Prompt and reviewer prompt versions stay `2026-12-21.9`; golden set now
  85 recipes × 4 models; docs updated.
- Thermomix editor layout: minutes and seconds inputs are wide enough to show values up to
  three digits at desktop and phone sizes in both themes, and the Save Thermomix version /
  Save as copy / Cancel / Regenerate action bar now sits after the last step with bottom
  padding instead of sticking over fields while scrolling; checks updated for both themes and
  viewports.
- Thermomix battery 16 fixes: a béchamel or white sauce cooking step becomes
  `bechamel_white_sauce` at 90 °C/speed 4 after draft and review without changing soup or stew
  simmers; potatoes boiled in a pot of water become `simmer` (100 °C, reverse, speed 1) after
  draft and review, never `steam_basket`, while genuinely steamed steps keep `steam_basket`; a
  simmer with a stated time range keeps the upper time (4 to 7 minutes = 420 s) while
  caramelised onions keep the lower stated time; and AI step-count drift is repaired instead of
  returning a 502 — replies are aligned by `stepIndex`, extra/duplicate/out-of-range steps are
  dropped, missing draft steps are filled as `manual_offmachine`, duplicate reviewer corrections
  are dropped, and every repair adds a `post_process_fix` flag. Prompt and reviewer prompt
  versions stay `2026-12-21.9` (no prompt text change); golden set now 81 recipes × 4 models;
  docs updated.
- Thermomix UI readability: the Thermomix view and cooking mode show labelled setting chips in
  one consistent order (Time, Temp, Speed, Direction, Mode, Accessory) and numbered step
  badges; warnings show clear Warning/Error labels; the editor uses a compact one-row grid per
  step on desktop and grouped fields on phones with a sticky Save/Regenerate action bar; the
  Thermomix menu model select is 44 px tall; and the Settings Thermomix section is grouped into
  cards. Buttons keep 44 px hit areas, dark-mode button borders stay at 3:1 or better, and
  hidden reviewer UI stays hidden.
- Thermomix battery 15 fixes: a stated mixing time is kept only for whisking or beating eggs,
  yolks, cream or similar emulsions (whisking egg yolks and sugar for 2 minutes stays 120 s;
  tempering milk into eggs while whisking is `emulsify`, 60 s at speed 4), while cake and batter
  mixing, including stand-mixer or electric-mixer times, stays about 20 s and resting, waiting,
  standing or "set aside" times are never mixing times; a doneness check followed by tasting or
  seasoning stays `manual_offmachine` after draft and review; the Thermomix editor time field now
  uses minutes plus seconds with no precision loss on save (5 s, 7 min and 90 s round-trip
  exactly). Prompt and reviewer prompt versions `2026-12-21.9`; golden set now 77 recipes × 4
  models; docs updated.
- Thermomix battery 14 fixes: bread-machine loading/adding steps (`manual_offmachine` after
  draft and review) while cycle selection and watching kneading stay `knead_dough`; caramelising
  onions with a stated time range uses the lower stated time (20 min = 1200 s for 20–30 minutes)
  while the first 30 minute stage stays 1800 s; a stated mixing time such as whisking egg yolks and
  sugar for 2 minutes stays 120 s, with waiting/resting/yeast times ignored; flour roux stays at
  100 °C/speed 1–2 after draft and review (reviewer 120 °C changes and notes are rejected); and
  prep-only placement steps (pot with water, tall stick-blender container) become
  `manual_offmachine` after draft and review while the next cook or mix step stays machine.
  Prompt and reviewer prompt versions `2026-12-21.8`; golden set now 73 recipes × 4 models;
  docs updated.
- Thermomix battery 13 fixes: heating stock or water in a separate saucepan or kettle to keep warm
  stays `manual_offmachine` after draft and after review even when drafted as `warm_milk`, while
  genuine warm-milk steps are kept; chocolate melting follows the stated time, multiplying burst
  counts such as "4 x 30 sec" to 2 minutes and ignoring burst intervals or cooling times, and uses
  about 2–3 minutes at 50 °C/speed 2 only when no time is stated; a pot-cooking step with a stated
  time drafted as `mix_combine` becomes `simmer` at 100 °C/reverse/speed 1 keeping the stated time
  (B26 step 8, 4–7 minutes), and the over-60 s mixing-time rule no longer applies to heated cook
  steps or steps with a temperature. Prompt and reviewer prompt versions stay `2026-12-21.7` (no
  prompt text change); golden set now 67 recipes × 4 models; docs updated.
- Thermomix battery 12 fixes: hands-on dusting in flour, shaking off excess, serving, seasoning to
  taste, ladling, sprinkling, garnishing, shaping, chilling, oven, grill and deep-frying stay
  `manual_offmachine` after draft and after review even when a draft labels them `mix_combine`;
  mixing steps use about 20 s (or a stated mixing time) and never copy a waiting time such as
  "wait 10 minutes"; bread-machine liquids mix for 20 s and selecting the kneading cycle becomes
  `knead_dough`; Blend mode keeps speed 8–10 (default 8) and rejects reviewer speed 2 changes and
  their notes, with the TM7 soup speed ≤ 2 warning limited to manual simmer cooking; a pot step that
  cooks florets for a stated time then blends smooth is `simmer` at 100 °C/reverse/speed 1 with a
  `blend_smooth` sub-step (Blend mode 30 s, speed 8) and no spurious blend sub-step is added to an
  earlier boil step. Prompt and reviewer prompt versions `2026-12-21.7`; golden set now 64
  recipes × 4 models; docs updated.
- Thermomix battery 11 fixes: deterministic post-processing now turns a soup or vegetable step that
  adds liquid and brings the pot to a boil into `simmer` (100 °C, reverse, speed 1, stated time or
  about 10 minutes) and keeps a following "return the pot to medium heat and cook 4–7 minutes" step
  heating too, while boil/drain/transfer and other genuine manual steps stay manual; golden set now
  58 recipes × 4 models.
- Thermomix battery 8 fixes: deterministic post-processing now cooks tomatoes with cumin until
  they break down to a paste as `saute` at 120 °C (TM31 Varoma, reverse, speed 1, stated time kept)
  unless the step simmers or adds liquid; maps any unknown technique id (including `thicken`,
  `thicken_mode`, `warm_up` and unknown sub-step ids) to the closest library technique, with sauce
  thickening becoming `bechamel_white_sauce` (6–8 min/90 °C/speed 4), custard becoming
  `custard_egg_sauce`, keep-warm stock staying manual, and no unknown id ever left in the output;
  normalises a cream reheat draft or reviewer change to 2–3 minutes (or the stated time) at 90 °C,
  reverse, speed 2 and rejects reviewer changes that lengthen it to 5 minutes; promotes melting
  chocolate to the main `melt_chocolate` action (2–3 min/50 °C/speed 2) when a mixing draft has it
  as a sub-step, keeping the mixing sub-steps; fills a missing Slow Cook time from the recipe's
  stated time; and keeps pouring or spreading caramel onto the base manual. Prompt and reviewer
  prompt versions `2026-12-21.6`; golden set now 56 recipes × 4 models; docs updated.
- Thermomix battery 7 fixes: deterministic post-processing now keeps the hollandaise butter pour as
  `hollandaise` at 80 °C with the butterfly (7 minutes at speed 3), the yolk-and-seasoning blitz as
  `mix_combine` with the butterfly and the final short blitz as `hollandaise` (butterfly, 80 °C,
  speed 3, stated short time), overriding a cold `emulsify` draft and re-running after review;
  ignores keep-warm, rest, storage and serving text and food-noun "mash" when deciding to mash;
  converts stovetop potato boiling to `simmer` (100 °C, reverse, speed 1, keeping the stated time);
  converts stovetop rice cooked in a saucepan or pot to `cook_rice_basket` (100 °C, speed 4,
  keeping the recipe's stated time; oven, microwave, rest and fluff stay manual); and restores
  onion and aromatic softening to `saute` at 120 °C (not simmer), with the reviewer rejecting
  simmer for those steps. Long simmer or reduction steps above the manual cap now become Slow Cook
  on TM6/TM7 (`mode: slow_cook`, no speed or reverse, stated time kept) or keep the stated time
  with a split/flag warning on TM31/TM5 instead of being clamped. Prompt guidance updated and
  prompt/reviewer prompt versions `2026-12-21.5`; golden set now 49 recipes × 4 models.
- Thermomix battery 6 fixes: deterministic post-processing now turns mash steps into `mash` (or
  keeps a mash sub-step when adding flavourings; never `blend_smooth`), pesto/herb "blitz until
  finely chopped" into `chop_fine` and oil poured while blitzing into `emulsify` at speed 5–7,
  long onion cooking into `caramelise_onions`, melted butter with cooked flour into `cook_roux`,
  rice continuation steps after a simmering-basket step into `cook_rice_basket`, and
  yolks+sugar / yolks+lemon+salt steps into `mix_combine` (not whipping or oil-free emulsify).
  Reviewer guardrails now reject unsupported cooking-technique switches, copied or altered times,
  caramel below 110 °C (TM31 100 °C), yolks-to-whipping, oil-free emulsify and duplicate or
  unsupported added sub-steps, and confirming the same technique no longer resets draft settings.
  The prompt adds official-phrasing few-shot examples, makes at most one validator-error repair
  call and keeps the better result, and post-validation auto-fixes snap temperatures, clamp manual
  step times to the model cap and correct section 9.6 seed defaults (without overriding learned
  techniques or manual steps). Prompt and reviewer prompt versions `2026-12-21.4`; golden set now
  44 recipes × 4 models; docs updated.
- Thermomix battery 5 fixes and manual-backed per-model limits (TM31, TM5, TM6, TM7): deterministic
  post-processing for overnight marinades, separate-pan tadka and chilli frying, buttercream
  sub-steps, small boiling sauces (~4 min/100 °C/speed 2), gentle cream reheats (~90 °C/reverse/
  speed 2), caramel simmer steps, spurious simmer mix sub-steps and Slow Cook/Fermentation on
  TM31/TM5; a post-review safety net that re-runs those fixes and never leaves a convertible
  cooking step worse than the draft (every difference recorded or reverted); and manual/support-
  backed per-model temperature, Turbo/hot-speed, time cap, long-mode, steaming, Browning,
  butterfly, basket and mode-availability rules in the profiles, technique library, conversion
  and reviewer prompts, validator and docs (`docs/thermomix.md` keeps a per-model table and
  manual citations). Golden set expanded to 37 recipes × 4 models; no new migration; README
  unchanged.

- Thermomix connection tests now show a clear result inline under the button (loading state,
  disabled button and `aria-live`): "Connected — <provider>/<model> replied", "No key saved",
  "Key rejected (401)", "Model not found", "Network/timeout" or "Provider error", with the Cookidoo
  test using the same inline pattern. Technique names from the AI are matched regardless of
  accents, letter case, hyphens, underscores, spaces or common aliases, and existing saved
  conversions resolve to the canonical technique with its defaults when read without reconverting.
- Thermomix is in progress (off by default, full self-hosted app only): built-in TM31, TM5, TM6
  and TM7 model profiles and a technique library with source status flags kept intact, step
  validation, write-only AI and Cookidoo settings stored on the server (never returned, logged or
  exported), OpenAI-compatible and Anthropic adapters (including Abacus.AI with pinned models),
  and the server-side conversion engine. Conversions, learned overrides and custom techniques are
  stored per recipe and model (migration `006_thermomix.sql`, additive); a saved conversion is
  reused when the recipe hash, model, prompt, profile and library versions match, older ones are
  marked "Conversion was made with older settings" and deleting a recipe removes its conversions.
  When enabled, the reader offers a model picker, **Convert for Thermomix** and a **Thermomix
  view** (time, temperature/Varoma, speed, reverse and mode chips with flags, in the reader and
  cooking mode, plus a note when servings are scaled), and the review page lets you edit each
  step's technique and settings with live validation flags, remember settings as an override, save
  a custom technique, save the version, save a copy ("<title> (Thermomix TM6)") or send a saved
  version to Cookidoo (optional; AU host `cookidoo.com.au`, `en-AU`, TTS/ingredient annotations,
  clear failures). Learned techniques are listed and removable in the Settings Thermomix section.
  When a recipe already has a saved Thermomix version, **Regenerate** asks for confirmation, shows a
  loading state and error message, runs a forced fresh conversion and replaces the saved version
  only on success (the previous version stays intact on failure, and the original recipe is never
  changed); recipes estimated above the model's bowl capacity are flagged, and a golden set of 26
  original recipes with expected per-model conversions has a mocked unit test and script.
  Everything is hidden in the demo and while the feature is off; the demo bundle
  contains no Thermomix or Cookidoo UI strings. Full details are in `docs/thermomix.md`.
- Thermomix conversion quality improved: manual/off-machine steps use `manual_offmachine` instead
  of "Needs settings", section headings reach the AI, multi-action steps carry extra actions as
  validated `subSteps` shown in review and the reader, and the prompt includes technique
  descriptions and selection guidance. The library adds custard/egg sauce, béchamel, hollandaise,
  risotto, rice in the simmering basket, cake batter, egg whites and caramelised onions; butter
  melts at 60 °C, TM7's butterfly whisk limit is speed 4 (TM7 manual), risky aliases need step
  context, and new validation flags cover simmering above 100 °C, butterfly heat limits, basket
  heat limits, heated steps without time, slow cook/fermentation time maximums and invalid speeds.
  Bowl-capacity warnings no longer flag normal batches while still catching large batches and
  whole birds/joints. An optional second reviewer model (off by default) checks each conversion,
  returns validated structured corrections with draft values for per-change Undo on the review
  page, falls back to the draft on failure with a non-blocking note, has its own provider/model,
  key source (main or separate write-only key) and inline connection test, runs on Regenerate and
  invalidates the cache when reviewer settings change; its data is additive
  (`007_thermomix_reviewer.sql`). A lean follow-up after a real-AI benchmark strengthens the
  conversion prompt so steps naming other equipment (saucepan, pot, pan, electric mixer, food
  processor, blender, stick blender, bread machine or oven steaming) convert to Thermomix
  techniques with explicit mappings for risotto, caramelising onions, egg whites, custard,
  mayonnaise/hollandaise, steamed fish, rice, blending, melting, mashing, kneading and
  batters/mixing, maps null adding/mixing steps to `mix_combine`, and adds an informational
  suggestion flag when a manual step clearly names a convertible action. The reviewer prompt now
  includes the selected model's limits and library defaults and states TM7 sauté/browning is
  120 °C with reverse on; code guardrails drop and log corrections that lower a sauté/browning
  temperature without gentle heat, turn reverse off, change a time by more than half without a
  stated different time, remove sub-steps (unless explicitly replaced), put a cooking technique
  on oven/deep-fry/microwave/chill/serve steps, or blend a heating step. Every draft-to-reviewed
  difference (including sub-steps) is recorded with draft values for badge/Undo, and capacity and
  validation flags are recomputed after review. Golden set now has 26 recipes including other
  equipment conversion and manual-step suggestions. A follow-up after a third benchmark strengthens
  emulsions and custards (mayonnaise, hollandaise, custard convert from blender, food processor,
  stick blender, whisk or saucepan directions), microwave chocolate melting, buttercream mixing,
  heated flour roux and condensed-milk caramel (new `cook_roux` and `cook_caramel` techniques with
  a recorded `post_process_fix` flag), a cold optional marinade blitz, and soup blend sub-steps
  kept through parsing, validation, caching, saving and review; suggestion flags skip negative,
  informational, seasoning and serving steps. The reviewer prompt now targets missed manual
  conversions, missing heat/sub-steps, and forbids undoing good conversions, moving cooking steps
  to manual, changing recipe-stated times, or raising cream/dairy/sauce steps above 100 °C or to
  `reduce`/Varoma. Every server-side draft-to-reviewed difference (including note, flags,
  accessory, mode and sub-steps) is recorded with a draft value and reason or the step reverts to
  its draft; the reviewer prompt version is bumped and golden set additions cover emulsions,
  custards, chocolate, buttercream, roux, caramel and soup blend sub-steps.
- Thermomix conversion fixes after a fourth benchmark: manual caramel and condensed-milk cooking
  steps (saucepan, simmering, bubbles, whisking constantly) convert to `cook_caramel` using
  neighbouring-step and recipe context while pouring over a base, baking, cooling and dry
  caramel/toffee stay manual, and chocolate melted in a microwave or bowl (`melted`, `melting`,
  `melts`) converts to `melt_chocolate` without converting chocolate chips added to batter.
  Meringue or egg-white steps that fold through vanilla, vinegar or similar add a `fold_reverse`
  sub-step (15 s, reverse, speed 2); a small sauce boiled in a saucepan is adjusted to 100 °C for
  about 4 minutes at speed 2 while plating stays manual; a cornstarch slurry stirred into a stew
  adds a `stir_gentle` sub-step (reverse, speed 1) before the simmer; and bread-machine recipes
  knead with `knead_dough` (Dough mode), may prove with `ferment` on TM6/TM7, and keep selecting
  cycles, baking and cooling manual. The reviewer prompt and guardrails now reject turning
  hands-on, informational, off-machine or separate-pan tadka manual steps into machine techniques,
  treat `technique_suggestion` as only a hint, refuse to replace a specific draft technique with a
  vaguer one such as `mix_combine` unless the step clearly asks to mix, and keep draft sub-steps
  with every difference recorded or reverted. Suggestion flags skip hands-on, informational and
  tadka steps. Reviewer failures (HTTP 401/429/500, timeout, invalid JSON or schema, missing key)
  are covered by mocked unit and route tests proving the draft stays unchanged, the failure is
  reported with empty changes, no key appears in responses or logs, and the draft is cached and
  stored normally. The reviewer prompt version is bumped and the golden set now has 31 recipes
  with added caramel/chocolate, pavlova fold, fish sauce, beef stew slurry and bread-machine cases.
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

- The recipe page's Thermomix controls are now a compact icon in the action row beside Edit,
  Export image and Cooking mode instead of a full-width panel. The Thermomix icon opens a small
  keyboard-friendly popover with the model picker, Convert/Reconvert, Open Thermomix view and
  Regenerate when no saved version exists; when a saved version exists, the icon toggles
  Thermomix view directly and a caret button opens the popover. The icon and controls stay hidden
  when Thermomix is off and in the public demo.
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

- Test files named after an old internal codename were renamed after what they test.
