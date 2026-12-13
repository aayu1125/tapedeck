# ADR 0004: Deterministic replay with cassettes
Status: accepted
Context: Live tool calls make tests slow, costly and flaky.
Decision: Tool results are recorded per case; replay serves them in order; an unexpected tool call fails with CASSETTE_MISS.
Consequences: Tests are free and repeatable. Model calls are not replayed by default (the new model output is what we test); a flag can pin them for pure tool-logic tests.
