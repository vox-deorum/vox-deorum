# Configuration

Use the dashboard's **Setup wizard** to choose an AI service and model for agentic opponents. To use Vox Populi AI for every computer player, choose **Play without agentic AI** to skip model setup. You can configure a model later in **Settings**.

## Choosing a provider

A **provider** is the service that runs the AI. A **model** is the AI you choose from that service.

| Connection | What you need |
| --- | --- |
| OpenAI, Anthropic, Google, or another hosted provider | An API key and usage credit with that provider. |
| Codex through ChatGPT | Your ChatGPT sign-in. |
| Claude Code | Your local Claude Code sign-in. |
| A local model | A model server running on your computer. See [Running local models](#running-local-models). |

If you already use one of these services, start there. You can mix providers and models in the same game.

<a id="using-codex-with-chatgpt"></a>

## Connecting a provider

Follow the **Setup wizard** to sign in or enter your API key, then choose a model. Vox Deorum stores the key on your computer and sends it to the provider you selected. ChatGPT and Claude Code use your account sign-in. If setup can't connect, see [Troubleshooting](troubleshooting.md#setup-rejects-my-key-or-cannot-load-models).

## Choosing a model

Start with one model as your **Main AI**. Larger models generally make better decisions but cost more and take longer. A smaller model is a good place to start if you want a faster or cheaper game.

Leave the optional **Judge AI** off for your first game. If you try it later, this experimental setting lets a judge choose when to use the **Quick AI** for routine jobs or the **Deep AI** for bigger decisions. You can also assign different models to individual jobs.

## Controlling cost

You use more of a paid model when the AI makes more decisions or has longer conversations. To spend less:

- Choose a cheaper model.
- Assign fewer civilizations to the model and let Civilization V's built-in AI handle the rest.
- Give the strategist more turns between decisions.
- Set a spending limit with your provider if it offers one.

Local models have no per-turn API charge. Their speed and quality depend on your hardware.

## File workspace

File access lets an AI civilization take notes between turns and refer to past reports. It's off by default and can increase model usage.

To turn it on, set `"files": "write"` in your game configuration. Game notes rewind when you load an earlier save. Shared notes carry across games and don't rewind. Give opponents separate folders if you want them to keep their notes private from each other.

You can export notes and records from the telemetry page. For shared folders and other advanced settings, see [Seat files](../developers/vox-agents/workspace/files.md).

## Custom prompts

Prompts are the AI's written instructions. To customize them, copy the prompts you want to change from `vox-agents/prompts/` to your own folder, keeping their names and subfolders. Set `"prompts": "my-prompts"` in your game configuration to use `vox-agents/my-prompts/`. The AI still uses the built-in text for prompts you didn't copy.

Keep the template placeholders and decision instructions intact. Start a new session after editing. See [Prompt templates](../developers/vox-agents/framework/prompts.md) for the template rules.

## Response timeouts

If a slow model repeatedly times out, try a faster model or increase the [response timeouts](../developers/vox-agents/models/configuration.md#response-timeouts).

## Game settings

Leave DirectX 11 on unless you run into [startup or graphics problems](troubleshooting.md#the-game-wont-start-or-looks-wrong-when-it-does). It's the version used for development, recording, and livestreaming.

## Running local models

Run a model with [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai), or another server compatible with OpenAI's API. Enter the server's address in the **Setup wizard**. Running a model on your computer can keep its requests local and avoid API charges. Larger models need more capable hardware.
