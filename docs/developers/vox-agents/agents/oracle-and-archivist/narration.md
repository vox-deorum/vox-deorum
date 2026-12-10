# Narration

The narrator pipeline turns [game recordings](../strategists/recording.md) and game knowledge into episode manifests.

## The narrators pipeline

The narrator design in `src/narrators/` has five stages, using recordings and game knowledge from all players. Assemble is implemented; stages 2 through 5 are proposals. `NarratorWorkspace` in `src/narrators/workspace.ts` manages the intermediate files so they can be inspected or edited between stages.

| # | Stage | LLM | What it does |
| --- | --- | --- | --- |
| 1 | Assemble | no | Parses `segments.jsonl`, validates and decomposes the segments into **episodes** (units identified by turn and player, timed relative to their source video file), and enriches them from the knowledge database with per-episode event counts, player information, and the game's winner. Output: an episode manifest (`episodes.json`). |
| 2 | Select | yes | Chooses which episodes the final video should keep. |
| 3 | Script | yes | Writes the narration for the selected episodes, drawing on the knowledge database. |
| 4 | Voice | no | Synthesizes the narration through a pluggable text-to-speech provider. |
| 5 | Video | no | Stitches the selected segments and audio into the final video with ffmpeg. |

Assembly runs as a `VoxSession` in `src/narrators/sessions/assemble-session.ts`. The [narrator guide](narrators/overview.md) covers running it and links to the later-stage designs.
