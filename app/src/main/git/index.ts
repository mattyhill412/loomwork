export { git, GitClient, setGitExecutable, getGitExecutable } from "./client";
export type { GitOptions, RunResult, MergeResult, AheadBehind } from "./client";
export { GitError, GitRefusedError } from "./errors";
export type { ChangeKind, Commit, DiffStat, DiffStatFile, FileChange, RemoteHead, Status, Worktree } from "./parse";
export { parseLog, parseLsRemoteHeads, parseNumstat, parseStatusV2, parseWorktreeList } from "./parse";
export { dropSquashBranch, isSquashMerged, isWipSubject, reportSummaryLine, squashBranchName, squashWipCommits } from "./squash"; // wip-commits
