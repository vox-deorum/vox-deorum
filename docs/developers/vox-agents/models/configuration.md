# Model configuration

Vox Agents supports several LLM providers. You name models in `vox-agents/config.json` and assign them to agents. Before a game starts, the framework checks those model references. Each agent selects its model through `getModel()`, so agents and players can use different models.

```
config.json "llms"           checked at session start            agent asks for a model
  default  -> openai/...  ──►  known alias? provider catalog?  ──►  getModel()
  diplomat -> codex/...        rules for known models
```

## Supported providers

| Provider | Credentials |
| --- | --- |
| OpenRouter, OpenAI, Anthropic, Google, AWS Bedrock, OpenAI-compatible endpoints | API keys in `.env` |
| Codex | The player's ChatGPT login, through a managed local proxy (see [Codex proxy](codex.md)) |
| Claude Code | The player's Claude subscription sign-in, through the [Claude Code program](#claude-code-program) |

Provider-specific code lives in `src/agents/models/providers/`. Those files import shared types and each other, but never `models.ts`.

### Google Vertex AI

Set `GOOGLE_GENAI_USE_VERTEXAI=true` in `vox-agents/.env` to send Gemini chat, Oracle streaming replays, and embeddings through Vertex AI. It uses the existing `GOOGLE_GENERATIVE_AI_API_KEY`. An API key selects Express Mode, so the location does not change the default URL.

The optional `GOOGLE_VERTEX_BASE_URL` overrides the publisher base URL and must be the full base URL without the model path, for example `GOOGLE_VERTEX_BASE_URL=https://aiplatform.googleapis.com/v1beta1/projects/YOUR_PROJECT_ID/locations/global/publishers/google`. Surrounding whitespace is trimmed; a blank or unset value keeps the SDK default. Restart Vox Agents after changing `.env`. The base URL applies only to Gemini chat and embeddings through Vertex AI.

## The config file

`vox-agents/config.json` holds the runtime settings. It is gitignored, so a fresh checkout has none. The effective config is the built-in defaults in `src/agents/config/defaults.ts` with the local file layered on top.

The defaults define an embedder and no Main AI. Until someone chooses one, anything that needs `default` stops with a message that says where to set it. A seat led by `none-strategist`, `null-strategist` or `human-strategist` still starts, with a warning that its diplomat has no model. A seat with its own `default` needs no Main AI. Earlier versions shipped `openai-compatible/gpt-oss-120b` as the Main AI. Someone who used it chooses it once more after upgrading, because `config.json` stores only what differs from the defaults.

| File | Role |
| --- | --- |
| `src/agents/config/load.ts` | Loads the config. |
| `src/agents/config/diff.ts` | Merges entries and computes the diff the portal's Config view shows. |

The `llms` block maps a name to a provider and model, for example `openai/gpt-5-mini`. Some names are special:

| Name | Meaning |
| --- | --- |
| `default` | The model any agent uses when it has no assignment of its own. |
| `embedder` | The embedding model. |
| `<agent>` | A model for one agent. |
| `small`, `large`, `<agent>.small`, `<agent>.large` | Models for the other tiers. See [Tiers and triage](tiers-and-triage.md). |
| `evaluator`, `<agent>.evaluator` | Models for triage. See [Evaluators](evaluators.md). |

The built-in registry contains only an openai-compatible `embedder`.

For embeddings, set `options.embeddingSize` to the vector width on the `embedder` model. `getEmbeddingModel` in `src/agents/models/models.ts` builds the configured OpenAI, Google, or OpenAI-compatible embedder.

## Response timeouts

Set these optional environment variables in `vox-agents/.env`, then restart Vox Agents. Both accept positive integer milliseconds up to 2,147,483,647; blank values leave the override unset. A malformed value stops Vox Agents at startup, and the settings page refuses to save one.

| Variable | What it controls |
| --- | --- |
| `LLM_FIRST_TOKEN_TIMEOUT_MS` | Wait from the start of each live model attempt until its first text, reasoning, tool input or call, or file output. Initial stream metadata does not end this wait. |
| `LLM_STREAM_TIMEOUT_MS` | Inactivity limit during streaming. Stream chunks and tool activity refresh the deadline after output starts. |

For example, `LLM_FIRST_TOKEN_TIMEOUT_MS=900000` allows 15 minutes for a model to start answering, while `LLM_STREAM_TIMEOUT_MS=120000` allows two minutes of inactivity afterward. A timeout cancels the attempt and enters the existing retry policy. Oracle batch requests bypass these settings.

### Defaults and precedence

| Provider | Default streaming inactivity limit |
| --- | --- |
| `openai-compatible` | 15 minutes |
| Google with `USE_FLEX=true` | 15 minutes |
| Codex | Derived from proxy startup and request deadlines; see [Codex proxy](codex.md). |
| All others | 5 minutes |

The live-attempt deadlines follow these rules:

1. `LLM_STREAM_TIMEOUT_MS` overrides the provider's inactivity limit.
2. With `LLM_FIRST_TOKEN_TIMEOUT_MS` set, each attempt starts with a fixed wait for its first output. Metadata and progress notifications cannot extend that wait. After output starts, stream chunks and tool activity refresh the inactivity deadline.
3. Without a first-token override, the inactivity limit applies from the start, and initial stream activity refreshes it.

### HTTP client deadlines

Synthetic and OpenAI-compatible endpoints also have HTTP deadlines. Slow servers may hold back response headers while loading a model or reading the prompt, so the header wait uses the first available value: first-token override, streaming override, then endpoint default. The body timeout takes the larger of the two overrides, substituting the endpoint default for each unset value.

Provider or proxy deadlines can still end a request earlier.

The settings are read and validated in `src/agents/models/timeouts.ts` and applied by `concurrency.ts` and `models.ts`. `src/utils/retry.ts` manages the initial and streaming deadlines and aborts each timed-out attempt through the signal it passes to the attempt.

## How a model reference is checked

Before any agent work starts, every model a session will use is checked. This is done by `src/agents/models/resolution.ts`, with recommended settings from `src/agents/models/rules.ts`.

1. **A name in `llms`.** Used as written. Local entries always win.
2. **A `provider/model` ID not in `llms`.** Looked up in that provider's live model list. A match is configured in memory for the rest of the process, using the recommended settings for that model family. Matching is exact first, then case-insensitive.
3. **Anything else** is an error, so a typo fails right away instead of running on the default model.

When lookup fails, or a provider's static list lacks the model, Vox Agents warns and builds the config from the rules. A live list that confirms the model is missing normally causes an error. Claude Code also accepts unlisted aliases and full model IDs, so it warns and builds their config instead.

Where each provider's list comes from:

| Provider | Model list |
| --- | --- |
| Codex | The managed proxy's authenticated live catalog. |
| Claude Code | The catalog the locally signed-in Claude Code runtime reports, through a small helper in `src/agents/models/providers/`. Cached until the portal refreshes its lists, with one lookup at a time. |
| TypeSafe | One fixed model, once its key is set. |
| AWS Bedrock | None. Its models are defined by hand. |
| Others | The provider's own model list. |

The portal's model lists come from the same lookups and are [kept between runs](../web-api.md#listing-models).

An agent with no `llms` entry runs on `default`. Preflight checks the agent's entry when present and `default` otherwise.

The rules scope automatic prompt middleware for open-weight models to `openai-compatible`, Chutes, and Synthetic.

## The Setup wizard

The Setup wizard prefers the player’s current model when the provider lists it, then a recommended model if available. Players can save from the list or use **Customize models** to edit the optional assignments.

| Choice | Saved as |
| --- | --- |
| Main AI | The `default` alias, with any recommended settings from the rules. |
| Judge AI (optional, off by default) | The shared `evaluator` entry. **Use Main AI** assigns the selected Main AI. |
| Quick AI and Deep AI (offered only with a judge) | The `small` and `large` aliases. Choosing **Use Main AI** removes that tier’s alias. Turning off an existing Judge removes all three assignments. Leaving the Judge off preserves manually assigned tiers. |

The wizard reads live model lists for API-backed and local providers. AWS Bedrock is set up by hand on the Settings page.

Agents can always use any tier when a caller asks for one. Automatic triage also needs the `triage` setting (see [Tiers and triage](tiers-and-triage.md)).

## Host tools for CLI models

Codex and Claude Code are full coding agents that could normally touch the host machine. The shared `hostTools` model option controls what they may do. It allows nothing by default and accepts only one value, `Web`.

|  | Claude Code | Codex |
| --- | --- | --- |
| `Web` turns on | Web fetch and web search | Live search |
| Always off | Working directory, file tools, shell. Any tool outside the allowed list is denied. | The sandbox stays disabled. |

`hostTools` is the only way the Claude Code CLI gets built-in tools. The game's tools reach it through an in-process MCP server named `vox`, so `toolMiddleware` is not supported for that provider: the prompt and Gemma modes fail when the model is built.

`src/agents/models/providers/host-tools.ts` checks the option once. Any other entry, including the retired `Read`, `Write`, and `everything`, fails with an error naming `Web`. File access comes only from the per-seat [files setting](../workspace/files.md), which works the same on every provider.

## Claude Code program

Claude Code models run through the `claude` program, which must match the Agent SDK version. Vox Agents never uses a copy the player installed themselves, though it does reuse that copy's sign-in. `ANTHROPIC_API_KEY` is removed from the program's environment, so requests use the player's Claude Code sign-in instead of that key. A sign-in made with an Anthropic Console account is accepted too, and its usage is billed there. The code is in `src/agents/models/providers/claude-code-runtime.ts`.

| Installation | Where the program comes from |
| --- | --- |
| Source checkout and Linux | The optional platform package that `npm install` adds next to the SDK. |
| Windows installer | Left out (about 328 MB unpacked). Downloaded with npm into `vox-agents/cache/claude-code/<SDK version>/`. |

The download starts when the program is first needed: **Connect** in the Setup wizard, a model lookup or a model request. After an update changes the SDK version, the next use downloads the new program and then removes older versions. The installer keeps the folder on update and deletes it on uninstall. The download has a 30-minute limit and the [browser sign-in](../web-api.md#signing-in-to-codex-and-claude-code) a 5-minute limit.

## Updating the Claude Agent SDK

The root `package.json` pins the Claude Agent SDK so model discovery and `ai-sdk-provider-claude-code` use the same SDK version and [program](#claude-code-program).

To update it, stop Vox Agents and run from the repo root:

| Command                                        | Effect                      |
| ---------------------------------------------- | --------------------------- |
| `npm run update:claude-agent-sdk`              | Move to the latest release. |
| `npm run update:claude-agent-sdk -- <version>` | Move to a specific version. |

The script (`scripts/dependencies/update-claude-agent-sdk.mjs`) updates the dependency, reinstalls, and prints each Claude Code model alias with the model it maps to, such as `opus => claude-opus-5-5`. If it cannot read the models, it prints a warning instead of the mapping, and the update still succeeds. It does not check the sign-in, and a signed-out program lists models too. Restart Vox Agents afterward.
