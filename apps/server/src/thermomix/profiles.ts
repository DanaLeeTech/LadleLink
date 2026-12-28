import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ThermomixModel } from "@ladlelink/types";

export type SeedStatus = "verified" | "UNVERIFIED";

/** Seed fields keep their value, status and sources untouched. */
export interface ProfileValue<T> {
  value: T;
  status: SeedStatus;
  sources: string[];
  note?: string;
}

export interface ThermomixModelProfile {
  name: string;
  bowlCapacityL: ProfileValue<number>;
  temperature: {
    minC: ProfileValue<number>;
    maxManualC: ProfileValue<number>;
    steps?: ProfileValue<number[] | null>;
    varomaSetting: ProfileValue<boolean | string>;
    above120?: ProfileValue<boolean>;
    highTemperatureMode?: ProfileValue<{ maxC: number; manualCooking: boolean }>;
    browning?: ProfileValue<{
      maxC: number;
      oilMaxMl?: number;
      intensities?: string[];
    }>;
    openCooking?: ProfileValue<{
      maxC: number;
      maxTimeSec?: number;
      bladeRotation: boolean;
    }>;
  };
  speeds: {
    spoon: ProfileValue<string>;
    min: ProfileValue<number>;
    max: ProfileValue<number>;
    halfSteps: ProfileValue<boolean | null>;
    reverse: ProfileValue<boolean>;
    turbo: ProfileValue<{ available: boolean; pulseSeconds?: number[] | null; rpm: number }>;
    rpm?: ProfileValue<Record<string, number>>;
    rpmRange?: ProfileValue<string>;
  };
  time: {
    increments?: ProfileValue<unknown>;
    heatingNeedsTime?: ProfileValue<boolean>;
    maxMin?: ProfileValue<number>;
    maxWithoutPresetMin?: ProfileValue<number>;
  };
  modes: ProfileValue<string[]>;
  modeDetails?: Record<string, ProfileValue<string>>;
  modeLimits?: Record<string, ProfileValue<Record<string, unknown>>>;
  varoma: ProfileValue<boolean | { capacityLWithTray: number; steamingMaxSpeed: number }>;
  limits: ProfileValue<string | null>[];
  accessories?: {
    butterflyMaxSpeed?: ProfileValue<number | null>;
    butterflyMaxTempC?: ProfileValue<number>;
    butterflyMaxTimeSec?: ProfileValue<number>;
    simmeringBasketMaxL?: ProfileValue<number>;
  };
}

export interface ThermomixProfilesFile {
  schemaVersion: number;
  profileVersion: string;
  notes: string;
  models: Record<ThermomixModel, ThermomixModelProfile>;
}

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "data");

function readDataFile<T>(name: string): T {
  return JSON.parse(readFileSync(join(dataDir, name), "utf8")) as T;
}

let cachedProfiles: ThermomixProfilesFile | null = null;

export function getProfiles(): ThermomixProfilesFile {
  if (!cachedProfiles) {
    cachedProfiles = readDataFile<ThermomixProfilesFile>("thermomix-profiles.json");
  }
  return cachedProfiles;
}

export const profileVersion = getProfiles().profileVersion;

export function getProfile(model: ThermomixModel): ThermomixModelProfile {
  const profile = getProfiles().models[model];
  if (!profile) throw new Error(`Unknown Thermomix model: ${model}`);
  return profile;
}
