# Blocked-site imports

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
