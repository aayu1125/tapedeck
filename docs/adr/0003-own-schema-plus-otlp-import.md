# ADR 0003: Own stable trace schema, plus OTLP import
Status: accepted
Context: OpenTelemetry GenAI conventions are still in development, so attribute names may change.
Decision: Store our own small, versioned schema. Accept OTLP/HTTP JSON and map `gen_ai.*` attributes into it.
Consequences: We are stable today and interoperable. The mapping layer must be tested and may need updates when conventions change.
