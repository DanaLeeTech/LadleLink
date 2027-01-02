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
  it("defines the ordered General, Thermomix, Backup and Devices tabs", () => {
    assert.deepEqual(
      SETTINGS_TABS.map((tab) => [tab.id, tab.label]),
      [
        ["general", "General"],
        ["thermomix", "Thermomix"],
        ["backup", "Backup"],
        ["devices", "Devices"],
      ]
    );
  });

  it("resolves deep links and always falls back to General", () => {
    const all = ["general", "thermomix", "backup", "devices"];
    assert.equal(resolveSettingsTab("backup", all), "backup");
    assert.equal(resolveSettingsTab("devices", all), "devices");
    assert.equal(resolveSettingsTab(null, all), "general");
    assert.equal(resolveSettingsTab("bogus", all), "general");
    assert.equal(resolveSettingsTab("thermomix", ["general", "backup"]), "general");
    assert.equal(resolveSettingsTab("devices", ["general", "backup"]), "general");
    assert.equal(resolveSettingsTab(null, []), "general");
    assert.equal(resolveSettingsTabFromSearch("?tab=thermomix", all), "thermomix");
    assert.equal(resolveSettingsTabFromSearch("?tab=devices", all), "devices");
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
    const all = ["general", "thermomix", "backup", "devices"];
    assert.equal(nextSettingsTabId("general", "ArrowRight", all), "thermomix");
    assert.equal(nextSettingsTabId("backup", "ArrowRight", all), "devices");
    assert.equal(nextSettingsTabId("devices", "ArrowRight", all), "general");
    assert.equal(nextSettingsTabId("general", "ArrowLeft", all), "devices");
    assert.equal(nextSettingsTabId("thermomix", "Home", all), "general");
    assert.equal(nextSettingsTabId("thermomix", "End", all), "devices");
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
    assert.equal(markup.match(/role="tab"/g)?.length, 4);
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
    assert.match(
      markup,
      /id="settings-tab-devices"[^>]*aria-selected="false"[^>]*aria-controls="settings-panel-devices"[^>]*tabindex="-1"/
    );
    assert.match(markup, />General<\/button>/);
    assert.match(markup, />Thermomix<\/button>/);
    assert.match(markup, />Backup<\/button>/);
    assert.match(markup, />Devices<\/button>/);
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
    const backup = source.slice(
      source.indexOf('settingsPanelId("backup")'),
      source.indexOf('settingsPanelId("devices")')
    );
    const devices = source.slice(source.indexOf('settingsPanelId("devices")'));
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
    assert.match(
      source,
      /role="tabpanel"\s+id=\{settingsPanelId\("devices"\)\}\s+aria-labelledby=\{settingsTabId\("devices"\)\}/
    );
    assert.match(general, /hidden=\{activeTab !== "general"\}/);
    assert.match(general, /Data source/);
    assert.match(general, /Units and display/);
    assert.match(general, /Demo data/);
    assert.match(general, /Server password/);
    assert.match(thermomix, /hidden=\{activeTab !== "thermomix"\}/);
    assert.match(thermomix, /<ThermomixSettingsSection active=\{activeTab === "thermomix"\} \/>/);
    assert.match(backup, /hidden=\{activeTab !== "backup"\}/);
    assert.match(backup, /Back up and restore/);
    assert.match(backup, /Export all recipes/);
    assert.match(devices, /hidden=\{activeTab !== "devices"\}/);
    assert.match(devices, /<ConnectPhoneSection \/>/);
    assert.doesNotMatch(devices, /<ThermomixSettingsSection|<ConnectPhoneSection \/>[\s\S]*<[A-Z]/);
    assert.match(source, /const showDevices = !native && !__DEMO_MODE__ && !demo;/);
    assert.match(source, /if \(tab\.id === "thermomix"\) return showThermomix;/);
    assert.match(source, /if \(tab\.id === "devices"\) return showDevices;/);
    assert.match(source, /SETTINGS_TABS\.filter/);
  });

  it("styles tabs for 44 px targets, hidden panels and visible focus", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "../styles.css"), "utf8");
    assert.match(css, /\.settings-tab\s*\{[^}]*min-height: 44px;/);
    assert.match(css, /\.settings-tabpanel\[hidden\]\s*\{\s*display: none;/);
    assert.match(css, /\.settings-tab:focus-visible\s*\{[^}]*outline: 2px solid/);
    assert.match(css, /\.settings-tab\[aria-selected="true"\]/);
  });

  it("keeps the tab row on one line with horizontal scroll on narrow screens", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "../styles.css"), "utf8");
    assert.match(css, /\.settings-tabs\s*\{[^}]*flex-wrap: nowrap;/);
    assert.match(css, /\.settings-tab\s*\{[^}]*flex: 0 0 auto;[^}]*white-space: nowrap;/);
    assert.match(css, /@media \(max-width: 480px\) \{\s*\.settings-tabs \{[^}]*overflow-x: auto;/);
    assert.match(css, /\.settings-tab \{\s*padding-inline: 0\.4rem;/);
  });
});
