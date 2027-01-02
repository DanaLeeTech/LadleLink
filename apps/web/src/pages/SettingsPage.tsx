import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { MeasurementPrefs } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import {
  REGION_OPTIONS,
  defaultRecipeRegionFor,
  displayRegionFor,
  isMeasurementRegion,
  legacyPrefsForRegion,
  regionHint,
} from "@ladlelink/units";
import { useAuth } from "../auth-context";
import { isDemoMode } from "../data/demo";
import { resetDemoData } from "../data/demo-repository";
import { useRepository } from "../data/RepositoryProvider";
import { importSummary, parseBackupPayload } from "../data/recipe-validation";
import type { DataSourceMode, SyncStatus } from "../data/repository";
import { ConnectPhoneSection } from "../components/ConnectPhoneSection";
import { ThermomixSettingsSection } from "../components/ThermomixSettingsSection";
import { SettingsTabs, settingsPanelId, settingsTabId } from "../components/SettingsTabs";
import { SETTINGS_TABS, resolveSettingsTab } from "../lib/settings-tabs";
import { syncResultMessage } from "../lib/jobs";
import { useJobsState, useJobsStore } from "../lib/jobs-context";

declare const __DEMO_MODE__: boolean;

type NoticeSource = "load" | "measurement" | "portability" | "datasource" | "token";

export function SettingsPage() {
  const repo = useRepository();
  const jobStore = useJobsStore();
  const jobs = useJobsState();
  const syncJob = jobs.sync;
  const syncRunning = syncJob.status === "running";
  const { token, setToken } = useAuth();
  const native = repo.isNative();
  const demo = isDemoMode();
  const showThermomix = !native && !__DEMO_MODE__ && !demo;
  const showDevices = !native && !__DEMO_MODE__ && !demo;

  const availableTabs = useMemo(
    () =>
      SETTINGS_TABS.filter((tab) => {
        if (tab.id === "thermomix") return showThermomix;
        if (tab.id === "devices") return showDevices;
        return true;
      }),
    [showThermomix, showDevices]
  );
  const availableIds = useMemo(() => availableTabs.map((tab) => tab.id), [availableTabs]);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const [activeTab, setActiveTab] = useState(() => resolveSettingsTab(requestedTab, availableIds));

  function selectTab(id: string) {
    setActiveTab(id);
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set("tab", id);
        return next;
      },
      { replace: true }
    );
  }

  useEffect(() => {
    const next = resolveSettingsTab(requestedTab, availableIds);
    setActiveTab(next);
    if (requestedTab !== next) {
      setSearchParams(
        (previous) => {
          const params = new URLSearchParams(previous);
          params.set("tab", next);
          return params;
        },
        { replace: true }
      );
    }
  }, [requestedTab, availableIds, setSearchParams]);

  const [prefs, setPrefs] = useState<MeasurementPrefs>(DEFAULT_MEASUREMENT_PREFS);
  const [tokenDraft, setTokenDraft] = useState(token);
  const [mode, setMode] = useState<DataSourceMode>("docker");
  const [baseUrl, setBaseUrl] = useState("");
  const [dockerToken, setDockerToken] = useState("");
  const [dockerTokenSaved, setDockerTokenSaved] = useState("");
  const [folderName, setFolderName] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [notice, setNotice] = useState<{
    source: NoticeSource;
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const setMessage = (text: string | null, source: NoticeSource = noticeSource.current) =>
    setNotice(text === null ? null : { source, kind: "success", text });
  const setError = (text: string | null, source: NoticeSource = noticeSource.current) =>
    setNotice(text === null ? null : { source, kind: "error", text });
  const noticeSource = useRef<NoticeSource>("measurement");
  const status = (source: NoticeSource) =>
    notice && notice.source === source ? (
      <p
        className={`settings-status ${notice.kind}`}
        role={notice.kind === "error" ? "alert" : "status"}
      >
        {notice.text}
      </p>
    ) : null;
  const [importReasons, setImportReasons] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        setPrefs(await repo.getMeasurementPrefs());
        if (native) {
          setMode(await repo.getMode());
          const cfg = await repo.getDockerConfig();
          setBaseUrl(cfg.baseUrl);
          setDockerTokenSaved(cfg.authToken);
          const folder = await repo.getSafFolder();
          setFolderName(folder?.name ?? null);
          setSyncStatus(await repo.getSyncStatus());
        } else {
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load settings", "load");
      }
    })();
  }, [repo, native, token]);

  async function savePrefs(e: React.FormEvent) {
    noticeSource.current = "measurement";
    e.preventDefault();
    setError(null);
    try {
      const saved = await repo.setMeasurementPrefs(prefs);
      setPrefs(saved);
      setMessage("Measurement preferences saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  async function onExport() {
    noticeSource.current = "portability";
    const payload = await repo.exportAll();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ladlelink-export.json";
    a.click();
    URL.revokeObjectURL(url);
    setMessage("Export downloaded.");
  }

  async function onImportFile(file: File) {
    noticeSource.current = "portability";
    setError(null);
    setMessage(null);
    setImportReasons([]);
    try {
      const text = await file.text();
      const payload = parseBackupPayload(text);
      const result = await repo.importAll(payload);
      const summary = importSummary(result);
      setImportReasons(summary.reasons);
      if (summary.ok) setMessage(summary.message);
      else setError(summary.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    }
  }

  async function saveDataSource() {
    noticeSource.current = "datasource";
    setBusy(true);
    setError(null);
    try {
      await repo.setMode(mode);
      const nextDockerToken = dockerToken.trim() ? dockerToken.trim() : dockerTokenSaved;
      await repo.setDockerConfig({ baseUrl, authToken: nextDockerToken });
      setDockerTokenSaved(nextDockerToken);
      setDockerToken("");
      setSyncStatus(await repo.getSyncStatus());
      setMessage("Data source saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onTest() {
    noticeSource.current = "datasource";
    setBusy(true);
    setError(null);
    try {
      await repo.setMode(mode);
      const nextDockerToken = dockerToken.trim() ? dockerToken.trim() : dockerTokenSaved;
      await repo.setDockerConfig({ baseUrl, authToken: nextDockerToken });
      setDockerTokenSaved(nextDockerToken);
      setDockerToken("");
      const result = await repo.testConnection();
      if (result.ok) setMessage(result.message);
      else setError(result.message);
      setSyncStatus(await repo.getSyncStatus());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test failed");
    } finally {
      setBusy(false);
    }
  }

  async function onSync() {
    noticeSource.current = "datasource";
    setBusy(true);
    setError(null);
    try {
      await repo.setMode(mode);
      const nextDockerToken = dockerToken.trim() ? dockerToken.trim() : dockerTokenSaved;
      await repo.setDockerConfig({ baseUrl, authToken: nextDockerToken });
      setDockerTokenSaved(nextDockerToken);
      setDockerToken("");
      await jobStore.startSync(() => repo.syncNow());
      setSyncStatus(await repo.getSyncStatus());
    } catch (err) {
      if (jobStore.getState().sync.status !== "failed") {
        setError(err instanceof Error ? err.message : "Sync failed");
      }
      setSyncStatus(await repo.getSyncStatus());
    } finally {
      setBusy(false);
    }
  }

  async function onPickFolder() {
    noticeSource.current = "datasource";
    setBusy(true);
    setError(null);
    try {
      const folder = await repo.pickSafFolder();
      setFolderName(folder?.name ?? null);
      setMode("drive");
      setMessage(folder ? `Folder linked: ${folder.name}` : "No folder selected");
      setSyncStatus(await repo.getSyncStatus());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Folder pick failed");
    } finally {
      setBusy(false);
    }
  }

  async function onClearFolder() {
    noticeSource.current = "datasource";
    await repo.clearSafFolder();
    setFolderName(null);
    setMessage("Folder link cleared.");
  }

  async function onResetDemo() {
    if (!window.confirm("Delete every recipe saved in this browser? This cannot be undone."))
      return;
    await resetDemoData();
    window.location.reload();
  }

  return (
    <main className="panel settings-page">
      <div className="hero-block">
        <h1 className="page-title">Settings</h1>
        <p className="lede">
          Choose how measurements are shown, set up Thermomix options, and back up or restore your
          recipes.
        </p>
        {status("load")}
      </div>

      <SettingsTabs tabs={availableTabs} activeId={activeTab} onSelect={selectTab} />

      <div
        role="tabpanel"
        id={settingsPanelId("general")}
        aria-labelledby={settingsTabId("general")}
        className="settings-tabpanel"
        hidden={activeTab !== "general"}
      >
        {native && (
          <>
            <h2 className="section-label">Data source</h2>
            <div className="settings-grid">
              <div className="field">
                <label htmlFor="mode">Mode</label>
                <select
                  id="mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as DataSourceMode)}
                >
                  <option value="docker">Docker container (self-hosted API)</option>
                  <option value="drive">Cloud folder (SAF / Drive sync)</option>
                </select>
              </div>

              {mode === "docker" && (
                <>
                  <div className="field">
                    <label htmlFor="baseUrl">API base URL</label>
                    <input
                      id="baseUrl"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="http://192.168.1.10:8080"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="dockerToken">Auth token</label>
                    {dockerTokenSaved && (
                      <p className="meta">
                        {dockerTokenSaved.length > 4
                          ? `Saved (ends in ${dockerTokenSaved.slice(-4)})`
                          : "Saved"}
                      </p>
                    )}
                    <input
                      id="dockerToken"
                      type="password"
                      autoComplete="off"
                      value={dockerToken}
                      onChange={(e) => setDockerToken(e.target.value)}
                      placeholder={
                        dockerTokenSaved ? "Leave blank to keep the saved token" : "optional"
                      }
                    />
                  </div>
                </>
              )}

              {mode === "drive" && (
                <div className="field">
                  <label>Synced folder</label>
                  <p className="meta">
                    {folderName
                      ? `Linked: ${folderName} (stores ladlelink.json)`
                      : "No folder linked yet"}
                  </p>
                  <div className="toolbar">
                    <button
                      className="btn"
                      type="button"
                      disabled={busy}
                      onClick={() => void onPickFolder()}
                    >
                      Pick folder
                    </button>
                    {folderName && (
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => void onClearFolder()}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="toolbar settings-actions">
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => void saveDataSource()}
                >
                  Save data source
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void onTest()}
                >
                  Test connection
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  disabled={busy || syncRunning}
                  onClick={() => void onSync()}
                >
                  Sync now
                </button>
                {status("datasource")}
              </div>

              {syncJob.status !== "idle" && (
                <p
                  className={syncJob.status === "failed" ? "settings-status error" : "meta"}
                  role={syncJob.status === "failed" ? "alert" : "status"}
                  aria-live="polite"
                >
                  {syncJob.status === "running"
                    ? "Syncing…"
                    : syncJob.status === "failed"
                      ? `Sync failed${syncJob.error ? `: ${syncJob.error}` : "."}`
                      : syncJob.result
                        ? syncResultMessage(syncJob.result)
                        : ""}
                </p>
              )}

              {syncStatus && (
                <p className="meta">
                  Last sync:{" "}
                  {syncStatus.lastSyncAt
                    ? new Date(syncStatus.lastSyncAt).toLocaleString()
                    : "never"}
                  {syncStatus.pendingConflicts > 0 && (
                    <>
                      {" · "}
                      <Link to="/conflicts">{syncStatus.pendingConflicts} conflict(s)</Link>
                    </>
                  )}
                  {syncStatus.lastError && <> · Error: {syncStatus.lastError}</>}
                </p>
              )}
            </div>
          </>
        )}

        <form className="settings-grid measurement-group" onSubmit={savePrefs}>
          <fieldset className="measurement-fieldset">
            <legend className="section-label">Units and display</legend>
            <div className="measurement-subgroup">
              <h3 className="measurement-subheading">Regions</h3>
              <div className="field">
                <label htmlFor="displayRegion">Show recipes in</label>
                <select
                  id="displayRegion"
                  value={displayRegionFor(prefs)}
                  onChange={(e) => {
                    const displayRegion = e.target.value as MeasurementPrefs["displayRegion"];
                    if (!isMeasurementRegion(displayRegion)) return;
                    setPrefs({
                      ...prefs,
                      displayRegion,
                      ...legacyPrefsForRegion(displayRegion),
                    });
                  }}
                >
                  {REGION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <p className="hint">{regionHint(displayRegionFor(prefs))}</p>
              </div>

              <div className="field">
                <label htmlFor="defaultRecipeRegion">Default recipe region</label>
                <select
                  id="defaultRecipeRegion"
                  value={defaultRecipeRegionFor(prefs)}
                  onChange={(e) => {
                    const defaultRecipeRegion = e.target
                      .value as MeasurementPrefs["defaultRecipeRegion"];
                    if (!isMeasurementRegion(defaultRecipeRegion)) return;
                    setPrefs({ ...prefs, defaultRecipeRegion });
                  }}
                >
                  {REGION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <p className="hint">
                  Used for new recipes and for imports where the region can’t be detected.
                </p>
              </div>
            </div>

            <div className="measurement-subgroup">
              <h3 className="measurement-subheading">Units and temperatures</h3>
              <div className="field">
                <label htmlFor="includeKelvin">
                  <input
                    id="includeKelvin"
                    type="checkbox"
                    checked={Boolean(prefs.includeKelvin)}
                    onChange={(e) => setPrefs({ ...prefs, includeKelvin: e.target.checked })}
                  />{" "}
                  Include Kelvin when tapping temperatures
                </label>
                <p className="meta">
                  Adds a third tap: °C → °F → K. Temperatures written in K always cycle all three.
                </p>
              </div>

              <div className="field">
                <label htmlFor="dryPreferredUnit">Default dry unit</label>
                <select
                  id="dryPreferredUnit"
                  value={prefs.dryPreferredUnit}
                  onChange={(e) => setPrefs({ ...prefs, dryPreferredUnit: e.target.value })}
                >
                  <option value="none">None (as entered)</option>
                  <option value="g">g</option>
                  <option value="kg">kg</option>
                  <option value="oz">oz</option>
                  <option value="lb">lb</option>
                  <option value="cup">cup</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="wetPreferredUnit">Default wet unit</label>
                <select
                  id="wetPreferredUnit"
                  value={prefs.wetPreferredUnit}
                  onChange={(e) => setPrefs({ ...prefs, wetPreferredUnit: e.target.value })}
                >
                  <option value="none">None (as entered)</option>
                  <option value="ml">ml</option>
                  <option value="l">l</option>
                  <option value="cup">cup</option>
                  <option value="fl_oz">fl oz</option>
                  <option value="tbsp">tbsp</option>
                  <option value="tsp">tsp</option>
                  <option value="g">g</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="massSystem">Mass system</label>
                <select
                  id="massSystem"
                  value={prefs.massSystem}
                  onChange={(e) =>
                    setPrefs({
                      ...prefs,
                      massSystem: e.target.value as MeasurementPrefs["massSystem"],
                    })
                  }
                >
                  <option value="metric">Metric (g/kg)</option>
                  <option value="imperial">Imperial (oz/lb)</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="volumeSystem">Volume system</label>
                <select
                  id="volumeSystem"
                  value={prefs.volumeSystem}
                  onChange={(e) =>
                    setPrefs({
                      ...prefs,
                      volumeSystem: e.target.value as MeasurementPrefs["volumeSystem"],
                    })
                  }
                >
                  <option value="metric">Metric (ml/l)</option>
                  <option value="customary">Customary (tsp/tbsp/cup)</option>
                </select>
              </div>
            </div>
            <div className="toolbar settings-actions">
              <button className="btn" type="submit">
                Save measurement settings
              </button>
              {status("measurement")}
            </div>
          </fieldset>
        </form>

        {demo && (
          <>
            <h2 className="section-label">Demo data</h2>
            <div className="settings-grid">
              <p className="meta">
                This public demo keeps every recipe in this browser — there is no server database,
                and nothing you add is uploaded or shared. Use <strong>Export all recipes</strong>{" "}
                below to save a copy to your device.
              </p>
              <button className="btn secondary" type="button" onClick={() => void onResetDemo()}>
                Clear demo data
              </button>
            </div>
          </>
        )}

        {!native && !demo && (
          <>
            <h2 className="section-label">Server password</h2>
            <div className="settings-grid">
              <div className="field">
                <label htmlFor="token">
                  Password for your LadleLink server (only if it asks for one)
                </label>
                {token && (
                  <p className="meta">
                    {token.length > 4 ? `Saved (ends in ${token.slice(-4)})` : "Saved"}
                  </p>
                )}
                <input
                  id="token"
                  type="password"
                  autoComplete="off"
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  placeholder="optional"
                />
              </div>
              <div className="toolbar settings-actions">
                <button
                  className="btn secondary"
                  type="button"
                  onClick={() => {
                    noticeSource.current = "token";
                    if (!tokenDraft.trim()) {
                      setError("Enter a server password first.");
                      return;
                    }
                    setToken(tokenDraft.trim());
                    setTokenDraft("");
                    setMessage("Server password saved in this browser.");
                  }}
                >
                  Save server password
                </button>
                {token && (
                  <button
                    className="btn secondary"
                    type="button"
                    onClick={() => {
                      noticeSource.current = "token";
                      setToken("");
                      setTokenDraft("");
                      setMessage("Server password removed from this browser.");
                    }}
                  >
                    Remove
                  </button>
                )}
                {status("token")}
              </div>
            </div>
          </>
        )}
      </div>

      {showThermomix && (
        <div
          role="tabpanel"
          id={settingsPanelId("thermomix")}
          aria-labelledby={settingsTabId("thermomix")}
          className="settings-tabpanel"
          hidden={activeTab !== "thermomix"}
        >
          <ThermomixSettingsSection active={activeTab === "thermomix"} />
        </div>
      )}

      <div
        role="tabpanel"
        id={settingsPanelId("backup")}
        aria-labelledby={settingsTabId("backup")}
        className="settings-tabpanel"
        hidden={activeTab !== "backup"}
      >
        <h2 className="section-label">Back up and restore</h2>
        <div className="toolbar settings-actions">
          <button className="btn" type="button" onClick={() => void onExport()}>
            Export all recipes
          </button>
          <label className="btn secondary" style={{ cursor: "pointer" }}>
            Import a backup file
            <input
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onImportFile(file);
                e.target.value = "";
              }}
            />
          </label>
          {status("portability")}
        </div>

        {importReasons.length > 0 && (
          <details className="import-reasons">
            <summary>
              {importReasons.length === 1
                ? "Why 1 entry was skipped"
                : `Why ${importReasons.length} entries were skipped`}
            </summary>
            <ul>
              {importReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {showDevices && (
        <div
          role="tabpanel"
          id={settingsPanelId("devices")}
          aria-labelledby={settingsTabId("devices")}
          className="settings-tabpanel"
          hidden={activeTab !== "devices"}
        >
          <ConnectPhoneSection />
        </div>
      )}
    </main>
  );
}
