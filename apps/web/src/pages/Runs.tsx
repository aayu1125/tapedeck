import { useState } from "react";
import { api } from "../api";
import { useLoad } from "../hooks";
import { ms, usd, ago, preview } from "../format";
import { go } from "../router";

export function Runs({ onAuthLost }: { onAuthLost: () => void }) {
  const [q, setQ] = useState("");
  const [failed, setFailed] = useState(false);
  const [offset, setOffset] = useState(0);
  const { data, error, loading } = useLoad(() => api.runs({ q, failed, offset }), [q, failed, offset], onAuthLost);
  return (
    <>
      <h1>Runs</h1>
      <p className="sub">Every recorded agent run. Open one to see each step and turn it into a test.</p>
      <div className="row" style={{ marginBottom: 14 }}>
        <input type="search" placeholder="Search by name or input" aria-label="Search runs" value={q} onChange={(e) => { setOffset(0); setQ(e.target.value); }} style={{ maxWidth: 320 }} />
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={failed} onChange={(e) => { setOffset(0); setFailed(e.target.checked); }} /> Only failed</label>
      </div>
      {error && <div className="err">{error}</div>}
      {data && data.runs.length === 0 && !loading && <div className="empty">No runs match. Record one with the SDK or run <code>npm run demo</code>.</div>}
      {data && data.runs.length > 0 && (
        <>
          <table>
            <thead><tr><th>Run</th><th>Input</th><th>When</th><th className="num">Steps</th><th className="num">Time</th><th className="num">Cost</th></tr></thead>
            <tbody>
              {data.runs.map((r) => (
                <tr key={r.id} className="link" onClick={() => go(`/runs/${r.id}`)}>
                  <td><a href={`#/runs/${r.id}`}>{r.name}</a> {r.failed ? <span className="pill bad">failed</span> : r.status === "error" ? <span className="pill warn">error</span> : <span className="pill ok">ok</span>}</td>
                  <td className="dim">{preview(r.input, 60)}</td>
                  <td className="dim">{ago(r.startedAt)}</td>
                  <td className="num">{r.spanCount}</td><td className="num">{ms(r.durationMs)}</td><td className="num">{usd(r.totalCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 12, justifyContent: "space-between" }}>
            <span className="dim">{offset + 1}–{Math.min(offset + 50, data.total)} of {data.total}</span>
            <span className="row">
              <button className="btn ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</button>
              <button className="btn ghost" disabled={offset + 50 >= data.total} onClick={() => setOffset(offset + 50)}>Next</button>
            </span>
          </div>
        </>
      )}
    </>
  );
}
