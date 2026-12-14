import { useState } from "react";
import { api } from "../api";
import { useLoad } from "../hooks";
import { ago } from "../format";

const LABEL: Record<string, string> = { passRate: "Tests passing", chaosSurvival: "Survives broken tools", stability: "Same answer every time", budgetOk: "Within cost and time budget" };
const col = (n: number) => (n >= 90 ? "var(--ok)" : n >= 70 ? "var(--warn)" : "var(--bad)");

export function Scores({ onAuthLost }: { onAuthLost: () => void }) {
  const { data, error } = useLoad(() => api.suiteRuns(), [], onAuthLost);
  const [pick, setPick] = useState(0);
  if (error) return <div className="err">{error}</div>;
  if (!data) return null;
  const runs = data.suiteRuns;
  if (runs.length === 0) return (<><h1>Reliability</h1><div className="empty">No suite runs yet. Run <code>tapedeck run agent.mjs --chaos</code> with <code>TAPEDECK_ENDPOINT</code> and <code>TAPEDECK_API_KEY</code> set.</div></>);
  const cur = runs[Math.min(pick, runs.length - 1)]!;
  const parts = cur.payload?.score?.parts ?? [];
  const series = [...runs].reverse();
  const W = 600, H = 120, step = series.length > 1 ? W / (series.length - 1) : 0;
  const pts = series.map((s, i) => `${i * step},${H - (s.score / 100) * (H - 10) - 5}`).join(" ");
  const chaos = cur.payload?.chaos;
  return (
    <>
      <h1>Reliability</h1>
      <p className="sub">One number for how well your agent holds up when its tools misbehave.</p>
      <div className="card meter">
        <div><div className="big" style={{ color: col(cur.score) }}>{cur.score}</div><span className="dim">out of 100 · {ago(cur.createdAt)}{cur.commitSha ? ` · ${cur.commitSha.slice(0, 7)}` : ""}</span></div>
        <div className="bars">
          {parts.map((p) => (
            <div key={p.name}><div className="bar-label"><span>{LABEL[p.name] ?? p.name}</span><span>{Math.round(p.value * 100)}%</span></div><div className="bar"><i style={{ width: `${p.value * 100}%` }} /></div></div>
          ))}
          {chaos && <span className="dim">Chaos: {chaos.survived} survived, {chaos.failed} failed, {chaos.unverifiable} unverifiable</span>}
        </div>
      </div>
      <h2>Trend</h2>
      <div className="card">
        <svg className="trend" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Reliability score over time">
          <line x1="0" x2={W} y1={H - 0.9 * (H - 10) - 5} y2={H - 0.9 * (H - 10) - 5} stroke="#2e333c" strokeDasharray="4 4" />
          <polyline fill="none" stroke="#ffb224" strokeWidth="2.5" vectorEffect="non-scaling-stroke" points={pts} />
        </svg>
      </div>
      {cur.payload?.cases && (
        <>
          <h2>Chaos results by test</h2>
          {cur.payload.cases.map((c) => (
            <details key={c.id} className="card" style={{ marginBottom: 8 }}>
              <summary>{c.title} <span className={`pill ${c.passed ? "ok" : "bad"}`}>{c.passed ? "passes normally" : "fails normally"}</span> {(c.chaos?.variants ?? []).some((v) => v.verdict === "failed") && <span className="pill bad">breaks under chaos</span>}</summary>
              <div className="variants">
                {(c.chaos?.variants ?? []).map((v) => (
                  <div className="variant" key={v.id}><span className={`pill ${v.verdict === "survived" ? "ok" : v.verdict === "failed" ? "bad" : "warn"}`}>{v.verdict}</span><span className="dim">{v.description}{v.verdict === "failed" ? ` — ${v.reason}` : ""}</span></div>
                ))}
              </div>
            </details>
          ))}
        </>
      )}
      <h2>History</h2>
      <table>
        <thead><tr><th>When</th><th>Label</th><th className="num">Score</th><th className="num">Passed</th></tr></thead>
        <tbody>
          {runs.map((r, i) => (
            <tr key={r.id} className="link" onClick={() => setPick(i)} style={i === pick ? { background: "var(--panel)" } : undefined}>
              <td>{ago(r.createdAt)}</td><td className="dim">{r.label ?? r.commitSha?.slice(0, 7) ?? ""}</td>
              <td className="num" style={{ color: col(r.score) }}>{r.score}</td><td className="num">{r.passed}/{r.passed + r.failed}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
