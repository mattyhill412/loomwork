import type { AgentEvent, AgentEventMessage, AgentInfo } from "@shared/ipc";
import { runAgent, type AgentExit, type AgentHandle, type RunAgentOptions } from "./runAgent";

export interface RegistryOptions {
  /** Max agents running at once. Default 4. */
  maxConcurrent?: number;
  run?: (opts: RunAgentOptions) => AgentHandle;
  now?: () => number;
  /** mem-gate: asked before a gated agent starts (workers wait for free memory). Default: none (always open). */
  startGate?: StartGate;
  /** mem-gate: how often held agents are re-checked. Default 15 s. */
  recheckMs?: number;
}

/** mem-gate: whether one more gated agent may start. `note` explains a hold, or an unusual start. */
export type StartDecision = { start: true; note?: string } | { start: false; note: string };

export interface StartGate {
  /** `running` is how many agents the registry has running right now. */
  check(running: number): StartDecision;
}

/** mem-gate: a gated agent was held (with the reason), or started after a hold or with a note. */
export interface GateMessage {
  agentId: string;
  held: boolean;
  /** The hold's reason, the start's note, or null for a plain start after a hold. */
  note: string | null;
}

export interface QueuedAgent {
  readonly id: string;
  /** Resolves when the agent finishes, or with `cancelled: true` if it was cancelled while queued. */
  readonly done: Promise<AgentExit | { cancelled: true; queued: true }>;
  cancel(): void;
}

interface Entry {
  info: AgentInfo;
  opts: RunAgentOptions;
  handle?: AgentHandle;
  /** mem-gate: waits on the start gate. */
  gated?: boolean;
  /** mem-gate: the note of the current hold, if held. */
  heldNote?: string;
  resolve: (v: AgentExit | { cancelled: true; queued: true }) => void;
}

/**
 * Tracks agents by id and enforces a concurrency cap with a FIFO queue.
 * It never kills a running agent to make room: extra agents just wait.
 */
export class AgentRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly queue: string[] = [];
  private readonly listeners = new Set<(m: AgentEventMessage) => void>();
  private running = 0;
  private maxConcurrent: number;
  private readonly run: (opts: RunAgentOptions) => AgentHandle;
  private readonly now: () => number;
  private gate: StartGate | null;
  private readonly recheckMs: number;
  private recheckTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly gateListeners = new Set<(m: GateMessage) => void>();

  constructor(o: RegistryOptions = {}) {
    this.maxConcurrent = Math.max(1, o.maxConcurrent ?? 4);
    this.run = o.run ?? runAgent;
    this.now = o.now ?? Date.now;
    this.gate = o.startGate ?? null;
    this.recheckMs = o.recheckMs ?? 15_000;
  }

  /** mem-gate: plugs in (or removes) the start gate and re-checks waiting agents. */
  setStartGate(gate: StartGate | null): void {
    this.gate = gate;
    this.pump();
  }

  /** mem-gate: re-checks waiting agents now (after a gate setting changed). Never stops running ones. */
  recheck(): void {
    this.pump();
  }

  /** mem-gate: gated agents held or started after a hold. */
  onGate(listener: (m: GateMessage) => void): () => void {
    this.gateListeners.add(listener);
    return () => this.gateListeners.delete(listener);
  }

  get cap(): number {
    return this.maxConcurrent;
  }

  /** Raising the cap starts queued agents; lowering it never stops running ones. */
  setCap(n: number): void {
    this.maxConcurrent = Math.max(1, n);
    this.pump();
  }

  onEvent(listener: (m: AgentEventMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `gated` (mem-gate): the agent also waits for the start gate (workers wait for free memory). */
  start(id: string, opts: RunAgentOptions, o: { gated?: boolean } = {}): QueuedAgent {
    const existing = this.entries.get(id);
    if (existing && (existing.info.status === "queued" || existing.info.status === "running")) {
      throw new Error(`agent ${id} is already ${existing.info.status}`);
    }
    let resolve!: Entry["resolve"];
    const done = new Promise<AgentExit | { cancelled: true; queued: true }>((r) => (resolve = r));
    const entry: Entry = {
      info: { id, status: "queued", cwd: opts.cwd, model: opts.model, queuedAt: this.now() },
      opts,
      resolve,
      ...(o.gated ? { gated: true } : {}),
    };
    this.entries.set(id, entry);
    this.queue.push(id);
    this.pump();
    return { id, done, cancel: () => this.cancel(id) };
  }

  cancel(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (e.info.status === "queued") {
      const i = this.queue.indexOf(id);
      if (i >= 0) this.queue.splice(i, 1);
      e.info.status = "cancelled";
      e.info.endedAt = this.now();
      e.resolve({ cancelled: true, queued: true });
    } else if (e.info.status === "running") {
      e.handle?.cancel();
    }
  }

  get(id: string): AgentInfo | undefined {
    const e = this.entries.get(id);
    return e ? { ...e.info } : undefined;
  }

  handle(id: string): AgentHandle | undefined {
    return this.entries.get(id)?.handle;
  }

  list(): AgentInfo[] {
    return [...this.entries.values()].map((e) => ({ ...e.info }));
  }

  get runningCount(): number {
    return this.running;
  }

  get queuedIds(): string[] {
    return [...this.queue];
  }

  private pump(): void {
    // FIFO, except that a gated agent the start gate holds keeps its place while the ones behind it may start.
    let i = 0;
    while (this.running < this.maxConcurrent && i < this.queue.length) {
      const id = this.queue[i]!;
      const e = this.entries.get(id);
      if (!e || e.info.status !== "queued") {
        this.queue.splice(i, 1);
        continue;
      }
      if (e.gated && this.gate) {
        let d: StartDecision;
        try {
          d = this.gate.check(this.running);
        } catch {
          d = { start: true }; // A broken gate must never stop work.
        }
        if (!d.start) {
          if (e.heldNote !== d.note) {
            e.heldNote = d.note;
            this.sendGate({ agentId: id, held: true, note: d.note });
          }
          i++;
          continue;
        }
        const wasHeld = e.heldNote !== undefined;
        delete e.heldNote;
        if (wasHeld || d.note) this.sendGate({ agentId: id, held: false, note: d.note ?? null });
      } else if (e.heldNote !== undefined) {
        delete e.heldNote; // the gate was removed
        this.sendGate({ agentId: id, held: false, note: null });
      }
      this.queue.splice(i, 1);
      this.launch(e);
      i = 0; // launch can re-enter pump; start again from the front
    }
    this.scheduleRecheck();
  }

  /** mem-gate: while any agent is held by the gate, re-check every `recheckMs`. */
  private scheduleRecheck(): void {
    const anyHeld = this.queue.some((id) => this.entries.get(id)?.heldNote !== undefined);
    if (!anyHeld) {
      if (this.recheckTimer) clearTimeout(this.recheckTimer);
      this.recheckTimer = null;
      return;
    }
    if (this.recheckTimer) return;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      this.pump();
    }, this.recheckMs);
    (this.recheckTimer as { unref?: () => void }).unref?.();
  }

  private sendGate(m: GateMessage): void {
    for (const l of [...this.gateListeners]) {
      try {
        l(m);
      } catch {
        // A broken listener must not stop the others.
      }
    }
  }

  private launch(e: Entry): void {
    this.running++;
    e.info.status = "running";
    e.info.startedAt = this.now();
    let handle: AgentHandle;
    try {
      handle = this.run(e.opts);
    } catch (err) {
      this.running--;
      e.info.status = "failed";
      e.info.endedAt = this.now();
      e.resolve({
        exitCode: null,
        signal: null,
        cancelled: false,
        error: err instanceof Error ? err.message : String(err),
        isError: true,
        transcriptPath: "",
      });
      this.pump();
      return;
    }
    e.handle = handle;
    let sawResult = false;
    const send = (event: AgentEvent): void => {
      for (const l of this.listeners) l({ agentId: e.info.id, event });
    };
    handle.onEvent((event: AgentEvent) => {
      if (event.kind === "init") e.info.sessionId = event.sessionId;
      if (event.kind === "result") {
        sawResult = true;
        e.info.costUsd = event.costUsd;
        e.info.usage = event.usage;
      }
      send(event);
    });
    void handle.done.then((exit) => {
      // Every run ends with a result event, even a cancelled or crashed one that never printed its own, so
      // listeners that wait for it (the status pill, merge activity) never stick.
      if (!sawResult) {
        send({ kind: "result", subtype: exit.cancelled ? "cancelled" : "exited_without_result", isError: true, ...(exit.sessionId ? { sessionId: exit.sessionId } : {}) });
      }
      this.running--;
      e.info.status = exit.cancelled ? "cancelled" : exit.isError ? "failed" : "done";
      e.info.endedAt = this.now();
      e.info.sessionId = exit.sessionId ?? e.info.sessionId;
      e.resolve(exit);
      this.pump();
    });
  }
}
