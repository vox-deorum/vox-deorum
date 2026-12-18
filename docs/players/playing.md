# Playing

In a Vox Deorum game, a language model acts as the **strategist** for each civilization you assign to it. You can play alongside those civilizations, watch the AIs play, or direct a civilization's strategy yourself. Choose how you want to play when you [start a game](getting-started.md).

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

If the message box says **Chat is unavailable** and points you to the VD portal, that leader has no diplomat in this session. Open the [Vox Deorum dashboard](getting-started.md#first-launch) to review your game setup before starting the next session.

If you edit the session file yourself, add the civilization under `llmPlayers` alongside the existing entries. For example, `"4": { "strategist": "none-strategist" }` gives player 4 a diplomat while the built-in AI handles strategy.

## Reading the newspaper

Open **Additional Information → Newspaper** in Civilization V. The menu opens the newest unread issue of your civilization's paper, or the archive if you are caught up. Close an issue to return to the list and browse earlier editions.

See the [newspaper guide](newspaper.md) for examples, how to follow and vote on stories, and what makes the front page.

## Seeing the reasoning

- **The replay log** records what the strategist decided and why. Open the [Replayer](replay.md) to read those decisions alongside the game's events.
- **In a watched game, the top panel** follows whichever civilization just acted.

## What to expect

The AI can surprise you by changing goals, holding a grudge, or pursuing an unexpected victory. Expect a short wait while it decides or replies. A faster model can shorten that wait, and a stronger model may make better decisions. See [Configuration](configuration.md).

If the AI seems stuck, a turn hangs, or chat doesn't respond, see [Troubleshooting](troubleshooting.md).
