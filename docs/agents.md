# Documentation guide

Use this guide for prose under `docs/`. Follow the [root rules](../AGENTS.md), including the ban on em dashes and defensive framing.

## Where pages belong

| Page kind | Home | Start with |
| --- | --- | --- |
| Player guide | `players/` | What the player can do and what they need to get started. |
| Developer guide or reference | `developers/<component>/`, with subfolders by topic; shared guides directly under `developers/` | What the subsystem does, where the code lives, and how to work on it. |
| Setup, operations, and release procedures | `developers/distribution/`; component procedures in component guides | Prerequisites and the commands to run. |
| System rules and data flow | [Architecture](developers/architecture.md) and [Protocol](developers/protocol.md) | How the system works. |
| Implementation plan | `plans/`, grouped by system or feature | Build order and implementation status. |
| Release changelog | `versions/` | Changes in that release. |

Do not hand-edit generated pages:

- Regenerate a component's TypeDoc pages in `docs/api/` with `npm run docs` in that component.
- Regenerate the MCP event reference in `mcp-server/docs/events/`: run `node extract-cpp-callhooks.js` and `node extract-lua-callhooks.js` in that folder to refresh `json/`, then update `md/` by following the [event page prompt](../mcp-server/docs/events/prompt.md). The [event schema guide](developers/mcp-server/schemas/events.md) covers the schema outputs and hook inventory.

## Structure and labels

- Make the reader clear in the opening. Put prerequisites where they first matter and link to the full instructions.
- For systems with several interacting parts, start with a Mermaid overview, then summarize stages and define shared inputs before the individual rules.
- Use smaller Mermaid diagrams for branching flows. Keep node labels to a name and one line of meaning; state the takeaway in the heading or lead sentence.
- Give each linkable concept a heading and open with its purpose. Keep headings stable once linked and repoint incoming links if a heading changes.
- Define a new term in the sentence or cell where it first appears and bold its name. Use the same term as the product and architecture docs.
- Put defaults beside setting names and reasons or exceptions in the cell or sentence they qualify.

## Formulas and examples

Use [Command Value and Priorities](developers/civ5-dll/unit-ai/commands/value.md) as the model for numeric references.

1. State the formula once, inline in backticks. Explain its pieces in a Part or Term table with a Reads as column.
2. Collect shared symbols in a table with Symbol, Meaning, and Scale or range columns.
3. Use one table of running inputs with a Source column. Say whether each input is supplied, a setting, or derived. State any different inputs before the example that uses them.
4. Use one row per case and one column per intermediate quantity, with the result last. Show edge cases in the table; include zero, typical, and capped results where applicable.
5. Label each constant in place the first time it appears in a table. Later rows may repeat it bare. For example: `700 (unit worth) × 0.4 (health share) × 30/100 (damage / max HP) = 84`.
6. Round for display only. Recompute every worked result with a scratch script.

## Measurements and snapshots

- Give measured values with units, their source, and the method and conditions needed to reproduce them. Label estimates and example inputs as such.
- Mark the version, date, or turn a snapshot describes. When values refresh at different times, say which are fixed and when the others update.

## Code and links

- Name files, functions and settings in backticks and describe their role. Use short identifiers and formulas; link to source or TypeDoc for implementation details. Do not copy source blocks.
- Fence runnable commands and give the fence a language.
- Use relative links with descriptive text. Link to the page that owns the detail. Prefer stable, primary sources for external links.
- Link to headings or files instead of line numbers.

## Before finishing

- Compare the old and new page to catch lost product rules, warnings, and exceptions. Move reference facts to the page that owns the topic after checking them against the code.
- Check that the page agrees with the architecture overview and the [documentation index](README.md).
- Verify every relative link and heading anchor, including incoming links to renamed headings.
