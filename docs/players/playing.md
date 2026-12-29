# Playing

In a Vox Deorum game, a language model acts as the **strategist** for each civilization you assign to it. You can play alongside those civilizations, watch the AIs play, or direct a civilization's strategy yourself. Choose how you want to play when you [start a game](getting-started.md).

## Saved setups

The **Play** page lists your setups. Each one holds the players and the rules of a game, and **Start** always begins a new game from it. If Civilization V is already open, save your game there, then choose **Close Civ V and start**. If it asks you something before closing, answer it in the game. You can also edit, duplicate or delete it.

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

Choose **Load a game** on the **Play** page, then load your save in Civilization V. Vox Deorum brings back its leaders:

- **A game you started from a setup** gets that setup as it is now. If you changed the setup since, the game changes too.
- **Any other game**, including an earlier Vox Populi game, gets the leaders you chose last. For example, choose three LLM leaders and then load your own save from turn 120: its first three computer players use an LLM from that turn on.

If you deleted the setup, its games also get the leaders you chose last.

If Civilization V is already open, Vox Deorum connects to it. If you opened it yourself, for example from Steam, the mods may be off, so Vox Deorum asks first:

- **Reopen with the mods** closes the game and opens it again. Save your game first.
- **Keep it open** connects to it as it is. If the mods are off, choose **Mods** in the game's main menu and turn on **(1) Community Patch**, **(2) Vox Populi**, **(3a) VP - EUI Compatibility Files** and **(5) Vox Deorum**. Then choose **Next** and **Single Player**.

## Leaving a game

To play another game, leave for Civilization V's main menu. Vox Deorum waits there for as long as you like, and the next game you play continues the session:

- **A new game** gets the setup or leaders you started the session with.
- **A saved game** brings back its own setup, as described in [Continuing a saved game](#continuing-a-saved-game).

The mods stay on at the main menu only if Vox Deorum opened Civilization V. If you opened it yourself, turn them on again before the next game.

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

If the message box says **Chat is unavailable** and points you to the VD portal, that leader has no diplomat in this session. This is normal when you chose **With Vox Populi leaders**. To talk to leaders, choose one of the other two ways to play the next time you [open the game from Vox Deorum](getting-started.md#first-launch).

## Reading the newspaper

Open **Additional Information → Newspaper** in Civilization V. The [newspaper guide](newspaper.md) covers browsing issues, examples, how to follow and vote on stories, and what makes the front page.

## Seeing the reasoning

- **The replay log** records what the strategist decided and why. Open the [Replayer](replay.md) to read those decisions alongside the game's events.
- **In a watched game, the top panel** follows whichever civilization just acted.

## What to expect

The AI can surprise you by changing goals, holding a grudge, or pursuing an unexpected victory. Expect a short wait while it decides or replies. A faster model can shorten that wait, and a stronger model may make better decisions. See [Configuration](configuration.md).

If the AI seems stuck, a turn hangs, or chat doesn't respond, see [Troubleshooting](troubleshooting.md).
