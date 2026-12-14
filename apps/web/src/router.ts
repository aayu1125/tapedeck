import { useEffect, useState } from "react";

export function useHash(): string {
  const get = () => window.location.hash.replace(/^#/, "") || "/";
  const [h, setH] = useState(get);
  useEffect(() => {
    const on = () => setH(get());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return h;
}
export const go = (path: string) => { window.location.hash = path; };
