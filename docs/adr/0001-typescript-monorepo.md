# ADR 0001: TypeScript monorepo with pnpm workspaces
Status: accepted
Context: SDK, server, CLI and UI share types. Employers also expect TypeScript.
Decision: One repo, pnpm workspaces, strict TypeScript, shared `core` package with zod schemas as the single source of truth.
Consequences: One lint and test setup; the SDK and server cannot drift apart. Slightly more setup on Day 2.
