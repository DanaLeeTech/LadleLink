import { useEffect, useRef } from "react";
import { requestJobRecheck } from "../lib/job-reconnect";
import { nextSettingsTabId, type SettingsTabDefinition } from "../lib/settings-tabs";

export function settingsTabId(id: string): string {
  return `settings-tab-${id}`;
}

export function settingsPanelId(id: string): string {
  return `settings-panel-${id}`;
}

interface SettingsTabsProps {
  tabs: readonly SettingsTabDefinition[];
  activeId: string;
  onSelect: (id: string) => void;
}

export function SettingsTabs({ tabs, activeId, onSelect }: SettingsTabsProps) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const available = tabs.map((tab) => tab.id);

  useEffect(() => {
    requestJobRecheck();
  }, []);

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, currentId: string) {
    const nextId = nextSettingsTabId(currentId, event.key, available);
    if (!nextId) return;
    event.preventDefault();
    onSelect(nextId);
    refs.current[nextId]?.focus();
  }

  return (
    <div className="settings-tabs" role="tablist" aria-label="Settings sections">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          ref={(element) => {
            refs.current[tab.id] = element;
          }}
          id={settingsTabId(tab.id)}
          type="button"
          role="tab"
          className="settings-tab"
          aria-selected={activeId === tab.id}
          aria-controls={settingsPanelId(tab.id)}
          tabIndex={activeId === tab.id ? 0 : -1}
          onClick={() => onSelect(tab.id)}
          onKeyDown={(event) => handleKeyDown(event, tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
