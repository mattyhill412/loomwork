import { describe, expect, it } from "vitest";
import { formatClockTime, mergeRunningMessage } from "./wave";

describe("mergeRunningMessage", () => {
  it("reads like 7:44 PM, in local time", () => {
    expect(mergeRunningMessage(new Date(2026, 10, 15, 19, 44))).toBe("A merge is already running for this project (started 7:44 PM).");
    expect(formatClockTime(new Date(2026, 10, 15, 0, 5))).toBe("12:05 AM");
    expect(formatClockTime(new Date(2026, 10, 15, 12, 30))).toBe("12:30 PM");
    expect(formatClockTime(new Date(2026, 10, 15, 9, 7).toISOString())).toBe("9:07 AM");
  });
});
