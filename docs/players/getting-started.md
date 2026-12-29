# Getting Started

Vox Deorum adds opponents powered by language models like GPT, Claude, and Gemini to Civilization V. They make strategic decisions and talk to you in character.

## What you need

- Windows 10 or 11.
- [Civilization V](https://store.steampowered.com/app/8930/) installed through Steam, with the _Gods & Kings_ and _Brave New World_ expansions. Vox Deorum builds on [Community Patch and Vox Populi](https://github.com/LoneGazebo/Community-Patch-DLL) and is tested with the full game.
- For language-model features such as agentic opponents and diplomacy chat, an AI service account or a local model. Hosted providers may charge for usage; see [Configuration](configuration.md).

## Install

Before you install:

- **Check your game build.** Vox Deorum supports the DirectX 11 game from Steam build 4390913 or 26577625. See [Troubleshooting](troubleshooting.md#the-installer-refuses-your-game-version).
- **Use the DirectX 11 game** with the [Visual C++ x64 runtime](https://aka.ms/vs/17/release/vc_redist.x64.exe) 14.44 or later. The 32-bit game has no Vox Deorum AI connection.
- **Remove a 43-civ or modpack installation of VP64.**
- **Plan on a new game.** Saves from earlier releases won't load. To finish a 5.2 campaign, use [Vox Deorum v0.15.0](https://github.com/vox-deorum/vox-deorum/releases/tag/v0.15.0), the last release to support Vox Populi 5.2.

Then install:

1. Download the installer from the [releases page](https://github.com/CIVITAS-John/vox-deorum/releases).
2. Close Civilization V. Run the installer and confirm your Civilization V folder when asked. It sets up the mods and AI services for you.

The installer includes standard 22-civ Vox Populi 5.5.1, EUI and the VP64 0.1b10 patch. If you previously switched VP64 off, run `vp64helper.exe on` from `MODS\(1) Community Patch` before playing. If the installer cannot find your game, see [Troubleshooting](troubleshooting.md).

## First launch

Start **Vox Deorum** from the Start menu. Keep its console window open while you play. If the dashboard doesn't open in your browser, use the address printed in that window. Closing a tab leaves Vox Deorum running.

To stop this launch, choose **Debug → Exit Vox Deorum**. Confirm if a game is active. For a controlled desktop game, **Also close Civilization V** starts checked. Save before closing, or clear the box to keep playing. In the console, press **Q** to leave the game open or **K** to request that it close, then **Y** to confirm. Check the game window after requesting closure. A headless game always closes with its launch. Other launches keep running.

The dashboard opens with a short overview, then asks how you would like to play:

| Choice | What you need | What happens next |
| --- | --- | --- |
| **With LLM leaders (GPT, Claude, etc.)** | A cloud or local model | You choose how many leaders use an LLM |
| **With Vox Populi leaders and LLM diplomats** | A cloud or local model | Civilization V opens |
| **With Vox Populi leaders** | Nothing else | Civilization V opens |

If your choice needs a model and none is connected, the Setup wizard opens so you can connect an AI service and choose your Main AI. You can leave the optional Judge AI off for your first game. The question returns each time you start Vox Deorum, with your last choice selected.

With LLM leaders, there are two ways to set up the game:

- **Set up in Civ V** opens the game with the mods enabled. Start a new game there, and the first computer players in its list get the LLM leaders. If you asked for more than the game has rivals, the extra ones are left out.
- **Set up in Vox Deorum** lets you choose the players, map and rules in the dashboard, and save them as a [setup](playing.md#saved-setups) you can start again.

Right after installing, Vox Deorum needs a moment to read your game's maps and civilizations. The setup editor fills in its lists when that is done. If it asks you to open Civ V instead, choose **Load a game** on the **Play** page once, wait for the game's menu, and return to the editor.

## Game options

In **Advanced Setup**, **Vox Deorum Tactical Search** is on by default. It lets every AI civilization include aircraft in ground and naval plans, guard or raid trade routes, and send units to the battles it considers most important. Leaders' military preferences also shape their combat decisions. Turn the setting off for standard Vox Populi combat behavior. Saves made before the option existed load with it off.

During a game, press **Esc** and choose **VP64 OPTIONS** to change the 64-bit patch's settings, such as its animation options. Each change is saved at once, and the screen says when it takes effect. Some settings are locked in network and hot seat games.

## Next steps

- [Playing](playing.md): how the AI plays and how to talk to other civilizations.
- [Configuration](configuration.md): choosing models, controlling cost, and optional customization.
- [Replay](replay.md): rewatching a game.
- [Troubleshooting](troubleshooting.md): help with installation, connections, and gameplay.
