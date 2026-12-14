import { useCallback, useEffect, useState } from "react";
import { Unauthorized } from "./api";

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], onUnauthorized: () => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    setLoading(true);
    fn().then((d) => { setData(d); setError(null); })
      .catch((e: unknown) => { if (e instanceof Unauthorized) onUnauthorized(); else setError(e instanceof Error ? e.message : "Something went wrong"); })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(reload, [reload]);
  return { data, error, loading, reload };
}
