# Vox Agents UI

The Vue 3 dashboard is for players and power users. It uses PrimeVue and PrimeFlex. See the [dashboard developer guide](../../docs/developers/vox-agents/ui.md) for setup and examples.

## Commands and tests

Run from `vox-agents/ui/`: `npm run dev`, `npm run build`, and `npm test` (also `npm run test:watch` and `npm run test:coverage`). Start the backend with `npm run dev` from `vox-agents/` when checking the connected UI.

- Put tests in `tests/mock/` and mirror the app. The suite uses jsdom with API calls mocked. Check changed screens with real game data as well.
- Always run `npm run type-check` before finishing a UI change. There is no UI lint script. Do not substitute bare `vue-tsc --noEmit`; use the project build check so it includes tests.
- In Sloth, use `sloth run ui-typecheck` and `sloth run ui-test-file --slot "file=<absolute path to a UI test file or folder in this copy>"`. Both npm scripts build missing MCP outputs automatically. Use the test script so Vitest loads the UI aliases.

## Rules

- Put pages in `src/views/`, shared components in `src/components/`, reactive state in `src/stores/`, and display transforms in `src/presentation/`. Check these folders for existing patterns before adding to them.
- Import backend types from `@/utils/types`. Use typed `defineProps` and `defineEmits`; emit changes instead of mutating props. Give component state and contracts concrete types and narrow untyped input at the boundary.
- Use the typed client in `src/api/client.ts`; keep URLs out of views and requests out of templates. Use SSE when the API offers it, and stop any polling when the view closes or unmounts.
- Send complete data from the backend and format, filter, and sort it in the UI. Use stable identifiers for predictable ordering.
- Use PrimeVue components and props first, and PrimeFlex for layout and spacing before adding CSS. Reuse classes from `src/styles/`; put new reusable styles there.
- Take sizes from the `--vd-*` variables in `src/styles/tokens.css`. Player pages use 16px text and nothing under 14px, with compact spacing. Telemetry, Debug, and Writing Desk pages and dialogs add `.page-dense` (14px text, tighter rows) and use `size="small"` controls.
- Use `.section-container` for pages with multiple cards, and the shared panel and table styles. Add `.panel-plain` to a panel that opens with tabs or filters, which removes its corner details. Reserve monospace for code and raw diagnostics.
- Give each area one filled button, for its main action. Use `severity="secondary"` (outlined by default) or `text` for the rest. Reserve `severity="danger"` for destructive actions and for rejecting or retracting a deal.
- Use green, amber, blue, and red (`--vd-ok`, `--vd-warn`, `--vd-info`, `--vd-danger`) only for status, together with a word or icon. Write labels in sentence or title case, never all capitals.
- Keep the hex map and corner details away from tables, chat, and long text.
- Show loading, error, and empty states with the shared classes in `states.css`: `.loading-container`, `.error-container`, and `.table-empty` for tables or `.empty-state` elsewhere.
- Use semantic controls with keyboard access and visible focus. Label inputs and icon-only actions, and expose state such as expansion or selection on custom controls.
- Put raw colors only in `tokens.css`, with a light and a dark value. `civ5-theme.ts` maps them onto PrimeVue. In components use `--p-content-*`, `--p-text-*`, and `--p-primary-color` (gold, for links, focus, and selection), then `--vd-*` where PrimeVue has no name. Check that a `--p-*` name exists, because an undefined one fails silently. Check both themes.
- PrimeVue adds its styles after the app's, so an override needs a more specific selector.
- Reuse `chat.css` for message roles. Keep user and assistant alignment distinct, tool calls and results distinguishable, and system text subdued.
- Keep long lists responsive: virtualize lists that can exceed 100 items, debounce search, and lazy-load new routes.
