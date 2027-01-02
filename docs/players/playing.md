# Playing

In a Vox Deorum game, a language model acts as the **strategist** for each civilization you assign to it. You can play alongside those civilizations, watch the AIs play, or direct a civilization's strategy yourself. Choose how you want to play when you [start a game](getting-started.md).

## Saved setups

The **Play** page lists your setups. Each one holds the players and the rules of a game. The pencil edits a setup, and **…** next to it duplicates or deletes it.

The setup you last played or changed is at the top of the page. Click another one in the list to bring it there. There are two ways to play it:

- **Quick start** starts a game right away with the setup's map and rules, and the number of players shown on the button. If Civilization V is already open, save your game there, then choose **Close Civ V and start**. If it asks you something before closing, answer it in the game.
- **Open Civ V** opens the game's menu, where you start or load a game yourself. A new game gets the setup's leaders and Tactical Difficulty, and you choose the map and other rules there. If it has more players than the setup, Vox Populi leads the rest. It is offered only when you play a civilization yourself.

When you only watch, **Quick start** is called **Watch a new game**.

To make a setup, choose **New setup**, answer the questions, and choose how to play. Your answers are saved as a setup, such as "3 LLM leaders", and the same answers use that setup again. **All options** opens the setup editor.

In the setup editor, each row is a civilization. Choose who leads it:

| Leader | What it means |
| --- | --- |
| **You** | You play it. Only player 1 can be you. |
| **You set strategy** | You decide its strategy, and the game handles its units and cities. Only player 1 can be this. |
| **LLM** | A language model sets its strategy. |
| **Vox Populi** | The built-in AI sets its strategy. |

If no row is you, you watch the game. **LLM leaders** sets the model, thinking style and pace for all of them, and the sliders button on a row changes them for that civilization. **Streaming and repeats** has the options for livestreams and for playing several games in a row.

The civilizations, maps and rules come from your own game, including what your mods add. If a setup uses something your game no longer has, such as an era from a mod you removed, the editor marks it "Not in your game". Choose something else before you start it.

## Continuing a saved game

Bring a setup to the top of the **Play** page and choose **Open Civ V**, then load your save in Civilization V. Each game remembers its setup:

- **A game played with a setup** gets that setup as it is now, whichever one you opened Civilization V with. If you changed the setup since, the game changes too.
- **A game without a setup**, such as an earlier Vox Populi game or one whose setup you deleted, gets the setup you opened Civilization V with, and keeps it. For example, open Civilization V with "3 LLM leaders" and load your own save from turn 120: its first three computer players use an LLM from that turn on.

Games last played before setups had this memory count as games without a setup.

While you play, the top of the **Play** page shows the setup your game uses. In the list below it:

- The pencil changes the setup, for every game that uses it.
- **Use in this game** on another setup gives it to this game only. **Undo** at the top takes that back.

Choose **Apply now** at the top to use the change at once. Civilization V stays open, and new games you start there use this setup too. Otherwise the change applies the next time you open Civilization V from Vox Deorum and load the game. During a run of several games, you can only do the latter. Rules that are fixed when a game starts, such as its map and difficulty, stay as they are.

If Civilization V is already open, Vox Deorum connects to it. If you opened it yourself, for example from Steam, the mods may be off, so Vox Deorum asks first:

- **Reopen with the mods** closes the game and opens it again. Save your game first.
- **Keep it open** connects to it as it is. If the mods are off, choose **Mods** in the game's main menu and turn on **(1) Community Patch**, **(2) Vox Populi**, **(3a) VP - EUI Compatibility Files** and **(5) Vox Deorum**. Then choose **Next** and **Single Player**.

## Leaving a game

To play another game, leave for Civilization V's main menu. Vox Deorum waits there for as long as you like, and the next game you play continues the session:

- **A new game** gets the setup you opened Civilization V with, or the last one you applied.
- **A saved game** brings back its own setup, as described in [Continuing a saved game](#continuing-a-saved-game).

The mods stay on at the main menu only if Vox Deorum opened Civilization V. If you opened it yourself, turn them on again before the next game.

To add another mod, such as **(4a) Squads for VP**, choose **Mods** in the main menu, turn it on and choose **Next**. It stays on for later games and the next time Vox Deorum opens Civilization V.

Quitting Civilization V from a game, or from the main menu after one, ends the session. If the game crashes while you play on Windows, Vox Deorum [opens the game again](troubleshooting.md#the-ai-stops-responding-partway-through-a-game).

## What the AI does

The strategist looks at its cities and military, its neighbors, the victory race, and recent events before setting a direction.

- **Strategy:** The strategist chooses which victory to pursue, what to research, which social policies to adopt, and how to deal with neighbors. It might shift toward a science victory and make peace with a neighbor.
- **Units and cities:** Civilization V's built-in AI handles individual unit moves and city management.
- **Timing:** You can let the strategist hold its course for several turns between decisions. It can reconsider early after events such as a war, a peace treaty, a finished technology, a new policy or ideology, or an urgent message from a diplomat.

## Using interactive diplomacy

**Interactive diplomacy** lets you talk with an AI diplomat and negotiate deals inside Civilization V. Conversations continue across turns, and what you say can reach the strategist and influence its later decisions.

1. After meeting a major civilization that's still in the game, open its leader screen and choose **Converse** next to Discuss, Trade, and War. You can also click its Vox Deorum diplomatic notification to return to the conversation.
2. Type a message and press **Enter** or **Send**. The diplomat's reply appears in the conversation panel as it is written.
3. Choose **Propose Deal**, set the terms, and choose **Propose** to send the offer. Click a pending offer's deal card to accept, reject, or edit the terms and counter. You can also retract your own pending offer.
4. Choose **Goodbye** to hide the panel. You can return to the conversation on a later turn.

You can hold the same conversations on the portal's **Chat** page. Under **Leaders in this game**, choose a leader you have met. Civilizations you have not met are blurred, and a click on **Show** reveals one. It is hidden again when you leave or reload the page.

**Alternative chat** is for trying things out. It lets you question any leader's spokesperson, or negotiate with a leader's diplomat in the name of another civilization. It names every civilization and can show the AI's reasoning, so it can spoil your own game. Deals accepted there take effect in the game.

If the message box says **Chat is unavailable** and points you to the VD portal, that leader has no diplomat in this session. This is normal with a setup made from **With Vox Populi leaders**. To talk to leaders, [switch the game](#continuing-a-saved-game) to a setup made from one of the other two choices.

## Reading the newspaper

Click the round newspaper icon in Civilization V's top-right corner, or open **Newspaper** in the portal, which also has the papers of past games. The [newspaper guide](newspaper.md) covers browsing issues, examples, how to follow and vote on stories, and what makes the front page.

## Seeing the reasoning

- **The replay log** records what the strategist decided and why. Open the [Replayer](replay.md) to read those decisions alongside the game's events.
- **In a watched game, the top panel** follows whichever civilization is taking its turn.

## What to expect

The AI can surprise you by changing goals, holding a grudge, or pursuing an unexpected victory. Expect a short wait while it decides or replies. A faster model can shorten that wait, and a stronger model may make better decisions. See [Configuration](configuration.md).

If the AI seems stuck, a turn hangs, or chat doesn't respond, see [Troubleshooting](troubleshooting.md).
