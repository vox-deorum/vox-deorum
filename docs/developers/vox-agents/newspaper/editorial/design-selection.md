# Newspaper design selection

## Which design runs

Once there are enough stories to publish, the editor draws among eligible designs by these rules:

| Selection rule | Behavior |
| --- | --- |
| Draw pool | Designs with positive weight, a printable fallback title, and an eligible layout for the edition. |
| Competitive design | An eligible design whose weight is at least half the strongest design's weight. |
| First three published issues | A competitive design stays. |
| Later checks | After the first three issues, it joins a weighted draw at each check. |
| After six published issues | The next draw leaves it out if another competitive design is eligible. |
| Skipped checks | Do not advance the run. |

Use `when` to rule out a format that would be out of place. Knotted Cord Account, for example, fits the South American civs from Ancient through Renaissance, with extra weight for The Inca. Keep a general option for each era and a fallback if the era is missing. Compare choices across civs with the catalogue audit, and use `designSelection` in the [CLI replay audit](replay.md#iterate-on-a-rule-or-overlay) to see what happened in a recorded game.

A design's layouts choose how the stories on a page look. The [editor](editorial.md#pages-and-designs) fills pages by these rules:

| Layout rule | Behavior |
| --- | --- |
| Front | Four briefs and an optional lead. |
| Section | 2 or 4 briefs and an optional lead. |
| Breaking layouts | Front only. A breaking page emphasizes the lead. |
| Required layouts | Each design needs an unconditional ordinary and breaking layout with positive constant weights. |
| Stock layouts | Ordinary, breaking, and analysis. |
| Analysis layouts | Most put evidence beside the story on wide sheets and below it on narrow sheets. |
| Resize | Rearranges the same articles. |

### Audit coverage by civilization and era

From the repository root with workspace dependencies installed, build MCP with `npm run build -w mcp-server`, then run:

```sh
npm run newspaper:audit-designs
npm run --silent newspaper:audit-designs -- --json
```

The report shows which civs have few choices, which designs fall below the draw cutoff, and which groups get choices that a generic civ cannot draw or can draw only at a lower weight. The JSON includes each eligible design's raw and draw weights by civ and era. Add `--breaking` to check a breaking front instead of a regular one. The audit uses the stock catalogue and a synthetic opening issue with a known civ, no ideology, and no game events or prior issues, so it measures the draw pool. Use replay to study publication frequency and mastheads.
