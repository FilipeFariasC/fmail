# FMail diagrams

Source-controlled Mermaid diagrams for the current implementation.

| Diagram             | Source                                           | Rendered                                           |
| ------------------- | ------------------------------------------------ | -------------------------------------------------- |
| Request flow        | [request-flow.md](request-flow.md)               | [request-flow.svg](request-flow.svg)               |
| Entity relationship | [entity-relationship.md](entity-relationship.md) | [entity-relationship.svg](entity-relationship.svg) |
| Send sequence       | [send-sequence.md](send-sequence.md)             | [send-sequence.svg](send-sequence.svg)             |

## Rendering

The diagrams are Mermaid code blocks in Markdown. GitHub and GitLab render them directly.

Committed SVG artifacts were generated with `@mermaid-js/mermaid-cli` 12.2.0 and Chromium. To regenerate them when Mermaid CLI is installed:

```sh
./scripts/render-diagrams.sh
```

Or use mise:

```sh
mise run diagrams
```

If `mmdc` is not installed, the Markdown Mermaid blocks remain the source of truth and no render step is required for review.

## Source of truth

The diagrams describe the implemented behavior and the executable migration. When they conflict, the code and [`migrations/0001_initial.sql`](../../migrations/0001_initial.sql) are authoritative.
