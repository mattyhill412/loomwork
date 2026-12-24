import type { Project } from "@shared/ipc";

export type { Project, ProjectEngine } from "@shared/ipc";

export type WaveStatus = "draft" | "planned" | "running" | "merging" | "shipped" | "abandoned";
export interface Wave {
  project: string;
  n: number;
  status: WaveStatus;
  designText: string;
  createdAt: string;
  shippedAt: string | null;
  commit: string | null;
}

export type IdeaStatus = "open" | "accepted" | "rejected" | "done";
export interface Idea {
  id: number;
  project: string;
  wave: number | null;
  text: string;
  status: IdeaStatus;
  createdAt: string;
}

export interface Question {
  id: number;
  project: string;
  wave: number | null;
  text: string;
  answer: string | null;
  createdAt: string;
  answeredAt: string | null;
}

export type WorkerState = "queued" | "running" | "blocked" | "done" | "merged" | "failed" | "removed" | "unfinished";
export type Bump = "major" | "minor" | "patch" | "letter";
export interface Worker {
  id: number;
  slug: string;
  project: string;
  wave: number | null;
  state: WorkerState;
  branch: string | null;
  worktree: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  bump: Bump | null;
  why: string | null;
}

export type BuildStatus = "running" | "succeeded" | "failed" | "cancelled";
export interface Build {
  id: number;
  project: string;
  wave: number | null;
  version: string | null;
  status: BuildStatus;
  target: string | null;
  outputPath: string | null;
  startedAt: string;
  finishedAt: string | null;
  log: string | null;
}

export type NewProject = Pick<Project, "name" | "path" | "engine"> & Partial<Pick<Project, "engineVersion">>;
