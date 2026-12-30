import { canonicalizeUnit, formatQuantity, pluralUnitLabel } from "@ladlelink/units";
import { parseIngredientLine } from "@ladlelink/parser";
import type {
  ThermomixFlag,
  ThermomixModel,
  ThermomixStepSetting,
  ThermomixSubStepSetting,
  ThermomixTechniqueSetting,
} from "@ladlelink/types";
import { getProfile } from "./profiles.js";
import { resolveTechnique, techniqueSettingsFor, type TechniqueLibrary } from "./library.js";

export type ThermomixSubStepInput = Omit<ThermomixSubStepSetting, "flags" | "techniqueId"> & {
  techniqueId: string | null;
  flags?: ThermomixFlag[];
};

export type ThermomixStepInput = Omit<ThermomixStepSetting, "flags" | "subSteps"> & {
  flags?: ThermomixFlag[];
  subSteps?: ThermomixSubStepInput[];
};

export interface ThermomixValidationResult {
  steps: ThermomixStepSetting[];
  flags: ThermomixFlag[];
}

const SPEED_PATTERN = /^(?:spoon|turbo|dough|\d+(?:[.,]\d+)?)$/i;

/** Read and validate one technique/override setting object without touching unknown fields. */
export function parseTechniqueSetting(
  value: unknown
): { ok: true; setting: ThermomixTechniqueSetting } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "Settings must be an object." };
  }
  const raw = value as Record<string, unknown>;
  const setting: ThermomixTechniqueSetting = {};
  if (raw.timeSec !== undefined && raw.timeSec !== null) {
    if (
      typeof raw.timeSec !== "number" ||
      !Number.isFinite(raw.timeSec) ||
      raw.timeSec < 0 ||
      !Number.isInteger(raw.timeSec)
    ) {
      return { ok: false, error: "Time must be a whole number of seconds." };
    }
    setting.timeSec = raw.timeSec;
  }
  if (raw.temperature !== undefined && raw.temperature !== null && raw.temperature !== "") {
    if (raw.temperature === "varoma") {
      setting.temperature = "varoma";
    } else if (
      typeof raw.temperature === "number" &&
      Number.isFinite(raw.temperature) &&
      raw.temperature >= 0
    ) {
      setting.temperature = raw.temperature;
    } else {
      return { ok: false, error: "Temperature must be a number in °C or Varoma." };
    }
  }
  if (raw.speed !== undefined && raw.speed !== null && raw.speed !== "") {
    if (typeof raw.speed !== "string" || !SPEED_PATTERN.test(raw.speed.trim())) {
      return {
        ok: false,
        error: "Speed must be spoon, a number from 0.5 to 10, turbo or dough.",
      };
    }
    setting.speed = raw.speed.trim();
  }
  if (raw.reverse !== undefined) {
    if (typeof raw.reverse !== "boolean") {
      return { ok: false, error: "Reverse must be true or false." };
    }
    setting.reverse = raw.reverse;
  }
  for (const key of ["mode", "accessory"] as const) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== "") {
      if (typeof raw[key] !== "string" || !raw[key].trim() || raw[key].length > 60) {
        return { ok: false, error: `${key === "mode" ? "Mode" : "Accessory"} must be text.` };
      }
      setting[key] = raw[key].trim();
    }
  }
  if (raw.turboPulseSec !== undefined && raw.turboPulseSec !== null) {
    if (
      typeof raw.turboPulseSec !== "number" ||
      !Number.isFinite(raw.turboPulseSec) ||
      raw.turboPulseSec <= 0
    ) {
      return { ok: false, error: "Turbo pulse time must be a number of seconds." };
    }
    setting.turboPulseSec = raw.turboPulseSec;
  }
  return { ok: true, setting };
}

export function parseThermomixSubStepsInput(
  value: unknown
): { ok: true; subSteps: ThermomixSubStepInput[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "Sub-steps must be a list." };
  if (value.length > 10) return { ok: false, error: "A step can have at most 10 sub-steps." };
  const subSteps: ThermomixSubStepInput[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "Each sub-step must be an object." };
    }
    const raw = item as Record<string, unknown>;
    if (typeof raw.techniqueId !== "string" || !raw.techniqueId.trim()) {
      return { ok: false, error: "Each sub-step needs a technique." };
    }
    const settingResult = parseTechniqueSetting(raw);
    if (!settingResult.ok) return settingResult;
    const subStep: ThermomixSubStepInput = {
      techniqueId: raw.techniqueId.trim(),
      ...settingResult.setting,
    };
    if (raw.text !== undefined) {
      if (typeof raw.text !== "string") return { ok: false, error: "Sub-step text must be text." };
      if (raw.text.trim()) subStep.text = raw.text.trim();
    }
    if (raw.note !== undefined) {
      if (typeof raw.note !== "string") return { ok: false, error: "Sub-step note must be text." };
      if (raw.note.trim()) subStep.note = raw.note.trim();
    }
    subSteps.push(subStep);
  }
  return { ok: true, subSteps };
}

/** Read reviewed/edited conversion steps from a PUT body. */
export function parseThermomixStepsInput(
  value: unknown,
  expectedStepCount?: number,
  options: { allowDifferentStepCount?: boolean } = {}
): { ok: true; steps: ThermomixStepInput[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "Steps must be a list." };
  const allowDifferentStepCount = options.allowDifferentStepCount === true;
  if (
    !allowDifferentStepCount &&
    expectedStepCount !== undefined &&
    value.length > expectedStepCount
  ) {
    return {
      ok: false,
      error: `Expected at most ${expectedStepCount} steps but received ${value.length}.`,
    };
  }
  const steps: ThermomixStepInput[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "Each step must be an object." };
    }
    const raw = item as Record<string, unknown>;
    if (!Number.isInteger(raw.stepIndex) || (raw.stepIndex as number) < 0) {
      return { ok: false, error: "Each step needs a whole stepIndex." };
    }
    const stepIndex = raw.stepIndex as number;
    if (seen.has(stepIndex)) {
      return { ok: false, error: `Step ${stepIndex} appears more than once.` };
    }
    if (
      !allowDifferentStepCount &&
      expectedStepCount !== undefined &&
      stepIndex >= expectedStepCount
    ) {
      return { ok: false, error: `Step ${stepIndex} is out of range.` };
    }
    seen.add(stepIndex);
    if (
      raw.techniqueId !== null &&
      raw.techniqueId !== undefined &&
      (typeof raw.techniqueId !== "string" || !raw.techniqueId.trim())
    ) {
      return { ok: false, error: "Technique must be an id or empty." };
    }
    const settingResult = parseTechniqueSetting(raw);
    if (!settingResult.ok) return settingResult;
    const step: ThermomixStepInput = {
      stepIndex,
      techniqueId:
        typeof raw.techniqueId === "string" && raw.techniqueId.trim()
          ? raw.techniqueId.trim()
          : null,
      ...settingResult.setting,
    };
    if (raw.ingredientRefs !== undefined) {
      if (
        !Array.isArray(raw.ingredientRefs) ||
        !raw.ingredientRefs.every((ref) => Number.isInteger(ref) && (ref as number) >= 0)
      ) {
        return { ok: false, error: "Ingredient references must be ingredient indexes." };
      }
      step.ingredientRefs = (raw.ingredientRefs as number[]).slice();
    }
    if (raw.text !== undefined) {
      if (typeof raw.text !== "string") return { ok: false, error: "Step text must be text." };
      if (raw.text.trim()) step.text = raw.text.trim();
    }
    if (raw.sourceStepIndexes !== undefined) {
      if (
        !Array.isArray(raw.sourceStepIndexes) ||
        !raw.sourceStepIndexes.every((ref) => Number.isInteger(ref) && (ref as number) >= 0)
      ) {
        return { ok: false, error: "Source step indexes must be recipe step indexes." };
      }
      if (
        expectedStepCount !== undefined &&
        raw.sourceStepIndexes.some((ref) => (ref as number) >= expectedStepCount)
      ) {
        return { ok: false, error: "Source step index is out of range." };
      }
      const unique = [...new Set(raw.sourceStepIndexes as number[])].sort((a, b) => a - b);
      if (unique.length) step.sourceStepIndexes = unique;
    }
    if (raw.reordered !== undefined) {
      if (typeof raw.reordered !== "boolean") {
        return { ok: false, error: "Reordered must be true or false." };
      }
      if (raw.reordered) step.reordered = true;
    }
    if (raw.note !== undefined) {
      if (typeof raw.note !== "string") return { ok: false, error: "Note must be text." };
      if (raw.note.trim()) step.note = raw.note.trim();
    }
    for (const key of ["varomaSuggestion", "cleaningNote"] as const) {
      if (raw[key] !== undefined && raw[key] !== null) {
        if (typeof raw[key] !== "string") {
          return {
            ok: false,
            error:
              key === "varomaSuggestion"
                ? "Varoma suggestion must be text."
                : "Cleaning note must be text.",
          };
        }
        const value = raw[key].trim();
        if (value) step[key] = value.slice(0, 300);
      }
    }
    if (raw.subSteps !== undefined) {
      const parsedSubSteps = parseThermomixSubStepsInput(raw.subSteps);
      if (!parsedSubSteps.ok) return parsedSubSteps;
      if (parsedSubSteps.subSteps.length) step.subSteps = parsedSubSteps.subSteps;
    }
    steps.push(step);
  }
  steps.sort((a, b) => a.stepIndex - b.stepIndex);
  return { ok: true, steps };
}

const ACCESSORY_MODE_WARNINGS: Record<string, string> = {
  peeler: "Peeler mode needs the peeler accessory.",
  grating: "Grating mode needs a grating disc accessory.",
  slicing: "Slicing mode needs a slicing disc accessory.",
  spiralizing: "Spiralizing mode needs the spiralizer accessory.",
  sensor: "Sensor mode needs the Sensor accessory.",
};

interface SpeedInfo {
  numeric: number | null;
  turbo: boolean;
  dough: boolean;
  label: string;
  valid: boolean;
}

function readSpeed(speed: string | undefined): SpeedInfo {
  if (speed === undefined || speed === null || speed === "") {
    return { numeric: null, turbo: false, dough: false, label: "", valid: true };
  }
  const raw = String(speed).trim();
  const lower = raw.toLowerCase();
  if (lower === "turbo") {
    return { numeric: null, turbo: true, dough: false, label: "Turbo", valid: true };
  }
  if (lower === "dough") {
    return { numeric: null, turbo: false, dough: true, label: "dough", valid: true };
  }
  if (lower === "spoon") {
    return { numeric: null, turbo: false, dough: false, label: "spoon", valid: true };
  }
  if (SPEED_PATTERN.test(raw)) {
    const numeric = Number(raw);
    return { numeric, turbo: false, dough: false, label: raw, valid: Number.isFinite(numeric) };
  }
  return { numeric: null, turbo: false, dough: false, label: raw, valid: false };
}

function nearestTemperatureStep(value: number, steps: number[]): number {
  let best = steps[0]!;
  let bestDiff = Math.abs(value - best);
  for (const step of steps) {
    const diff = Math.abs(value - step);
    // Ties round down to the cooler supported step.
    if (diff < bestDiff || (diff === bestDiff && step < best)) {
      best = step;
      bestDiff = diff;
    }
  }
  return best;
}

function normaliseKey(value: string | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

interface ValidateOptions {
  /** True when an earlier step heated the bowl above 60 °C and nothing cooled it. */
  heatedAbove60?: boolean;
}

function oilMlInText(text: string): number | null {
  const match = /\b(\d+(?:[.,]\d+)?)\s*(ml|millilitres?|milliliters?|l|litres?|liters?)\b/i.exec(
    text
  );
  if (!match) return null;
  const value = Number(match[1]!.replace(",", "."));
  if (!Number.isFinite(value)) return null;
  return /^l/i.test(match[2]!) ? value * 1000 : value;
}

function validateSingle(
  model: ThermomixModel,
  step: ThermomixStepInput,
  library?: TechniqueLibrary,
  options: ValidateOptions = {}
): { setting: ThermomixStepSetting; flags: ThermomixFlag[] } {
  const profile = getProfile(model);
  const flags: ThermomixFlag[] = [];
  const add = (code: string, severity: ThermomixFlag["severity"], message: string) => {
    if (!flags.some((flag) => flag.code === code && flag.message === message)) {
      flags.push({ code, severity, message });
    }
  };
  const stepFields: Omit<ThermomixStepInput, "subSteps"> = { ...step };
  delete (stepFields as { subSteps?: unknown }).subSteps;

  let normalisedTemperature = step.temperature;

  const minC = profile.temperature.minC.value;
  const maxManualC = profile.temperature.maxManualC.value;
  const numericTemperature = typeof step.temperature === "number" ? step.temperature : null;
  const isVaroma = step.temperature === "varoma";
  const temperatureSet = step.temperature !== undefined && step.temperature !== null;
  const varomaAvailable = profile.temperature.varomaSetting?.value === true;
  const modes = Array.isArray(profile.modes?.value) ? profile.modes.value : [];
  const modeKey = normaliseKey(step.mode);
  const noteText = step.note ?? "";
  const subText = (step.subSteps ?? []).map((sub) => sub.text ?? sub.note ?? "").join(" ");
  const contextText = `${noteText} ${subText}`;
  const resolvedTechnique =
    step.techniqueId !== null && step.techniqueId !== undefined
      ? resolveTechnique(step.techniqueId, library, { text: contextText })
      : undefined;
  const steamingMode = modeKey === "steaming" || resolvedTechnique?.id === "steam_varoma";

  if (isVaroma && !varomaAvailable) {
    add(
      "varoma_unavailable",
      "error",
      model === "TM7"
        ? "TM7 has no Varoma temperature setting; use Steaming mode instead."
        : `${model} does not have a Varoma setting.`
    );
  }

  if (numericTemperature !== null) {
    if (numericTemperature < minC) {
      add(
        "temperature_below_min",
        "error",
        `Temperature ${numericTemperature} °C is below the ${model} minimum of ${minC} °C.`
      );
    } else if (numericTemperature > maxManualC) {
      if (model === "TM7" && modeKey === "browning") {
        const browning = profile.temperature.browning?.value;
        const maxBrowning = browning?.maxC ?? 160;
        const hasIntensity =
          /(?:intense|gentle)/i.test(`${step.mode ?? ""} ${noteText}`) ||
          /(?:intense|gentle)/i.test(step.mode ?? "") ||
          resolvedTechnique?.id === "browning_mode";
        if (!hasIntensity) {
          add("browning_intensity", "error", "TM7 Browning needs Intense or Gentle intensity.");
        }
        if (numericTemperature > maxBrowning) {
          add(
            "temperature_above_max",
            "error",
            `TM7 Browning is limited to ${maxBrowning} °C; ${numericTemperature} °C is too high.`
          );
        }
        if (!(typeof step.timeSec === "number" && step.timeSec > 0)) {
          add("browning_time", "error", "TM7 Browning needs a time set.");
        }
        const oilMl = oilMlInText(noteText);
        const oilMax = browning?.oilMaxMl ?? 100;
        if (oilMl !== null && oilMl > oilMax) {
          add(
            "browning_oil",
            "error",
            `TM7 Browning allows at most ${oilMax} ml oil; ${oilMl} ml is too much.`
          );
        }
      } else if (model === "TM6" && modeKey === "high_temperature" && numericTemperature <= 160) {
        if (/\b(?:guided|cookidoo)\b/i.test(noteText)) {
          add(
            "high_temp_guided",
            "warning",
            "TM6 High Temp (above 120 °C) is Guided Cooking only; start High Temp in a Cookidoo guided recipe."
          );
        } else {
          add(
            "high_temp_manual",
            "error",
            "TM6 High Temp (above 120 °C) is Guided Cooking only, not a manual temperature."
          );
        }
      } else {
        const extra =
          model === "TM7"
            ? " Above 120 °C is only available as TM7 Browning mode (Intense or Gentle, up to 160 °C, oil ≤ 100 ml)."
            : model === "TM6"
              ? " Above 120 °C is only available in TM6 Guided Cooking High Temp recipes; otherwise fall back to 120 °C/Varoma or a pan step."
              : model === "TM31"
                ? " Use the Varoma setting for steam cooking."
                : "";
        add(
          "temperature_above_max",
          "error",
          `Temperature ${numericTemperature} °C is above the ${model} manual maximum of ${maxManualC} °C.${extra}`
        );
      }
    } else {
      const stepsField = profile.temperature.steps;
      const supportedSteps =
        stepsField && stepsField.status !== "UNVERIFIED" && Array.isArray(stepsField.value)
          ? stepsField.value
          : null;
      if (supportedSteps && !supportedSteps.includes(numericTemperature)) {
        const rounded = nearestTemperatureStep(numericTemperature, supportedSteps);
        normalisedTemperature = rounded;
        add(
          "temperature_rounded",
          "info",
          `Temperature ${numericTemperature} °C is not a ${model} step; rounded to ${rounded} °C.`
        );
      }
    }
  }

  const speed = readSpeed(step.speed);
  if (!speed.valid) {
    add(
      "speed_invalid",
      "error",
      `Speed “${speed.label}” is not valid; use spoon, turbo, dough or a number.`
    );
  } else if (
    speed.numeric !== null &&
    (speed.numeric < 0.5 || speed.numeric > profile.speeds.max.value)
  ) {
    add(
      "speed_out_of_range",
      "error",
      `Speed ${speed.label} is outside the ${model} range of 0.5–${profile.speeds.max.value}.`
    );
  }
  const numericSpeed = speed.numeric;
  const speedAboveSix = speed.turbo || (numericSpeed !== null && numericSpeed > 6);
  const temperatureHot =
    isVaroma || (numericTemperature !== null && numericTemperature > 60) || modeKey === "steaming";

  if (temperatureSet && speedAboveSix) {
    const message =
      model === "TM7"
        ? "Heating may switch off above speed 6 (not officially confirmed for TM7 manual cooking)."
        : model === "TM5" || model === "TM6"
          ? "Heating switches off above speed 6."
          : "Use low speeds for hot food above 60 °C; never use Turbo.";
    add("speed_with_heat", "warning", message);
  }
  if (speed.turbo && temperatureHot) {
    add(
      "hot_speed",
      "error",
      "Turbo cannot be used above 60 °C (it is disabled or forbidden for hot food on every model)."
    );
  } else if (numericSpeed !== null && numericSpeed > 6 && temperatureHot) {
    add("hot_speed", "warning", "Use gentle speeds for hot food above 60 °C.");
  }
  if (
    speed.turbo &&
    options.heatedAbove60 &&
    !(numericTemperature !== null && numericTemperature <= 60)
  ) {
    add(
      "turbo_after_heat",
      "error",
      "Turbo cannot be used after a step heated the bowl above 60 °C unless the bowl cools to 60 °C or below first."
    );
  }

  if (model === "TM31" && isVaroma && numericSpeed !== null && numericSpeed > 2) {
    add("hot_food_speed", "warning", "TM31 Varoma temperature uses only gentle stir to speed 2.");
  }
  if (
    model === "TM5" &&
    (isVaroma || (numericTemperature !== null && numericTemperature > 60)) &&
    numericSpeed !== null &&
    numericSpeed > 6
  ) {
    add(
      "hot_food_speed",
      "warning",
      "TM5 high temperatures (>60 °C or Varoma) use only gentle stir to speed 6."
    );
  }
  if (
    model === "TM7" &&
    (isVaroma || (numericTemperature !== null && numericTemperature > 100)) &&
    (resolvedTechnique?.id === "simmer" || /\b(?:soup|casserole|jams?)\b/i.test(contextText))
  ) {
    add(
      "hot_food_speed",
      "warning",
      "TM7 soups, casseroles and jams must cook at no higher than 100 °C."
    );
  }
  const isBlendMode = modeKey === "blend" || resolvedTechnique?.id === "blend_smooth";
  if (
    model === "TM7" &&
    numericSpeed !== null &&
    numericSpeed > 2 &&
    !isBlendMode &&
    (resolvedTechnique?.id === "simmer" || /\b(?:soup|casserole|jams?)\b/i.test(contextText))
  ) {
    add("hot_food_speed", "warning", "TM7 soups, casseroles and jams use a maximum speed of 2.");
  }

  if (model === "TM7" && steamingMode) {
    if (temperatureSet) {
      add(
        "steaming_temperature",
        "error",
        "TM7 Steaming mode has no temperature setting; remove the temperature."
      );
    }
    if (speed.turbo || (numericSpeed !== null && numericSpeed > 6)) {
      add("tm7_steaming_max_speed", "error", "TM7 Steaming mode works up to speed 6 only.");
      add("tm7_steaming_speed", "warning", "TM7 Steaming mode works up to speed 6 only.");
    } else if (numericSpeed !== null && numericSpeed > 5) {
      add(
        "tm7_steaming_speed",
        "warning",
        "TM7 Steaming mode uses speed 5 by default; speed 6 is a warning point."
      );
    }
  }
  if (model === "TM7" && isVaroma && speed.turbo) {
    add("tm7_steaming_speed", "warning", "TM7 Steaming mode works up to speed 6 only.");
  }

  const doughMode = step.mode === "dough" || speed.dough;
  if (doughMode) {
    if (temperatureSet) {
      add("dough_with_heat", "error", "Dough mode cannot heat; remove the temperature.");
    }
    if (step.reverse === true) {
      add("dough_with_reverse", "warning", "Do not use reverse in Dough mode.");
    }
    if (!modes.includes("dough")) {
      add("dough_unavailable", "error", `${model} does not have a dough mode.`);
    }
  }

  if (step.mode !== undefined && step.mode !== "") {
    if (!modes.includes(modeKey) && !modes.includes(step.mode)) {
      add("mode_not_supported", "error", `Mode “${step.mode}” is not available on ${model}.`);
    } else {
      const accessoryWarning = ACCESSORY_MODE_WARNINGS[modeKey];
      if (accessoryWarning) add("mode_needs_accessory", "warning", accessoryWarning);
      if (
        model === "TM6" &&
        (modeKey === "high_temperature" || modeKey === "sugar_stages") &&
        !/\bguided\b/i.test(noteText)
      ) {
        add(
          "mode_guided_only",
          "warning",
          `TM6 ${modeKey === "high_temperature" ? "High Temp" : "Sugar Stages"} is Guided Cooking only.`
        );
      }
      if (model === "TM7" && modeKey === "sugar_stages") {
        add("mode_guided_only", "warning", "Sugar Stages is Guided Cooking only.");
      }
    }
  }

  const accessory = normaliseKey(step.accessory);
  const butterflyLimit = profile.accessories?.butterflyMaxSpeed?.value;
  if (
    accessory === "butterfly" &&
    typeof butterflyLimit === "number" &&
    (speed.turbo || (numericSpeed !== null && numericSpeed > butterflyLimit))
  ) {
    add(
      "butterfly_speed",
      "warning",
      `Do not exceed speed ${butterflyLimit} with the butterfly whisk.`
    );
  }
  if (
    accessory === "butterfly" &&
    ((numericTemperature !== null && numericTemperature > 100) || isVaroma)
  ) {
    add("butterfly_temperature", "warning", "Do not use the butterfly whisk above 100 °C.");
  }
  if (
    accessory === "butterfly" &&
    model === "TM7" &&
    typeof step.timeSec === "number" &&
    step.timeSec > (profile.accessories?.butterflyMaxTimeSec?.value ?? 7200)
  ) {
    add("butterfly_time", "warning", "The TM7 butterfly whisk can run for at most 2 hours.");
  }
  if (
    accessory === "simmering_basket" &&
    ((numericTemperature !== null && numericTemperature > 100) || isVaroma)
  ) {
    add("basket_temperature", "warning", "The simmering basket can only be used up to 100 °C.");
  }
  if (accessory === "simmering_basket" && model === "TM7") {
    const litres = /\b(\d+(?:[.,]\d+)?)\s*(?:l|litres?|liters?)\b/i.exec(noteText);
    const value = litres ? Number(litres[1]!.replace(",", ".")) : null;
    const maxL = profile.accessories?.simmeringBasketMaxL?.value ?? 1.4;
    if (value !== null && value > maxL) {
      add(
        "basket_capacity",
        "warning",
        `The TM7 simmering basket holds at most ${maxL} L; ${value} L is too much.`
      );
    }
  }

  const hasTime =
    typeof step.timeSec === "number" && Number.isFinite(step.timeSec) && step.timeSec > 0;
  if (temperatureSet && !hasTime) {
    add(
      "heat_needs_time",
      "warning",
      "Set a time for this heated step; heating runs only with a time."
    );
  }

  const longModes = new Set(["slow_cook", "sous_vide", "fermentation", "ferment", "open_cooking"]);
  const maxMin = profile.time.maxMin?.value;
  if (
    typeof step.timeSec === "number" &&
    maxMin !== undefined &&
    step.timeSec > (model === "TM7" ? 5999 : maxMin * 60) &&
    !longModes.has(modeKey)
  ) {
    add(
      "time_over_max",
      "warning",
      model === "TM31" || model === "TM5"
        ? `${model} manual steps are limited to ${maxMin} min; split the step or flag it.`
        : `Manual steps above ${maxMin} min need a long cooking mode (Slow Cook, Sous-vide, Fermentation or Open Cooking).`
    );
  }

  const limits = profile.modeLimits;
  const modeLimit = (key: string): Record<string, unknown> | null =>
    (limits?.[key]?.value as Record<string, unknown> | undefined) ?? null;
  if (modeKey === "slow_cook") {
    const limit = modeLimit("slow_cook");
    if (limit && typeof step.timeSec === "number") {
      const min = limit.minTimeSec as number;
      const max = limit.maxTimeSec as number;
      if (step.timeSec > max)
        add("slow_cook_max_time", "warning", "Slow Cook mode runs for up to 8 hours.");
      if (step.timeSec < min)
        add("slow_cook_min_time", "warning", "Slow Cook mode runs for at least 1 hour.");
    }
    if (numericTemperature !== null) {
      const min = (limit?.minTempC as number | undefined) ?? 37;
      const max = (limit?.maxTempC as number | undefined) ?? 98;
      if (numericTemperature < min || numericTemperature > max) {
        add("slow_cook_temperature", "warning", `Slow Cook runs between ${min} °C and ${max} °C.`);
      }
    }
    if (step.speed !== undefined || step.reverse !== undefined) {
      add(
        "mode_no_speed",
        "warning",
        "Slow Cook has predefined speed and reverse; remove the speed and reverse fields."
      );
    }
  }
  if (modeKey === "sous_vide") {
    const limit = modeLimit("sous_vide");
    const max = (limit?.maxTimeSec as number | undefined) ?? 12 * 3600;
    if (typeof step.timeSec === "number" && step.timeSec > max) {
      add("sous_vide_max_time", "warning", "Sous-vide runs for up to 12 hours.");
    }
    if (numericTemperature !== null) {
      const min = (limit?.minTempC as number | undefined) ?? 40;
      const maxT = (limit?.maxTempC as number | undefined) ?? 85;
      if (numericTemperature < min || numericTemperature > maxT) {
        add("sous_vide_temperature", "warning", `Sous-vide runs between ${min} °C and ${maxT} °C.`);
      }
    }
    if (step.speed !== undefined || step.reverse !== undefined) {
      add(
        "mode_no_speed",
        "warning",
        "Sous-vide has predefined speed and reverse; remove the speed and reverse fields."
      );
    }
  }
  if (modeKey === "fermentation" || modeKey === "ferment") {
    const limit = modeLimit("fermentation");
    const max = (limit?.maxTimeSec as number | undefined) ?? 12 * 3600;
    if (typeof step.timeSec === "number" && step.timeSec > max) {
      add("ferment_max_time", "warning", "Fermentation mode runs for up to 12 hours.");
    }
    if (numericTemperature !== null) {
      const min = (limit?.minTempC as number | undefined) ?? 37;
      const maxT = (limit?.maxTempC as number | undefined) ?? 70;
      if (numericTemperature < min || numericTemperature > maxT) {
        add(
          "fermentation_temperature",
          "warning",
          `Fermentation runs between ${min} °C and ${maxT} °C.`
        );
      }
    }
  }
  if (modeKey === "open_cooking") {
    const limit = modeLimit("open_cooking");
    const max = (limit?.maxTimeSec as number | undefined) ?? 5 * 3600;
    if (typeof step.timeSec === "number" && step.timeSec > max) {
      add("open_cooking_max_time", "warning", "Open Cooking runs for up to 5 hours.");
    }
    if (numericTemperature !== null) {
      const min = (limit?.minTempC as number | undefined) ?? 37;
      const maxT = (limit?.maxTempC as number | undefined) ?? 100;
      if (numericTemperature < min || numericTemperature > maxT) {
        add(
          "open_cooking_temperature",
          "warning",
          `Open Cooking runs between ${min} °C and ${maxT} °C.`
        );
      }
    }
    if (step.speed !== undefined) {
      add("open_cooking_speed", "warning", "TM7 Open Cooking has no speed option.");
    }
  }
  if (modeKey === "thicken") {
    if (numericTemperature !== null && numericTemperature !== 80 && numericTemperature !== 100) {
      add(
        "thicken_temperature",
        "warning",
        "Thicken mode uses 80 °C for egg or 100 °C for starch."
      );
    }
    if (hasTime) {
      add("thicken_time", "warning", "Thicken mode sets the time automatically.");
    }
  }
  if (modeKey === "rice_cooker" && (temperatureSet || hasTime || step.speed !== undefined)) {
    add(
      "rice_cooker_settings",
      "warning",
      "Rice Cooker mode sets time, temperature and speed automatically."
    );
  }
  if (
    modeKey === "kettle" &&
    numericTemperature !== null &&
    (numericTemperature < 37 || numericTemperature > 100)
  ) {
    add("kettle_temperature", "warning", "Kettle mode heats water between 37 °C and 100 °C.");
  }
  if (modeKey === "warm_up" && speed.numeric !== null && speed.numeric > 2) {
    add("warm_up_speed", "warning", "Warm Up uses speed soft, 1 or 2.");
  }
  if (modeKey === "peeler") {
    if (typeof step.timeSec === "number" && (step.timeSec < 30 || step.timeSec > 360)) {
      add("peeler_time", "warning", "Peeler mode runs for 30 s to 6 min.");
    }
    if (temperatureSet) add("peeler_heat", "warning", "Peeler mode has no heating.");
    if (numericSpeed !== null && numericSpeed > 4) {
      add("peeler_speed", "warning", "Peeler mode uses speed 4 or below.");
    }
  }
  if (modeKey === "browning" && model !== "TM7") {
    add("mode_not_supported", "error", `Mode “${step.mode}” is not available on ${model}.`);
  } else if (modeKey === "browning") {
    const modeText = `${step.mode ?? ""} ${noteText}`;
    // The "Brown in Browning mode" technique defaults to Intense unless the note says otherwise.
    if (!/(?:intense|gentle)/i.test(modeText) && resolvedTechnique?.id !== "browning_mode") {
      add("browning_intensity", "error", "TM7 Browning needs Intense or Gentle intensity.");
    }
    if (!hasTime) add("browning_time", "error", "TM7 Browning needs a time set.");
    if (
      numericTemperature !== null &&
      numericTemperature > (profile.temperature.browning?.value.maxC ?? 160)
    ) {
      add("temperature_above_max", "error", "TM7 Browning is limited to 160 °C.");
    }
    const oilMl = oilMlInText(noteText);
    if (oilMl !== null && oilMl > (profile.temperature.browning?.value.oilMaxMl ?? 100)) {
      add("browning_oil", "error", "TM7 Browning allows at most 100 ml oil.");
    }
  }

  if (resolvedTechnique?.id === "whip_cream") {
    if (speed.turbo || (numericSpeed !== null && numericSpeed > 4)) {
      add("whip_cream_speed", "warning", "Whip cream at speed 4 or below.");
    }
  }

  if (
    resolvedTechnique?.id === "simmer" &&
    ((numericTemperature !== null && numericTemperature > 100) || isVaroma)
  ) {
    add("simmer_above_100", "warning", "Soups, stews and sauces should simmer at 100 °C or below.");
  }

  if (step.techniqueId !== null && step.techniqueId !== undefined) {
    if (!resolvedTechnique) {
      add(
        "unknown_technique",
        "warning",
        `Technique “${step.techniqueId}” is not in the technique library.`
      );
    } else if (
      !resolvedTechnique.models.includes(model) ||
      resolvedTechnique.settings[model] === undefined
    ) {
      add(
        "technique_unavailable",
        "warning",
        `Technique “${resolvedTechnique.label}” is not available on ${model}.`
      );
    }
  }

  const canonicalTechniqueId =
    step.techniqueId === null || step.techniqueId === undefined
      ? (step.techniqueId ?? null)
      : (resolvedTechnique?.id ?? step.techniqueId);

  const setting: ThermomixStepSetting = {
    ...stepFields,
    techniqueId: canonicalTechniqueId,
    temperature: normalisedTemperature,
    flags,
  };
  return { setting, flags };
}

const TECHNIQUE_FLAG_CODES = new Set(["unknown_technique", "technique_unavailable"]);

function resolveTechniqueOnSetting(
  model: ThermomixModel,
  step: ThermomixStepSetting,
  library: TechniqueLibrary | undefined,
  contextText: string
): ThermomixStepSetting {
  if (step.techniqueId === null || step.techniqueId === undefined) {
    return { ...step, flags: step.flags ?? [] };
  }
  const technique = resolveTechnique(step.techniqueId, library, { text: contextText });
  const baseFlags = (step.flags ?? []).filter((flag) => !TECHNIQUE_FLAG_CODES.has(flag.code));
  if (!technique) {
    return {
      ...step,
      flags: [
        ...baseFlags,
        {
          code: "unknown_technique",
          severity: "warning" as const,
          message: `Technique “${step.techniqueId}” is not in the technique library.`,
        },
      ],
    };
  }
  const resolved: ThermomixStepSetting = {
    ...step,
    techniqueId: technique.id,
    flags: baseFlags,
  };
  if (step.techniqueId !== technique.id) {
    const defaults = techniqueSettingsFor(technique.id, model, library);
    if (defaults) {
      if (resolved.timeSec === undefined && defaults.timeSec !== undefined) {
        resolved.timeSec = defaults.timeSec;
      }
      if (resolved.temperature === undefined && defaults.temperature !== undefined) {
        resolved.temperature = defaults.temperature;
      }
      if (resolved.speed === undefined && defaults.speed !== undefined) {
        resolved.speed = defaults.speed;
      }
      if (resolved.reverse === undefined && defaults.reverse !== undefined) {
        resolved.reverse = defaults.reverse;
      }
      if (resolved.mode === undefined && defaults.mode !== undefined) {
        resolved.mode = defaults.mode;
      }
      if (resolved.accessory === undefined && defaults.accessory !== undefined) {
        resolved.accessory = defaults.accessory;
      }
      if (resolved.turboPulseSec === undefined && defaults.turboPulseSec !== undefined) {
        resolved.turboPulseSec = defaults.turboPulseSec;
      }
    }
  }
  if (!technique.models.includes(model) || technique.settings[model] === undefined) {
    resolved.flags = [
      ...resolved.flags,
      {
        code: "technique_unavailable",
        severity: "warning",
        message: `Technique “${technique.label}” is not available on ${model}.`,
      },
    ];
  }
  return resolved;
}

/**
 * Resolve stored or cached conversion steps for a model without mutating them:
 * match technique ids/labels/aliases, store the canonical id, fill missing
 * settings from the technique defaults and refresh technique-related flags.
 */
export function resolveThermomixStepTechniques(
  model: ThermomixModel,
  steps: ThermomixStepSetting[],
  library?: TechniqueLibrary
): ThermomixStepSetting[] {
  return steps.map((step) => {
    const { subSteps, ...mainStep } = step;
    const resolvedMain = resolveTechniqueOnSetting(model, mainStep, library, step.note ?? "");
    if (!subSteps || subSteps.length === 0) return resolvedMain;
    const resolvedSubs = subSteps.map((sub) => {
      const result = resolveTechniqueOnSetting(
        model,
        { ...sub, stepIndex: step.stepIndex } as ThermomixStepSetting,
        library,
        [sub.text ?? "", sub.note ?? ""].join(" ")
      );
      const rest = { ...(result as unknown as Record<string, unknown>) };
      delete rest.stepIndex;
      return rest as unknown as ThermomixSubStepSetting;
    });
    const flags = [...resolvedMain.flags];
    for (const sub of resolvedSubs) {
      for (const flag of sub.flags) {
        if (!flags.some((item) => item.code === flag.code && item.message === flag.message)) {
          flags.push(flag);
        }
      }
    }
    return { ...resolvedMain, subSteps: resolvedSubs, flags };
  });
}

export function validateThermomixSteps(
  model: ThermomixModel,
  steps: ThermomixStepInput[],
  library?: TechniqueLibrary
): ThermomixValidationResult {
  const validated: ThermomixStepSetting[] = [];
  const flags: ThermomixFlag[] = [];
  let heatedAbove60 = false;
  for (const step of steps) {
    const { subSteps, ...mainStep } = step;
    const main = validateSingle(model, mainStep, library, { heatedAbove60 });
    if (heatedAbove60) {
      const speed = readSpeed(step.speed);
      const tempNumeric = typeof step.temperature === "number" ? step.temperature : null;
      const isCool = tempNumeric !== null && tempNumeric <= 60;
      if (speed.turbo && !isCool) {
        const flag: ThermomixFlag = {
          code: "turbo_after_heat",
          severity: "error",
          message:
            "Turbo cannot be used after a step heated the bowl above 60 °C unless the bowl cools to 60 °C or below first.",
        };
        if (!main.flags.some((item) => item.code === flag.code)) {
          main.flags.push(flag);
          main.setting.flags = main.flags;
        }
      }
    }
    let result: { setting: ThermomixStepSetting; flags: ThermomixFlag[] };
    if (!subSteps || subSteps.length === 0) {
      result = main;
    } else {
      const subFlags: ThermomixFlag[] = [];
      const subSettings: ThermomixSubStepSetting[] = [];
      for (const sub of subSteps) {
        const subResult = validateSingle(
          model,
          { ...sub, stepIndex: step.stepIndex } as ThermomixStepInput,
          library
        );
        subFlags.push(...subResult.flags);
        const restTechniqueId = subResult.setting.techniqueId ?? "";
        const subSettingRaw = {
          ...(subResult.setting as unknown as Record<string, unknown>),
        };
        delete subSettingRaw.stepIndex;
        delete subSettingRaw.subSteps;
        delete subSettingRaw.ingredientRefs;
        subSettings.push({
          ...(subSettingRaw as unknown as ThermomixSubStepSetting),
          techniqueId: restTechniqueId,
          ...(sub.text ? { text: sub.text } : {}),
          flags: subResult.flags,
        });
      }
      const allFlags = [...main.flags, ...subFlags];
      result = {
        setting: { ...main.setting, subSteps: subSettings, flags: allFlags },
        flags: allFlags,
      };
    }
    const tempNumeric = typeof step.temperature === "number" ? step.temperature : null;
    if (step.temperature === "varoma" || (tempNumeric !== null && tempNumeric > 60)) {
      heatedAbove60 = true;
    } else if (tempNumeric !== null && tempNumeric <= 60) {
      heatedAbove60 = false;
    }
    validated.push(result.setting);
    flags.push(...result.flags);
  }
  return { steps: validated, flags };
}

/** Format an ingredient line with units normalised through @ladlelink/units. */
export function normaliseIngredientLine(line: string): string {
  const parsed = parseIngredientLine(line);
  if (!parsed.name || !(parsed.quantity > 0)) return line.trim();
  const unit = parsed.unit ? canonicalizeUnit(String(parsed.unit)) : "";
  const unitText = unit ? pluralUnitLabel(unit, parsed.quantityMax ?? parsed.quantity) : "";
  const quantityText =
    parsed.quantityMax !== undefined &&
    parsed.quantityMax !== parsed.quantity &&
    Number.isFinite(parsed.quantityMax)
      ? `${formatQuantity(parsed.quantity, unit)}–${formatQuantity(parsed.quantityMax, unit)}`
      : formatQuantity(parsed.quantity, unit);
  const amount = [quantityText, unitText].filter(Boolean).join(" ");
  const notes = parsed.notes ? `, ${parsed.notes}` : "";
  return `${amount ? `${amount} ` : ""}${parsed.name.trim()}${notes}`;
}

export function normaliseIngredientLines(lines: string[]): string[] {
  return lines.map(normaliseIngredientLine);
}
