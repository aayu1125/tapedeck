import { api } from "../api";
import { useLoad } from "../hooks";
import { ms, usd, num, ago } from "../format";
import { go } from "../router";

export function Overview({ onAuthLost }: { onAuthLost: () => void }) {
  const o = useLoad(() => api.overview(), [], onAuthLost);
  const r = useLoad(() => api.runs({ failed: true }), [], onAuthLost);
  const d = o.data;
  return (
    <>
      <h1>Overview</h1>
      <p className="sub">What your agents did, what broke, and how sure you can be that they keep working.</p>
      {o.error && <div className="err">{o.error}</div>}
      {d && (
        <div className="stats">
          <div className="stat"><b>{num(d.runs)}</b><span>runs recorded</span></div>
          <div className="stat"><b style={{ color: d.failedRuns ? "var(--bad)" : undefined }}>{num(d.failedRuns)}</b><span>runs with a failure</span></div>
          <div className="stat"><b>{d.latestScore ?? "—"}</b><span>latest reliability score</span></div>
          <div className="stat"><b>{num(d.cases)}</b><span>test cases</span></div>
          <div className="stat"><b>{ms(d.avgMs)}</b><span>average run time</span></div>
          <div className="stat"><b>{usd(d.cost)}</b><span>{num(d.tokens)} tokens</span></div>
        </div>
      )}
      <h2>Latest failed runs</h2>
      {r.data && r.data.runs.length === 0 && <div className="empty">No failed runs yet. Send traces with the SDK, or run <code>npm run demo</code>.</div>}
      {r.data && r.data.runs.length > 0 && (
        <table>
          <thead><tr><th>Run</th><th>When</th><th className="num">Time</th></tr></thead>
          <tbody>
            {r.data.runs.slice(0, 8).map((x) => (
              <tr key={x.id} className="link" onClick={() => go(`/runs/${x.id}`)}>
                <td><a href={`#/runs/${x.id}`}>{x.name}</a> <span className="pill bad">failed</span></td>
                <td className="dim">{ago(x.startedAt)}</td><td className="num">{ms(x.durationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
