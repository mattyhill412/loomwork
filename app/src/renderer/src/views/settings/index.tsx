import { useEffect, useState, type ReactElement } from "react";
import type { AppInfo } from "@shared/ipc";
import { THEME_CHOICES, themeLabels, useTheme, type ThemeChoice } from "../../shell/theme";
import { ClaudeCard } from "./ClaudeCard";
import { WorkerFolderCard } from "./WorkerFolderCard";
import { TestingCard } from "./TestingCard"; // test-speed
import { WorkersCard } from "./WorkersCard"; // resume-workers
import { CrashHistoryLine } from "./CrashHistoryLine"; // crash-history
import { PageHeader } from "../../shell/PageHeader";
import { usePlatform } from "../../lib/platform";
import { desktopOs } from "@shared/wave16";
import "./settings.css";

export default function SettingsView(): ReactElement {
  const { theme, setTheme } = useTheme();
  const platform = usePlatform();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [infoError, setInfoError] = useState(false);

  useEffect(() => {
    let live = true;
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api) {
      setInfoError(true);
      return;
    }
    api.appInfo().then(
      (i) => live && setInfo(i),
      () => live && setInfoError(true),
    );
    return () => {
      live = false;
    };
  }, []);

  const version = info ? `v${info.version}` : infoError ? "Unknown" : "Loading";

  return (
    <section className="view pad settings-view" aria-labelledby="view-title-settings">
      <PageHeader eyebrow="Settings" title="Studio settings" titleId="view-title-settings" subtitle={`How ${PRODUCT_NAME} runs on this computer, for every project.`} />
      <div className="settings">
        <ClaudeCard />
        <GithubCard /> {/* github-connect */}
        <div className="setting">
          <h3>Theme</h3>
          <p>Light, dark, or match the {desktopOs(platform) === "mac" ? "macOS" : "Windows"} setting.</p>
          <div className="ctl">
            <select aria-label="Theme" value={theme} onChange={(e) => setTheme(e.target.value as ThemeChoice)}>
              {THEME_CHOICES.map((c) => (
                <option key={c} value={c}>
                  {themeLabels(platform)[c]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="setting" data-testid="setup-again">
          <h3>First-run setup</h3>
          <p>Walk through connecting your Claude again and test that it answers.</p>
          <div className="ctl">
            <button type="button" className="btn" onClick={() => void runSetupAgain()}>
              Run setup again
            </button>
          </div>
        </div>
        <WorkerFolderCard />
        <WorkersCard />
        <CrashHistoryLine /> {/* crash-history */}
        <UnityCard /> {/* unity-settings */}
        <TestingCard />
        <UsageCard />
        <UpdatesCard />
        <div className="card">
          <h3>About</h3>
          <dl>
            <dt>Version</dt>
            <dd className="mono" data-testid="app-version">
              {version}
            </dd>
            <dt>Platform</dt>
            <dd>{info?.platform ?? "-"}</dd>
          </dl>
          <p className="muted small">Powered by Claude. {PRODUCT_NAME} runs your own Claude Code, signed in with your own account.</p>
        </div>
      </div>
    </section>
  );
}
import { runSetupAgain } from "../onboarding";
import { UsageCard } from "./UsageCard";
import { UpdatesCard } from "./UpdatesCard"; // update-notice
import { UnityCard } from "./UnityCard"; // unity-settings
import { GithubCard } from "./GithubCard"; // github-connect
import { PRODUCT_NAME } from "@shared/wave14";
