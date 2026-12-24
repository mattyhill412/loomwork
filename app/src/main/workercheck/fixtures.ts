// Test data shared by the worker-check tests.

/** The exact end of the wave 28 PlayMode log (Unity said it quit, then hung). */
export const WAVE28_TAIL = [
  "Executing IPostBuildPlayerScriptDLLs callbacks.",
  "Test run completed. Exiting with code 0 (Ok). Saving results to: D:\\wt\\p1\\_integrate\\Logs\\greenlight-tests-PlayMode.xml",
  "Batchmode quit successfully invoked - shutting down!",
  "[Licensing::Module] Successfully unregistered",
  "Curl error 42: Callback aborted",
  "",
].join("\n");
