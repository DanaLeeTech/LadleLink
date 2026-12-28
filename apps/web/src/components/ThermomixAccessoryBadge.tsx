import type { ReactNode } from "react";

export interface ThermomixAccessoryBadgeProps {
  accessory: string;
  label: string;
  /** Reserved icon slot for approved accessory art; currently text labels only. */
  icon?: ReactNode;
}

export function ThermomixAccessoryBadge({ accessory, label, icon }: ThermomixAccessoryBadgeProps) {
  const modifier = accessory === "remove_butterfly" ? " tm-accessory-badge--reminder" : "";
  return (
    <span className={`tm-accessory-badge${modifier}`} data-accessory={accessory}>
      {icon ? (
        <span className="tm-accessory-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="tm-accessory-label">{label}</span>
    </span>
  );
}
