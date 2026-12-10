# Newspaper

Use this guide to find what the newspaper can report, write a story, or trace a published issue. Each issue draws on Civilization V evidence visible to one civilization, the **receiver**.

```mermaid
flowchart LR
    Recording["Live or saved MCP recording"] --> Evidence["Evidence visible to the receiver"]
    Evidence --> Editor["Triggers, templates, and selection"]
    Editor --> Archive["Saved issue and article sources"]
    Archive --> Reader["Browser reader"]
    Archive --> Export["Texture export"]
```

At each scheduled **check**, the editor reads dated evidence through a game turn called the **cutoff**. A published article keeps its sources and can carry an earlier observation turn. For example, a change in military posture on turn 186 can appear in the turn 190 issue.

Live publication and offline replay share the [dated MCP evidence query](../../../../../mcp-server/src/newspaper/evidence/queries.ts) and [authored editor](../../../../../vox-agents/src/newspaper/editorial/check.ts). The editor uses the [JSON catalogue](../../../../../vox-agents/newspaper/).

| To work on | Start here |
| --- | --- |
| Check what the editor can see | [News visibility](visibility.md) and [trigger facts](triggers/facts.md) |
| Write a trigger | [Trigger rules](triggers/overview.md), [constants and shortcuts](triggers/constants.md), [worked examples](triggers/examples.md), and [war and peace coverage](triggers/war-and-peace.md) |
| Write a template or variant | [Editorial decisions](editorial.md), [writing rules](../writing.md), and the [Writing Desk](writing-desk.md) |
| Trace an issue or validate a catalogue edit | [Replay evidence and audits](replay.md), [compare replays](evaluation.md), or [open a recording in the browser reader](../reader/replay.md) |
| Check publication and delivery | [Live publication](live.md), [live delivery](../reader/live-delivery.md), and [the packaged sample in Civilization V](../reader/renderer.md#show-an-issue-in-the-game) |
| Choose a design or render an issue | [Design selection](design-selection.md), [designs](../reader/designs.md), and [reader and export contracts](../reader/renderer.md) |
| Follow planned work | [Newspaper roadmap](../../../../plans/newspaper/implementation.md) |
