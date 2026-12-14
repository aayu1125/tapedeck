import type { CassetteEntry } from "@tapedeck/core";

interface SpanLike {
  kind: string; name: string; startedAt: number; status: string; input?: unknown; output?: unknown; error?: { type: string; message: string };
}

/** Build the ordered list of tool results from the spans of a stored run. */
export function cassetteFromSpansLocal(spans: SpanLike[]): CassetteEntry[] {
  return [...spans]
    .filter((s) => s.kind === "tool")
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((s) => ({
      name: s.name,
      args: s.input ?? null,
      ...(s.status === "error" ? { error: s.error ?? { type: "Error", message: "tool failed" } } : { result: s.output ?? null }),
    }));
}
