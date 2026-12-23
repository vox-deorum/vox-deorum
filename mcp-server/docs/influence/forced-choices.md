# Forced Choices

`set-research` queues the next technology. `set-policy` queues the next policy or the first tenet of a future ideology. The game keeps the first tenet in its own slot so both policy choices can be queued together. It clears each slot when it uses the pick.

When a choice is due and a player with the strategist mark has no usable pick queued, the game waits one turn. `get-options` reports the choice in `Waiting`. The game uses a valid pick queued during that turn, or chooses on its own next turn if none is queued. For unmarked players, the game AI picks immediately when there is no usable queued choice.

For tool arguments, see the [tool reference](../../../docs/developers/mcp-server/tools.md).

## set-research

The tool checks that the technology is available and has not already been researched, then writes `CvTechAI::m_iNextResearch`. Research already in progress continues. The game uses the queued pick when that research finishes, or when a turn starts with no active research.

If the choice waits, research stays empty and the turn's science carries over to the next technology. Free technology awards do not wait.

## set-policy

For a normal choice, the tool checks that the branch, policy or tenet is available, then queues it for the next adoption slot. Grants that bypass the AI's policy selection do not use the queue. `None` clears the next policy only.

An eligible queued tenet can use a free tenet slot. For a marked player, a queued branch or a normal policy the player cannot afford stays queued while a free tenet is pending, and the free tenet waits one turn if there is no usable queued pick. For other players, a queued pick that does not fit the free tenet is dropped.

## First tenet

Before adoption, `get-options` lists level 1 tenets when ideology is due, when the player is at or past the prerequisite era and within two policies of the unlock, when the player is at or past that era and has finished at least one fewer policy branch than the unlock needs, or when the player is within one completed building of its trigger count. That building is usually a factory. If the player's master or a teammate already has an ideology, the game limits the list to the shared ideology.

Send an option labeled `First Tenet of Ideology` to `set-policy`. When ideology unlocks, the game adopts the tenet's branch and spends the first free tenet on that pick. The normal policy stays queued. Choose another first tenet to replace the pick. If the player has already adopted an ideology, `set-policy` rejects a submission carrying the first-tenet label.

While the bridge has paused a player, the AI defers that player's initial ideology choice. At the end of the player's turn, before `PlayerDoneTurn`, the AI retries any choice the pause held. It uses the latest eligible first tenet or applies the usual one-turn wait and fallback. The retry leaves the normal policy queue alone.

Adopting the first free tenet during the retry intentionally clears any pending wait for a normal policy. The policy remains available. If the strategist still has no usable pick queued next turn, the AI waits again, giving the strategist one more turn to choose.

## Visibility

Neither tool changes flavors or diplomatic opinions or fires a game event when it queues a choice. Other civilizations see the results through normal game visibility once research starts or a policy is adopted.
