import { describe, expect, it } from "vitest";
import { crashBannerSentence, crashSettingsLine, crashSummaryOf, type CrashRecord } from "./wave13";

const now = new Date("2026-12-07T12:00:00.000Z");
const rec = (daysAgo: number, kind: CrashRecord["kind"] = "system-crash"): CrashRecord => ({ at: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(), kind });

describe("crash-history thresholds", () => {
  it("no banner for 0 or 1 system crashes in 7 days", () => {
    expect(crashSummaryOf([], null, now).showBanner).toBe(false);
    expect(crashSummaryOf([rec(1), rec(2, "unexpected"), rec(3, "unexpected")], null, now)).toMatchObject({ systemCrashes: 1, unexpectedExits: 2, showBanner: false });
  });
  it("banner for 2 or more in 7 days; older ones don't count", () => {
    expect(crashSummaryOf([rec(1), rec(6.9)], null, now)).toMatchObject({ systemCrashes: 2, showBanner: true });
    expect(crashSummaryOf([rec(1), rec(7.1), rec(10)], null, now)).toMatchObject({ systemCrashes: 1, showBanner: false });
  });
  it("a dismissal hides it until its time", () => {
    expect(crashSummaryOf([rec(1), rec(2)], "2026-12-08T00:00:00.000Z", now).showBanner).toBe(false);
    expect(crashSummaryOf([rec(1), rec(2)], "2026-12-07T11:00:00.000Z", now).showBanner).toBe(true);
  });
  it("copy", () => {
    expect(crashBannerSentence(3)).toBe(
      "Your PC restarted unexpectedly 3 times in the last 7 days while Loomwork was busy. That usually means the PC is unstable under heavy load (often memory or overclock settings). Running fewer things at once can help.",
    );
    expect(crashSettingsLine({ systemCrashes: 1, unexpectedExits: 0 })).toBe("1 unexpected restart this week.");
    expect(crashSettingsLine({ systemCrashes: 3, unexpectedExits: 1 })).toBe("3 unexpected restarts this week. Loomwork closed unexpectedly once this week.");
    expect(crashSettingsLine({ systemCrashes: 0, unexpectedExits: 0 })).toBeNull();
  });
});
