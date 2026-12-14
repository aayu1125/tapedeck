/** Optional LLM judge for any OpenAI-compatible endpoint (OpenAI, Ollama, Gemini compatibility mode, ...). */
export function makeJudge(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch) {
  const url = env["TAPEDECK_JUDGE_URL"];
  const model = env["TAPEDECK_JUDGE_MODEL"];
  if (!url || !model) return undefined;
  const key = env["TAPEDECK_JUDGE_KEY"];
  return async (criteria: string, input: unknown, output: string): Promise<{ pass: boolean; reason: string }> => {
    const res = await fetchImpl(`${url.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key && { authorization: `Bearer ${key}` }) },
      body: JSON.stringify({
        model, temperature: 0,
        messages: [
          { role: "system", content: 'You grade an AI agent answer against a criterion. Reply with JSON only: {"pass": true|false, "reason": "short reason"}.' },
          { role: "user", content: `Criterion: ${criteria}\n\nUser input: ${JSON.stringify(input)}\n\nAgent answer: ${output}` },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`judge endpoint returned HTTP ${res.status}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = data.choices?.[0]?.message?.content ?? "";
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) throw new Error("judge did not return JSON");
    const v = JSON.parse(m[0]) as { pass?: unknown; reason?: unknown };
    return { pass: v.pass === true, reason: typeof v.reason === "string" ? v.reason.slice(0, 200) : "" };
  };
}
