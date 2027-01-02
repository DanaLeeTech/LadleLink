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
- **Exports recipe cards.** Save a recipe as one or more images with QR codes (which you can hide), and import them back into LadleLink from the images alone.

It also has tags, notes, source links, search, a delete confirmation with a few seconds to undo, dark mode and JSON backup. The recipe list shows the newest first, and editing or reimporting never moves a recipe.

## Screenshots

Chocolate Cake in Bread Machine (Vegan), a recipe imported from a link, on its way through the app.

![Import review for Chocolate Cake in Bread Machine (Vegan), with the page's photos, title, servings and measurement region](docs/screenshots/import-review.png)

![Chocolate Cake in Bread Machine (Vegan) scaled to 2× servings (24), with its ingredient sections, unit pickers and the note that it's a US recipe shown in Australian measures](docs/screenshots/scaled-recipe.png)

![Cooking mode for Chocolate Cake in Bread Machine (Vegan), with the current step and its temperature in °C, two ingredients ticked off and its ingredient sections](docs/screenshots/cooking-mode.png)

![The Export image dialog for Chocolate Cake in Bread Machine (Vegan), showing a two-image portrait card set with QR codes, size and colour choices, and saved themes](docs/screenshots/card-export.png)

## Thermomix (optional)

LadleLink can convert a saved recipe into settings for a **Thermomix TM31, TM5, TM6 or TM7**. It's off by default and available in the full self-hosted app, not in the online demo. Open the **Thermomix options** menu on a recipe to convert, review and save a version, then use the **Thermomix view** in the reader and cooking mode. Optional extras include a second reviewer model, your own accessories, **Ask for a change**, **Regenerate** and Cookidoo.

See the [Thermomix guide](docs/thermomix.md) for setup, AI providers, accessories, every model's limits and Cookidoo details.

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
