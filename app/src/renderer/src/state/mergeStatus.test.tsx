// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MergeStatus } from "@shared/wave8";
import { installBridge, type MockBridge } from "../test/mockBridge";
import { mergeBlockedBy, useMergeStatus } from "./mergeStatus";
import { workerStateChip } from "../lib/format";
import { projectStatus } from "../shell/Shell";

let api: MockBridge;
beforeEach(() => {
  api = installBridge();
});
afterEach(() => cleanup());

const RUNNING: MergeStatus = { running: true, workerId: 2, waveId: 1, label: "gull", startedAt: "2026-11-20T19:44:00.000Z" };

describe("useMergeStatus", () => {
  it("starts from mergeStatus, then follows pushes for its own project only", async () => {
    api.mergeStatus.mockResolvedValue(RUNNING);
    const { result } = renderHook(() => useMergeStatus("p1"));
    expect(result.current).toEqual({ running: false });
    await waitFor(() => expect(result.current).toEqual(RUNNING));
    expect(api.mergeStatus).toHaveBeenCalledWith("p1");

    act(() => api.emitMergeStatus({ projectId: "other", status: { running: false } }));
    expect(result.current).toEqual(RUNNING);
    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: false } }));
    expect(result.current).toEqual({ running: false });
    act(() => api.emitMergeStatus({ projectId: "p1", status: RUNNING }));
    expect(result.current).toEqual(RUNNING);
  });

  it("a push that beats the first read wins over it", async () => {
    let answer!: (s: MergeStatus) => void;
    api.mergeStatus.mockReturnValue(new Promise<MergeStatus>((r) => (answer = r)));
    const { result } = renderHook(() => useMergeStatus("p1"));
    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: false } }));
    await act(async () => answer(RUNNING));
    expect(result.current).toEqual({ running: false });
  });

  it("reads not running with no project, and unsubscribes on unmount", () => {
    const { result, unmount } = renderHook(() => useMergeStatus(null));
    expect(result.current).toEqual({ running: false });
    expect(api.mergeStatus).not.toHaveBeenCalled();
    unmount();
    const r2 = renderHook(() => useMergeStatus("p1"));
    r2.unmount();
    act(() => api.emitMergeStatus({ projectId: "p1", status: RUNNING })); // no listener left: no warning, no crash
  });
});

describe("labels", () => {
  it("mergeBlockedBy gives the merge-running tooltip only while a merge runs", () => {
    expect(mergeBlockedBy({ running: false })).toBeUndefined();
    expect(mergeBlockedBy(RUNNING)).toMatch(/^A merge is already running for this project \(started \d{1,2}:\d\d [AP]M\)\.$/);
  });

  it("a done worker reads Merge underway while another merges, Merging when it's the one, Ready to merge otherwise", () => {
    expect(workerStateChip({ id: 1, state: "done" }, RUNNING)).toEqual({ text: "Merge underway", tone: "warn" });
    expect(workerStateChip({ id: 2, state: "done" }, RUNNING)).toEqual({ text: "Merging", tone: "info" });
    expect(workerStateChip({ id: 1, state: "done" }, { running: false })).toEqual({ text: "Ready to merge", tone: "ok" });
    expect(workerStateChip({ id: 1, state: "running" }, RUNNING).text).toBe("Working");
  });

  it("the title-bar summary says Merge underway, with how many wait", () => {
    const c = { running: 1, blocked: 0, done: 3 };
    expect(projectStatus(c).text).toBe("3 ready to merge");
    expect(projectStatus(c, null, { running: true, waiting: 2 }).text).toBe("Merge underway · 2 waiting");
    expect(projectStatus({ ...c, done: 1 }, null, { running: true, waiting: 0 }).text).toBe("Merge underway");
    expect(projectStatus({ ...c, blocked: 1 }, null, { running: true, waiting: 0 }).text).toBe("1 needs you");
    expect(projectStatus(c, null, { running: false, waiting: 3 }).text).toBe("3 ready to merge");
  });
});
