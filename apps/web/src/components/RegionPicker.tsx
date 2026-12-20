import type { MeasurementRegion } from "@ladlelink/types";
import {
  MEASUREMENT_REGIONS,
  REGION_COUNTRIES,
  REGION_LABELS,
  countryToRegion,
  isMeasurementRegion,
  normalizeCountryCode,
  regionHint,
} from "@ladlelink/units";

export interface RegionChoice {
  region: MeasurementRegion;
  country: string | null;
}

/** Select value for a stored group + optional country. */
export function regionSelectValue(
  region: MeasurementRegion | null | undefined,
  country?: string | null
): string {
  if (!isMeasurementRegion(region)) return "";
  const code = normalizeCountryCode(country);
  if (
    code &&
    countryToRegion(code) === region &&
    REGION_COUNTRIES[region].some((c) => c.code === code)
  ) {
    return `country:${code}`;
  }
  return `region:${region}`;
}

export function parseRegionSelectValue(value: string): RegionChoice | null {
  if (value.startsWith("country:")) {
    const code = normalizeCountryCode(value.slice("country:".length));
    if (!code) return null;
    return { region: countryToRegion(code), country: code };
  }
  if (value.startsWith("region:")) {
    const region = value.slice("region:".length);
    if (!isMeasurementRegion(region)) return null;
    return { region, country: null };
  }
  return null;
}

/** Grouped-by-country region picker shared by import review and the editor. */
export function RegionPicker({
  id = "measurementRegion",
  region,
  country,
  onChange,
  label = "Measurement region",
}: {
  id?: string;
  region: MeasurementRegion | null | undefined;
  country?: string | null;
  onChange: (choice: RegionChoice) => void;
  label?: string;
}) {
  const selectedRegion = isMeasurementRegion(region) ? region : null;
  let value = regionSelectValue(selectedRegion, country);
  // A group with only one country (Australia, US, Japan) can show that country directly.
  if (
    selectedRegion &&
    value === `region:${selectedRegion}` &&
    REGION_COUNTRIES[selectedRegion].length === 1
  ) {
    value = `country:${REGION_COUNTRIES[selectedRegion][0]!.code}`;
  }
  const selectedCountry = value.startsWith("country:") ? value.slice("country:".length) : null;
  const chosen = selectedRegion;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        onChange={(e) => {
          const next = parseRegionSelectValue(e.target.value);
          if (next) onChange(next);
        }}
      >
        {!chosen && <option value="">Choose a region</option>}
        {MEASUREMENT_REGIONS.map((group) => (
          <optgroup key={group} label={REGION_LABELS[group]}>
            {REGION_COUNTRIES[group].map((item) => (
              <option key={item.code} value={`country:${item.code}`}>
                {item.name}
              </option>
            ))}
            {chosen === group && selectedCountry == null && (
              <option value={`region:${group}`}>{REGION_LABELS[group]} (not specified)</option>
            )}
            {group === "metric" && selectedCountry != null && (
              <option value="region:metric">Other metric countries</option>
            )}
          </optgroup>
        ))}
      </select>
      <p className="hint">
        {chosen
          ? regionHint(chosen)
          : "Choose the measures this recipe was written in; amounts stay as written."}
      </p>
    </div>
  );
}
