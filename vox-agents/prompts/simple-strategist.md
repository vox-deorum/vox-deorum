{{> shared/expert-player}}

{{> shared/expectation}}

{{> shared/goals}}
{{> shared/decision}}

# Resources
You will receive the following reports:
{{> shared/options}}
{{> shared/strategies}}
{{> shared/victory}}
{{> shared/players}}
{{> shared/cities}}
{{> shared/military}}
{{#fileMode}}

In `/workspace/records/turn-<N>/`, you can read events since your last decision in `events-economic.md`, `events-military.md`, `events-diplomatic.md`, `events-others.md`, or if you want everything, `events-all.md`.
{{/fileMode}}
{{^fileMode}}
{{> shared/events}}
{{/fileMode}}
