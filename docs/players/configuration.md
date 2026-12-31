# Configuration

Use the portal's **Setup wizard** to choose an AI service and model for agentic opponents. To use Vox Populi AI for every computer player, choose **With Vox Populi leaders** when Vox Deorum starts, which skips model setup. You can configure a model later in **Settings**.

## Choosing a provider

A **provider** is the service that runs the AI. A **model** is the AI you choose from that service.

| Connection | What you need |
| --- | --- |
| OpenAI, Anthropic, Google, or another hosted provider | An API key, with usage credit or a plan at that provider. |
| Codex through ChatGPT | Your ChatGPT sign-in. |
| Claude Code | Your Claude subscription sign-in. |
| A local model | A model server running on your computer. See [Running local models](#running-local-models). |

If you already use one of these services, start there. You can mix providers and models in the same game.

<a id="using-codex-with-chatgpt"></a>

## Connecting a provider

Choose how to connect, select your service and click **Continue**.

- **ChatGPT:** Vox Deorum gets Codex ready first. If you're already signed in to Codex, it uses that sign-in. Otherwise, enter the one-time code on the Codex sign-in page. Vox Deorum shows the code while you sign in and doesn’t save it.
- **Claude:** Click **Connect**. Vox Deorum gets Claude Code ready, then opens your browser so you can sign in within five minutes. If you're already signed in with Claude Code, it uses that sign-in, including one that bills an Anthropic Console account. Claude Code handles your password, and a saved Anthropic API key isn't used for this connection.
- **API key:** Paste your key and click **Find models**. Vox Deorum sends the key to your provider to find and use models. It stores the key on this PC when you save your choice.

You don't need to install Codex or Claude Code yourself. Vox Deorum downloads its own copy the first time, which can take a few minutes:

| Program | Disk space | Notes |
| --- | --- | --- |
| Codex | About 490 MB | Downloaded even if you already have Codex. |
| Claude Code | About 330 MB | After a Vox Deorum update, a newer copy may download on its own and replace the old one. |

If setup can't connect, see [Troubleshooting](troubleshooting.md#setup-rejects-my-key-or-cannot-load-models).

## Choosing a model

Start with one model as your **Main AI**. Larger models generally make better decisions but cost more and take longer. A smaller model is a good place to start if you want a faster or cheaper game.

If you came from **Play**, saving your model starts your new game or opens Civ V, depending on what you chose. To go back instead, choose **Change play style** on the first screen. If you opened the wizard from **Settings**, saving returns you there.

Every model list in the portal shows the models of the services you have connected. To use another service, choose **Set up** and its name in the list, for example **Set up OpenRouter**. The wizard opens on top of the page, and the model you pick goes into the list you came from. If you have no Main AI yet, the model you choose for all LLM leaders in **Play** becomes your Main AI when you save the setup.

**Customize models** lets you assign an experimental **Judge AI**, a **Quick AI** for routine jobs and a **Deep AI** for bigger decisions. Existing assignments stay in place unless you change them. [Automatic routing](../developers/vox-agents/models/tiers-and-triage.md#turning-triage-on) is a separate setting.

## Controlling cost

You use more of a paid model when the AI makes more decisions or has longer conversations. To spend less:

- Choose a cheaper model.
- Choose fewer LLM leaders and let Vox Populi lead the rest.
- Raise the number of turns under **Change strategy**.
- Set a spending limit with your provider if it offers one.

Local models have no per-turn API charge. Their speed and quality depend on your hardware.

## File workspace

File access lets an AI civilization take notes between turns and refer to past reports. It's off by default and can increase model usage.

To turn it on, set `"files": "write"` in your setup's file in `vox-agents/configs/`. Game notes rewind when you load an earlier save. Shared notes carry across games and don't rewind. Give opponents separate folders if you want them to keep their notes private from each other.

You can download notes and records as a zip from the **Telemetry** page. For shared folders and other advanced settings, see [Seat files](../developers/vox-agents/workspace/files.md).

## Custom prompts

Prompts are the AI's written instructions. To customize them, copy the prompts you want to change from `vox-agents/prompts/` to your own folder, keeping their names and subfolders. Set `"prompts": "my-prompts"` in your setup's file to use `vox-agents/my-prompts/`. The AI still uses the built-in text for prompts you didn't copy.

Keep the template placeholders and decision instructions intact. Start a new session after editing. See [Prompt templates](../developers/vox-agents/framework/prompts.md) for the template rules.

## Response timeouts

If a slow model repeatedly times out, try a faster model or increase the [response timeouts](../developers/vox-agents/models/configuration.md#response-timeouts).

## Running local models

Run a model with [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai), or another server compatible with OpenAI's API. Choose **Run a model on this PC** in the **Setup wizard**, select your server, check the address and click **Find models**. Changing the address affects all models using that server. Reenter the key if the new address requires one. If you used a local `gpt-oss-120b` as your Main AI before Vox Deorum stopped choosing it for you, choose it once more. Running a model on your computer can keep its requests local and avoid API charges. Larger models need more capable hardware.
