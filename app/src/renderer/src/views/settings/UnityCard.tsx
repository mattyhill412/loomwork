// unity-settings: "Unity" in Settings. Time limits per Unity run (empty uses the default) and whether PlayMode tests
// run in a second copy at the same time as EditMode.
import { useEffect, useState, type ReactElement } from "react";
import "./settings.css";
import { UNITY_TIMEOUT_DEFAULTS, unityTimeoutError, type UnitySettings, type UnityTimeoutKind } from "@shared/wave10";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";
import { UNITY_JOB_WORKER_CHOICES, jobWorkersOf, type UnityLightSettings } from "@shared/wave13"; // unity-light
import { PRODUCT_NAME } from "@shared/wave14";

const FIELDS: { key: UnityTimeoutKind; label: string }[] = [
  { key: "compile", label: "Compile check" },
  { key: "tests", label: "Tests (per platform)" },
  { key: "build", label: "Build" },
];

type Texts = Record<UnityTimeoutKind, string>;
const EMPTY: Texts = { compile: "", tests: "", build: "" };
const textsOf = (s: UnitySettings): Texts => ({
  compile: s.timeoutMinutes.compile?.toString() ?? "",
  tests: s.timeoutMinutes.tests?.toString() ?? "",
  build: s.timeoutMinutes.build?.toString() ?? "",
});
const minutesOf = (t: Texts): UnitySettings["timeoutMinutes"] => ({
  compile: t.compile.trim() ? Number(t.compile.trim()) : null,
  tests: t.tests.trim() ? Number(t.tests.trim()) : null,
  build: t.build.trim() ? Number(t.build.trim()) : null,
});

export function UnityCard(): ReactElement {
  if (useIsMac())
    return (
      <div className="setting" data-testid="unity-settings">
        <h3>Unity</h3>
        <UnityOnMacNote />
      </div>
    );
  return <UnitySettingsCard />;
}

function UnitySettingsCard(): ReactElement {
  const [saved, setSaved] = useState<UnitySettings>({ timeoutMinutes: { compile: null, tests: null, build: null }, parallelTests: true });
  const [texts, setTexts] = useState<Texts>(EMPTY);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // unity-light: lower priority and Unity's thread limit, loaded and saved on their own channels.
  const [light, setLight] = useState<UnityLightSettings>({ lowPriority: true, jobWorkers: null });

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.unitySettingsGet) return;
    let live = true;
    api.unitySettingsGet().then(
      (s) => {
        if (!live || !s) return;
        setSaved(s);
        setTexts(textsOf(s));
      },
      () => {},
    );
    api.unityLightGet?.().then(
      (l) => {
        if (live && l) setLight(l);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  const saveLight = async (next: UnityLightSettings, done: string): Promise<void> => {
    setError(null);
    setNote(null);
    setBusy(true);
    try {
      setLight(await window.greenlight.unityLightSave(next));
      setNote(done);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const errors = Object.fromEntries(FIELDS.map(({ key }) => [key, unityTimeoutError(texts[key])])) as Record<UnityTimeoutKind, string | null>;
  const invalid = FIELDS.some(({ key }) => errors[key]);
  const dirty = FIELDS.some(({ key }) => texts[key].trim() !== textsOf(saved)[key]);

  const save = async (next: UnitySettings, done: string, keepTyping = false): Promise<void> => {
    setError(null);
    setNote(null);
    setBusy(true);
    try {
      const s = await window.greenlight.unitySettingsSave(next);
      setSaved(s);
      if (!keepTyping) setTexts(textsOf(s));
      setNote(done);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setting" data-testid="unity-settings">
      <h3>Unity</h3>
      <p>If Unity takes longer than this, {PRODUCT_NAME} stops it and tells you.</p>
      <div className="worker-limits">
        {FIELDS.map(({ key, label }) => (
          <div key={key}>
            <label>
              <span>{label} (minutes)</span>
              <input
                type="text"
                inputMode="numeric"
                aria-label={label}
                aria-invalid={errors[key] ? true : undefined}
                placeholder={String(UNITY_TIMEOUT_DEFAULTS[key])}
                value={texts[key]}
                style={{ width: 72 }}
                onChange={(e) => {
                  setNote(null);
                  setTexts({ ...texts, [key]: e.target.value });
                }}
              />
            </label>
            {errors[key] ? (
              <span className="error small" role="alert" data-testid={`unity-timeout-error-${key}`}>
                {errors[key]}
              </span>
            ) : null}
          </div>
        ))}
        <span className="muted small">Leave a box empty to use the default shown in it.</span>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button
            type="button"
            className="btn primary"
            disabled={busy || invalid || !dirty}
            onClick={() => void save({ ...saved, timeoutMinutes: minutesOf(texts) }, "Time limits saved.")}
          >
            Save
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void save({ ...saved, timeoutMinutes: { compile: null, tests: null, build: null } }, "Time limits are back to the defaults.")}
          >
            Reset to defaults
          </button>
          {note ? <span className="saved">{note}</span> : null}
        </div>
        <label>
          <span>
            Run PlayMode tests in a second copy at the same time
            <br />
            <span className="muted small">Faster merges, but uses about twice the memory. Turn off if your PC struggles.</span>
          </span>
          <input
            type="checkbox"
            aria-label="Run PlayMode tests in a second copy at the same time"
            checked={saved.parallelTests}
            disabled={busy}
            onChange={(e) => void save({ ...saved, parallelTests: e.target.checked }, e.target.checked ? "Second copy on." : "Second copy off.", true)}
          />
        </label>
        <label>
          <span>Run Unity and workers at lower priority (keeps your PC responsive)</span>
          <input
            type="checkbox"
            aria-label="Run Unity and workers at lower priority"
            checked={light.lowPriority}
            disabled={busy}
            onChange={(e) =>
              void saveLight({ ...light, lowPriority: e.target.checked }, e.target.checked ? "Lower priority on." : "Lower priority off.")
            }
          />
        </label>
        <label>
          <span>
            Limit Unity&apos;s worker threads
            <br />
            <span className="muted small">Fewer threads = slower Unity runs, less load.</span>
          </span>
          <select
            aria-label="Limit Unity's worker threads"
            value={light.jobWorkers === null ? "auto" : String(light.jobWorkers)}
            disabled={busy}
            onChange={(e) => {
              const n = jobWorkersOf(e.target.value);
              void saveLight({ ...light, jobWorkers: n }, n === null ? "Unity picks its own threads." : `Unity limited to ${n} threads.`);
            }}
          >
            <option value="auto">Auto</option>
            {UNITY_JOB_WORKER_CHOICES.map((n) => (
              <option key={n} value={String(n)}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
