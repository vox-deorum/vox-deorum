# News writing rules

Use this guide to write or revise a [stock variant](editorial.md#catalogue-and-eligibility). The Writing Desk also includes it in the writer model's prompt for each request.

## Use placeholders

Use only the [placeholders listed for your task](editorial.md#placeholders-and-facts). An unknown placeholder makes the story unprintable.

A placeholder prints its own unit. Write `on {{observedTurn}}` for the date of an event. `{{turn}}` is the issue's current turn, `{{turnsLeft}}` prints `3 turns`, and `{{distance}}` prints `4 tiles`. Add a noun to a plain count with `{{count|regiment|regiments}}`.

## Keep the body to one short paragraph

Write the piece as a single `body` entry. The genre sets the length, and most pieces run two to four sentences. Use separate entries only for the lines of a ledger, or for a longer piece that moves to a new scene or speaker.

Cover these jobs in order:

1. **Report the news.** Open with who did what to whom, in the active voice: “{{terms.civilization}} has founded {{city}}.” A crier can call the city by name first. A pamphlet can open with “At last!” An anecdote can open on its person and give the news in the next sentence.
2. **Add one useful detail.** Give a fact from the record, or one small scene of people responding: clerks filing the repeal, a boy touching the new wall.
3. **End on something only this story could say.** Close with the next step, a named party's reaction, a request, or a dry joke that follows from the news: “Tomorrow, copies of the decision will go out to every capital.” Help readers see why happiness, defense, or a potential cultural victory matters, without prescribing a choice. If the only line left sums up the piece or draws a moral, stop one sentence earlier.

## Write the headline

Give the headline a subject and an active verb, and name the actor: “{{city}} falls to {{captor}}” tells more than “Change of control at {{city}}”. Choose a plain statement before a clever one. Add a subheadline only when it adds a fact.

| Piece | Headline | Example |
| --- | --- | --- |
| Report, in any voice | States the event. | {{civilization}} prepares offensive actions |
| Press analysis or editorial | Names the tension, and a subheadline carries the fact. | The Shame of Peacetime Hunger, over “{{city}} starves while the country is at peace” |
| Tabloid | Prints in capitals what the street would shout or ask. | {{winner}} AT OUR DOORSTEP! or WHERE IS THE LIFE? |
| Crier or pamphlet | Can open with the call. | Hear it! Our trade roads are open |
| Notice | Names who it is for or what it concerns. | Notice to the residents of {{city}} |

## Use everyday words and simple grammar structures

Put the subject and verb close together: “Merchants brought grain from Memphis to Thebes.” Read the piece aloud. If you have to stop to work out who did what, rewrite the sentence. State what the facts show in plain words.

- Join two short sentences that carry one thought: “She says the new prayers feel right: the old gods are gone.” A crier keeps the short calls.
- Make the point directly. Write “The capture gives us a vital strategic pivot” without first building up through “more than just territory”.
- Let the voice make a strong claim when it fits. When a variant gets a fact wrong, fix the line and keep the voice. Leave out caveats that change neither the news nor what this writer would say.

## Use concrete names when available

At first mention, name the city, civilization, leader, or religion if it is available. Write “peace with Rome” or “Roman scholars.” Keep official names such as World Congress.

- When a placeholder names the actor, the origin, or the destination, use it: “{{proposer}} brought {{proposal}} before the Congress.”
- When available, use [civic terms](editorial.md#civic-vocabulary) for government, people, and titles, in place of generic words such as “the central government”, “citizens”, or “royal”. Use the people term as a plural and the form of address as a complete phrase.
- Say whose side a thing is on: “our ally city-state”, “{{terms.civilizationAdjective}} occupying forces”.

## Write from inside the world

Write in the variant's [voice, stance, and genre](editorial.md#variant-styles). They set how the piece sounds, what position it takes, and what job it does.

- Write from what the paper's civilization knows. A science report can say “First in learning” without accounting for countries its readers have never met. A military analysis can sound like the general staff, and a mayor can take credit for a new library.
- Keep the event itself straight: who acted, who was affected, and what changed. You may invent a reaction or a small detail that brings the story to life: a crowd can wave flags when a country gains its freedom, or a resident can curse the government when things go wrong. Leave unknown details out when they would change what happened.

## Use relevant numbers in the game world

Choose wording readers can picture, and turn a figure or a game term into words when it would break the scene.

- “We lead by 3 technologies” works because readers understand what the count measures.
- `{{population}}` and `{{largestPopulation}}` print the game's census estimate, such as `4.4 million`. You can follow the placeholder with “people” or “residents”.
- Write “The city is badly damaged” in place of “The city has 100/300 HP.” Hit points have no place in the world.
- A puppet city is “semi-autonomous”, and a front posture is printed through its placeholder.
- Use `regiment` for military units and `team` for civilian units.

## Examples

Labels give the voice, stance, and genre. Some placeholders come from a particular rule; use only those available for your task.

**Crier · Local · Notice.** Tell neighbors who needs help and what they can do.

> {{city}}, your neighbors are going hungry! Families near the well have nothing to cook tonight. If you have soup to spare, take a bowl to a neighbor.

**Press · Neutral · Report.** Describe the damage in words a resident would use.

> {{city}} is badly damaged. Families near the walls are carrying their bedding to the market hall. “We'll run out of room by nightfall,” says the caretaker.

**Pamphlet · Government-critical · Editorial.** Lead with the loss and let a local voice say what's at stake.

> {{terms.civilization}} lost {{city}} on our {{terms.civic.government}}'s watch. In neighboring towns, people are checking their gates and watchtowers. “Send us soldiers,” said a local councilman, “or we will have to swear loyalty to {{captor}} tomorrow.”

**Pamphlet · National · Editorial.** Speak to the leader in the mood of the crowd.

> At last, we are free of {{master}}! Out in the square, people are singing and waving the {{terms.civilizationAdjective}} flag. Come celebrate with your {{terms.civic.people}}, {{terms.civic.leaderAddress}}.

**Press · National · Editorial.** Give the leader a reason to act.

> A {{terms.civilizationAdjective}} golden age has begun, but we are still at war with {{enemies}}. Across the nation, families line up at the post office for letters from the front. {{terms.civic.leaderAddress}}, open peace talks now, so our soldiers have a chance to come home.

**Press · Rationalist · Analysis.** Branch the same story into two versions to match the situation.

Low unrest, when the facts also show a loss of religious benefits:

> {{terms.civilization}} founded {{founded}}, but {{majorityFaith}} is now the main faith in most cities. Across our towns, people of both faiths live together peacefully. We may have lost the blessings of {{founded}}, but {{terms.civic.government}} has good reason to keep the peace.

High unrest:

> {{terms.civilization}} founded {{founded}}, but {{majorityFaith}} is now the main faith in most cities. In many towns, followers of {{founded}} struggle to keep their ancestral shrines. As discontent spreads, the old faith could soon lose its place in {{terms.civilizationAdjective}} public life.

**Broadcast · National · Report.** Name the assembly and give a count its readers can use.

> The {{league}} will hear {{count}} proposals at its next session. Back home, a teacher has asked her class to vote on the same proposals. “My pupils have to say why they voted that way,” she says, “and I'd like to hear our delegates do the same.”

**Feed · Neutral · Joke.** State the result plainly so the joke can land.

> We placed last out of {{count}} in the world's cultural standings. Everyone else has to look over their shoulder. Nobody can overtake us now!

### What the editor changes

Each row is a draft the editor corrected before settling it.

| Draft | Settled | Why |
| --- | --- | --- |
| The founding of {{city}} has been officially recorded. | {{terms.civilization}} has founded {{city}}. | The actor comes first, in the active voice. |
| Tactical shift by {{civilization}} | {{civilization}} prepares offensive actions | A headline needs a subject and a verb. |
| ...and open the way for more efficient expansion. The sacrifice of one city ensures the resilience of the entire realm. | ...and open the way for more efficient expansion. | The last line drew a moral any story could carry. |
| Copies of the decision will carry the outcome beyond the chamber. | Tomorrow, copies of the decision will go out to every capital. | A concrete next step closes the piece. |
| The agreement was finalized after several rounds of diplomatic talks. | (removed) | The record does not say how the pact came about. |
| Local officials are now reporting directly to the central government. | Local officials are now reporting to the {{owner.civic.government}}. | A civic term replaces the generic noun. |

## Before it goes to print

- Does the headline have a subject and a verb?
- Does the first sentence tell readers what happened and who did it?
- Is the body one paragraph, unless it is a ledger?
- Did you use concrete names and pick civic terms where they fit?
- Does the story get the event right and sound like it came from this civilization?
- Does the ending follow from the news and fit the genre, and would it be out of place in any other story?
