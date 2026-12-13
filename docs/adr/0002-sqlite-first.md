# ADR 0002: SQLite first, Postgres behind the same interface
Status: accepted
Context: The wedge is "works in two minutes". Requiring a database server breaks that.
Decision: Use Node's built-in `node:sqlite` (no native build step on Windows) in WAL mode behind a `Repository` interface. Add Postgres as a second implementation if time allows.
Consequences: Easy local use and tests. Write throughput is limited to one writer, which is fine for the stated target (see Design section 12).
