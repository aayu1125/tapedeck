export interface Overview { runs: number; failedRuns: number; cost: number; tokens: number; avgMs: number; cases: number; latestScore: number | null }
export interface RunRow { id: string; name: string; startedAt: number; endedAt: number; status: "ok" | "error"; tags: string[]; totalTokens: number; totalCost: number; spanCount: number; failed: number; durationMs: number; input?: unknown; output?: unknown; error?: { type: string; message: string } }
export interface SpanRow { id: string; parentId: string | null; kind: string; name: string; startedAt: number; endedAt: number; status: "ok" | "error"; input?: unknown; output?: unknown; error?: { type: string; message: string }; model?: string; tokensIn?: number; tokensOut?: number; cost: number }
export interface RunDetail extends RunRow { spans: SpanRow[]; failures: Array<{ rule: string; spanId: string | null; fingerprint: string; detail: string }> }
export interface FailureGroup { fingerprint: string; rule: string; count: number; lastSeen: number; detail: string; exampleRunId: string; runName: string }
export interface CaseRow { id: string; title: string; input?: unknown; cassette: Array<{ name: string; args?: unknown; result?: unknown; error?: unknown }>; assertions: Array<Record<string, unknown>>; sourceRunId?: string; createdAt: number }
export interface ChaosVariant { id: string; description: string; verdict: "survived" | "failed" | "unverifiable"; reason: string }
export interface SuiteRun {
  id: string; createdAt: number; commitSha?: string; label?: string; score: number; passed: number; failed: number;
  payload?: { score?: { score: number; parts: Array<{ name: string; value: number; weight: number }> }; chaos?: { survived: number; failed: number; unverifiable: number }; cases?: Array<{ id: string; title: string; passed: boolean; chaos?: { variants: ChaosVariant[] } }> };
}

export class Unauthorized extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", "x-requested-with": "tapedeck", ...(init?.headers ?? {}) },
  });
  if (res.status === 401) throw new Unauthorized();
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { msg = ((await res.json()) as { error?: string }).error ?? msg; } catch { /* keep default */ }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  session: () => call<{ authenticated: boolean }>("/api/session"),
  login: (password: string) => call<{ ok: true }>("/api/login", { method: "POST", body: JSON.stringify({ password }) }),
  logout: () => call<{ ok: true }>("/api/logout", { method: "POST" }),
  overview: () => call<Overview>("/v1/overview"),
  runs: (q: { status?: string; failed?: boolean; q?: string; offset?: number }) => {
    const p = new URLSearchParams({ limit: "50", offset: String(q.offset ?? 0) });
    if (q.status) p.set("status", q.status);
    if (q.failed) p.set("failed", "1");
    if (q.q) p.set("q", q.q);
    return call<{ total: number; runs: RunRow[] }>(`/v1/runs?${p}`);
  },
  run: (id: string) => call<RunDetail>(`/v1/runs/${encodeURIComponent(id)}`),
  failures: () => call<{ groups: FailureGroup[] }>("/v1/failures"),
  cases: () => call<{ cases: CaseRow[] }>("/v1/cases"),
  makeCase: (body: { runId: string; title: string; assertions: Array<Record<string, unknown>> }) => call<CaseRow>("/v1/cases", { method: "POST", body: JSON.stringify(body) }),
  deleteCase: (id: string) => call<{ ok: true }>(`/v1/cases/${id}`, { method: "DELETE" }),
  suiteRuns: () => call<{ suiteRuns: SuiteRun[] }>("/v1/suite-runs"),
};
