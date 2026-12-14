import { createHash } from "node:crypto";

/** Replace the changing parts of an error message so similar failures match. */
export function normalizeMessage(message: string): string {
  return message
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/\b[0-9a-f]{8,}\b/g, "<hex>")
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "<str>")
    .replace(/\d+(\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function fingerprint(rule: string, spanName: string, message: string): string {
  return createHash("sha1").update(`${rule}|${spanName}|${normalizeMessage(message)}`).digest("hex").slice(0, 12);
}
