// test-speed: "Testing for merges", the open project's default testing level (Full until changed).
import { useEffect, useState, type ReactElement } from "react";
import "./settings.css";
import { TEST_LEVEL_HELP, TEST_LEVEL_LABEL, type TestLevel } from "@shared/wave9";
import { plainError } from "../../lib/format";
import { useProjects } from "../../state/projects";

export function TestingCard(): ReactElement | null {
  const { current } = useProjects();
  const pid = current?.id ?? null;
  const [level, setLevel] = useState<TestLevel>("full");
  const [levels, setLevels] = useState<TestLevel[]>(["full", "quick", "minimal"]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!pid || !api?.testDefaultLevel) return;
    let live = true;
    api.testDefaultLevel(pid).then((l) => live && l && setLevel(l), () => {});
    api.testLevelChoice?.(pid).then((c) => live && c && setLevels(c.levels), () => {});
    return () => {
      live = false;
    };
  }, [pid]);

  if (!pid) return null;
  const change = async (l: TestLevel): Promise<void> => {
    setError(null);
    const before = level;
    setLevel(l);
    try {
      setLevel(await window.greenlight.testSetDefaultLevel(pid, l));
    } catch (e) {
      setLevel(before);
      setError(plainError(e));
    }
  };

  return (
    <div className="setting" data-testid="testing-default">
      <h3>Testing for merges</h3>
      <p>
        How thoroughly {current?.name ?? "this project"}'s merges are tested unless you pick otherwise. {TEST_LEVEL_HELP[level]}
      </p>
      <div className="ctl">
        <select aria-label="Testing for merges" value={level} onChange={(e) => void change(e.target.value as TestLevel)}>
          {levels.map((l) => (
            <option key={l} value={l}>
              {TEST_LEVEL_LABEL[l]}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
