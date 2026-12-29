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
  nextSettingsTabId,
  resolveSettingsTab,
  resolveSettingsTabFromSearch,
} from "./settings-tabs";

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

  it("resolves deep links and always falls back to General", () => {
    const all = ["general", "thermomix", "backup"];
    assert.equal(resolveSettingsTab("backup", all), "backup");
    assert.equal(resolveSettingsTab(null, all), "general");
    assert.equal(resolveSettingsTab("bogus", all), "general");
    assert.equal(resolveSettingsTab("thermomix", ["general", "backup"]), "general");
    assert.equal(resolveSettingsTab(null, []), "general");
    assert.equal(resolveSettingsTabFromSearch("?tab=thermomix", all), "thermomix");
    assert.equal(resolveSettingsTabFromSearch("?tab=backup", all), "backup");
    assert.equal(resolveSettingsTabFromSearch("?tab=nope", all), "general");
    assert.equal(resolveSettingsTabFromSearch("", all), "general");
  });

  it("ignores any legacy remembered tab stored in the browser", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = [
      readFileSync(join(here, "./settings-tabs.ts"), "utf8"),
      readFileSync(join(here, "../pages/SettingsPage.tsx"), "utf8"),
      readFileSync(join(here, "../components/SettingsTabs.tsx"), "utf8"),
    ].join("\n");
    assert.doesNotMatch(source, /ladlelink\.settings\.tab/);
    assert.doesNotMatch(source, /readRememberedSettingsTab|rememberSettingsTab/);
    assert.doesNotMatch(source, /localStorage/);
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
    assert.doesNotMatch(source, /readRememberedSettingsTab|rememberSettingsTab/);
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
