import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsTabs } from "../components/SettingsTabs";
import {
  SETTINGS_TABS,
  SETTINGS_TAB_STORAGE_KEY,
  nextSettingsTabId,
  readRememberedSettingsTab,
  rememberSettingsTab,
  resolveSettingsTab,
  resolveSettingsTabFromSearch,
} from "./settings-tabs";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe("settings tabs", () => {
  it("defines the ordered General, Thermomix and Backup tabs", () => {
    assert.deepEqual(
      SETTINGS_TABS.map((tab) => [tab.id, tab.label]),
      [
        ["general", "General"],
        ["thermomix", "Thermomix"],
        ["backup", "Backup"],
      ]
    );
  });

  it("resolves deep links over the remembered tab and falls back safely", () => {
    const all = ["general", "thermomix", "backup"];
    assert.equal(resolveSettingsTab("backup", "general", all), "backup");
    assert.equal(resolveSettingsTab(null, "thermomix", all), "thermomix");
    assert.equal(resolveSettingsTab("bogus", "backup", all), "backup");
    assert.equal(resolveSettingsTab(null, "bogus", all), "general");
    assert.equal(resolveSettingsTab(null, null, all), "general");
    assert.equal(resolveSettingsTab("thermomix", "backup", ["general", "backup"]), "backup");
    assert.equal(resolveSettingsTab("thermomix", null, ["general", "backup"]), "general");
    assert.equal(resolveSettingsTabFromSearch("?tab=thermomix", "general", all), "thermomix");
    assert.equal(resolveSettingsTabFromSearch("?tab=nope", "backup", all), "backup");
    assert.equal(resolveSettingsTabFromSearch("", "backup", all), "backup");
  });

  it("remembers the selected tab and tolerates blocked storage", () => {
    const storage = memoryStorage();
    rememberSettingsTab("thermomix", storage);
    assert.equal(storage.getItem(SETTINGS_TAB_STORAGE_KEY), "thermomix");
    assert.equal(readRememberedSettingsTab(storage), "thermomix");
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    assert.equal(readRememberedSettingsTab(blocked), null);
    assert.doesNotThrow(() => rememberSettingsTab("backup", blocked));
    assert.equal(readRememberedSettingsTab(null), null);
  });

  it("moves with arrow keys wrapping, plus Home and End", () => {
    const all = ["general", "thermomix", "backup"];
    assert.equal(nextSettingsTabId("general", "ArrowRight", all), "thermomix");
    assert.equal(nextSettingsTabId("backup", "ArrowRight", all), "general");
    assert.equal(nextSettingsTabId("general", "ArrowLeft", all), "backup");
    assert.equal(nextSettingsTabId("thermomix", "Home", all), "general");
    assert.equal(nextSettingsTabId("thermomix", "End", all), "backup");
    assert.equal(nextSettingsTabId("thermomix", "Enter", all), null);
    assert.equal(nextSettingsTabId("thermomix", "ArrowRight", ["general"]), "general");
    assert.equal(nextSettingsTabId("general", "ArrowRight", []), null);
  });

  it("renders the ARIA tablist with roving tabindex", () => {
    const markup = renderToStaticMarkup(
      createElement(SettingsTabs, {
        tabs: SETTINGS_TABS,
        activeId: "thermomix",
        onSelect: () => undefined,
      })
    );
    assert.match(markup, /role="tablist"[^>]*aria-label="Settings sections"/);
    assert.equal(markup.match(/role="tab"/g)?.length, 3);
    assert.match(
      markup,
      /id="settings-tab-general"[^>]*aria-selected="false"[^>]*aria-controls="settings-panel-general"[^>]*tabindex="-1"/
    );
    assert.match(
      markup,
      /id="settings-tab-thermomix"[^>]*aria-selected="true"[^>]*aria-controls="settings-panel-thermomix"[^>]*tabindex="0"/
    );
    assert.match(
      markup,
      /id="settings-tab-backup"[^>]*aria-selected="false"[^>]*aria-controls="settings-panel-backup"[^>]*tabindex="-1"/
    );
    assert.match(markup, />General<\/button>/);
    assert.match(markup, />Thermomix<\/button>/);
    assert.match(markup, />Backup<\/button>/);
  });

  it("keeps each section inside its tab panel and all panels mounted", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../pages/SettingsPage.tsx"), "utf8");
    assert.match(source, /useSearchParams/);
    assert.match(source, /replace: true/);
    assert.match(source, /readRememberedSettingsTab/);
    assert.match(source, /rememberSettingsTab\(/);
    const general = source.slice(
      source.indexOf('settingsPanelId("general")'),
      source.indexOf('settingsPanelId("thermomix")')
    );
    const thermomix = source.slice(
      source.indexOf('settingsPanelId("thermomix")'),
      source.indexOf('settingsPanelId("backup")')
    );
    const backup = source.slice(source.indexOf('settingsPanelId("backup")'));
    assert.match(
      source,
      /role="tabpanel"\s+id=\{settingsPanelId\("general"\)\}\s+aria-labelledby=\{settingsTabId\("general"\)\}/
    );
    assert.match(
      source,
      /role="tabpanel"\s+id=\{settingsPanelId\("thermomix"\)\}\s+aria-labelledby=\{settingsTabId\("thermomix"\)\}/
    );
    assert.match(
      source,
      /role="tabpanel"\s+id=\{settingsPanelId\("backup"\)\}\s+aria-labelledby=\{settingsTabId\("backup"\)\}/
    );
    assert.match(general, /hidden=\{activeTab !== "general"\}/);
    assert.match(general, /Data source/);
    assert.match(general, /Units and display/);
    assert.match(general, /Demo data/);
    assert.match(general, /Server password/);
    assert.match(thermomix, /hidden=\{activeTab !== "thermomix"\}/);
    assert.match(thermomix, /<ThermomixSettingsSection \/>/);
    assert.match(backup, /hidden=\{activeTab !== "backup"\}/);
    assert.match(backup, /Back up and restore/);
    assert.match(backup, /Export all recipes/);
    assert.doesNotMatch(source, /activeTab === /);
    assert.match(
      source,
      /SETTINGS_TABS\.filter\(\(tab\) => tab\.id !== "thermomix" \|\| showThermomix\)/
    );
  });

  it("styles tabs for 44 px targets, hidden panels and visible focus", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "../styles.css"), "utf8");
    assert.match(css, /\.settings-tab\s*\{[^}]*min-height: 44px;/);
    assert.match(css, /\.settings-tabpanel\[hidden\]\s*\{\s*display: none;/);
    assert.match(css, /\.settings-tab:focus-visible\s*\{[^}]*outline: 2px solid/);
    assert.match(css, /\.settings-tab\[aria-selected="true"\]/);
  });
});
