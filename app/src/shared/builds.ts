// Builds task additions to the Wave 5 contract (shared/release.ts). Both methods are optional so other mocks still type-check.

export interface BuildExtrasApi {
  /** A build's screenshot as a PNG data URL (the CSP allows data: images, not file:). Only paths the build recorded. */
  buildsScreenshot?(buildId: number, index: number): Promise<string>;
  /** Opens Explorer with the build's exe (or folder) selected. */
  buildsShowInFolder?(buildId: number): Promise<void>;
  /** Launches this build's exe (must be ok). */
  buildsPlay?(buildId: number): Promise<void>;
}

export const BuildExtraChannels = {
  screenshot: "builds:screenshot",
  showInFolder: "builds:showInFolder",
  play: "builds:play",
} as const;
