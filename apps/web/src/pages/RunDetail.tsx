import { useMemo, useState } from "react";
import { api } from "../api";
import { useLoad } from "../hooks";
import { ms, usd, pretty } from "../format";
import { go } from "../router";

export function RunDetail({ id, onAuthLost }: { id: string; onAuthLost: () => void }) {
  const { data: run, error } = useLoad(() => api.run(id), [id], onAuthLost);
  const [sel, setSel] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [expect, setExpect] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const view = useMemo(() => {
    if (!run) return null;
    const t0 = Math.min(run.startedAt, ...run.spans.map((s) => s.startedAt));
    const t1 = Math.max(run.endedAt, ...run.spans.map((s) => s.endedAt));
    const depth = new Map<string, number>();
    const byId = new Map(run.spans.map((s) => [s.id, s]));
    const d = (id: string, guard = 0): number => (guard > 50 ? 0 : depth.get(id) ?? (() => { const p = byId.get(id)?.parentId; const v = p && byId.has(p) ? d(p, guard + 1) + 1 : 0; depth.set(id, v); return v; })());
    return { t0, span: Math.max(1, t1 - t0), depth: (s: { id: string }) => d(s.id) };
  }, [run]);

  if (error) return <div className="err">{error}</div>;
  if (!run || !view) return null;
  const chosen = run.spans.find((s) => s.id === sel) ?? null;
  const failedSpans = new Set(run.failures.map((f) => f.spanId).filter(Boolean));

  const save = () => {
    const assertions: Array<Record<string, unknown>> = [];
    if (expect.trim()) assertions.push({ type: "contains", value: expect.trim() });
    setBusy(true); setMsg(null);
    api.makeCase({ runId: run.id, title: title.trim() || run.name, assertions })
      .then(() => setMsg({ ok: true, text: "Saved as a test case." }))
      .catch((e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : "Could not save" }))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <p><a href="#/runs" className="dim">← All runs</a></p>
      <h1>{run.name} {run.failed ? <span className="pill bad">failed</span> : <span className="pill ok">ok</span>}</h1>
      <p className="sub">{ms(run.durationMs)} · {run.spanCount} steps · {usd(run.totalCost)} · {run.totalTokens} tokens</p>

      {run.failures.length > 0 && (
        <div className="card" style={{ marginBottom: 16, borderColor: "#6a2e29" }}>
          <b>What went wrong</b>
          {run.failures.map((f, i) => <div key={i} style={{ marginTop: 6 }}><span className="pill bad">{f.rule}</span> <span className="dim">{f.detail}</span></div>)}
        </div>
      )}

      <div className="split">
        <div>
          <div className="wf" role="list" aria-label="Run timeline">
            {run.spans.map((s) => {
              const left = ((s.startedAt - view.t0) / view.span) * 100;
              const width = Math.max(0.6, ((s.endedAt - s.startedAt) / view.span) * 100);
              const bad = s.status === "error" || failedSpans.has(s.id);
              return (
                <button key={s.id} role="listitem" className={`wf-row ${sel === s.id ? "sel" : ""}`} onClick={() => setSel(s.id)}>
                  <span className="wf-name" style={{ paddingLeft: view.depth(s) * 12 }}>{s.name}</span>
                  <span className="wf-track"><span className={`wf-bar ${bad ? "error" : s.kind}`} style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }} /></span>
                </button>
              );
            })}
            <div className="legend"><span><i className="dot" style={{ background: "var(--amber)" }} />model</span><span><i className="dot" style={{ background: "#6aa8ff" }} />tool</span><span><i className="dot" style={{ background: "var(--bad)" }} />failed</span></div>
          </div>
          <h2>Input and answer</h2>
          <pre>{pretty(run.input)}</pre>
          <div style={{ height: 8 }} />
          <pre>{run.error ? `${run.error.type}: ${run.error.message}` : pretty(run.output)}</pre>
        </div>

        <div>
          {chosen ? (
            <div className="card">
              <b>{chosen.name}</b> <span className="pill">{chosen.kind}</span> {chosen.status === "error" && <span className="pill bad">error</span>}
              <p className="dim" style={{ margin: "4px 0 10px" }}>{ms(chosen.endedAt - chosen.startedAt)}{chosen.model ? ` · ${chosen.model}` : ""}{chosen.tokensIn !== undefined ? ` · ${chosen.tokensIn}→${chosen.tokensOut ?? 0} tokens` : ""}</p>
              {chosen.error && <div className="err">{chosen.error.type}: {chosen.error.message}</div>}
              <div className="dim">Input</div><pre>{pretty(chosen.input)}</pre>
              <div className="dim" style={{ marginTop: 8 }}>Output</div><pre>{pretty(chosen.output)}</pre>
            </div>
          ) : <div className="empty">Pick a step to see its input and output.</div>}

          <div className="card" style={{ marginTop: 16 }}>
            <b>Turn this run into a test</b>
            <p className="dim" style={{ margin: "4px 0 10px" }}>Tool results are saved as a tape. The CLI replays them with no network and no cost.</p>
            <label>Test name<input type="text" value={title} placeholder={run.name} onChange={(e) => setTitle(e.target.value)} /></label>
            <label style={{ display: "block", marginTop: 8 }}>Answer must contain (optional)<input type="text" value={expect} onChange={(e) => setExpect(e.target.value)} /></label>
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn" disabled={busy} onClick={save}>Save test case</button>
              <button className="btn ghost" onClick={() => go("/cases")}>View test cases</button>
            </div>
            {msg && <div className={msg.ok ? "dim" : "err"} role="status" style={{ marginTop: 8 }}>{msg.text}</div>}
          </div>
        </div>
      </div>
    </>
  );
}
