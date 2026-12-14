const MAX_STRING = 20000;
/** Token counts (inputTokens, total_tokens) are numbers, not secrets. */
const COUNT_KEY = /tokens$/i;
const SECRET_KEY = /(password|passwd|secret|token|api[_-]?key|authorization|cookie)/i;

const PATTERNS: Array<[RegExp, string]> = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL]"],
  [/Bearer\s+[A-Za-z0-9._~+/-]{10,}=*/gi, "Bearer [REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[API_KEY]"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "[API_KEY]"],
  [/\bAQ\.[0-9A-Za-z_-]{20,}/g, "[API_KEY]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[API_KEY]"],
  [/\bxox[abp]-[A-Za-z0-9-]{10,}/g, "[API_KEY]"],
];

function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Remove emails, API keys, bearer tokens and card-like numbers from text. */
export function redactString(input: string): string {
  let s = input.length > MAX_STRING ? input.slice(0, MAX_STRING) + "...[truncated]" : input;
  for (const [re, label] of PATTERNS) s = s.replace(re, label);
  s = s.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const digits = m.replace(/[ -]/g, "");
    return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? "[CARD]" : m;
  });
  return s;
}

/** Deeply redact any JSON-like value. Keys that look secret are replaced entirely. */
export function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 20) return "[too deep]";
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 1000).map((v) => redactDeep(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) && !COUNT_KEY.test(k) && typeof v !== "number" && typeof v !== "boolean" ? "[REDACTED]" : redactDeep(v, depth + 1);
  }
  return out;
}
