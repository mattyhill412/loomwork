/** A git command that exited non-zero (or couldn't start). */
export class GitError extends Error {
  readonly name = "GitError";
  constructor(
    /** The git executable and arguments, for logs. */
    readonly command: string[],
    /** The exit code, or null if git couldn't be started or was killed. */
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly stdout = "",
  ) {
    super(`${command.join(" ")} failed (${exitCode ?? "no exit code"}): ${stderr.trim() || stdout.trim() || "no output"}`);
  }
}

/** Greenlight refused to run an operation because it would break a rule (bad version name, existing version, pushing dev…). */
export class GitRefusedError extends Error {
  readonly name = "GitRefusedError";
  constructor(message: string) {
    super(message);
  }
}
