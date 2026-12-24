// Usage tracking (Wave 8): how much of the user's Claude plan is used, by Greenlight and outside it.
export { createUsageService, USAGE_SETTINGS_KEY, SCAN_INTERVAL_MS, type UsageService, type UsageServiceDeps } from "./service";
export { registerAppUsage, registerUsageIpc, windowsUsageSender } from "./ipc";
export { recordUsageTag, setUsageTagSink, type UsageTagInfo } from "./tags";
export { claudeLogsDir, parseUsageLine } from "./logs";
export { costUsd, priceFor, PRICES_AS_OF } from "./prices";
export { appLaunchGate, setLaunchGate, type LaunchGate } from "./gate";
export { countedTokens, pauseState, waveUsage } from "./aggregate";
