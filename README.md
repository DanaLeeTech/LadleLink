# LadleLink

**A recipe manager you run yourself.**

LadleLink is for anyone who cooks and wants their recipes kept at home, on a computer they own, rather than in someone else's cloud. Save a recipe, move the servings slider, and every ingredient scales with it. Units convert sensibly too, so a cup of flour and a cup of water both come out right.

You can try it first in the [online demo](https://danaleetech.github.io/LadleLink/). There's nothing to install, and the demo keeps recipes in your browser only.

## What it does

- **Scales portions.** One slider, or the ½× / 1× / 2× / 3× buttons, keeps every ingredient in step.
- **Converts units.** Cups, grams and millilitres convert using a density table for each ingredient, and you can switch any ingredient's unit while you read.
- **Imports your way.** Paste a recipe link or the recipe text, or add up to 20 photos or screenshots. You check everything on a review screen before saving, and you can reimport from the original link later.
- **Handles measurement regions.** Each recipe remembers whether it was written in Australian, metric, UK, US or Japanese measures, and is shown in the region you choose.
- **Makes temperatures tappable.** Write `200c` or `400F` in a step or note, and one tap converts it.
- **Has a cooking mode.** One step at a time, with ingredients you can tick off and the screen kept awake.
- **Looks after photos and sections.** Keep several photos in any order, and split ingredients or steps into named groups such as "Wet ingredients" and "Dry ingredients".
- **Converts recipes for Thermomix.** Optional AI conversion for TM31, TM5, TM6 and TM7, with a reviewer, your own accessories and a dedicated Thermomix view. See [Thermomix](#thermomix-optional).
- **Exports recipe cards.** Save a recipe as one or more images with a QR code, and import them back into LadleLink from the images alone.

It also has tags, notes, source links, search, a delete confirmation with a few seconds to undo, dark mode and JSON backup. The recipe list shows the newest first, and editing or reimporting never moves a recipe.

## Screenshots

Chocolate Cake in Bread Machine (Vegan), a recipe imported from a link, on its way through the app.

![Import review for Chocolate Cake in Bread Machine (Vegan), with the page's photos, title, servings and measurement region](docs/screenshots/import-review.png)

![Chocolate Cake in Bread Machine (Vegan) scaled to 2× servings (24), with its ingredient sections, unit pickers and the note that it's a US recipe shown in Australian measures](docs/screenshots/scaled-recipe.png)

![Cooking mode for Chocolate Cake in Bread Machine (Vegan), with the current step and its temperature in °C, two ingredients ticked off and its ingredient sections](docs/screenshots/cooking-mode.png)

![The Export image dialog for Chocolate Cake in Bread Machine (Vegan), showing a two-image portrait card set with QR codes, size and colour choices, and saved themes](docs/screenshots/card-export.png)

## Thermomix (optional)

LadleLink can turn a saved recipe into instructions for a **Thermomix TM31, TM5, TM6 or TM7**. It's off by default and available in the full self-hosted app, not in the online demo. Turn it on under **Settings → Thermomix → Thermomix and accessories**.

- **AI conversion with a reviewer.** Open the **Thermomix options** menu on a recipe, choose your model and press **Convert**. AI picks a technique for each step, and LadleLink applies and checks the time, temperature, speed and mode for that model. An optional second model reviews the draft on the server, and you see the final recipe with any safety warnings. Your original recipe stays as it was.
- **Thermomix view, editor and Regenerate.** **Open Thermomix view** shows the converted steps, machine settings and accessory reminders, including in cooking mode. **Edit conversion** lets you change the steps, **Ask for a change** requests edits in plain English with a review before applying, and **Regenerate** makes a fresh conversion after you confirm.
- **Your accessories.** Under **Accessories I own**, mark what you have, such as the dough blade, butterfly whisk or Varoma. Conversions use only those accessories and suggest alternatives for anything missing.
- **AI provider and models.** In **Settings → Thermomix → AI provider and models**, choose from 12 providers in popularity order — OpenAI, Google Gemini, Anthropic, xAI Grok, DeepSeek, OpenRouter, Mistral, Groq, Together AI, Fireworks, Abacus.AI or an OpenAI-compatible server — each with a default model. The key entry sits directly below the provider: the **Keys saved for** summary, the saved-key status (**Key saved ••••1234** or **No key saved for <Provider>**), the key field with a **Get a key** link directly under it, **Save key** / **Replace key** and **Remove key** (with a confirm step before removing a key). When Abacus.AI or an OpenAI-compatible server is selected, the **Base URL** field follows, then **Find best models**, **Converter model** and the reviewer options. The same provider and its saved main key serve both the **Converter model** and the **Reviewer model**; there is no separate reviewer key. **Find best models** is collapsible: it starts expanded the first time you view it on a browser or device and collapsed on later visits, with a tap to open or close it, and a running test keeps going while collapsed. When expanded it shows **Last run 2 Jan 2027, 10:06 am** (or **Not run yet**), and a later failed or cancelled run keeps the previous completed time. It compares up to six candidates (curated per provider, always including your current models) in two stages — each model with itself, then the top three converters paired with the two best other reviewers — and ranks pairs by quality score, then known cost, then time. It shows an estimate for both stages with "Prices as of 2 January 2027" and runs as a background server job that survives reloads; bottom job notices stay while a job runs and dismiss themselves 30 seconds after it finishes, with **Dismiss** still available; picking **Use this pair** still needs **Save Thermomix settings**. Each provider keeps its own saved key: switching provider uses that provider's saved key automatically, adding a key for one provider never wipes another provider's key, and removing one key leaves the others. The old single saved key moves to the saved provider's slot on startup and the old row is kept for rollback; old separate reviewer keys are ignored and left untouched. Keys are entered only in Settings and shown only as saved or the last 4 characters. Save confirmations and any save or connection errors appear below their buttons inside the card, and long error messages wrap there.
- **Send to Cookidoo (optional).** If you enable Cookidoo in **Settings → Thermomix → Cookidoo (optional)**, your LadleLink server can send a saved Thermomix version to your Cookidoo account. This is an unofficial integration that uses Cookidoo's private web interface, which Vorwerk may change or stop at any time.

![Thermomix options menu on Chocolate Cake in Bread Machine (Vegan), with the TM7 model selected and the Convert button](docs/screenshots/thermomix-options.png)

![Settings for Thermomix and accessories and for the shared AI provider, with per-provider keys shown only as saved](docs/screenshots/thermomix-settings.png)

See the [Thermomix guide](docs/thermomix.md) for setup, accessories, every model's limits and Cookidoo details.

## Your recipes stay on your machine

When you host LadleLink yourself, everything (the SQLite database and your photos) lives in a folder on your machine. There's no account and no cloud service. It runs anywhere Docker does, whether that's a home server, a NAS or a Raspberry Pi. If you turn on the optional Thermomix features, your server sends the recipe to the AI provider you choose when converting, and to Cookidoo only if you enable it and send a recipe there.

## Quick start (Docker)

You only need Docker, not Node:

```sh
docker run -d --name ladlelink -p 8080:8080 -v "$PWD/data:/data" \
  ghcr.io/danaleetech/ladlelink:latest
```

Then open <http://localhost:8080>.

Or clone the repo and use compose, which also reads `.env`:

```sh
git clone https://github.com/DanaLeeTech/LadleLink.git
cd LadleLink
cp .env.example .env          # optional AUTH_TOKEN
docker compose up -d --build
```

If you'll open it to anything beyond your own machine, set a strong `AUTH_TOKEN` in `.env` first.

## More docs

- [Thermomix (optional)](docs/thermomix.md): AI conversion, reviewer, accessories, Thermomix view and Cookidoo
- [Features in detail](docs/features.md): the fuller description of each feature
- [Self-hosting and development](docs/self-hosting.md): settings, local development, known limits and the repo layout
- [Importing recipes and photos](docs/importing.md): link, text and image import, reimport, and managing photos
- [Blocked-site imports](docs/blocked-sites.md): what happens when a recipe site blocks the fetch
- [Recipe-card export](docs/card-export.md): card sizes, multi-image sets, QR codes and saved themes
- [Units, measurement regions, sections and temperatures](docs/units-and-display.md): how amounts, headings and temperatures are shown

MIT licensed.

## Android app

An Android app is in development.
