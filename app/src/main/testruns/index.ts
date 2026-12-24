export { testRunsRepo } from "./repo";
export type { NewTestRun, TestRunsRepo } from "./repo";
export { createTestSpeed, registerTestSpeedIpc, registerAppTestSpeed } from "./ipc";
export { caseTimesOf, recordCaseTimes, pruneCaseTimes, testTimes, slowerTests, median } from "./times"; // test-timings
export type { CaseTime } from "./times";
export { createTestTimes, registerTestTimesIpc, registerAppTestTimes } from "./timesIpc"; // test-timings
