import { useState } from "react";
import { api } from "../api";
import { Logo } from "../App";

export function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="login">
      <form onSubmit={(e) => {
        e.preventDefault(); setBusy(true); setErr("");
        api.login(pw).then(onDone).catch((x: unknown) => setErr(x instanceof Error ? x.message : "Sign-in failed")).finally(() => setBusy(false));
      }}>
        <div className="brand"><Logo size={34} /> Tapedeck</div>
        <p className="sub" style={{ margin: 0 }}>Sign in with the admin password printed when the server started.</p>
        <label>Admin password
          <input type="password" autoFocus autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        {err && <div className="err" role="alert">{err}</div>}
        <button className="btn" disabled={busy || !pw}>Sign in</button>
      </form>
    </div>
  );
}
