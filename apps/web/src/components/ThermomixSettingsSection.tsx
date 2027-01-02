import { useEffect, useRef, useState } from "react";
import type {
  ThermomixCustomTechnique,
  ThermomixOverride,
  ThermomixProvider,
  ThermomixProviderKeyStates,
  ThermomixReviewerSettings,
  ThermomixSecretState,
  ThermomixSettings,
} from "@ladlelink/types";
import {
  THERMOMIX_ABACUS_BASE_URL,
  THERMOMIX_ACCESSORIES,
  THERMOMIX_DEFAULT_MODELS,
  THERMOMIX_MODELS,
  THERMOMIX_PROVIDER_KEY_URLS,
  THERMOMIX_PROVIDER_LABELS,
  THERMOMIX_PROVIDERS,
  THERMOMIX_PRICE_DATE_LABEL,
  defaultThermomixAccessories,
  formatThermomixSnippet,
  orderModelFinderResult,
} from "@ladlelink/types";
import {
  deleteThermomixCustomTechnique,
  deleteThermomixOverride,
  fetchThermomixProfiles,
  testThermomixCookidoo,
  type ThermomixProfilesPayload,
} from "../lib/thermomix";
import {
  aiTestResultText,
  thermomixRequest,
  fetchThermomixSettings,
  providerKeyStatusText,
  removeThermomixSecret,
  saveThermomixSecret,
  saveThermomixSettings,
  savedProviderKeysSummary,
  testThermomixAi,
  testThermomixReviewerAi,
} from "../lib/thermomix-settings";
import { useJobsState, useJobsStore } from "../lib/jobs-context";

/** WAN-51: the reviewer always uses the converter's provider and base URL. */
function withSharedProvider(settings: ThermomixSettings): ThermomixSettings {
  return {
    ...settings,
    reviewer: {
      ...settings.reviewer,
      provider: settings.aiProvider,
      baseUrl: settings.aiBaseUrl ?? "",
    },
  };
}

const ACCESSORIES_OPEN_KEY = "ladlelink.settings.accessoriesOpen";

const COOKIDOO_WARNING =
  "Cookidoo has no public API. This uses Cookidoo's private web interface, which Vorwerk can change at any time and which may stop working without notice. Your Cookidoo login is stored on this LadleLink server. Use at your own risk.";

interface SecretControlsProps {
  idPrefix: string;
  label: string;
  state: ThermomixSecretState;
  busy: boolean;
  onSave: (value: string) => Promise<void>;
  onRemove: () => Promise<void>;
}

type TmNoticeSource = "load" | "save" | "aikey" | "reviewer" | "cookidoo";

interface ProviderKeyControlsProps {
  idPrefix: string;
  provider: ThermomixProvider;
  label: string;
  state: ThermomixSecretState | undefined;
  busy: boolean;
  onSave: (value: string) => Promise<void>;
  onRemove: () => Promise<void>;
}

function ProviderKeyControls({
  idPrefix,
  provider,
  label,
  state,
  busy,
  onSave,
  onRemove,
}: ProviderKeyControlsProps) {
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState(false);
  const providerLabel = THERMOMIX_PROVIDER_LABELS[provider];
  const saved = state?.saved === true;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    await onSave(draft);
    setDraft("");
  }

  return (
    <div className="field tm-provider-key-controls">
      <span className="field-label">{label}</span>
      <p className="meta tm-key-status">{providerKeyStatusText(provider, state)}</p>
      {saved && !confirming && (
        <div className="toolbar">
          <button
            className="btn secondary"
            type="button"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            Remove key
          </button>
        </div>
      )}
      {saved && confirming && (
        <div className="tm-key-confirm" role="group" aria-label="Remove saved key confirmation">
          <p>Remove the saved {providerLabel} key?</p>
          <div className="toolbar">
            <button
              className="btn danger"
              type="button"
              disabled={busy}
              onClick={() => {
                void onRemove().then(() => setConfirming(false));
              }}
            >
              Remove
            </button>
            <button
              className="btn secondary"
              type="button"
              disabled={busy}
              autoFocus
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <form onSubmit={(e) => void submit(e)}>
        <label htmlFor={`${idPrefix}-input`}>
          {saved ? `Replace ${providerLabel} key` : `Save ${providerLabel} key`}
        </label>
        <input
          id={`${idPrefix}-input`}
          type="password"
          autoComplete="off"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={saved ? "Enter a new key" : "Enter the API key"}
        />
        <div className="toolbar">
          <button className="btn secondary" type="submit" disabled={busy || !draft.trim()}>
            {saved ? "Replace key" : "Save key"}
          </button>
        </div>
      </form>
    </div>
  );
}

function updateProviderKeyState(
  current: ThermomixProviderKeyStates,
  provider: ThermomixProvider,
  state: ThermomixSecretState
): ThermomixProviderKeyStates {
  const next = { ...current };
  if (state.saved) next[provider] = state;
  else delete next[provider];
  return next;
}

function SecretControls({ idPrefix, label, state, busy, onSave, onRemove }: SecretControlsProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    await onSave(draft);
    setDraft("");
    setEditing(false);
  }

  if (state.saved && !editing) {
    return (
      <div className="field">
        <span className="field-label">{label}</span>
        <p className="meta">{state.last4 ? `Saved (ends in ${state.last4})` : "Saved"}</p>
        <div className="toolbar">
          <button
            className="btn secondary"
            type="button"
            disabled={busy}
            onClick={() => {
              setDraft("");
              setEditing(true);
            }}
          >
            Replace
          </button>
          <button
            className="btn secondary"
            type="button"
            disabled={busy}
            onClick={() => void onRemove()}
          >
            Remove
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="field" onSubmit={(e) => void submit(e)}>
      <label htmlFor={`${idPrefix}-input`}>{editing ? `New ${label}` : label}</label>
      <input
        id={`${idPrefix}-input`}
        type="password"
        autoComplete="off"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={editing ? "Enter a new value" : "Enter a value"}
      />
      <div className="toolbar">
        <button className="btn secondary" type="submit" disabled={busy || !draft.trim()}>
          {editing ? "Save new value" : `Save ${label}`}
        </button>
        {editing && (
          <button
            className="btn secondary"
            type="button"
            disabled={busy}
            onClick={() => {
              setDraft("");
              setEditing(false);
            }}
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

export function ThermomixSettingsSection() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<ThermomixSettings | null>(null);
  const [aiKeys, setAiKeys] = useState<ThermomixProviderKeyStates>({});
  const [reviewerKeys, setReviewerKeys] = useState<ThermomixProviderKeyStates>({});
  const [cookidooPassword, setCookidooPassword] = useState<ThermomixSecretState>({
    saved: false,
  });
  const [notice, setNotice] = useState<{
    source: TmNoticeSource;
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const noticeSource = useRef<TmNoticeSource>("save");
  const setMessage = (text: string | null, source: TmNoticeSource = noticeSource.current) =>
    setNotice(text === null ? null : { source, kind: "success", text });
  const setError = (text: string | null, source: TmNoticeSource = noticeSource.current) =>
    setNotice(text === null ? null : { source, kind: "error", text });
  const status = (source: TmNoticeSource) =>
    notice && notice.source === source ? (
      <p
        className={`settings-status ${notice.kind}`}
        role={notice.kind === "error" ? "alert" : "status"}
      >
        {notice.text}
      </p>
    ) : null;
  const jobStore = useJobsStore();
  const jobs = useJobsState();
  const finderJob = jobs.finder;
  const finderRunning = finderJob.status === "running";
  const finderResult =
    finderJob.status === "done" && finderJob.result
      ? orderModelFinderResult(finderJob.result)
      : null;
  const finderJobError = finderJob.status === "failed" ? finderJob.error : null;
  const [aiTesting, setAiTesting] = useState(false);
  const [finderBusy, setFinderBusy] = useState(false);
  const [finderError, setFinderError] = useState<string | null>(null);
  const [finderEstimate, setFinderEstimate] = useState<{
    estimatedCostUsd: number | null;
    calls: number;
    recipes: number;
    pairs: Array<{ converter: string; reviewer: string }>;
  } | null>(null);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [reviewerTesting, setReviewerTesting] = useState(false);
  const [reviewerTestResult, setReviewerTestResult] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [cookidooTesting, setCookidooTesting] = useState(false);
  const [cookidooTestResult, setCookidooTestResult] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [profiles, setProfiles] = useState<ThermomixProfilesPayload | null>(null);
  const [profilesLoading, setProfilesLoading] = useState(false);
  const [learnMessage, setLearnMessage] = useState<string | null>(null);
  const [learnError, setLearnError] = useState<string | null>(null);
  const [accessoriesOpen, setAccessoriesOpen] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(ACCESSORIES_OPEN_KEY) === "open";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetchThermomixSettings();
        const {
          aiApiKey: _aiApiKey,
          aiProviderKeys,
          cookidooPassword: password,
          reviewerApiKey: _reviewerApiKey,
          reviewerProviderKeys,
          ...nonSecret
        } = response;
        void _aiApiKey;
        void _reviewerApiKey;
        setSettings(nonSecret);
        setAiKeys(aiProviderKeys);
        setCookidooPassword(password);
        setReviewerKeys(reviewerProviderKeys);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load Thermomix settings.", "load");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const accessorySelectedCount = settings
    ? THERMOMIX_ACCESSORIES.filter(
        (accessory) =>
          accessory.models.includes(settings.defaultModel) &&
          (settings.accessories?.[accessory.id] ?? accessory.kind === "standard")
      ).length
    : 0;
  const enabled = settings?.enabled === true;
  useEffect(() => {
    if (!enabled) {
      setProfiles(null);
      setProfilesLoading(false);
      return;
    }
    let cancelled = false;
    setProfilesLoading(true);
    setLearnError(null);
    fetchThermomixProfiles()
      .then((loaded) => {
        if (cancelled) return;
        setProfiles(loaded);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLearnError(err instanceof Error ? err.message : "Could not load learned techniques.");
      })
      .finally(() => {
        if (!cancelled) setProfilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  function patch(next: Partial<ThermomixSettings>) {
    setSettings((current) => (current ? { ...current, ...next } : current));
  }

  function onProviderChange(provider: ThermomixProvider) {
    setAiTestResult(null);
    setSettings((current) => {
      if (!current || current.aiProvider === provider) return current;
      const next: ThermomixSettings = {
        ...current,
        aiProvider: provider,
        aiModel: THERMOMIX_DEFAULT_MODELS[provider],
      };
      if (provider === "abacus") {
        next.aiBaseUrl =
          current.aiProvider === "abacus" && current.aiBaseUrl
            ? current.aiBaseUrl
            : THERMOMIX_ABACUS_BASE_URL;
      } else if (provider === "openai-compatible") {
        next.aiBaseUrl = current.aiProvider === "openai-compatible" ? current.aiBaseUrl : "";
      } else {
        next.aiBaseUrl = "";
      }
      // WAN-51: the reviewer shares the converter's provider and base URL.
      next.reviewer = {
        ...current.reviewer,
        provider,
        baseUrl: next.aiBaseUrl ?? "",
        model: THERMOMIX_DEFAULT_MODELS[provider],
      };
      return next;
    });
  }

  function updateReviewer(patchValue: Partial<ThermomixReviewerSettings>) {
    setReviewerTestResult(null);
    setSettings((current) =>
      current ? { ...current, reviewer: { ...current.reviewer, ...patchValue } } : current
    );
  }

  async function onSave() {
    noticeSource.current = "save";
    if (!settings) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    setAiTestResult(null);
    setReviewerTestResult(null);
    try {
      const response = await saveThermomixSettings(withSharedProvider(settings));
      const {
        aiApiKey: _aiApiKey,
        aiProviderKeys,
        cookidooPassword: password,
        reviewerApiKey: _reviewerApiKey,
        reviewerProviderKeys,
        ...nonSecret
      } = response;
      void _aiApiKey;
      void _reviewerApiKey;
      setSettings(nonSecret);
      setAiKeys(aiProviderKeys);
      setCookidooPassword(password);
      setReviewerKeys(reviewerProviderKeys);
      setMessage("Thermomix settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onSaveAiKey(provider: ThermomixProvider, value: string) {
    noticeSource.current = "aikey";
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const state = await saveThermomixSecret("ai-key", value, provider);
      setAiKeys((current) => updateProviderKeyState(current, provider, state));
      setAiTestResult(null);
      setMessage(`${THERMOMIX_PROVIDER_LABELS[provider]} AI API key saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the AI API key.");
    } finally {
      setBusy(false);
    }
  }

  async function onRemoveAiKey(provider: ThermomixProvider) {
    noticeSource.current = "aikey";
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const state = await removeThermomixSecret("ai-key", provider);
      setAiKeys((current) => updateProviderKeyState(current, provider, state));
      setAiTestResult(null);
      setMessage(`${THERMOMIX_PROVIDER_LABELS[provider]} AI API key removed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the AI API key.");
    } finally {
      setBusy(false);
    }
  }

  async function onSaveCookidooPassword(value: string) {
    noticeSource.current = "cookidoo";
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      setCookidooPassword(await saveThermomixSecret("cookidoo-password", value));
      setMessage("Cookidoo password saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the Cookidoo password.");
    } finally {
      setBusy(false);
    }
  }

  async function onRemoveCookidooPassword() {
    noticeSource.current = "cookidoo";
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      setCookidooPassword(await removeThermomixSecret("cookidoo-password"));
      setMessage("Cookidoo password removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the Cookidoo password.");
    } finally {
      setBusy(false);
    }
  }

  async function onEstimateModels() {
    setFinderBusy(true);
    setFinderError(null);
    try {
      const estimate = await thermomixRequest<{
        estimatedCostUsd: number | null;
        calls: number;
        recipes: number;
        pairs: Array<{ converter: string; reviewer: string }>;
      }>("/api/thermomix/models/estimate", { method: "POST", body: "{}" });
      setFinderEstimate(estimate);
    } catch (err) {
      setFinderError(err instanceof Error ? err.message : "Could not estimate the model test.");
    } finally {
      setFinderBusy(false);
    }
  }

  function onFindModels() {
    setFinderError(null);
    setFinderEstimate(null);
    void jobStore.startModelFinder();
  }

  async function onTestAi() {
    if (!settings) return;
    const provider = settings.aiProvider;
    const model = settings.aiModel;
    setBusy(true);
    setAiTesting(true);
    setAiTestResult(null);
    setMessage(null);
    setError(null);
    try {
      const result = await testThermomixAi({
        aiProvider: provider,
        aiModel: model,
        aiBaseUrl: settings.aiBaseUrl ?? "",
      });
      setAiTestResult({ ok: result.ok, text: aiTestResultText(result) });
    } catch (err) {
      setAiTestResult({
        ok: false,
        text: `${err instanceof Error ? err.message : "AI connection test failed."} — ${provider}/${model}`,
      });
    } finally {
      setAiTesting(false);
      setBusy(false);
    }
  }

  async function onSaveReviewerAiKey(provider: ThermomixProvider, value: string) {
    noticeSource.current = "reviewer";
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const state = await saveThermomixSecret("reviewer-api-key", value, provider);
      setReviewerKeys((current) => updateProviderKeyState(current, provider, state));
      setReviewerTestResult(null);
      setMessage(`${THERMOMIX_PROVIDER_LABELS[provider]} reviewer AI API key saved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the reviewer AI API key.");
    } finally {
      setBusy(false);
    }
  }

  async function onRemoveReviewerAiKey(provider: ThermomixProvider) {
    noticeSource.current = "reviewer";
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const state = await removeThermomixSecret("reviewer-api-key", provider);
      setReviewerKeys((current) => updateProviderKeyState(current, provider, state));
      setReviewerTestResult(null);
      setMessage(`${THERMOMIX_PROVIDER_LABELS[provider]} reviewer AI API key removed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the reviewer AI API key.");
    } finally {
      setBusy(false);
    }
  }

  async function onTestReviewer() {
    if (!settings) return;
    const { provider, model } = settings.reviewer;
    setBusy(true);
    setReviewerTesting(true);
    setReviewerTestResult(null);
    setMessage(null);
    setError(null);
    try {
      const result = await testThermomixReviewerAi(settings.reviewer);
      setReviewerTestResult({ ok: result.ok, text: aiTestResultText(result) });
    } catch (err) {
      setReviewerTestResult({
        ok: false,
        text: `${err instanceof Error ? err.message : "Reviewer connection test failed."} — ${provider}/${model}`,
      });
    } finally {
      setReviewerTesting(false);
      setBusy(false);
    }
  }

  async function onTestCookidoo() {
    if (!settings) return;
    setBusy(true);
    setCookidooTesting(true);
    setCookidooTestResult(null);
    setMessage(null);
    setError(null);
    try {
      // Save what is on screen first, so a ticked "Enable Cookidoo" box or a newly
      // typed email is never treated as off or missing by the server.
      try {
        const response = await saveThermomixSettings(withSharedProvider(settings));
        const {
          aiApiKey: _aiApiKey,
          aiProviderKeys,
          cookidooPassword: password,
          reviewerApiKey: _reviewerApiKey,
          reviewerProviderKeys,
          ...nonSecret
        } = response;
        void _aiApiKey;
        void _reviewerApiKey;
        setSettings(nonSecret);
        setAiKeys(aiProviderKeys);
        setCookidooPassword(password);
        setReviewerKeys(reviewerProviderKeys);
      } catch (err) {
        setCookidooTestResult({
          ok: false,
          text:
            "Could not save the Cookidoo settings before testing. " +
            (err instanceof Error ? err.message : "Save failed."),
        });
        return;
      }
      const result = await testThermomixCookidoo();
      setCookidooTestResult({
        ok: result.ok,
        text: result.message || (result.ok ? "Cookidoo login works." : "Cookidoo login failed."),
      });
    } catch (err) {
      setCookidooTestResult({
        ok: false,
        text: err instanceof Error ? err.message : "Cookidoo login test failed.",
      });
    } finally {
      setCookidooTesting(false);
      setBusy(false);
    }
  }

  function techniqueName(techniqueId: string): string {
    return (
      profiles?.techniques.find((technique) => technique.id === techniqueId)?.label ?? techniqueId
    );
  }

  async function onRemoveOverride(override: ThermomixOverride) {
    setLearnMessage(null);
    setLearnError(null);
    try {
      const result = await deleteThermomixOverride(override.techniqueId, override.model);
      setProfiles((current) =>
        current
          ? {
              ...current,
              libraryVersion: result.libraryVersion,
              overrides: current.overrides.filter(
                (item) =>
                  !(item.techniqueId === override.techniqueId && item.model === override.model)
              ),
            }
          : current
      );
      setLearnMessage(
        `Override for “${techniqueName(override.techniqueId)}” on ${override.model} removed.`
      );
    } catch (err) {
      setLearnError(err instanceof Error ? err.message : "Could not remove the override.");
    }
  }

  async function onRemoveCustomTechnique(technique: ThermomixCustomTechnique) {
    setLearnMessage(null);
    setLearnError(null);
    try {
      const result = await deleteThermomixCustomTechnique(technique.id);
      setProfiles((current) => {
        if (!current) return current;
        const nextSettings = { ...current.techniqueSettings };
        delete nextSettings[technique.id];
        return {
          ...current,
          libraryVersion: result.libraryVersion,
          customTechniques: current.customTechniques.filter((item) => item.id !== technique.id),
          techniques: current.techniques.filter((item) => item.id !== technique.id),
          techniqueSettings: nextSettings,
        };
      });
      setLearnMessage(`Custom technique “${technique.label}” removed.`);
    } catch (err) {
      setLearnError(err instanceof Error ? err.message : "Could not remove the custom technique.");
    }
  }

  return (
    <>
      <h2 className="section-label">Thermomix and accessories</h2>
      {loading ? (
        <p className="meta">Loading Thermomix settings…</p>
      ) : !settings ? (
        status("load")
      ) : (
        <div className="settings-grid tm-settings">
          <div className="field">
            <label htmlFor="thermomix-enabled">
              <input
                id="thermomix-enabled"
                type="checkbox"
                checked={settings.enabled}
                onChange={(e) => patch({ enabled: e.target.checked })}
              />{" "}
              Show Thermomix options
            </label>
            <p className="hint">Shows Thermomix conversion options in the full self-hosted app.</p>
          </div>

          {settings.enabled && (
            <>
              <div className="tm-settings-card tm-thermomix-card">
                <div className="field">
                  <label htmlFor="thermomix-default-model">Default Thermomix model</label>
                  <select
                    id="thermomix-default-model"
                    value={settings.defaultModel}
                    onChange={(e) => {
                      const defaultModel = e.target.value as ThermomixSettings["defaultModel"];
                      setAiTestResult(null);
                      patch({
                        defaultModel,
                        accessories: defaultThermomixAccessories(defaultModel),
                      });
                    }}
                  >
                    {THERMOMIX_MODELS.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field tm-accessories-fieldset">
                  <button
                    type="button"
                    className="tm-collapse-toggle"
                    id="thermomix-accessories-toggle"
                    aria-expanded={accessoriesOpen}
                    aria-controls="thermomix-accessories-panel"
                    onClick={() => {
                      const next = !accessoriesOpen;
                      setAccessoriesOpen(next);
                      try {
                        sessionStorage.setItem(ACCESSORIES_OPEN_KEY, next ? "open" : "closed");
                      } catch {
                        // Session storage can be unavailable; the state still lasts while the page is open.
                      }
                    }}
                  >
                    <span className="tm-collapse-chevron" aria-hidden="true">
                      {accessoriesOpen ? "▾" : "▸"}
                    </span>
                    <span className="tm-collapse-label">Accessories I own</span>
                    {!accessoriesOpen && (
                      <span className="tm-collapse-summary">{accessorySelectedCount} selected</span>
                    )}
                  </button>
                  <div
                    id="thermomix-accessories-panel"
                    role="group"
                    aria-labelledby="thermomix-accessories-toggle"
                    hidden={!accessoriesOpen}
                    className="tm-accessories-panel"
                  >
                    <p className="hint">
                      Turn off any part you don’t have. Conversion only uses parts that are on.
                    </p>
                    <ul className="tm-accessories-list">
                      {THERMOMIX_ACCESSORIES.filter((accessory) =>
                        accessory.models.includes(settings.defaultModel)
                      ).map((accessory) => {
                        const id = `thermomix-accessory-${accessory.id}`;
                        const checked =
                          settings.accessories?.[accessory.id] ?? accessory.kind === "standard";
                        return (
                          <li key={accessory.id}>
                            <label htmlFor={id} className="tm-accessory-toggle">
                              <input
                                id={id}
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  setAiTestResult(null);
                                  setSettings((current) =>
                                    current
                                      ? {
                                          ...current,
                                          accessories: {
                                            ...current.accessories,
                                            [accessory.id]: e.target.checked,
                                          },
                                        }
                                      : current
                                  );
                                }}
                              />
                              <span>
                                {accessory.label}
                                <span className="tm-accessory-kind">
                                  {accessory.kind === "standard" ? "Standard" : "Optional extra"}
                                </span>
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              </div>

              <h2 className="section-label">AI provider and models</h2>
              <div className="tm-settings-card tm-ai-card">
                <div className="field">
                  <label htmlFor="thermomix-provider">AI provider</label>
                  <select
                    id="thermomix-provider"
                    value={settings.aiProvider}
                    onChange={(e) => onProviderChange(e.target.value as ThermomixProvider)}
                  >
                    {THERMOMIX_PROVIDERS.map((provider) => (
                      <option key={provider} value={provider}>
                        {THERMOMIX_PROVIDER_LABELS[provider]}
                      </option>
                    ))}
                  </select>
                  <p className="hint">
                    Used by the converter and the reviewer.
                    {settings.aiProvider === "abacus"
                      ? " Use a pinned model such as gpt-4o-mini, not the route-llm auto-router."
                      : ""}
                  </p>
                  {THERMOMIX_PROVIDER_KEY_URLS[settings.aiProvider] && (
                    <p className="hint tm-provider-key">
                      <a
                        href={THERMOMIX_PROVIDER_KEY_URLS[settings.aiProvider]}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Get a ${THERMOMIX_PROVIDER_LABELS[settings.aiProvider]} API key`}
                      >
                        Get a key
                      </a>
                    </p>
                  )}
                </div>

                <div className="tm-model-finder">
                  <h3 className="tm-settings-heading">Find best models</h3>
                  <p className="hint">
                    Compares candidate models using the saved key for the selected provider. Nothing
                    is saved until you press Save.
                  </p>
                  <button
                    className="btn"
                    type="button"
                    disabled={finderBusy || finderRunning}
                    onClick={() => void onEstimateModels()}
                  >
                    {finderRunning ? "Finding best models…" : "Find best models"}
                  </button>
                  {finderEstimate && (
                    <div className="tm-model-finder-confirm">
                      <p>
                        This runs {finderEstimate.calls} AI calls across{" "}
                        {finderEstimate.pairs.length} model pairs and {finderEstimate.recipes}{" "}
                        recipes.
                        {finderEstimate.estimatedCostUsd !== null
                          ? ` Estimated cost about $${finderEstimate.estimatedCostUsd.toFixed(4)}.`
                          : " Cost depends on your provider."}
                      </p>
                      <p className="hint tm-model-finder-prices">{THERMOMIX_PRICE_DATE_LABEL}</p>
                      <button
                        className="btn"
                        type="button"
                        disabled={finderBusy || finderRunning}
                        onClick={() => void onFindModels()}
                      >
                        Confirm and run
                      </button>
                      <button
                        className="btn"
                        type="button"
                        disabled={finderBusy || finderRunning}
                        onClick={() => setFinderEstimate(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {finderRunning && (
                    <p className="hint tm-model-finder-progress" role="status" aria-live="polite">
                      Finding best models…
                      {finderJob.progress && finderJob.progress.total > 0
                        ? ` (${finderJob.progress.completed} of ${finderJob.progress.total})`
                        : ""}
                    </p>
                  )}
                  {finderError && <p role="alert">{finderError}</p>}
                  {finderJobError && (
                    <p role="alert">{finderJobError || "Could not compare models."}</p>
                  )}
                  {finderResult && (
                    <div className="tm-model-finder-results">
                      <table>
                        <thead>
                          <tr>
                            <th>Converter</th>
                            <th>Reviewer</th>
                            <th>Quality score</th>
                            <th>Cost</th>
                            <th>Time</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {finderResult.rows.map((row) => (
                            <tr key={`${row.converter}|${row.reviewer}`}>
                              <td data-label="Converter">{row.converter}</td>
                              <td data-label="Reviewer">{row.reviewer}</td>
                              <td data-label="Quality score">{row.qualityScore}</td>
                              <td data-label="Cost">
                                {row.costUsd === null ? "—" : `$${row.costUsd.toFixed(4)}`}
                              </td>
                              <td data-label="Time">{row.seconds.toFixed(1)} s</td>
                              <td>
                                <button
                                  className="btn"
                                  type="button"
                                  onClick={() =>
                                    patch({
                                      aiModel: row.converter,
                                      reviewer: { ...settings.reviewer, model: row.reviewer },
                                    })
                                  }
                                >
                                  Use this pair
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {finderResult.recommended && (
                        <p className="hint">
                          Best result: {finderResult.recommended.converter} with reviewer{" "}
                          {finderResult.recommended.reviewer}. Choose Use this pair, then Save
                          Thermomix settings.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="thermomix-ai-model">Converter model</label>
                  <input
                    id="thermomix-ai-model"
                    value={settings.aiModel}
                    onChange={(e) => {
                      setAiTestResult(null);
                      patch({ aiModel: e.target.value });
                    }}
                  />
                </div>

                <div className="field tm-reviewer-inline">
                  <label htmlFor="thermomix-reviewer-enabled">
                    <input
                      id="thermomix-reviewer-enabled"
                      type="checkbox"
                      checked={settings.reviewer.enabled}
                      onChange={(e) => updateReviewer({ enabled: e.target.checked })}
                    />{" "}
                    Review conversions with a second model
                  </label>
                  <p className="hint">
                    After conversion, a second model checks the draft and suggests corrections. The
                    final settings are shown in review.
                  </p>
                </div>

                {settings.reviewer.enabled && (
                  <div className="field">
                    <label htmlFor="thermomix-reviewer-model">Reviewer model</label>
                    <input
                      id="thermomix-reviewer-model"
                      value={settings.reviewer.model}
                      onChange={(e) => updateReviewer({ model: e.target.value })}
                    />
                  </div>
                )}

                {(settings.aiProvider === "abacus" ||
                  settings.aiProvider === "openai-compatible") && (
                  <div className="field">
                    <label htmlFor="thermomix-base-url">
                      Base URL
                      {settings.aiProvider === "openai-compatible" ? " (required)" : " (optional)"}
                    </label>
                    <input
                      id="thermomix-base-url"
                      value={settings.aiBaseUrl ?? ""}
                      onChange={(e) => {
                        setAiTestResult(null);
                        const aiBaseUrl = e.target.value;
                        setSettings((current) =>
                          current
                            ? {
                                ...current,
                                aiBaseUrl,
                                reviewer: { ...current.reviewer, baseUrl: aiBaseUrl },
                              }
                            : current
                        );
                      }}
                      placeholder={
                        settings.aiProvider === "abacus"
                          ? THERMOMIX_ABACUS_BASE_URL
                          : "http://localhost:11434/v1"
                      }
                    />
                    {settings.aiProvider === "abacus" && (
                      <p className="hint">
                        Leave blank for the preset URL. Enterprise workspaces can enter their own
                        https://&lt;workspace&gt;.abacus.ai/v1 address.
                      </p>
                    )}
                  </div>
                )}

                <p className="hint tm-key-summary">{savedProviderKeysSummary(aiKeys)}</p>
                <ProviderKeyControls
                  key={settings.aiProvider}
                  idPrefix="thermomix-ai-key"
                  provider={settings.aiProvider}
                  label="AI API key"
                  state={aiKeys[settings.aiProvider]}
                  busy={busy}
                  onSave={(value) => onSaveAiKey(settings.aiProvider, value)}
                  onRemove={() => onRemoveAiKey(settings.aiProvider)}
                />
                {status("aikey")}

                {settings.reviewer.enabled && (
                  <>
                    <fieldset className="field tm-reviewer-key-choice">
                      <legend className="field-label">Reviewer key</legend>
                      <label htmlFor="thermomix-reviewer-use-main-key">
                        <input
                          id="thermomix-reviewer-use-main-key"
                          type="radio"
                          name="thermomix-reviewer-key"
                          checked={settings.reviewer.useMainKey}
                          onChange={() => updateReviewer({ useMainKey: true })}
                        />
                        <span>Use the main provider’s saved key</span>
                      </label>
                      <label htmlFor="thermomix-reviewer-use-own-key">
                        <input
                          id="thermomix-reviewer-use-own-key"
                          type="radio"
                          name="thermomix-reviewer-key"
                          checked={!settings.reviewer.useMainKey}
                          onChange={() => updateReviewer({ useMainKey: false })}
                        />
                        <span>Use its own key</span>
                      </label>
                    </fieldset>

                    {!settings.reviewer.useMainKey && (
                      <>
                        <p className="hint tm-key-summary">
                          {savedProviderKeysSummary(reviewerKeys, "Reviewer keys saved for")}
                        </p>
                        <ProviderKeyControls
                          key={settings.reviewer.provider}
                          idPrefix="thermomix-reviewer-ai-key"
                          provider={settings.reviewer.provider}
                          label="Reviewer AI API key"
                          state={reviewerKeys[settings.reviewer.provider]}
                          busy={busy}
                          onSave={(value) => onSaveReviewerAiKey(settings.reviewer.provider, value)}
                          onRemove={() => onRemoveReviewerAiKey(settings.reviewer.provider)}
                        />
                      </>
                    )}
                    {status("reviewer")}

                    <div className="toolbar tm-inline-actions">
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => void onTestReviewer()}
                      >
                        {reviewerTesting ? "Testing…" : "Test reviewer connection"}
                      </button>
                    </div>
                    <p
                      className={`tm-test-result${reviewerTesting ? "" : reviewerTestResult ? (reviewerTestResult.ok ? " success" : " error") : ""}`}
                      role="status"
                      aria-live="polite"
                    >
                      {reviewerTesting ? "Testing…" : (reviewerTestResult?.text ?? "")}
                    </p>
                  </>
                )}
              </div>

              <details className="tm-settings-card tm-advanced">
                <summary className="tm-settings-heading">Cookidoo (optional)</summary>
                <div className="field">
                  <label htmlFor="thermomix-cookidoo-enabled">
                    <input
                      id="thermomix-cookidoo-enabled"
                      type="checkbox"
                      checked={settings.cookidooEnabled}
                      onChange={(e) => patch({ cookidooEnabled: e.target.checked })}
                    />{" "}
                    Enable Cookidoo (optional)
                  </label>
                  <p className="settings-warning">{COOKIDOO_WARNING}</p>
                </div>

                {settings.cookidooEnabled && (
                  <>
                    <div className="field">
                      <label htmlFor="thermomix-cookidoo-email">Cookidoo email</label>
                      <input
                        id="thermomix-cookidoo-email"
                        type="email"
                        autoComplete="off"
                        value={settings.cookidooEmail ?? ""}
                        onChange={(e) => patch({ cookidooEmail: e.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="thermomix-cookidoo-country">Cookidoo country</label>
                      <input
                        id="thermomix-cookidoo-country"
                        value={settings.cookidooCountry}
                        onChange={(e) => patch({ cookidooCountry: e.target.value })}
                        placeholder="au"
                      />
                      <p className="hint">Australia uses au and en-AU.</p>
                    </div>
                    <div className="field">
                      <label htmlFor="thermomix-cookidoo-language">Cookidoo language</label>
                      <input
                        id="thermomix-cookidoo-language"
                        value={settings.cookidooLanguage}
                        onChange={(e) => patch({ cookidooLanguage: e.target.value })}
                        placeholder="en-AU"
                      />
                    </div>
                    <SecretControls
                      idPrefix="thermomix-cookidoo-password"
                      label="Cookidoo password"
                      state={cookidooPassword}
                      busy={busy}
                      onSave={onSaveCookidooPassword}
                      onRemove={onRemoveCookidooPassword}
                    />
                    {status("cookidoo")}
                    <div className="toolbar">
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => void onTestCookidoo()}
                      >
                        {cookidooTesting ? "Testing…" : "Test Cookidoo login"}
                      </button>
                    </div>
                    <p
                      className={`tm-test-result${cookidooTesting ? "" : cookidooTestResult ? (cookidooTestResult.ok ? " success" : " error") : ""}`}
                      role="status"
                      aria-live="polite"
                    >
                      {cookidooTesting ? "Testing…" : (cookidooTestResult?.text ?? "")}
                    </p>
                  </>
                )}
              </details>
            </>
          )}

          {settings.enabled && (
            <>
              <div className="toolbar settings-actions tm-save-row">
                <button className="btn" type="button" disabled={busy} onClick={() => void onSave()}>
                  Save Thermomix settings
                </button>
                <button
                  className="btn secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => void onTestAi()}
                >
                  {aiTesting ? "Testing…" : "Test AI connection"}
                </button>
                {status("save")}
              </div>
              <p
                className={`tm-test-result${aiTesting ? "" : aiTestResult ? (aiTestResult.ok ? " success" : " error") : ""}`}
                role="status"
                aria-live="polite"
                hidden={!aiTesting && !aiTestResult}
              >
                {aiTesting ? "Testing…" : (aiTestResult?.text ?? "")}
              </p>
            </>
          )}

          {settings.enabled && (
            <details className="tm-settings-card thermomix-learned tm-advanced">
              <summary className="tm-settings-heading">Learned techniques (advanced)</summary>
              <p className="hint">
                Overrides and custom techniques from review apply to future conversions and change
                the library version.
              </p>
              {profilesLoading ? (
                <p className="meta">Loading learned techniques…</p>
              ) : profiles ? (
                <>
                  {profiles.overrides.length === 0 && profiles.customTechniques.length === 0 && (
                    <p className="meta">No learned overrides or custom techniques yet.</p>
                  )}
                  {profiles.overrides.length > 0 && (
                    <>
                      <h3 className="field-label">Overrides</h3>
                      <ul className="learned-list">
                        {profiles.overrides.map((override) => (
                          <li key={`${override.techniqueId}-${override.model}`}>
                            <span>
                              {techniqueName(override.techniqueId)} · {override.model} ·{" "}
                              {formatThermomixSnippet(override.settings) || "No settings"}
                            </span>
                            <button
                              className="btn secondary btn-compact"
                              type="button"
                              aria-label={`Remove override for ${techniqueName(override.techniqueId)} on ${override.model}`}
                              onClick={() => void onRemoveOverride(override)}
                            >
                              Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {profiles.customTechniques.length > 0 && (
                    <>
                      <h3 className="field-label">Custom techniques</h3>
                      <ul className="learned-list">
                        {profiles.customTechniques.map((technique) => (
                          <li key={technique.id}>
                            <span>
                              {technique.label} · {technique.models.join(", ")} ·{" "}
                              {formatThermomixSnippet(
                                technique.settings[technique.models[0] ?? "TM7"] ?? {}
                              ) || "No settings"}
                            </span>
                            <button
                              className="btn secondary btn-compact"
                              type="button"
                              aria-label={`Remove custom technique ${technique.label}`}
                              onClick={() => void onRemoveCustomTechnique(technique)}
                            >
                              Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  <p className="meta">Library version: {profiles.libraryVersion}</p>
                </>
              ) : null}
              {learnMessage && <p className="success">{learnMessage}</p>}
              {learnError && <p className="error">{learnError}</p>}
            </details>
          )}

          {!settings.enabled && (
            <div className="toolbar settings-actions">
              <button className="btn" type="button" disabled={busy} onClick={() => void onSave()}>
                Save Thermomix settings
              </button>
              {status("save")}
            </div>
          )}

          {status("load")}
        </div>
      )}
    </>
  );
}
