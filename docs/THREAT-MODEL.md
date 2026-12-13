# Threat model (v1)

Assets: trace data (prompts and outputs may hold personal data), API keys, admin session, case files.

| # | Threat | Mitigation |
|---|---|---|
| 1 | Secrets or personal data sent inside prompts | SDK redaction before send; configurable patterns; docs warn clearly |
| 2 | Stolen project API key | Keys stored as SHA-256 hash only; shown once; rotate command |
| 3 | Brute-force on admin login | Scrypt password hash; rate limit; lockout delay |
| 4 | XSS from agent output shown in the UI | Render all trace text as text, never HTML; strict Content-Security-Policy |
| 5 | SQL injection | Parameterised queries only; no string-built SQL |
| 6 | Oversized or malicious payloads | Body size limit; schema validation (zod) on every route; span count limit per batch |
| 7 | Malicious case file executing code | Cases are data (JSON), never executed; agent code runs only from a path the user passes |
| 8 | Dependency compromise | Lockfile, Dependabot, `pnpm audit` in CI |
| 9 | CSRF on UI actions | SameSite cookies plus a CSRF header for mutating routes |
| 10 | Data kept forever | Retention setting (default 30 days) with a purge job |

Out of scope for v0.1: multi-tenant isolation, SSO, encryption at rest (use disk encryption), audit log.
