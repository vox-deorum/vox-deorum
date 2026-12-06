# Forced Choices

`set-research` and `set-policy` each queue one choice for the game AI to use when it next needs a technology or policy. The game clears the queue entry when it uses it.

When a choice is due and a player with the strategist mark has no usable pick queued, the game waits one turn. `get-options` reports the choice in `Waiting`. The game uses a valid pick queued during that turn, or chooses on its own next turn if none is queued. For unmarked players, the game AI picks immediately when there is no usable queued choice.

For tool arguments, see the [tool reference](../tools.md).

## set-research

The tool checks that the technology is available and has not already been researched, then writes `CvTechAI::m_iNextResearch`. Research already in progress continues. The game uses the queued pick when that research finishes, or when a turn starts with no active research.

If the choice waits, research stays empty and the turn's science carries over to the next technology. Free technology awards do not wait.

## set-policy

The tool checks that the branch, policy or tenet is available, then writes `CvPolicyAI::m_iNextPolicy`. The game uses the queued pick when a policy slot opens and the pick can be adopted. Grants that bypass the AI's policy selection do not use the queue.

An eligible queued tenet can use a free tenet slot. For a marked player, a queued branch or a normal policy the player cannot afford stays queued while a free tenet is pending, and the free tenet waits one turn if there is no usable queued pick. For other players, a queued pick that does not fit the free tenet is dropped.

## Visibility

Neither tool changes flavors or diplomatic opinions or fires a game event when it queues a choice. Other civilizations see the results through normal game visibility once research starts or a policy is adopted.
