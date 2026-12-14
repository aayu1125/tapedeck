import { useEffect, useState } from "react";
import { api } from "./api";
import { useHash, go } from "./router";
import { Login } from "./pages/Login";
import { Overview } from "./pages/Overview";
import { Runs } from "./pages/Runs";
import { RunDetail } from "./pages/RunDetail";
import { Failures } from "./pages/Failures";
import { Cases } from "./pages/Cases";
import { Scores } from "./pages/Scores";

export const Logo = ({ size = 26 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="7" fill="#22262d" />
    <circle cx="10" cy="16" r="5" fill="none" stroke="#ffb224" strokeWidth="2.4" />
    <circle cx="22" cy="16" r="5" fill="none" stroke="#ffb224" strokeWidth="2.4" />
    <path d="M10 21h12" stroke="#ffb224" strokeWidth="2.4" />
  </svg>
);

const NAV: Array<[string, string]> = [["/", "Overview"], ["/runs", "Runs"], ["/failures", "Failures"], ["/cases", "Test cases"], ["/scores", "Reliability"]];

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const hash = useHash();

  useEffect(() => { api.session().then((s) => setAuthed(s.authenticated)).catch(() => setAuthed(false)); }, []);
  if (authed === null) return null;
  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  const out = () => setAuthed(false);
  const [, section = "", id = ""] = hash.split("/");
  let page;
  if (section === "runs" && id) page = <RunDetail id={decodeURIComponent(id)} onAuthLost={out} />;
  else if (section === "runs") page = <Runs onAuthLost={out} />;
  else if (section === "failures") page = <Failures onAuthLost={out} />;
  else if (section === "cases") page = <Cases onAuthLost={out} />;
  else if (section === "scores") page = <Scores onAuthLost={out} />;
  else page = <Overview onAuthLost={out} />;

  const active = "/" + section;
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><Logo /> Tapedeck</div>
        <nav className="nav" aria-label="Main">
          {NAV.map(([to, label]) => (
            <a key={to} href={`#${to}`} className={active === to || (to === "/" && section === "") ? "active" : ""}>{label}</a>
          ))}
        </nav>
        <div className="grow" />
        <button className="btn ghost" onClick={() => { void api.logout().finally(() => { setAuthed(false); go("/"); }); }}>Sign out</button>
      </aside>
      <main className="main">{page}</main>
    </div>
  );
}
