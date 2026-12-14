import { api } from "../api";
import { useLoad } from "../hooks";
import { ago } from "../format";
import { go } from "../router";

export function Failures({ onAuthLost }: { onAuthLost: () => void }) {
  const { data, error } = useLoad(() => api.failures(), [], onAuthLost);
  return (
    <>
      <h1>Failures</h1>
      <p className="sub">The same problem seen many times is shown once, with a count. Fix the top row first.</p>
      {error && <div className="err">{error}</div>}
      {data && data.groups.length === 0 && <div className="empty">Nothing has failed. That is either good news or no traces yet.</div>}
      {data && data.groups.length > 0 && (
        <table>
          <thead><tr><th>Problem</th><th>Rule</th><th className="num">Seen</th><th>Last</th></tr></thead>
          <tbody>
            {data.groups.map((g) => (
              <tr key={g.fingerprint} className="link" onClick={() => go(`/runs/${g.exampleRunId}`)}>
                <td>{g.detail}<div className="dim">in {g.runName}</div></td>
                <td><span className="pill bad">{g.rule}</span></td>
                <td className="num">{g.count}×</td><td className="dim">{ago(g.lastSeen)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
