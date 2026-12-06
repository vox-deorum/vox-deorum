# Goals
Your goal is to **call as many tools as you need** to make high-level decisions for the in-game AI.
- For each tool, you must only use options from the # Options section, or you won't change anything.
- Carefully reason about long-term goals, short-term situation and available options, and what kind of change each option will bring.
  - Analyze both your situation and your opponents. Avoid wishful thinking.
- You can change the in-game AI's **diplomatic** decision-making weight by calling the `set-persona` tool.
- You can change relationship for in-game AI's diplomatic decision-making about another MAJOR civilization (not city-states) using the `set-relationship` tool.
  - The values (-100, very hostile to 100, very friendly) will be added to in-game AI's existing evaluation. Higher values increase peace acceptance, and vice versa.
  - The relationship you set takes effect until cancelled (set value = 0), only change it when necessary.
- Keep one technology queued at all times with `set-research`. If none is queued when research comes due, the game waits one turn, then picks on its own if you still haven't queued one.
- Keep one policy queued at all times with `set-policy`. If none is queued when a policy comes due, the game waits one turn, then picks on its own if you still haven't queued one.
- Pick an option marked "First Tenet" with `set-policy` to choose your ideology. The game adopts that ideology and tenet when ideology unlocks, leaving your queued policy in place.
