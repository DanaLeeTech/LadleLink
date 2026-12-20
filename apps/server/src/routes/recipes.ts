import { Router } from "express";
import type { Ingredient, ParsedRecipe, RecipeInput, RecipeSection } from "@ladlelink/types";
import {
  normalisePhotoList,
  normaliseSections,
  photoCoverFields,
  resolveInputPhotos,
  validateSections,
} from "@ladlelink/types";
import { NotARecipeError, parseRecipeHtml } from "@ladlelink/parser";
import { isMeasurementRegion, normalizeCountryCode } from "@ladlelink/units";
import {
  assertUrlSafe,
  classifyIp,
  fetchHtmlSafely,
  fetchReaderHtml,
  isChallengeHtml,
  isIpLiteral,
  parseRecipeUrl,
  scanWithClamAv,
  UnsafeUrlError,
  type UrlGuardOptions,
} from "@ladlelink/url-guard";
import type { RecipeStore } from "../db/store.js";

/**
 * Optional malware scan of fetched pages. Enabled only when CLAMAV_HOST is set,
 * so the default self-hosted install is unchanged. The page bytes are streamed
 * to clamd in memory and never written to disk.
 */
const CLAMAV_HOST = process.env.CLAMAV_HOST;
const CLAMAV_PORT = process.env.CLAMAV_PORT ? Number(process.env.CLAMAV_PORT) : 3310;

async function scanFetchedPage(html: string): Promise<void> {
  if (!CLAMAV_HOST) return;
  const result = await scanWithClamAv(Buffer.from(html, "utf8"), {
    host: CLAMAV_HOST,
    port: CLAMAV_PORT,
  });
  if (!result.clean) {
    throw new Error(`Link blocked by security scan (${result.signature ?? result.raw})`);
  }
}

export interface ImportPageFetchers {
  fetchDirect: (url: string) => Promise<{ html: string; finalUrl: string }>;
  fetchBrowserHeaders: (url: string) => Promise<{ html: string; finalUrl: string }>;
  fetchFlareSolverr?: (
    url: string,
    endpoint: string,
    maxTimeout: number
  ) => Promise<{ html: string; finalUrl: string }>;
  fetchReader: (url: string) => Promise<{ html: string; finalUrl: string }>;
}

export interface ImportFetchOptions {
  /** Passed to the URL guard checks before each fallback step (tests use resolve). */
  urlGuard?: UrlGuardOptions;
  /** Override FLARESOLVERR_URL; null or empty disables the FlareSolverr step. */
  flaresolverrUrl?: string | null;
  log?: (line: string) => void;
}

export interface ImportPageResult {
  html: string;
  finalUrl: string;
  parsed: ParsedRecipe;
}

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BROWSER_HEADERS: Record<string, string> = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-AU,en;q=0.9",
  "Upgrade-Insecure-Requests": "1",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
};

const FLARESOLVERR_MAX_TIMEOUT_MS = 55_000;
const FLARESOLVERR_CLIENT_TIMEOUT_MS = 62_000;

export async function fetchFlareSolverrHtml(
  url: string,
  endpoint: string,
  maxTimeout: number
): Promise<{ html: string; finalUrl: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FLARESOLVERR_CLIENT_TIMEOUT_MS);
  try {
    const response = await fetch(`${endpoint.replace(/\/+$/, "")}/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmd: "request.get", url, maxTimeout }),
      signal: controller.signal,
    });
    if (!response.ok) {
      let detail = "";
      try {
        const raw = await response.text();
        try {
          const body = JSON.parse(raw) as { message?: string };
          detail = body.message || raw;
        } catch {
          detail = raw;
        }
      } catch {
        // no body to report
      }
      detail = detail.replace(/\s+/g, " ").trim().slice(0, 200);
      throw new Error(`FlareSolverr HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
    }
    const data = (await response.json()) as {
      status?: string;
      message?: string;
      solution?: { url?: string; status?: number; response?: string };
    };
    if (data.status !== "ok") {
      throw new Error(`FlareSolverr error: ${data.message || data.status || "unknown"}`);
    }
    const solution = data.solution;
    if (!solution || typeof solution.response !== "string") {
      throw new Error("FlareSolverr returned no page");
    }
    if (solution.status !== 200) {
      throw new Error(`FlareSolverr page HTTP ${solution.status ?? "unknown"}`);
    }
    return { html: solution.response, finalUrl: solution.url || url };
  } catch (err) {
    if (controller.signal.aborted) throw new Error("FlareSolverr timed out");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const defaultImportFetchers: ImportPageFetchers = {
  fetchDirect: (url) => fetchHtmlSafely(url),
  fetchBrowserHeaders: (url) =>
    fetchHtmlSafely(url, { userAgent: BROWSER_USER_AGENT, headers: BROWSER_HEADERS }),
  fetchFlareSolverr: (url, endpoint, maxTimeout) =>
    fetchFlareSolverrHtml(url, endpoint, maxTimeout),
  fetchReader: (url) => fetchReaderHtml(url),
};

const RETRYABLE_DIRECT_STATUS = /\bHTTP (?:401|402|403|429|451|503)\b/;
const BAD_READER_TITLE =
  /^(?:just a moment|attention required|verify you are human|checking your browser|access denied|forbidden|403\b|404\b|not found|page not found|error\b)/i;
const UNSAFE_STOP_CODES = new Set([
  "invalid-url",
  "unsupported-scheme",
  "credentials-not-allowed",
  "empty-host",
  "url-too-long",
  "port-not-allowed",
  "blocked-host",
  "blocked-address",
  "resolution-failed",
]);

/** Reject unsafe syntax and IP-literal targets before any fetch is attempted. */
function assertImportUrlSafe(url: string): void {
  const parsed = parseRecipeUrl(url);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIpLiteral(host)) {
    const verdict = classifyIp(host);
    if (!verdict.allowed) {
      throw new UnsafeUrlError(
        "blocked-address",
        `Refusing to fetch ${host}: ${verdict.reason ?? "blocked address"}`
      );
    }
  }
}

function isBlockedFetchError(err: unknown): boolean {
  return (
    err instanceof UnsafeUrlError &&
    err.code === "request-failed" &&
    RETRYABLE_DIRECT_STATUS.test(err.message)
  );
}

function isUnsafeStopError(err: unknown): boolean {
  return err instanceof UnsafeUrlError && UNSAFE_STOP_CODES.has(err.code);
}

const INTERSTITIAL_TITLE =
  /^(?:no cookies\b|.*\benable javascript\b.*|.*\bplease enable cookies\b.*|before you continue\b|cookie (?:consent|settings|preferences)\b|consent\b|privacy (?:consent|preferences|choices)\b|we value your privacy\b)/i;
const INTERSTITIAL_BODY =
  /(?:please enable cookies|enable javascript (?:and cookies )?to continue|you need to enable javascript|javascript (?:is disabled|must be enabled)|no cookies\s*\||we value your privacy|accept all cookies|manage (?:your )?(?:cookies|consent|preferences))/i;

function htmlTitle(html: string): string {
  return (
    /<title[^>]*>([\s\S]*?)<\/title>/i
      .exec(html)?.[1]
      ?.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim() ?? ""
  );
}

type PageVerdict =
  | { parsed: ParsedRecipe }
  | { reason: "challenge page" | "interstitial page" | "error page" | "no recipe on page" };

/**
 * A page counts as a recipe only when the parser returns ingredients or steps.
 * Challenge pages are rejected first; other pages are only classified as
 * interstitial or error pages when parsing finds no recipe, so a real recipe
 * with a noscript notice is not rejected.
 */
function checkRecipePage(html: string, finalUrl: string): PageVerdict {
  if (isChallengeHtml(html)) return { reason: "challenge page" };
  try {
    const parsed = parseRecipeHtml(html, finalUrl);
    if (parsed.ingredients.length || parsed.steps.length) return { parsed };
  } catch {
    // not a recipe; classify below
  }
  const title = htmlTitle(html);
  if (INTERSTITIAL_TITLE.test(title) || INTERSTITIAL_BODY.test(html)) {
    return { reason: "interstitial page" };
  }
  if (BAD_READER_TITLE.test(title)) return { reason: "error page" };
  return { reason: "no recipe on page" };
}

function formatTried(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

function blockedSiteError(tried: string[]): UnsafeUrlError {
  return new UnsafeUrlError(
    "request-failed",
    `That site blocked the import (tried ${formatTried(tried)}). Try pasting the recipe text instead.`
  );
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function logStep(
  log: (line: string) => void,
  step: number,
  name: string,
  host: string,
  outcome: string,
  startedAt?: number
): void {
  const timing =
    startedAt === undefined ? "" : ` in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`;
  log(`[import-fetch] step ${step} ${name} ${host}: ${outcome}${timing}`);
}

async function guardBeforeStep(
  url: string,
  step: number,
  name: string,
  host: string,
  options: ImportFetchOptions,
  log: (line: string) => void
): Promise<void> {
  try {
    await assertUrlSafe(url, options.urlGuard);
  } catch (err) {
    logStep(log, step, name, host, `refused (${errorText(err)})`);
    throw err;
  }
}

/**
 * Fetch a recipe page: direct request, then (only when the site blocks,
 * challenges, or returns a page without a recipe) realistic browser headers,
 * optional FlareSolverr, and finally the r.jina.ai reader. Every fallback
 * validates the user's URL with the full guard first; unsafe URL errors stop
 * the chain.
 */
export async function fetchImportPage(
  url: string,
  fetchers: ImportPageFetchers = defaultImportFetchers,
  options: ImportFetchOptions = {}
): Promise<ImportPageResult> {
  assertImportUrlSafe(url);
  const host = new URL(url).hostname;
  const log = options.log ?? ((line: string) => console.log(line));
  const tried: string[] = [];
  let sawRealPageWithoutRecipe = false;

  // Step 1: direct fetch with the LadleLink user agent.
  tried.push("the direct fetch");
  const directStarted = Date.now();
  try {
    const direct = await fetchers.fetchDirect(url);
    const verdict = checkRecipePage(direct.html, direct.finalUrl);
    if ("parsed" in verdict) {
      logStep(log, 1, "direct", host, "ok", directStarted);
      return { ...direct, parsed: verdict.parsed };
    }
    if (verdict.reason === "no recipe on page") sawRealPageWithoutRecipe = true;
    logStep(log, 1, "direct", host, `blocked (${verdict.reason})`, directStarted);
  } catch (err) {
    if (!isBlockedFetchError(err)) {
      const outcome = isUnsafeStopError(err)
        ? `refused (${errorText(err)})`
        : `failed (${errorText(err)})`;
      logStep(log, 1, "direct", host, outcome, directStarted);
      throw err;
    }
    const status = /HTTP (\d{3})/.exec(errorText(err))?.[1] ?? "error";
    logStep(log, 1, "direct", host, `blocked (HTTP ${status})`, directStarted);
  }

  // Step 2: the same guarded fetch with desktop browser headers.
  tried.push("browser-like headers");
  await guardBeforeStep(url, 2, "browser-headers", host, options, log);
  const browserStarted = Date.now();
  try {
    const viaBrowser = await fetchers.fetchBrowserHeaders(url);
    const verdict = checkRecipePage(viaBrowser.html, viaBrowser.finalUrl);
    if ("parsed" in verdict) {
      logStep(log, 2, "browser-headers", host, "ok", browserStarted);
      return { ...viaBrowser, parsed: verdict.parsed };
    }
    if (verdict.reason === "no recipe on page") sawRealPageWithoutRecipe = true;
    logStep(log, 2, "browser-headers", host, `blocked (${verdict.reason})`, browserStarted);
  } catch (err) {
    if (isUnsafeStopError(err)) {
      logStep(log, 2, "browser-headers", host, `refused (${errorText(err)})`, browserStarted);
      throw err;
    }
    const status = isBlockedFetchError(err) ? /HTTP (\d{3})/.exec(errorText(err))?.[1] : null;
    const outcome = status ? `blocked (HTTP ${status})` : `failed (${errorText(err)})`;
    logStep(log, 2, "browser-headers", host, outcome, browserStarted);
  }

  // Step 3: optional FlareSolverr for sites that need a real browser.
  const flaresolverrUrl = (
    options.flaresolverrUrl !== undefined ? options.flaresolverrUrl : process.env.FLARESOLVERR_URL
  )?.trim();
  if (!flaresolverrUrl) {
    logStep(log, 3, "flaresolverr", host, "skipped (FLARESOLVERR_URL not configured)");
  } else {
    tried.push("the browser fetch");
    await guardBeforeStep(url, 3, "flaresolverr", host, options, log);
    const flareStarted = Date.now();
    try {
      const viaFlare = await fetchers.fetchFlareSolverr?.(
        url,
        flaresolverrUrl,
        FLARESOLVERR_MAX_TIMEOUT_MS
      );
      if (!viaFlare) {
        logStep(log, 3, "flaresolverr", host, "failed (no FlareSolverr fetcher)", flareStarted);
      } else {
        const verdict = checkRecipePage(viaFlare.html, viaFlare.finalUrl || url);
        if ("parsed" in verdict) {
          if (viaFlare.finalUrl && viaFlare.finalUrl !== url) {
            await assertUrlSafe(viaFlare.finalUrl, options.urlGuard);
          }
          logStep(log, 3, "flaresolverr", host, "ok", flareStarted);
          return { ...viaFlare, parsed: verdict.parsed };
        }
        if (verdict.reason === "no recipe on page") sawRealPageWithoutRecipe = true;
        logStep(log, 3, "flaresolverr", host, `blocked (${verdict.reason})`, flareStarted);
      }
    } catch (err) {
      const outcome = isUnsafeStopError(err)
        ? `refused (${errorText(err)})`
        : `failed (${errorText(err)})`;
      logStep(log, 3, "flaresolverr", host, outcome, flareStarted);
      if (isUnsafeStopError(err)) throw err;
    }
  }

  // Step 4: the fixed r.jina.ai reader, last resort.
  tried.push("the reader");
  await guardBeforeStep(url, 4, "reader", host, options, log);
  const readerStarted = Date.now();
  try {
    const viaReader = await fetchers.fetchReader(url);
    const verdict = checkRecipePage(viaReader.html, viaReader.finalUrl);
    if ("parsed" in verdict) {
      logStep(log, 4, "reader", host, "ok", readerStarted);
      return { ...viaReader, parsed: verdict.parsed };
    }
    if (verdict.reason === "no recipe on page") sawRealPageWithoutRecipe = true;
    logStep(log, 4, "reader", host, `blocked (${verdict.reason})`, readerStarted);
  } catch (err) {
    if (isUnsafeStopError(err)) {
      logStep(log, 4, "reader", host, `refused (${errorText(err)})`, readerStarted);
      throw err;
    }
    const outcome = /error (?:or challenge )?page/i.test(errorText(err))
      ? "blocked (challenge or error page)"
      : `failed (${errorText(err)})`;
    logStep(log, 4, "reader", host, outcome, readerStarted);
  }
  if (sawRealPageWithoutRecipe) {
    throw new NotARecipeError("Could not extract a recipe from this page");
  }
  throw blockedSiteError(tried);
}

export function recipesRouter(store: RecipeStore): Router {
  const router = Router();

  router.get("/", (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : undefined;
    const tag = typeof req.query.tag === "string" ? req.query.tag : undefined;
    res.json(store.list(q, tag));
  });

  router.post("/import", async (req, res) => {
    const url = req.body?.url;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      res.status(400).json({ error: "A valid http(s) URL is required" });
      return;
    }
    try {
      const page = await fetchImportPage(url);
      await scanFetchedPage(page.html);
      res.json(page.parsed);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message, code: err.code });
        return;
      }
      const message = err instanceof Error ? err.message : "Import failed";
      res.status(422).json({ error: message });
    }
  });

  router.get("/:id", (req, res) => {
    const recipe = store.get(req.params.id);
    if (!recipe) {
      res.status(404).json({ error: "Recipe not found" });
      return;
    }
    res.json(recipe);
  });

  router.post("/", (req, res) => {
    const input = validateRecipeInput(req.body);
    if ("error" in input) {
      res.status(400).json({ error: input.error });
      return;
    }
    const recipe = store.create(input);
    res.status(201).json(recipe);
  });

  router.put("/:id", (req, res) => {
    const input = validateRecipeInput(req.body);
    if ("error" in input) {
      res.status(400).json({ error: input.error });
      return;
    }
    const recipe = store.update(req.params.id, input);
    if (!recipe) {
      res.status(404).json({ error: "Recipe not found" });
      return;
    }
    res.json(recipe);
  });

  router.delete("/:id", (req, res) => {
    const ok = store.delete(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Recipe not found" });
      return;
    }
    res.status(204).end();
  });

  return router;
}

export function validateRecipeInput(body: unknown): RecipeInput | { error: string } {
  if (!body || typeof body !== "object") return { error: "Invalid body" };
  const b = body as Record<string, unknown>;
  if (typeof b.title !== "string" || !b.title.trim()) return { error: "title is required" };
  if (typeof b.servings !== "number" || b.servings <= 0) return { error: "servings must be > 0" };
  if (!Array.isArray(b.ingredients)) return { error: "ingredients must be an array" };
  if (!Array.isArray(b.steps)) return { error: "steps must be an array" };
  let sections: RecipeSection[] | undefined;
  if (Array.isArray(b.sections)) {
    sections = normaliseSections(b.sections, b.ingredients.length, b.steps.length);
    const sectionError = validateSections(sections, b.ingredients.length, b.steps.length);
    if (sectionError) return { error: sectionError.message };
  }

  const photoPath =
    typeof b.photoPath === "string" ? b.photoPath : b.photoPath === null ? null : undefined;
  const imageUrl =
    typeof b.imageUrl === "string" ? b.imageUrl : b.imageUrl === null ? null : undefined;
  let photos: string[] | undefined;
  if (Array.isArray(b.photos)) photos = normalisePhotoList(b.photos);
  else if (photoPath !== undefined || imageUrl !== undefined) {
    photos = resolveInputPhotos({ photoPath, imageUrl });
  }
  let coverPhotoPath = photoPath;
  let coverImageUrl = imageUrl;
  if (photos !== undefined) {
    const cover = photoCoverFields(photos);
    coverPhotoPath = cover.photoPath;
    coverImageUrl = cover.imageUrl;
  }

  return {
    title: b.title.trim(),
    servings: b.servings,
    ingredients: b.ingredients.map(sanitizeIngredientInput) as Ingredient[],
    steps: b.steps.map(String),
    sections,
    tags: Array.isArray(b.tags) ? b.tags.map(String) : [],
    notes: typeof b.notes === "string" ? b.notes : b.notes === null ? null : undefined,
    photos,
    photoPath: coverPhotoPath,
    imageUrl: coverImageUrl,
    sourceUrl:
      typeof b.sourceUrl === "string" ? b.sourceUrl : b.sourceUrl === null ? null : undefined,
    measurementRegion:
      b.measurementRegion === undefined
        ? undefined
        : isMeasurementRegion(b.measurementRegion)
          ? b.measurementRegion
          : null,
    measurementCountry:
      b.measurementCountry === undefined ? undefined : normalizeCountryCode(b.measurementCountry),
  };
}

/** Keep combinedFrom on saved ingredients; import-only combined parts are never stored. */
function sanitizeIngredientInput(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const rest = { ...(value as Record<string, unknown>) };
  delete rest.combinedParts;
  if (typeof rest.combinedFrom === "string" && rest.combinedFrom.trim()) {
    rest.combinedFrom = rest.combinedFrom.trim();
  } else {
    delete rest.combinedFrom;
  }
  return rest;
}
