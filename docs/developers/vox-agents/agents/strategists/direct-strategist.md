# Direct strategist

`direct-strategist` plays like `simple-strategist` and also has [direct controls](../../../mcp-server/direct-control.md): it looks at the map and at its rivals as a human player does. This page is for developers who change how it spends a turn or who add an ability.

Choose it for a seat with `"strategist": "direct-strategist"`, or as "Direct Control LLM Strategist" in the game setup. Other strategists are not affected by it.

## Modules

Each ability is a module. A `DirectModule` (`src/strategist/direct/module.ts`) names its tools. Its instructions are the partial `prompts/direct/<module>.md`. The strategist only combines the modules.

| Module | Gives the strategist |
| --- | --- |
| View | The map, distances, a rival's front, and a comparison of strength |

To add an ability:

1. Add its MCP tools, if it has any, as described in [direct control](../../../mcp-server/direct-control.md#rules-for-a-tool).
2. Define the module in `src/strategist/direct/modules.ts`, or in its own file when it has behavior, and add it to `directModules`.
3. Write its partial in `prompts/direct/` and include it in `prompts/direct-strategist.md`.

## A turn

```
VoxPlayer
 └── DirectStrategist
      ├── getInitialMessages: the simple strategist's reports
      │     + turn supplement: failed calls
      ├── steps: tools of the modules
      └── set-flavors, set-strategy, or keep-status-quo ends the turn
```

The turn supplement (`src/strategist/direct/turn-supplement.ts`) is the last message of the prompt. It changes every turn, so it stays out of the [cached prefix](../../framework/caching.md). It also decides the kind of the turn, which sets the budget in `turnBudgets`:

| Kind | When | Steps | Seconds |
| --- | --- | --- | --- |
| Quiet | No call failed last turn | 4 | 60 |
| Eventful | A call failed last turn | 6 | 120 |

The game waits for the strategist, so a turn must end. On the last step, and on the first step after the time is up, the view tools are closed. All other tools stay open. The time is checked between steps, so a step that is already running finishes first.

The budget also applies with files on. The `quota` of the [files setting](../../workspace/files.md#step-budget) does not raise it.

A supplement stays pending until the strategist decides. A run that starts over because its reports did not fit therefore gets the same supplement again.

Failed calls of a turn appear at the start of the next one with the game's reason, because the final step has no later step in which the model could read them. Calls to a tool that the budget had closed are left out.
