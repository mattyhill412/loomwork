import type { GreenlightApi } from "@shared/ipc";

declare global {
  interface Window {
    greenlight: GreenlightApi;
  }
}
