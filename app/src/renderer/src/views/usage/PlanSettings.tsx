import { useEffect, useState, type ReactElement } from "react";
import "./usage.css";
import type { UsagePlan, UsageSettings } from "@shared/wave8";
import { plainError } from "../../lib/format";
import { Modal } from "../../shell/Modal";
import { formatTokens, parseTokens, PLAN_LABEL, PLANS, WEEKDAYS } from "./format";
import { PRODUCT_NAME } from "@shared/wave14";

const PRESETS: { label: string; value: number | null }[] = [
  { label: "Off", value: null },
  { label: "1M", value: 1_000_000 },
  { label: "5M", value: 5_000_000 },
  { label: "20M", value: 20_000_000 },
];

function WarnField({ id, title, hint, value, onChange }: { id: string; title: string; hint: string; value: number | null; onChange: (v: number | null) => void }): ReactElement {
  const isPreset = PRESETS.some((p) => p.value === value);
  const [text, setText] = useState(isPreset || value === null ? "" : formatTokens(value));
  const [bad, setBad] = useState(false);
  return (
    <fieldset className="usage-field" aria-describedby={`${id}-hint`}>
      <legend>{title}</legend>
      <p className="muted small" id={`${id}-hint`}>
        {hint}
      </p>
      <div className="q-options">
        {PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            className={`opt${value === p.value && (p.value !== null || !text) ? " chosen" : ""}`}
            aria-pressed={value === p.value}
            onClick={() => {
              setText("");
              setBad(false);
              onChange(p.value);
            }}
          >
            {p.label}
          </button>
        ))}
        <input
          className="usage-input"
          aria-label={`${title}: custom tokens`}
          placeholder="Custom, e.g. 8M"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (!e.target.value.trim()) {
              setBad(false);
              return;
            }
            const n = parseTokens(e.target.value);
            setBad(n === null);
            if (n !== null) onChange(n);
          }}
        />
      </div>
      {bad ? <p className="error small">Type a number of tokens, like 8M or 750K.</p> : null}
    </fieldset>
  );
}

export interface PlanSettingsFormProps {
  initial: UsageSettings;
  onSaved: (s: UsageSettings) => void;
  onCancel?: () => void;
  /** Unique per form on the page. */
  idPrefix: string;
  /** Wraps the buttons in a modal footer. */
  inModal?: boolean;
}

/** Plan, warning lines, weekly reset and "include outside use". Saves with usageSettingsSave. */
export function PlanSettingsForm({ initial, onSaved, onCancel, idPrefix, inModal }: PlanSettingsFormProps): ReactElement {
  const [s, setS] = useState<UsageSettings>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const patch = (p: Partial<UsageSettings>): void => {
    setSaved(false);
    setS((prev) => ({ ...prev, ...p }));
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const out = await window.greenlight.usageSettingsSave(s);
      setS(out);
      setSaved(true);
      onSaved(out);
    } catch (e) {
      setError(`Couldn't save. ${plainError(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const fields = (
    <div className="usage-form">
      <label className="usage-row">
        <span>Your plan</span>
        <select aria-label="Your plan" value={s.plan} onChange={(e) => patch({ plan: e.target.value as UsagePlan })}>
          {PLANS.map((p) => (
            <option key={p} value={p}>
              {PLAN_LABEL[p]}
            </option>
          ))}
        </select>
      </label>
      <WarnField
        id={`${idPrefix}-win`}
        title="5-hour window warning"
        hint="Warn me when one 5-hour window passes this many tokens."
        value={s.windowWarnTokens}
        onChange={(v) => patch({ windowWarnTokens: v })}
      />
      <WarnField
        id={`${idPrefix}-week`}
        title="Weekly warning"
        hint="Warn me when the week passes this many tokens."
        value={s.weekWarnTokens}
        onChange={(v) => patch({ weekWarnTokens: v })}
      />
      <fieldset className="usage-field">
        <legend>Weekly reset</legend>
        <p className="muted small">Optional. Copy it from /usage in Claude Code. Without it, the week is the last 7 days.</p>
        <label className="usage-check">
          <input
            type="checkbox"
            checked={s.weeklyReset !== null}
            onChange={(e) => patch({ weeklyReset: e.target.checked ? { day: 1, time: "09:00" } : null })}
          />
          I know when my week resets
        </label>
        {s.weeklyReset ? (
          <div className="usage-reset">
            <select aria-label="Reset day" value={s.weeklyReset.day} onChange={(e) => patch({ weeklyReset: { ...s.weeklyReset!, day: Number(e.target.value) } })}>
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
            <input
              type="time"
              className="usage-input"
              aria-label="Reset time"
              value={s.weeklyReset.time}
              onChange={(e) => patch({ weeklyReset: { ...s.weeklyReset!, time: e.target.value || "00:00" } })}
            />
          </div>
        ) : null}
      </fieldset>
      <fieldset className="usage-field">
        <legend>Pause new workers</legend>
        <p className="muted small">
          Optional. Running workers always keep going. New ones wait and start on their own when the window resets or you raise the line.
        </p>
        <label className="usage-check">
          <input type="checkbox" checked={s.pauseNearLine === true} onChange={(e) => patch({ pauseNearLine: e.target.checked })} />
          <span>
            Don't start new workers when the 5-hour window passes{" "}
            <input
              type="number"
              className="usage-input usage-pct"
              aria-label="Percent of my warning line"
              min={1}
              max={100}
              value={s.pausePercent ?? 90}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) patch({ pausePercent: Math.min(100, Math.max(1, Math.round(n))) });
              }}
            />{" "}
            % of my warning line
          </span>
        </label>
        {s.pauseNearLine && s.windowWarnTokens === null ? <p className="muted small">Set a 5-hour window warning above for this to work.</p> : null}
      </fieldset>
      <label className="usage-check">
        <input type="checkbox" checked={s.includeOutside} onChange={(e) => patch({ includeOutside: e.target.checked })} />
        Include Claude Code use outside {PRODUCT_NAME}
      </label>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );

  const buttons = (
    <>
      {saved && !inModal ? <span className="saved">Saved</span> : null}
      {onCancel ? (
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      ) : null}
      <button type="button" className="btn primary" onClick={() => void save()} disabled={busy}>
        {busy ? "Saving" : "Save"}
      </button>
    </>
  );

  if (inModal)
    return (
      <>
        <div className="modal-body">{fields}</div>
        <div className="modal-foot">{buttons}</div>
      </>
    );
  return (
    <>
      {fields}
      <div className="usage-form-foot">{buttons}</div>
    </>
  );
}

/** The plan settings in a modal (opened from the plan chip). */
export function PlanSettingsModal({ onClose, onSaved }: { onClose: () => void; onSaved: (s: UsageSettings) => void }): ReactElement {
  const [initial, setInitial] = useState<UsageSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    window.greenlight.usageSettingsGet().then(setInitial, (e) => setError(plainError(e)));
  }, []);
  return (
    <Modal labelledBy="usage-plan-title" onClose={onClose}>
      <div className="modal-head">
        <h2 id="usage-plan-title">Your plan and warnings</h2>
        <p className="muted small">Your plan's exact limits aren't published, so the warning lines are yours to set.</p>
      </div>
      {initial ? (
        <PlanSettingsForm
          idPrefix="usage-modal"
          inModal
          initial={initial}
          onCancel={onClose}
          onSaved={(s) => {
            onSaved(s);
            onClose();
          }}
        />
      ) : (
        <div className="modal-body">
          {error ? (
            <p className="error" role="alert">
              Couldn't load your settings. {error}
            </p>
          ) : (
            <p className="muted">Loading</p>
          )}
        </div>
      )}
    </Modal>
  );
}
