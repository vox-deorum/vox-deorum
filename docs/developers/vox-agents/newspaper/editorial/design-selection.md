# Newspaper design selection

Use this guide to check whether an edition can draw a design and why the editor kept or switched it.

## Which design runs

A design needs positive weight, a printable fallback **masthead** (the paper's title), and a layout with positive weight for the front page. A front with an urgent story needs a breaking layout; a regular front can draw an ordinary or analysis layout. Sections draw only ordinary or analysis layouts and are left out if neither fits. Each design must define an unconditional ordinary and breaking layout with positive constant weights. See [how the editor fills the front and sections](editorial.md#pages-and-designs) and [how the reader renders layouts at different widths](../reader/designs.md#rendering-options).

An eligible design is **competitive** if its weight is at least half the strongest eligible design's weight. Only competitive designs enter the weighted draw. The **incumbent** is the design the most recent issue used.

| When | How the editor chooses |
| --- | --- |
| No earlier issue in the publication history | Draw a design from the competitive pool. |
| After one or two issues in a row with the same design | Keep the incumbent while it still fits the front and meets the cutoff. If it no longer qualifies, draw from the competitive pool. |
| After three or more issues in a row with the same design | Draw again at the next publication. After six in a row, leave the incumbent out of the next draw if another competitive design fits. |
| Skipped checks | The consecutive publication count stays the same. |

For example, if a design has run for six issues and a second competitive design fits the next front, the seventh issue changes design. If the incumbent is still the only competitive choice, it stays.

Use `when` to limit a design to the civilizations and eras it suits. Knotted Cord Account fits South American civilizations from Ancient through Renaissance, with extra weight for The Inca. Keep a general option for each era and a fallback for an unknown era.

In Ancient and Classical, every civilization can draw Forum Bronze (42) and can qualify for Potsherd Dispatches (22). Handprint Shelter (40) joins the Ancient pool and Scribe’s Roll (40) takes its place in Classical. For example, Austria can draw all three in Ancient. Egypt’s Winged-Sun Papyrus (80) raises the cutoff to 40, so Egypt draws from that design, Forum Bronze and Handprint Shelter.

### Audit coverage by civilization and era

From the repository root with workspace dependencies installed, build MCP with `npm run build -w mcp-server`, then run:

```sh
npm run newspaper:audit-designs
npm run --silent newspaper:audit-designs -- --json
```

The stock audit uses a synthetic opening issue with no ideology, game events, or prior issues. It tests each civilization across the eras, including an unknown era. Add `--breaking` to check a breaking front (default: regular).

The report shows thin pools, eligible designs below the cutoff, and choices that draw with greater weight than for an unlisted civilization. The JSON includes raw and draw weights for each eligible design by civilization and era. Use the [CLI replay audit](replay.md#iterate-on-a-rule-or-overlay) to see actual design runs and masthead choices.
