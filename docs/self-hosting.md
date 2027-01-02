# Self-hosting and development

## Settings (environment variables)

| Variable           | Default                               | Notes                                                                                         |
| ------------------ | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `PORT`             | `8080`                                | Server port                                                                                   |
| `DATA_DIR`         | `./data`                              | SQLite + photos (in the container: `/data`)                                                   |
| `AUTH_TOKEN`       | unset                                 | If set, require `Authorization: Bearer …`                                                     |
| `FLARESOLVERR_URL` | `http://flaresolverr:8191` in compose | Optional FlareSolverr base URL for blocked-site imports (remove or clear it to skip the step) |

Thermomix is optional and off by default; its AI keys (one saved key per provider, shared by the
converter and reviewer) and Cookidoo password are entered in **Settings → Thermomix** (stored on
the server, never returned in full) rather than environment variables. Switching provider uses that
provider's saved key; the old single key moves to its saved provider's slot on startup, and any old
separate reviewer keys are ignored and left untouched. See [Thermomix](thermomix.md).

The **Settings** page has four tabs: **General** (**Units and display**, plus the server password in the full app or **Demo data** in the demo), **Thermomix** (**Thermomix and accessories**, **AI provider and models**, **Cookidoo (optional)** and **Learned techniques (advanced)**), **Backup** (**Back up and restore**) and **Devices** (**Connect a phone**). **Thermomix** and **Devices** are hidden in the demo. The converter and reviewer share one AI provider, with a separate model for each.

## Your data and the demo

The full web app keeps its data on the server's disk, with no cloud storage sync. The public demo is the same app built with browser-only storage: recipes live in that visitor's browser (IndexedDB), and the demo stores nothing.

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

## Known limits

- Some recipe sites block direct fetches, browser-like headers and the public import readers, so URL import can still fail there. The full app tries browser-like headers, optional local FlareSolverr (the helper container) and r.jina.ai automatically (see "Blocked-site imports"); pasting the recipe text or importing images still works either way.
- Temperature conversion understands `200c` / `400F` / `300K` style text; gas mark ("gas mark 6") is not converted.
- JSON backup/export does not include uploaded photo files; back up the `data` folder (the whole data directory) to keep them. Photos saved as web addresses are just links.
- The demo keeps no photos, and its recipes never leave the visitor's browser.
- Metric and Japanese rows have no traditional pint or fluid ounce; when a customary display shows one, this table uses 500 ml pint / 30 ml fl oz (1000 ml quart, 4000 ml gallon).

## Layout

| Path                 | Role                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `apps/server`        | Express + SQLite API                                                   |
| `apps/web`           | React UI (full app and demo builds)                                    |
| `packages/`          | shared TypeScript: types, units, scaling, parser and url-guard         |
| `docker-compose.yml` | self-host stack                                                        |
