// github-repo-share: "Put this project on GitHub" (a private repo by default, made with the user's own GitHub CLI) and
// "Invite a friend" (read access). Used in project setup and on the Release page. Every change needs a confirm.
import { useCallback, useEffect, useState, type ReactElement } from "react";
import "./projectSetup.css";
import type { Project } from "@shared/ipc";
import {
  GITHUB_SHARE_EXPLAIN,
  type GithubRepoCreateResult,
  type GithubRepoInfo,
  type GithubRepoVisibility,
  type GithubSharing,
} from "@shared/wave12";
import { plainError } from "../../lib/format";
import { PRODUCT_NAME } from "@shared/wave14";

const mb = (n: number): string => `${Math.round(n / 1024 / 1024)} MB`;

type Pending = { kind: "create" } | { kind: "ignores" } | null;

export function GithubRepoCard({
  project,
}: {
  project: Pick<Project, "id" | "name" | "path">;
}): ReactElement {
  const [info, setInfo] = useState<GithubRepoInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<GithubRepoVisibility>("private");
  const [description, setDescription] = useState("");
  const [push, setPush] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<GithubRepoCreateResult | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const i = await window.greenlight.githubRepoInfo(project.id);
      setInfo(i);
      setName((n) => n || i.suggestedName);
    } catch (e) {
      setLoadError(plainError(e));
    }
  }, [project.id]);

  useEffect(() => {
    setInfo(null);
    setName("");
    setCreated(null);
    void load();
  }, [load]);

  const addIgnores = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setInfo(await window.greenlight.githubRepoAddIgnores(project.id));
      setPending(null);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await window.greenlight.githubRepoCreate({
        projectId: project.id,
        name: name.trim(),
        visibility,
        ...(description.trim() ? { description: description.trim() } : {}),
        push,
      });
      setCreated(r);
      setPending(null);
      await load();
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const head = (
    <div className="card-head">
      <h3 id={`gh-repo-${project.id}`}>GitHub</h3>
      <button
        type="button"
        className="btn small"
        onClick={() => void load()}
        disabled={busy}
      >
        Check again
      </button>
    </div>
  );

  if (loadError)
    return (
      <div
        className="card"
        data-testid="github-repo"
        aria-labelledby={`gh-repo-${project.id}`}
      >
        {head}
        <p className="error" role="alert">
          Couldn't check GitHub. {loadError}
        </p>
      </div>
    );
  if (!info)
    return (
      <div
        className="card"
        data-testid="github-repo"
        aria-labelledby={`gh-repo-${project.id}`}
      >
        {head}
        <p className="muted">Checking GitHub…</p>
      </div>
    );

  // Already connected: show where, then sharing.
  if (info.origin) {
    return (
      <div
        className="card"
        data-testid="github-repo"
        aria-labelledby={`gh-repo-${project.id}`}
      >
        {head}
        {info.slug && info.url ? (
          <p data-testid="github-repo-connected">
            {created ? `${created.message}. ` : "Connected to "}
            <a href={info.url} target="_blank" rel="noreferrer">
              {created ? "Open it on GitHub" : `github.com/${info.slug}`}
            </a>
            {created && !created.pushed ? (
              <span className="muted small">
                {" "}
                Nothing is uploaded yet. Your releases upload versions as you
                push them.
              </span>
            ) : null}
          </p>
        ) : (
          <p data-testid="github-repo-connected">
            This project already sends its code to{" "}
            <span className="mono">{info.origin}</span>. That isn't GitHub, so
            there's no sharing here.
          </p>
        )}
        {info.slug && info.gh.signedIn ? (
          <ShareSection projectId={project.id} slug={info.slug} />
        ) : null}
        {info.slug && !info.gh.signedIn ? (
          <p className="hint">
            Sign in to the GitHub CLI to invite friends: see Settings → GitHub.
          </p>
        ) : null}
      </div>
    );
  }

  const signedOut = !info.gh.installed || !info.gh.signedIn;
  const nameOk =
    /^[A-Za-z0-9._-]{1,100}$/.test(name.trim()) && !name.trim().startsWith("-");
  const pushOffDev = push && info.branch !== "dev";

  return (
    <div
      className="card"
      data-testid="github-repo"
      aria-labelledby={`gh-repo-${project.id}`}
    >
      {head}
      <p>
        <strong>Put this project on GitHub</strong>
      </p>
      <p className="muted small">
        A safe copy of your code online, and a way to share releases with
        friends. {PRODUCT_NAME} uses your own GitHub CLI.
      </p>
      {signedOut ? (
        <p className="hint" data-testid="github-repo-signin">
          {info.gh.installed
            ? "Sign in to the GitHub CLI first"
            : "Install the GitHub CLI and sign in first"}
          : see Settings → GitHub, then press Check again.
        </p>
      ) : (
        <>
          {info.missingIgnores.length > 0 && (
            <div className="hint" data-testid="github-repo-ignores">
              <p>
                Your .gitignore doesn't skip Unity's{" "}
                {info.missingIgnores
                  .map((d) => d.replace(/\/$/, ""))
                  .join(", ")}{" "}
                folder
                {info.missingIgnores.length === 1 ? "" : "s"}. They're big, and
                Unity rebuilds them on every computer.
              </p>
              {pending?.kind === "ignores" ? (
                <div
                  className="setup-confirm"
                  role="group"
                  aria-label="Add to .gitignore"
                >
                  <span>
                    {PRODUCT_NAME} will add {info.missingIgnores.join(", ")} to
                    .gitignore and commit just that file on dev.
                  </span>
                  <div className="setup-actions">
                    <button
                      type="button"
                      className="btn small primary"
                      disabled={busy}
                      onClick={() => void addIgnores()}
                    >
                      Yes, add them
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      disabled={busy}
                      onClick={() => setPending(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setPending({ kind: "ignores" })}
                >
                  Add them to .gitignore
                </button>
              )}
            </div>
          )}
          {info.largeFiles.length > 0 && (
            <div className="hint" data-testid="github-repo-large">
              <p>
                GitHub won't take files over 100 MB, and these are in your
                project. Remove them from git or use Git LFS before uploading:
              </p>
              <ul>
                {info.largeFiles.slice(0, 10).map((f) => (
                  <li key={f.path}>
                    <span className="mono">{f.path}</span>{" "}
                    <span className="muted small">({mb(f.sizeBytes)})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <label className="release-field">
            <span className="label">Repo name</span>
            <input
              type="text"
              className="mono"
              value={name}
              onChange={(e) => setName(e.target.value)}
              spellCheck={false}
              aria-invalid={nameOk ? undefined : true}
            />
          </label>
          {!nameOk && (
            <p className="error">
              Use letters, numbers, dots, dashes and underscores.
            </p>
          )}
          <fieldset className="setup-choice">
            <legend>Who can see it?</legend>
            <label className={visibility === "private" ? "on" : ""}>
              <input
                type="radio"
                name={`gh-vis-${project.id}`}
                checked={visibility === "private"}
                onChange={() => setVisibility("private")}
              />
              <span>Private</span>
              <span className="chip idle plain">Recommended</span>
            </label>
            <label className={visibility === "public" ? "on" : ""}>
              <input
                type="radio"
                name={`gh-vis-${project.id}`}
                checked={visibility === "public"}
                onChange={() => setVisibility("public")}
              />
              <span>Public: anyone can see the code</span>
            </label>
          </fieldset>
          <label className="release-field">
            <span className="label">Description (optional)</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={350}
            />
          </label>
          <label className="gh-upload">
            <input
              type="checkbox"
              checked={push}
              onChange={(e) => setPush(e.target.checked)}
            />{" "}
            Upload now (sends the dev branch only)
          </label>
          {pushOffDev && (
            <p className="hint">
              Upload now sends dev, but this project is on{" "}
              {info.branch || "another branch"}. Switch to dev first, or untick
              it.
            </p>
          )}
          {pending?.kind === "create" ? (
            <div
              className="hint setup-confirm"
              role="group"
              aria-label="Create the GitHub repo"
            >
              <span>
                Create a {visibility} repo called{" "}
                <span className="mono">
                  {info.gh.login ? `${info.gh.login}/` : ""}
                  {name.trim()}
                </span>{" "}
                on GitHub
                {push ? " and upload dev" : ". Nothing is uploaded yet"}?
              </span>
              <div className="setup-actions">
                <button
                  type="button"
                  className="btn small primary"
                  disabled={busy}
                  onClick={() => void create()}
                >
                  {busy ? "Creating" : "Yes, create it"}
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={busy}
                  onClick={() => setPending(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="setup-actions">
              <button
                type="button"
                className="btn primary"
                disabled={!nameOk || pushOffDev || busy}
                onClick={() => setPending({ kind: "create" })}
              >
                Put it on GitHub
              </button>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

type Confirm =
  | { kind: "invite"; login: string }
  | { kind: "remove"; login: string }
  | { kind: "cancel"; id: number; login: string }
  | null;

export function ShareSection({
  projectId,
  slug,
}: {
  projectId: string;
  slug: string;
}): ReactElement {
  const [list, setList] = useState<GithubSharing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState("");
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setList(null);
    window.greenlight.githubSharing(projectId).then(
      (l) => live && setList(l),
      (e) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId]);

  const run = async (fn: () => Promise<GithubSharing>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setList(await fn());
      setConfirm(null);
      setWho("");
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const login = who.trim().replace(/^@/, "");
  const people = list?.collaborators.filter((c) => !c.owner) ?? [];

  return (
    <div className="gh-share" data-testid="github-share">
      <h4>Invite a friend</h4>
      <p className="muted small">{GITHUB_SHARE_EXPLAIN}</p>
      <div className="setup-actions">
        <input
          type="text"
          aria-label="GitHub username"
          placeholder="GitHub username"
          value={who}
          onChange={(e) => setWho(e.target.value)}
          spellCheck={false}
        />
        <button
          type="button"
          className="btn small"
          disabled={!login || busy}
          onClick={() => setConfirm({ kind: "invite", login })}
        >
          Invite
        </button>
      </div>
      {confirm && (
        <div className="hint setup-confirm" role="group" aria-label="Confirm">
          <span data-testid="github-share-confirm">
            {confirm.kind === "invite"
              ? `Invite @${confirm.login} to ${slug} with read access? They can download releases and get update notices, but can't change anything.`
              : confirm.kind === "remove"
                ? `Remove @${confirm.login} from ${slug}? They won't be able to download it any more.`
                : `Cancel the invite for @${confirm.login} to ${slug}?`}
          </span>
          <div className="setup-actions">
            <button
              type="button"
              className="btn small primary"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  confirm.kind === "invite"
                    ? window.greenlight.githubInvite(projectId, confirm.login)
                    : confirm.kind === "remove"
                      ? window.greenlight.githubRemoveCollaborator(
                          projectId,
                          confirm.login,
                        )
                      : window.greenlight.githubCancelInvite(
                          projectId,
                          confirm.id,
                        ),
                )
              }
            >
              {confirm.kind === "invite"
                ? "Yes, invite"
                : confirm.kind === "remove"
                  ? "Yes, remove"
                  : "Yes, cancel it"}
            </button>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => setConfirm(null)}
            >
              Back
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!list && !error && (
        <p className="muted small">Checking who has access…</p>
      )}
      {list && (
        <>
          <h4>Who has access</h4>
          {people.length === 0 && list.invites.length === 0 ? (
            <p className="muted small">Just you so far.</p>
          ) : (
            <ul className="release-uncommitted" data-testid="github-share-list">
              {people.map((c) => (
                <li key={`c-${c.login}`}>
                  <span className="grow">@{c.login}</span>
                  {c.role && <span className="chip plain info">{c.role}</span>}
                  <button
                    type="button"
                    className="btn small"
                    aria-label={`Remove @${c.login}`}
                    disabled={busy}
                    onClick={() =>
                      setConfirm({ kind: "remove", login: c.login })
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
              {list.invites.map((i) => (
                <li key={`i-${i.id}`}>
                  <span className="grow">@{i.login}</span>
                  <span className="chip plain warn">Invited</span>
                  <button
                    type="button"
                    className="btn small"
                    aria-label={`Cancel invite for @${i.login}`}
                    disabled={busy}
                    onClick={() =>
                      setConfirm({ kind: "cancel", id: i.id, login: i.login })
                    }
                  >
                    Cancel invite
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
