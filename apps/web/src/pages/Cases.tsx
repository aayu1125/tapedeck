import { api } from "../api";
import { useLoad } from "../hooks";
import { ago, preview } from "../format";

export function Cases({ onAuthLost }: { onAuthLost: () => void }) {
  const { data, error, reload } = useLoad(() => api.cases(), [], onAuthLost);
  return (
    <>
      <h1>Test cases</h1>
      <p className="sub">Runs you saved as tests. Pull them into your repo and run them in CI.</p>
      <div className="card" style={{ marginBottom: 16 }}>
        <span className="dim">Download and run them:</span>
        <pre style={{ marginTop: 8 }}>{"tapedeck pull --out cases\ntapedeck run examples/demo-agent/agent.mjs --cases cases --chaos"}</pre>
      </div>
      {error && <div className="err">{error}</div>}
      {data && data.cases.length === 0 && <div className="empty">No test cases yet. Open a run and choose <b>Save test case</b>.</div>}
      {data && data.cases.length > 0 && (
        <table>
          <thead><tr><th>Test</th><th>Input</th><th className="num">Tape</th><th>Saved</th><th /></tr></thead>
          <tbody>
            {data.cases.map((c) => (
              <tr key={c.id}>
                <td>{c.title}{c.sourceRunId && <div><a className="dim" href={`#/runs/${c.sourceRunId}`}>source run</a></div>}</td>
                <td className="dim">{preview(c.input, 60)}</td>
                <td className="num">{c.cassette.length} tool calls</td>
                <td className="dim">{ago(c.createdAt)}</td>
                <td className="num"><button className="btn danger" onClick={() => { if (confirm(`Delete "${c.title}"?`)) void api.deleteCase(c.id).then(reload); }}>Delete</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
