# Model middleware

Vox Agents handles provider differences through **middleware**: model wrappers that adjust requests and replies. They adapt tool calling, forced calls, and rate limits so agents can use the same interface.

`getModel` (`src/agents/models/models.ts`) builds the wrapped model. The AI SDK runs the wrappers from the outside in, so the outermost one sees the prompt first:

```
outermost
  │ capability text           (bash workspace, or Web on Codex or Claude Code)
  │ tool middleware           prompt mode (other models), Gemma, or default rescue
  │ think-tag extraction      (thinkMiddleware option)
  │ Claude Code handling      system-message demotion and cache markers,
  │                           required tool choice,
  │                           response handling, and the native tool session
  │ provider-specific         required tool choice (Anthropic, Vertex Claude, Codex),
  │                           Codex response handling
  ▼
provider
```

This is layer 3 of [Prompts and tool calling](../framework/prompts.md).

## What each wrapper changes

| Middleware | File | Effect |
| --- | --- | --- |
| Capabilities | `src/agents/models/capability-prompt.ts` | Adds an `# Extra Capabilities` section to the system text. See [Capability reminder](#capability-reminder). |
| Tool rescue, prompt mode | `src/agents/models/tool-rescue/` | Replaces native tools with text instructions. See [Prompt-mode tool calling](#prompt-mode-tool-calling). |
| Tool rescue, default | `src/agents/models/tool-rescue/middleware.ts` | Changes no prompt text. It recovers tool calls a model wrote as JSON text instead of a real call. |
| Gemma | `hermesToolMiddleware` from `@ai-sdk-tool/parser` | Hermes-style tool block for Gemma models. |
| Claude Code session | `src/agents/models/providers/claude-code-session.ts` | Keeps a live CLI query across an agent run's steps and serves its tools through the `vox` MCP server. Requests without function tools bypass it. See [Claude Code native tools](#claude-code-native-tools). |
| Claude Code prompt | `src/agents/models/providers/claude-code-prompt.ts` | Turns every system message into a user message, because the provider sends the whole prompt as one CLI user turn anyway. Message options are kept, and the first two cache anchors become Claude Code cache markers (see [Claude Code caching](../framework/caching.md#claude-code)). Installed by `buildClaudeCodeModel`. |
| Required tool choice | `src/agents/models/providers/required-tool-choice.ts` | For providers that refuse a forced tool call, relaxes it to "tools allowed". Always adds a sentence naming the tools that end the turn, unless no offered tool does. |
| Codex response | `src/agents/models/providers/codex-response.ts` | See [Codex](#codex). |

The two wrappers that add system text use `appendSystemInstruction` (`src/agents/models/providers/system-prompt.ts`), which appends to the first system message or creates one. Both build their text from the run's offered tools and ignore whether the step requires a call, so their text stays the same on every step. The closing reminder at the end of the request says what is actually required.

## Other request handling

These wrappers do not change prompt text:

- **Concurrency limits** in `streamTextWithConcurrency` (`src/agents/models/concurrency.ts`) cap parallel requests per model.
- **Provider outages** use exponential backoff. HTTP 503 and equivalent service unavailable errors in the response are retried even if the provider marks them as final.
- **Claude Code subscription limits** wait until the provider's reset time. If no valid reset time is given, they retry slowly.
- **Provider-executed calls.** Claude Code and Codex can run their own built-in tools (such as web search). These show in the dashboard and are recorded as built-in tool spans after the fact. Progress updates alone do not count as success: a failed or missing final result is recorded as an error.

## Capability reminder

A model call that has `bash` or CLI web access gets one system reminder, built by `capabilityInstruction` in `src/agents/models/capability-prompt.ts`.

| Part | Included when |
| --- | --- |
| Intro | Whenever the reminder is added. When the request declares completion tools, it names them and asks for every other call in the same response, since a completion call ends the run with no step left to inspect results (see [Prompts and tool calling](../framework/prompts.md)). |
| Workspace | The request offers the `bash` tool (any provider). Covers note keeping, where game notes and general lessons go, the step budget, and the output limit per stream, as described in [Seat files](../workspace/files.md). |
| Web | Codex or Claude Code with `hostTools: ["Web"]`. |

The Workspace part is rendered from `vox-agents/prompts/workspace.md` through the run's prompt folder (see [Prompt files](../framework/prompt-files.md)). It depends on the files setting and terminal tools, keeping that part of the prompt stable for [caching](../framework/caching.md).

Model-step spans record what was enabled in `host.capability`, comma-separated:

1. `write` when the seat's files include a writable folder, otherwise `read` when files are on.
2. `web` for Codex or Claude Code with `Web`.

For example, a Codex seat with `files: "write"` and `Web` records `write,web`. Steps with neither leave the attribute out.

## Prompt-mode tool calling

Some models do not call tools reliably. They run in **prompt mode**, set with `options.toolMiddleware: 'prompt'` in the model config. The model is taught to write tool calls as JSON text, and the middleware turns that text back into real tool calls. Claude Code calls tools natively instead (see [Claude Code native tools](#claude-code-native-tools)), and `buildClaudeCodeModel` rejects the `prompt` and `gemma` tool middleware for it.

```
inbound                                        outbound
┌────────────────────────────────┐              ┌────────────────────────────────┐
│ native tools ──► text          │              │ JSON text in the reply         │
│   instructions                 │              │   ──► real tool calls          │
│ earlier tool calls and results │    model     │ leftover code fences removed   │
│   ──► plain text               │ ──────────►  │   before the reply is stored   │
│ tools removed from the request │              │                                │
└────────────────────────────────┘              └────────────────────────────────┘
```

| Piece | File | Notes |
| --- | --- | --- |
| Assembly | `src/agents/models/tool-rescue/middleware.ts` | Connects the inbound and outbound halves. |
| Inbound transform | `src/agents/models/tool-rescue/transform-params.ts` | Places the instructions: before the first user message under action framing, inside the first system message for `systemPromptFirst` models, otherwise as a new first system message. |
| Instruction text | `createToolPrompts` in `src/agents/models/tool-rescue/prompt.ts` | Lists every offered tool with its JSON schema. Required and optional steps share one wording, since the closing reminder carries the requirement. |
| History as text | `convertPromptToolMessagesToText` in the same file | Rewrites earlier calls and results in the format the model is taught. |
| Reading replies | `generate.ts`, `stream.ts`, `extract.ts`, `recovery.ts` in `src/agents/models/tool-rescue/` | Pull tool calls out of the reply text. |
| Call text format | `formatToolCallText`, `formatToolResultText` in `src/agents/models/text-cleaning.ts` | Shared by the history rewrite and the reply parser. |
| Framing | `FRAMING_PRESETS` in `prompt.ts`; `resolveToolFraming` in `src/agents/models/models.ts` | Termed "tool" by default. `options.framing` can select "action" instead, mainly for Oracle replay, and `reframeToolWording` rewrites the agent's system text to match. |

Because the instructions are built from the offered tools, they do not change when a step allows fewer tools.

A text call to a removed tool is still recovered by name and then rejected like a native call (`tests/mock/agents/runtime/narrowed-tool-rejection.test.ts`).

## Claude Code native tools

Claude Code calls an agent run's function tools through an in-process MCP server named `vox`. A **live query** is the CLI conversation that stays open across Vox Deorum steps. `src/agents/models/providers/claude-code-session.ts` manages its lifecycle:

1. Start a query with the full prompt and a fresh `vox` server exposing the run's game tools and `bash`.
2. When the CLI calls those tools, park their MCP handlers until Vox Deorum supplies results.
3. At the end of the assistant message, export the calls and end the Vox Deorum step. The AI SDK and Vox Deorum execute them.
4. On the next step, hand the results to the parked handlers and resume the same query. Trailing user text, such as the closing reminder, accompanies the last result.

### Tool names

The CLI needs names qualified with its MCP server prefix:

| Location | Name |
| --- | --- |
| Vox Deorum tool declaration and exported call | `<name>` |
| CLI tool call | `mcp__vox__<name>` |
| Backtick tool mentions in prompt text and tool descriptions, outside fenced code; earlier call/result names | Rewritten to `mcp__vox__<name>` |
| Tool output contents | Kept as received |

This translation keeps the model from copying a bare name such as `bash` into a call the CLI cannot find.

### Query boundaries

A fresh query receives the full prompt when any of these conditions holds:

- The model configuration or tool names change.
- The next prompt does not answer the calls handed out by the session.
- The query has finished or failed.

A message containing only Web calls stays within the current Vox Deorum step. A Web call still running when the step ends is reported with its result in the step where that result arrives.

The session checks the CLI's init message and fails the query if it exposes built-in tools outside the configured host tools. Requests without function tools, including JSON evaluations and plain chat, go straight to the provider. A tool choice of `none` also bypasses the session; a choice naming one tool narrows the `vox` server to that tool.

`buildClaudeCodeModel` installs required-tool-choice handling, prompt middleware (system-message demotion and cache markers), and response middleware.

The session depends on how the CLI reports tool calls, so `npm run test:claude-code` (in `vox-agents`) checks it against the real CLI. Rerun it after upgrading the Agent SDK or the Claude Code provider.

## Codex

Codex responses need extra handling, done in `codex-response.ts`:

- Codex reports its own built-in activity as `tool_calls` and `tool_results`. The middleware turns these into provider-executed tool events, removes them from the history sent back next time, and leaves game tools for Vox Agents to run.
- It sends the previous step's response id between steps of one agent run (see [Thread continuation](codex.md#thread-continuation)).

How the proxy itself is started, restarted, and updated is on the [Codex proxy](codex.md) page.
