# Getting Started

Vox Deorum lets you play Civilization V against opponents powered by language models such as GPT, Claude, and Gemini. They make strategic decisions and talk to you in character.

## What you need

- Windows 10 or 11.
- [Civilization V](https://store.steampowered.com/app/8930/) installed through Steam, ideally with both expansions: _Gods & Kings_ and _Brave New World_. Vox Deorum builds on [Community Patch and Vox Populi](https://github.com/LoneGazebo/Community-Patch-DLL) and is tested with the full game.
- An AI service account or a local model. Hosted providers may charge for usage; see [Configuration](configuration.md).

## Install

1. Download the installer from the [releases page](https://github.com/CIVITAS-John/vox-deorum/releases).
2. Run it and confirm your Civilization V folder when asked. The installer sets up the mods and AI services for you.

The installer includes Vox Populi 5.5.0 with the fixes published after its release, so you don't install Vox Populi yourself. Start a new game after installing: saves from Vox Populi 5.2 don't load on 5.5. To finish a 5.2 campaign, stay on [Vox Deorum v0.15.0](https://github.com/vox-deorum/vox-deorum/releases/tag/v0.15.0), the last release for Vox Populi 5.2.

If the installer cannot find your game, see [Troubleshooting](troubleshooting.md).

## First launch

Start **Vox Deorum** from the Start Menu. It opens a console window and the dashboard in your browser. Keep the console open while playing and use its prompt to stop when you finish. If the dashboard does not open, visit `http://localhost:5555`.

Follow Setup to connect an AI service and choose your Main AI. Keep the optional Judge AI off for your first game.

Then open **Play** and follow the game setup. You can play normally, watch the AIs play, or direct a civilization's strategy while the game handles its units and cities. Start with the default settings; Vox Deorum launches Civilization V with the mods enabled.

## Game options

Advanced Setup adds a **Vox Deorum Tactical Search** checkbox, ticked by default. It gives every AI civilization Vox Deorum's tactical search: aircraft join ground and naval plans, units guard or raid trade routes, battlefields share units by priority, and combat scoring follows the leader's military flavors. Untick it to play with stock Vox Populi combat behavior. Saves made before the option existed load with it off.

## Next steps

- [Playing](playing.md): how the AI plays and how to talk to other civilizations.
- [Configuration](configuration.md): choosing models, controlling cost, and optional customization.
- [Replay](replay.md): rewatching a game.
- [Troubleshooting](troubleshooting.md): help with installation, connections, and gameplay.
