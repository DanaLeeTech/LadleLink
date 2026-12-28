import type { ThermomixStepSetting } from "@ladlelink/types";
import { thermomixSnippetPosition } from "@ladlelink/types";
import {
  CookidooAuthError,
  CookidooClient,
  mode as modeBuilder,
  CookidooError,
  CookidooRateLimitError,
  ingredient,
  step,
  tts,
  type Annotation,
  type CookidooClientOptions,
  type CookidooIngredient,
  type CookidooMetaPatch,
  type CookidooRecipe,
  type CookidooStep,
} from "./library.js";

export interface CookidooPushIngredient {
  /** Formatted ingredient line, e.g. `100 g butter`. */
  text: string;
  /** Ingredient name used to find mentions in steps, e.g. `butter`. Empty for a section heading. */
  name: string;
}

export interface CookidooPushStep {
  text: string;
  setting: ThermomixStepSetting | null;
}

export interface CookidooPushRecipe {
  title: string;
  servings: number;
  ingredients: CookidooPushIngredient[];
  steps: CookidooPushStep[];
  /** Thermomix model shown under Devices & Accessories, e.g. `TM7`. */
  model?: string;
  /** Tips / notes. */
  hints?: string | null;
  /** Seconds. */
  prepTimeSec?: number;
  /** Seconds. */
  totalTimeSec?: number;
  /** Cover image to upload, when the recipe has one. */
  image?: { bytes: Uint8Array; contentType: string } | null;
}

export interface CookidooPushFailure {
  part: string;
  reason: string;
}

export interface CookidooPushResult {
  id: string;
  url?: string;
  /** Parts that did not save or did not read back. Empty when the recipe is complete. */
  failures: CookidooPushFailure[];
  imageUploaded: boolean;
}

export interface CookidooAdapter {
  login(): Promise<void>;
  pushCreatedRecipe(recipe: CookidooPushRecipe): Promise<CookidooPushResult>;
}

export interface CookidooAdapterConfig {
  email: string;
  password: string;
  country: string;
  language: string;
  fetchImpl?: typeof fetch;
}

export interface CookidooLibraryDeps {
  createClient: (
    options: CookidooClientOptions
  ) => Pick<CookidooClient, "login" | "recipes"> & { fetchImpl?: typeof fetch };
  tts: typeof tts;
  ingredient: typeof ingredient;
  step: typeof step;
}

export const defaultCookidooLibraryDeps: CookidooLibraryDeps = {
  createClient: (options) =>
    new CookidooClient(options) as unknown as ReturnType<CookidooLibraryDeps["createClient"]>,
  tts,
  ingredient,
  step,
};

const defaultDeps = defaultCookidooLibraryDeps;

/** Multi-label Cookidoo hosts that the library's `https://cookidoo.{country}` rule cannot derive. */
export function cookidooBaseUrl(country: string): string | undefined {
  switch (country.trim().toLowerCase()) {
    case "au":
      return "https://cookidoo.com.au";
    case "uk":
    case "gb":
      return "https://cookidoo.co.uk";
    case "nz":
      return "https://cookidoo.co.nz";
    default:
      return undefined;
  }
}

/** Credentials are checked by the client lazily; force a login first so failures are auth failures. */
export class CookidooAdapterImpl implements CookidooAdapter {
  private readonly client: Pick<CookidooClient, "login" | "recipes"> & { fetchImpl?: typeof fetch };
  private readonly deps: CookidooLibraryDeps;
  private readonly language: string;
  private readonly baseUrl: string;

  constructor(config: CookidooAdapterConfig, deps: CookidooLibraryDeps = defaultDeps) {
    this.deps = deps;
    const derivedBase = cookidooBaseUrl(config.country);
    const baseUrl = derivedBase ?? `https://cookidoo.${config.country.trim().toLowerCase()}`;
    this.baseUrl = baseUrl;
    this.language = config.language;
    this.client = deps.createClient({
      email: config.email,
      password: config.password,
      country: config.country.trim().toLowerCase(),
      language: config.language,
      baseUrl,
      ...(config.fetchImpl ? { fetch: config.fetchImpl } : {}),
    });
  }

  async login(): Promise<void> {
    try {
      await this.client.login();
    } catch (err) {
      throw new Error(translateCookidooError(err));
    }
  }

  private publicUrl(id: string): string {
    return `${this.baseUrl}/created-recipes/public/recipes/${this.language}/${id}`;
  }

  private async patchWithRetry(id: string, body: Record<string, unknown>): Promise<void> {
    const delays = [1000, 2000, 4000];
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (Array.isArray(body.instructions) && Object.keys(body).length === 1) {
          await this.client.recipes.patchInstructions(id, body.instructions as CookidooStep[]);
        } else {
          await this.client.recipes.patchMeta(id, body as CookidooMetaPatch);
        }
        return;
      } catch (err) {
        // A new recipe refuses changes for about two seconds with 400 clientError.
        const notReady =
          err instanceof CookidooError &&
          err.status === 400 &&
          typeof err.body === "object" &&
          err.body !== null &&
          (err.body as { code?: unknown }).code === "clientError";
        if (!notReady || attempt >= delays.length) throw err;
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
  }

  async pushCreatedRecipe(recipe: CookidooPushRecipe): Promise<CookidooPushResult> {
    await this.client.login();

    let created: CookidooRecipe;
    try {
      created = await this.client.recipes.create(recipe.title);
    } catch (err) {
      throw new Error(translateCookidooError(err));
    }
    const id = typeof created?.recipeId === "string" ? created.recipeId : "";
    if (!id) {
      throw new Error("Cookidoo did not return a recipe id.");
    }

    // Since 16 Dec 2026 Cookidoo rejects a PATCH that combines unrelated fields
    // (400 clientError), so each part is sent on its own, as the Cookidoo editor does.
    const failures: CookidooPushFailure[] = [];
    const ingredients = recipe.ingredients.map((item): CookidooIngredient => ({
      type: "INGREDIENT",
      text: item.text,
    }));
    const instructions = buildInstructions(recipe, this.deps);
    const parts: Array<{ part: string; body: Record<string, unknown>; skip?: boolean }> = [
      { part: "ingredients", body: { ingredients }, skip: ingredients.length === 0 },
      { part: "steps", body: { instructions }, skip: instructions.length === 0 },
      {
        part: "portions",
        body: {
          yield: {
            value: recipe.servings,
            unitText: "portion",
          },
        },
        skip: !(recipe.servings > 0),
      },
    ];
    if (recipe.model) parts.push({ part: "device", body: { tools: [recipe.model] } });
    const times: Record<string, unknown> = {};
    if (recipe.prepTimeSec && recipe.prepTimeSec > 0)
      times.prepTime = Math.round(recipe.prepTimeSec);
    if (recipe.totalTimeSec && recipe.totalTimeSec > 0)
      times.totalTime = Math.round(recipe.totalTimeSec);
    if (Object.keys(times).length > 0) parts.push({ part: "times", body: times });
    const hints = recipe.hints?.trim();
    if (hints) parts.push({ part: "tips", body: { hints } });

    for (const entry of parts) {
      if (entry.skip) continue;
      try {
        await this.patchWithRetry(id, entry.body);
      } catch (err) {
        failures.push({ part: entry.part, reason: translateCookidooError(err, err) });
      }
    }

    let imageUploaded = false;
    if (recipe.image && recipe.image.bytes.byteLength > 0) {
      try {
        await this.uploadImage(id, recipe.image);
        imageUploaded = true;
      } catch (err) {
        failures.push({
          part: "image",
          reason: err instanceof Error ? err.message : "Image upload failed.",
        });
      }
    }

    // Read the recipe back so a change Cookidoo accepted but did not keep is reported.
    try {
      const saved = await this.client.recipes.get(id);
      const content = saved?.recipeContent;
      const failed = new Set(failures.map((f) => f.part));
      if (content) {
        if (
          ingredients.length > 0 &&
          !failed.has("ingredients") &&
          (content.ingredients?.length ?? 0) < ingredients.length
        ) {
          failures.push({ part: "ingredients", reason: "Cookidoo did not keep the ingredients." });
        }
        if (
          instructions.length > 0 &&
          !failed.has("steps") &&
          (content.instructions?.length ?? 0) < instructions.length
        ) {
          failures.push({ part: "steps", reason: "Cookidoo did not keep the steps." });
        }
        if (
          recipe.servings > 0 &&
          !failed.has("portions") &&
          content.yield?.value !== recipe.servings
        ) {
          failures.push({ part: "portions", reason: "Cookidoo did not keep the portions." });
        }
        if (
          recipe.model &&
          !failed.has("device") &&
          !(content.tools ?? []).includes(recipe.model)
        ) {
          failures.push({
            part: "device",
            reason: `Cookidoo shows ${(content.tools ?? []).join(", ") || "no device"} instead of ${recipe.model}.`,
          });
        }
      }
    } catch (err) {
      failures.push({
        part: "check",
        reason: `Could not read the recipe back to check it: ${translateCookidooError(err)}`,
      });
    }

    return { id, url: this.publicUrl(id), failures, imageUploaded };
  }

  private async uploadImage(
    id: string,
    image: { bytes: Uint8Array; contentType: string }
  ): Promise<void> {
    const doFetch = (this.client as unknown as { fetchImpl?: typeof fetch }).fetchImpl;
    if (!doFetch) throw new Error("Image upload is not available.");
    const timestamp = Math.floor(Date.now() / 1000);
    const lang = encodeURIComponent(this.language);
    const sigRes = await doFetch(`${this.baseUrl}/created-recipes/${lang}/image/signature`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ source: "uw", timestamp }),
    });
    if (!sigRes.ok)
      throw new Error(`Cookidoo did not sign the image upload (HTTP ${sigRes.status}).`);
    const sig = (await sigRes.json()) as { signature?: string };
    if (!sig.signature) throw new Error("Cookidoo did not return an image upload signature.");

    const type = /png/i.test(image.contentType)
      ? "image/png"
      : /webp/i.test(image.contentType)
        ? "image/webp"
        : "image/jpeg";
    const form = new FormData();
    form.append(
      "file",
      new Blob([image.bytes as BlobPart], { type }),
      `recipe.${type.split("/")[1]}`
    );
    form.append("api_key", CLOUDINARY_API_KEY);
    form.append("timestamp", String(timestamp));
    form.append("source", "uw");
    form.append("upload_preset", "prod-customer-recipe-signed");
    form.append("signature", sig.signature);
    const up = await fetch("https://api-eu.cloudinary.com/v1_1/vorwerk-users-gc/image/upload", {
      method: "POST",
      body: form,
    });
    if (!up.ok) throw new Error(`Cookidoo image storage rejected the upload (HTTP ${up.status}).`);
    const uploaded = (await up.json()) as { public_id?: string; format?: string };
    if (!uploaded.public_id || !uploaded.format) {
      throw new Error("Cookidoo image storage did not return an image key.");
    }
    await this.patchWithRetry(id, {
      image: `${uploaded.public_id}.${uploaded.format}`,
      isImageOwnedByUser: true,
    });
  }
}

/** Public Cloudinary key used by Cookidoo's own created-recipe image upload. */
const CLOUDINARY_API_KEY = "993585863591145";

export function translateCookidooError(err: unknown, detail?: unknown): string {
  const base = translateCookidooErrorBase(err);
  if (detail !== undefined && err instanceof CookidooError && err.status > 0) {
    const body = err.body;
    const text = typeof body === "string" ? body : body ? JSON.stringify(body) : "";
    const clean = text.replace(/\s+/g, " ").trim().slice(0, 160);
    if (clean && !/cookie|token|password/i.test(clean)) return `${base} ${clean}`;
  }
  return base;
}

function translateCookidooErrorBase(err: unknown): string {
  if (err instanceof CookidooAuthError) {
    const body = typeof err.body === "string" ? err.body : "";
    if (/could not reach login page/i.test(body)) {
      if (err.status === 403 || err.status === 503 || err.status === 429) {
        return `Cookidoo or its Cloudflare protection blocked the request (HTTP ${err.status}) before the login form loaded. This is not a wrong password. Try again later.`;
      }
      return `Cookidoo did not show its login page (HTTP ${err.status}). Cookidoo may have changed its login. Try again later.`;
    }
    return "Cookidoo did not accept the login. Check the email and password saved in Settings.";
  }
  if (err instanceof CookidooError && /could not extract requestId/i.test(err.message)) {
    const body = typeof err.body === "string" ? err.body : "";
    if (/cloudflare|cf-chl|challenge|captcha|attention required/i.test(body)) {
      return "Cloudflare showed a bot-check page instead of the Cookidoo login form, so LadleLink could not log in. This is not a wrong password. Try again later.";
    }
    return "The Cookidoo login page did not look as LadleLink expects. Cookidoo may have changed its login, so LadleLink may need an update.";
  }
  if (err instanceof CookidooRateLimitError) {
    return "Cookidoo rate-limited the request. Wait a minute and try again.";
  }
  if (err instanceof CookidooError) {
    if (err.status === 401 || err.status === 403) {
      return "Cookidoo refused the login. Check the email and password saved in Settings.";
    }
    if (err.status === 429) {
      return "Cookidoo rate-limited the request. Wait a minute and try again.";
    }
    return err.status > 0
      ? `Cookidoo request failed (HTTP ${err.status}).`
      : "Cookidoo request failed. Try again later.";
  }
  if (err instanceof Error) {
    if (/abort|timeout|timed out/i.test(err.message)) {
      return "Cookidoo did not respond in time. Try again later.";
    }
    if (/fetch failed|network|ENOTFOUND|ECONN/i.test(err.message)) {
      return "Could not reach Cookidoo. Check the connection and try again.";
    }
  }
  return "Cookidoo request failed. Try again later.";
}

export function buildMetaPatch(recipe: CookidooPushRecipe): CookidooMetaPatch {
  return {
    name: recipe.title,
    ingredients: recipe.ingredients.map((item): CookidooIngredient => ({
      type: "INGREDIENT",
      text: item.text,
    })),
    yield: {
      value: recipe.servings,
      unitText: recipe.servings === 1 ? "serving" : "servings",
    },
  };
}

type Positioned = { offset: number; length: number };

/** Named Cookidoo modes (Blend, Turbo, Dough, Browning) get a MODE annotation; plain runs use TTS. */
function namedModeFor(setting: ThermomixStepSetting): ((pos: Positioned) => Annotation) | null {
  const modeName = (setting.mode ?? "").toLowerCase();
  const technique = (setting.techniqueId ?? "").toLowerCase();
  const time = setting.timeSec !== undefined ? Math.max(0, Math.round(setting.timeSec)) : undefined;
  if (modeName === "blend" || technique.startsWith("blend")) {
    return (pos) =>
      modeBuilder.blend({
        offset: pos.offset,
        length: pos.length,
        ...(time !== undefined ? { time } : {}),
        ...(setting.speed && setting.speed !== "turbo"
          ? { speed: setting.speed as never }
          : { speed: "8" as never }),
      });
  }
  if (
    setting.speed === "turbo" ||
    modeName === "turbo" ||
    technique.startsWith("turbo") ||
    technique === "pulse_chop"
  ) {
    return (pos) =>
      modeBuilder.turbo({
        offset: pos.offset,
        length: pos.length,
        time: time ?? (setting.turboPulseSec ? Math.max(1, Math.round(setting.turboPulseSec)) : 1),
      });
  }
  if (
    (modeName === "dough" || technique === "knead_dough" || technique === "knead") &&
    time !== undefined
  ) {
    return (pos) => modeBuilder.dough({ offset: pos.offset, length: pos.length, time });
  }
  if (modeName === "browning" && time !== undefined && typeof setting.temperature === "number") {
    const temperature = setting.temperature;
    return (pos) =>
      modeBuilder.browning({
        offset: pos.offset,
        length: pos.length,
        time,
        temperature: temperature as never,
      });
  }
  return null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Case-insensitive whole-word mention of the ingredient name in the step text. */
function findMention(stepText: string, name: string): { offset: number; length: number } | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}])`, "iu");
  const match = pattern.exec(stepText);
  if (!match) return null;
  return { offset: match.index, length: match[0].length };
}

export function buildInstructions(
  recipe: CookidooPushRecipe,
  deps: CookidooLibraryDeps = defaultDeps
): CookidooStep[] {
  return recipe.steps.map((source) => {
    const setting = source.setting;
    const positioned = thermomixSnippetPosition(source.text, setting ?? {});
    const annotations: Annotation[] = [];

    if (setting) {
      const hasTtsOperation =
        setting.timeSec !== undefined ||
        setting.speed !== undefined ||
        typeof setting.temperature === "number" ||
        setting.temperature === "varoma" ||
        setting.reverse === true;
      const namedMode = namedModeFor(setting);
      if (namedMode && positioned.snippet) {
        annotations.push(namedMode(positioned));
      } else if (setting.temperature === "varoma" || hasTtsOperation) {
        const snippet = positioned.snippet;
        if (snippet) {
          annotations.push(
            deps.tts({
              offset: positioned.offset,
              length: positioned.length,
              ...(setting.timeSec !== undefined
                ? { time: Math.max(0, Math.round(setting.timeSec)) }
                : {}),
              ...(typeof setting.temperature === "number"
                ? { temperature: setting.temperature }
                : {}),
              ...(setting.speed !== undefined ? { speed: setting.speed } : {}),
              ...(setting.reverse ? { direction: "CCW" as const } : {}),
            })
          );
        }
      }
    }

    // Ingredient chips where a recipe ingredient name appears in the original step text.
    const baseText = source.text.trim();
    for (const item of recipe.ingredients) {
      const mention = findMention(baseText, item.name);
      if (!mention) continue;
      annotations.push(
        deps.ingredient.simple({
          offset: mention.offset,
          length: mention.length,
          description: item.text,
        })
      );
    }

    return deps.step(positioned.text, annotations);
  });
}

export function createCookidooAdapter(
  config: CookidooAdapterConfig,
  deps: CookidooLibraryDeps = defaultDeps
): CookidooAdapter {
  return new CookidooAdapterImpl(config, deps);
}
