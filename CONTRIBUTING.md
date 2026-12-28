# Contributing to LadleLink

Bug reports and pull requests are welcome.

## Prerequisites

- Node 20 or newer.
- Docker, only if you want to run the server the same way production does.

Install dependencies:

```sh
npm install
```

If your machine cannot build `better-sqlite3` (this is common on very new Node versions), use
`npm install --ignore-scripts` instead. The TypeScript packages and the web UI still work; run the
server with Docker:

```sh
docker compose up --build
```

## Commands

```sh
npm test                              # all package, web, and server tests
npm run lint                          # ESLint + Prettier check
npm run build                         # packages, web, and server
npm run build:demo -w @ladlelink/web  # browser-only demo bundle
```

The server tests (store, routes and Thermomix tests) need a built `better-sqlite3`. If your Node
cannot build it, run them in a Node 22 container instead:

```sh
docker run --rm -v "$PWD":/app -w /app node:22-bookworm bash -lc \
  "npm install && npm run build:packages && npm test -w @ladlelink/server"
```

`npm test -w @ladlelink/server` runs the server test files listed in `apps/server/package.json`,
including the store, route and Thermomix unit tests. All tests must mock AI and Cookidoo: never
make real AI or Cookidoo requests in tests, fixtures or docs.

### Thermomix golden set

Run the golden set with mocked AI (no network requests):

```sh
npm run thermomix:golden -w @ladlelink/server
```

To compare against the configured provider instead (only when explicitly asked; it sends real AI
requests), point `DATA_DIR` at a data folder with saved Thermomix settings and an AI key:

```sh
DATA_DIR=/path/to/data npm run thermomix:golden -w @ladlelink/server -- --live
```

Rerun and review the golden set whenever the conversion prompt (`PROMPT_VERSION`), AI model,
model profiles or technique library changes. The golden recipes and expected conversions live in
`apps/server/src/thermomix/golden/`; regenerate the expectations deliberately and check the diff by
hand.

Region names, country mappings and cup/tbsp/tsp sizes live in one shared module:
`packages/units/src/regions.ts`; import from `@ladlelink/units` rather than copying the table.

Ingredient and method section helpers (split/merge, normalise, title validation and group
operations) live in `packages/types/src/sections.ts` and are exported from `@ladlelink/types`. The
shared review/editor UI is `apps/web/src/components/SectionEditor.tsx` (with
`StepsSectionTextarea.tsx` for method steps). HTML plugin group extraction is in
`packages/parser/src/html-sections.ts`; parser fixtures (including the WPRM culinaryshades page,
WPRM/Tasty group fixtures and section tests) live in `packages/parser/fixtures/` and
`packages/parser/src/html-sections.test.ts`.

`npm run lint` also checks formatting. To fix formatting automatically:

```sh
npx prettier --write .
```

## Rules

- Tests and lint must pass before you open a pull request.
- Do not edit files in `packages/units/src/generated/`; they are generated.
- Never commit `data/`, `.env`, or any token.
- The public demo stores recipes only in the visitor's browser. Keep it that way: no uploads, no
  server-side storage.
