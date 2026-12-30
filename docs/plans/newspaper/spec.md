# Newspaper: specification of unbuilt behavior

This page covers only behavior that is not built yet. For everything else, start at the [newspaper developer guide](../../developers/vox-agents/newspaper/editorial/overview.md) and the [player guide](../../players/newspaper.md). The [roadmap](implementation.md) tracks the work.

## 1. Archive browsing

The player browses past issues by date, page, civilization, or city, and opens an issue in its original design. The archive uses one standard interface style for every publication and sits outside the paper. Today both readers list issues by turn, and the game reader can also switch papers.

## 2. Votes and settings in live play

Votes work in replay ([votes and preferences](../../developers/vox-agents/newspaper/editorial/editorial.md#votes-and-preferences)). In the game, they toggle on screen only.

| Feature | Behavior |
| --- | --- |
| Saved votes | Votes belong to the receiving civilization's campaign, are stored with its archive, and shape later coverage. The player can change or clear one. |
| Player settings | Adjustable publication frequency and LLM use, restored for the receiving civilization when a campaign loads. |
| Stronger controls | Topic muting and similar controls can come later. |

## 3. LLM editor

The **editor** selects items, merges angles, balances series with short pieces, and fills pages. The [authored editor](../../developers/vox-agents/newspaper/editorial/editorial.md#developments-selection-and-continuity) is built. The LLM editor receives the same triggers, series history, feedback, page definitions, and eligible designs.

| Area | LLM editor |
| --- | --- |
| Editorial choices | Uses weights as guidance, interprets developments within series history, connects angles, and assembles the issue. Can propose ad hoc angles from supplied triggers. |
| Writing | Uses authored variants or writes new ones suited to the story and design, with the same style guidance. |
| `llmOnly` templates | For stories that need bespoke interpretation, such as connecting several phases of a city's growth to earlier coverage. |
| Merging | Can propose and write combinations beyond the authored ones. A merged item keeps the contributing series keys and advances each series. |
| Ad hoc items | Get importance and series keys from the existing key grammar, and record their angle and supporting triggers. They can start or join a series, or stay short pieces. Useful ideas can later become authored templates. |
| Inference | May infer explanations from supplied sequences, relationships, and trends. Recorded quantities stay faithful, and prose qualifies uncertain causes when that helps the reader. |

| Situation | Required behavior |
| --- | --- |
| LLM disabled or unavailable | Keep the reading, series, and feedback experience through the authored editor. Skip `llmOnly` templates; eligible authored templates can cover the same development. |
| Generation fails | Use an authored variant when the template has one; otherwise drop the item. Assemble the issue from what remains. |
| Mode changes | Carry series history and feedback across modes, keeping archived text and votes. An authored template with the same key can continue a series the LLM started. |

## 4. Graphs

Graphs are a later extension. The catalogue must work without them.

| Requirement | Rule |
| --- | --- |
| Subjects | City population, trade income, cultural influence, or similar recorded measures. |
| Evidence | Preserve observations with clear subjects, dates, and units, and leave gaps visible. Observations supply the plotted values. |
| Template support | A template can request measures, subjects, periods, and supporting observations. |
| Authored coverage | Summarizes simple trends. |
| `llmOnly` coverage | Reviews growth, decline, and recovery across issues. The LLM writes the interpretation. |
| Storage | The plotted observations are saved with the issue. |

## 5. Save checkpoints

Today issues are stored in the game's MCP database, and [loading an older save](../../developers/vox-agents/newspaper/editorial/live.md#live-newspaper-archive) hides later issues until play reaches their turn. Checkpoints would match the archive to each save's own timeline.

| Location or action | Behavior |
| --- | --- |
| MCP database | The authoritative archive and editorial state, including immutable issues and checkpoint history. |
| Game save | Holds only a small checkpoint ID per receiver. Move the save with a matching campaign database backup to keep the archive. |
| Load a campaign | Resolve the saved checkpoint in MCP and show its history and preferences. Later revisions remain available to the saves that reference them. If the checkpoint cannot be found, show that the archive is unavailable and keep the reference. |

## 6. Later extensions

- Special editions published between regular checks.
- Generated illustrations, moving images and audio.
- A newspaper for LLM strategists. Today's paper serves human civilizations.
- Languages other than English, once the catalogue settles.
- Two story ideas with no stock trigger: expansion that creates a bottleneck in connections or resources, and national happiness improving while some cities get worse.
- Propaganda, censorship, press ownership, and happiness effects. These need separate design work; the paper's role is to inform and entertain.

## 7. Evaluating the LLM editor

[Plan 7](editorial/07-llm-editors.md) compares the two editors on the same recordings.

| Area | Questions to answer |
| --- | --- |
| Usefulness | Does a busy late-game issue explain home and neighboring civilizations? Do hints teach a mechanic or suggest a worthwhile next step, especially for new players? |
| Grounding | Are quantities faithful to evidence available by the reporting cutoff? Are inferred causes qualified in proportion? |
| Reading length | Does page count adapt to quiet and busy periods while important news stays easy to skim? |
| Series | Are developments easier to follow across turns, including a series that fades and returns? |
| Story mix | Do merged stories reveal a useful connection in one coherent item? Do short pieces add variety? |
| Editors and fallback | Can both modes sustain useful series, and how do their choices differ? Does losing or disabling generation leave a useful issue? |
