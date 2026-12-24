// resume-workers: "Workers" in Settings. How many workers (and Unity runs) at once, applied live.
import { useEffect, useState, type ReactElement } from "react";
import "./settings.css";
import { WORKER_LIMITS_DEFAULT, WORKER_LIMITS_RANGE, workerUseSentence, type WorkerLimits, type WorkerUse } from "@shared/wave9";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { formatGb, WORKER_FREE_GB_DEFAULT, type WorkerMemory } from "@shared/wave13"; // mem-gate

// mem-gate: free memory a worker needs before it starts (0 = off).
const WORKER_FREE_LABEL = "Free memory needed to start a worker (GB)";
const WORKER_FREE_CHOICES = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32];

const range = (k: keyof WorkerLimits): number[] =>
  Array.from({ length: WORKER_LIMITS_RANGE[k].max - WORKER_LIMITS_RANGE[k].min + 1 }, (_, i) => WORKER_LIMITS_RANGE[k].min + i);

const FIELDS: { key: keyof WorkerLimits; label: string; choices: number[] }[] = [
  { key: "maxWorkers", label: "Maximum workers at once", choices: range("maxWorkers") },
  { key: "unityRuns", label: "Unity runs at once", choices: range("unityRuns") },
  { key: "unityFreeGb", label: "Free memory needed to start a Unity run (GB)", choices: [2, 4, 6, 8, 10, 12, 16, 24, 32] },
];

export function WorkersCard(): ReactElement {
  const mac = useIsMac();
  const [limits, setLimits] = useState<WorkerLimits>(WORKER_LIMITS_DEFAULT);
  const [use, setUse] = useState<WorkerUse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memory, setMemory] = useState<WorkerMemory | null>(null); // mem-gate

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.workerLimits) return;
    let live = true;
    api.workerLimits().then((l) => live && l && setLimits(l), () => {});
    const poll = (): void => {
      api.workerUse?.().then((u) => live && u && setUse(u), () => {});
      api.workerMemory?.().then((m) => live && m && setMemory(m), () => {}); // mem-gate: "Free now", every 5 s
    };
    poll();
    const t = setInterval(poll, 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  const change = async (key: keyof WorkerLimits, value: number): Promise<void> => {
    if (!Number.isFinite(value)) return;
    setError(null);
    const before = limits;
    setLimits({ ...limits, [key]: value });
    try {
      setLimits(await window.greenlight.workerLimitsSet({ [key]: value }));
      const u = await window.greenlight.workerUse?.();
      if (u) setUse(u);
    } catch (e) {
      setLimits(before);
      setError(plainError(e));
    }
  };

  // mem-gate
  const changeMemory = async (gb: number): Promise<void> => {
    if (!Number.isFinite(gb)) return;
    setError(null);
    const before = memory;
    setMemory({ freeBytes: memory?.freeBytes ?? 0, minFreeGb: gb });
    try {
      setMemory(await window.greenlight.workerMemorySet(gb));
    } catch (e) {
      setMemory(before);
      setError(plainError(e));
    }
  };
  const workerFree = memory?.minFreeGb ?? WORKER_FREE_GB_DEFAULT;

  return (
    <div className="setting" data-testid="worker-limits">
      <h3>Workers</h3>
      <p>Lower this if your {mac ? "Mac" : "PC"} runs out of memory or crashes while workers run.</p>
      <div className="worker-limits">
        {FIELDS.filter((f) => !mac || f.key === "maxWorkers").map(({ key, label, choices }) => (
          <label key={key}>
            <span>{label}</span>
            <select aria-label={label} value={limits[key]} onChange={(e) => void change(key, Number(e.target.value))}>
              {(choices.includes(limits[key]) ? choices : [...choices, limits[key]].sort((x, y) => x - y)).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label>
          <span>{WORKER_FREE_LABEL}</span>
          <select aria-label={WORKER_FREE_LABEL} value={workerFree} onChange={(e) => void changeMemory(Number(e.target.value))}>
            {(WORKER_FREE_CHOICES.includes(workerFree) ? WORKER_FREE_CHOICES : [...WORKER_FREE_CHOICES, workerFree].sort((x, y) => x - y)).map((n) => (
              <option key={n} value={n}>
                {n === 0 ? "0 (off)" : n}
              </option>
            ))}
          </select>
        </label>
        {memory ? (
          <span className="muted small" data-testid="free-memory">
            Free now: {formatGb(memory.freeBytes)}. New workers wait until enough is free; running ones are never stopped.
          </span>
        ) : null}
        {use ? (
          <span className="muted small" data-testid="worker-use">
            Now: {workerUseSentence(use)}. Running workers always finish; new ones wait for a free slot.
          </span>
        ) : null}
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
