// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installBridge } from "../test/mockBridge";
import { UnityWaitChip } from "./UnityWaitChip";

it("says what Unity is waiting for, and nothing otherwise", async () => {
  const api = installBridge({ workerUse: vi.fn().mockResolvedValue({ running: 0, waiting: 0, cap: 4, unityWait: { reason: "memory", freeGb: 7.3, needGb: 8 } }) });
  const { unmount } = render(<UnityWaitChip />);
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Unity is waiting for memory: 7.3 GB free, needs 8 GB"));
  expect(screen.getByRole("status").title).toContain("Settings > Workers");
  unmount();
  vi.mocked(api.workerUse).mockResolvedValue({ running: 0, waiting: 0, cap: 4 });
  const { container } = render(<UnityWaitChip />);
  await waitFor(() => expect(api.workerUse).toHaveBeenCalledTimes(2));
  expect(container.textContent).toBe("");
});
