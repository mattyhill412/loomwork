// Pure parsers for project detection: ProjectVersion.txt, Packages/manifest.json and .mcp.json.

export const UNITY_MCP_PACKAGE = "com.coplaydev.unity-mcp";
/** Known-good git URL for MCP for Unity (CoplayDev). */
export const UNITY_MCP_GIT_URL = "https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#v10.3.0";
export const DEFAULT_MCP_URL = "http://127.0.0.1:8080/mcp";
export const UNITY_ARCHIVE_URL = "https://unity.com/releases/editor/archive";
export const UNITY_HUB_URL = "https://unity.com/download";

export interface ProjectVersion {
  version: string;
  /** The editor's changeset (revision), from `m_EditorVersionWithRevision`, when present. */
  changeset?: string;
}

/** Reads `m_EditorVersion` and, if present, the changeset from `m_EditorVersionWithRevision: 6000.6.8f1 (237b6593792b)`. */
export function parseProjectVersion(text: string): ProjectVersion | null {
  const v = /^m_EditorVersion:\s*(\S+)\s*$/m.exec(text);
  if (!v) return null;
  const r = /^m_EditorVersionWithRevision:\s*(\S+)\s*\(([0-9a-f]+)\)\s*$/m.exec(text);
  return r && r[1] === v[1] ? { version: v[1]!, changeset: r[2]! } : { version: v[1]! };
}

/** Unity Hub deep link that installs this exact editor, or null without a changeset. */
export function unityHubLink(pv: ProjectVersion): string | null {
  return pv.changeset ? `unityhub://${pv.version}/${pv.changeset}` : null;
}

export type ManifestInfo = { valid: false } | { valid: true; mcp: string | null };

/** Whether Packages/manifest.json lists the Unity MCP package (and its version or git URL). */
export function parseManifest(text: string): ManifestInfo {
  try {
    const json = JSON.parse(text) as { dependencies?: Record<string, unknown> };
    const dep = json?.dependencies?.[UNITY_MCP_PACKAGE];
    return { valid: true, mcp: typeof dep === "string" ? dep : null };
  } catch {
    return { valid: false };
  }
}

export type McpJsonInfo = { valid: false } | { valid: true; servers: { name: string; url?: string }[] };

/** Reads .mcp.json's servers. `url` is set for http servers. */
export function parseMcpJson(text: string): McpJsonInfo {
  try {
    const json = JSON.parse(text) as { mcpServers?: Record<string, { url?: unknown }> };
    const raw = json && typeof json === "object" && json.mcpServers && typeof json.mcpServers === "object" ? json.mcpServers : {};
    const servers = Object.entries(raw).map(([name, s]) => ({ name, ...(s && typeof s.url === "string" ? { url: s.url } : {}) }));
    return { valid: true, servers };
  } catch {
    return { valid: false };
  }
}

/** The first http server URL in .mcp.json (Unity MCP preferred), or null. */
export function mcpServerUrl(info: McpJsonInfo): string | null {
  if (!info.valid) return null;
  const unity = info.servers.find((s) => s.url && /unity/i.test(s.name));
  return (unity ?? info.servers.find((s) => s.url))?.url ?? null;
}

export const MCP_JSON_TEMPLATE = JSON.stringify({ mcpServers: { UnityMCP: { type: "http", url: DEFAULT_MCP_URL } } }, null, 2);

/** The manifest.json line to add. */
export const UNITY_MCP_MANIFEST_LINE = `"${UNITY_MCP_PACKAGE}": "${UNITY_MCP_GIT_URL}",`;

/** Pulls `result` out of `claude -p --output-format json` output. */
export function parseClaudeJson(stdout: string): { result?: string; isError: boolean; costUsd?: number; sessionId?: string } | null {
  const line = stdout.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
  if (!line) return null;
  try {
    const o = JSON.parse(line) as { result?: unknown; is_error?: unknown; total_cost_usd?: unknown; session_id?: unknown };
    return {
      result: typeof o.result === "string" ? o.result : undefined,
      isError: o.is_error === true,
      costUsd: typeof o.total_cost_usd === "number" ? o.total_cost_usd : undefined,
      ...(typeof o.session_id === "string" && o.session_id ? { sessionId: o.session_id } : {}),
    };
  } catch {
    return null;
  }
}
