# ADR 0005: Chaos replay as a first-class feature
Status: accepted
Context: Passing tests on the happy path says little about an agent that calls unreliable tools.
Decision: Generate deterministic variants of each cassette that break one tool result at a time, and score survival. Variants are data transformations, so they are repeatable and need no network.
Consequences: Strong, explainable signal and a clear difference from plain trace tools. Judging "does not invent facts" needs the optional judge, so it is off by default and the hard checks (crash, loop, step limit) run without any model.
