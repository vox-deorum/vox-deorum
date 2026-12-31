# Troubleshooting

Find your symptom below for a quick fix or more detailed steps. For general help, see [Getting Started](getting-started.md), [Configuration](configuration.md), or [Playing](playing.md).

| Symptom | Most likely fix |
| --- | --- |
| [Installer can't find Civilization V](#the-installer-couldnt-find-civilization-v) | Select the game folder in the installer. |
| [Installer refuses your game version](#the-installer-refuses-your-game-version) | Vox Deorum needs Steam build 4390913 or 26577625. |
| [Portal doesn't open](#the-portal-doesnt-open) | Wait a few seconds, then open the portal address shown in the console. |
| [Startup reports `ERR_PACKAGE_PATH_NOT_EXPORTED`](#startup-reports-a-package-export-error) | Close Vox Deorum and run the installer again. |
| [Setup rejects a key or can't load models](#setup-rejects-my-key-or-cannot-load-models) | Check the key, your connection, or the model server. |
| [Codex login doesn't start or finish](#codex-login-doesnt-start-or-finish) | Use the sign-in link and code shown in the portal. |
| [Mod doesn't seem active](#the-mod-doesnt-seem-active) | Start the game from the portal's **Play** page. |
| [Game won't start or looks wrong](#the-game-wont-start-or-looks-wrong-when-it-does) | Make sure **Use DX11** is on in **Settings**. |
| [Turn or AI looks frozen](#the-ai-isnt-doing-anything-or-a-turn-seems-stuck) | Make sure the game isn't paused. |
| [Game names appear in the wrong language](#game-names-appear-in-the-wrong-language) | Check for an older setting that forces English. |
| [Game crashed or lost its connection](#the-ai-stops-responding-partway-through-a-game) | Give Vox Deorum time to reconnect or restart the game. |
| [The diplomat doesn't reply](#the-diplomat-doesnt-reply) | Check your sign-in or API key and look for console errors. |
| [Responses are slow or costly](#responses-are-slow-or-the-game-costs-more-than-expected) | Try a faster or cheaper model. |
| [Need to report a bug](#collecting-logs-for-a-bug-report) | Download logs from the portal's **Debug** page. |

## The installer couldn't find Civilization V

Install Civilization V through Steam before running the Vox Deorum installer. The installer looks for the game in Steam libraries, including ones on other drives. If it cannot find the game, right-click **Sid Meier's Civilization V** in your Steam library and choose **Manage > Browse local files**. Select the folder Steam opens when the installer asks for the game folder. See [Getting Started](getting-started.md) for the full walkthrough.

## The installer refuses your game version

Setup accepts Civilization V's DirectX 11 game from Steam build 4390913 or 26577625. If `CivilizationV_DX11.exe` is missing, unreadable or from another build, setup stops before changing any files. Check that you selected the right game folder.

## The portal doesn't open

Give it a few seconds, then open the address shown in this launch's console. Ports can differ between launches. See [First launch](getting-started.md#first-launch) for startup and exit.

If startup stops, follow the remedy in the console. For example, repair the installation if a bundled file is missing. Look in the logs folder printed there. If startup stopped before logs began, copy the message before pressing Enter.

If the portal opens but Bridge or MCP fails to start, open **Debug** and check that service's log and **Agents**. Correct the reported problem and start the session again from **Play**. **On demand** means the service hasn't been needed yet.

If you open Vox Deorum twice, **Debug** links to the portal that controls Civilization V. Use that portal to manage the game. You can still browse telemetry in the second portal.

## Startup reports a package export error

`ERR_PACKAGE_PATH_NOT_EXPORTED` can mean an older dependency was left behind during an upgrade. Close Vox Deorum and run the installer again. The installer replaces the bundled `node_modules` folder before copying dependencies.

If you are using an older installer that still leaves this error, rename only the `node_modules` folder directly inside your Vox Deorum installation to `node_modules.old`, then reinstall. Keep your configuration and game data folders.

## Setup rejects my key or cannot load models

Open **Settings → Setup wizard** to try again. The wizard checks your connection by asking the provider for its list of models.

- **API key:** Enter the whole key without extra spaces. Check that it's active and your provider account has credit.
- **Network or provider error:** Check your internet connection and whether the provider is having an outage.
- **Local model:** Check that the server is running and you entered the right address.
- **Claude Code:** Open the Setup wizard and click **Connect** again. The first time needs an internet connection and about 330 MB of free disk space for the download. Finish the browser sign-in within five minutes. If you closed the sign-in page, go back and click **Connect** to open it again.

See [Configuration](configuration.md) for connection options.

## Codex login doesn't start or finish

Use the sign-in link and one-time code in the Setup wizard or an interactive terminal. You can sign in from another device. Vox Deorum keeps the code out of saved logs and the Debug page.

- **First start is slow.** Vox Deorum downloads Codex (about 490 MB on disk) the first time and waits up to 30 minutes for it to be ready. Check your internet connection and free disk space.
- **Browser never opened.** Open the link yourself and enter the code, or restart Vox Deorum to begin again.
- **Port busy.** Vox Deorum tries the next ports on its own. If the console says they are all occupied, close the programs using them, such as another Vox Deorum, and try again.
- **Sign-in takes too long.** After the download, you have five minutes to sign in. If the time runs out, click **Retry** in the Setup wizard.

If login still fails, the [developer Operations page](../developers/distribution/operations.md) covers running the proxy by hand for diagnosis.

## The mod doesn't seem active

Start the game from the portal's **Play** page to launch Civilization V with the mods and AI enabled. If the game still can't find the mods, run the installer again to replace the mod files and clear the game's cached text.

## The game won't start, or looks wrong when it does

Vox Deorum needs the DirectX 11 version of Civilization V. Check that **Use DX11** is on under **Settings → Game Settings**. If it was off, turn it on, choose **Save All** and start a new session. With it off, Vox Deorum starts the DirectX 9 game, where the bundled VP64 patch can't run, so the game closes before the map appears.

If **Use DX11** is already on, follow any message the game shows, then [collect logs](#collecting-logs-for-a-bug-report).

## The AI isn't doing anything, or a turn seems stuck

Check for a pause menu or a pop-up that's blocking the game, then resume. If the turn is still stuck, look for errors in the console, check your AI connection, and give larger models time to finish.

## Game names appear in the wrong language

Vox Deorum follows Civilization V's language for game names such as civilizations, leaders, technologies, and buildings. If names remain English in a non-English game, an older configuration may still force English. Change `database.language` from `en_US` to `auto` in the MCP server's `config.json`, and remove or change any `DB_LANGUAGE=en_US` environment setting, which takes precedence. Restart Vox Deorum after changing configuration. See the [MCP configuration reference](../developers/mcp-server/configuration.md) for where these settings are read.

Translations come from the installed game and mods. Missing translations fall back to English, then to a text key if English is also missing.

## The AI stops responding partway through a game

After a brief disconnect, Vox Deorum reconnects and retries on its own. After a crash on Windows, it tries up to three times to restart Civilization V. For a game you began with a setup's **Start**, it loads the newest save. If that save is from another game, the session stops, so open Civilization V again and load yours. If you opened Civilization V to start or load the game there, load your save yourself once the main menu appears. Step in if those attempts fail.

If you quit Civilization V yourself, the session ends and the game stays closed. See [Leaving a game](playing.md#leaving-a-game).

For a Bridge or MCP failure, **Debug** shows which service is restarting. AI decisions wait for Vox Deorum to verify the game and turn. After three automatic restarts in five minutes, use **Retry** on that page or press **R** in the interactive console. You can also [exit this launch](getting-started.md#first-launch). Unattended runs stop with an error instead of waiting for input.

## The diplomat doesn't reply

Replies stream from the model, so expect a short delay. Confirm your API key is valid or the ChatGPT sign-in completed, make sure the game is running and not paused, and check the console window for provider errors such as an exhausted quota or an unreachable endpoint.

## Responses are slow, or the game costs more than expected

Try a smaller model or assign fewer civilizations to it. A local model can help with API costs. See [Controlling cost](configuration.md#controlling-cost) for more options.

## Collecting logs for a bug report

The portal's **Debug** page collects the logs that help us diagnose a problem:

1. Open the portal and select **Debug**.
2. Turn on the **Civ 5 logging** switch, then restart Civ 5. The game reads this setting only when it starts.
3. Reproduce the problem in the game.
4. Click **Download all** to save a zip containing the latest Vox Deorum and Civ 5 log files plus a short setup summary.
5. Review the files before sharing them. Then [open an issue](https://github.com/CIVITAS-John/vox-deorum/issues/new). After a launch failure, you can instead use the console link or **Report on GitHub** on the **Debug** page. The link includes what failed and, when available, your Vox Deorum version and platform. Check the draft, add what you did and attach the zip if appropriate. Only you submit the report.

The zip collects logs and setup details. It doesn't collect your API keys or configuration files.
