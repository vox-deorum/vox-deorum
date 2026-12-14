# Vox Agents UI

The Vue 3 dashboard uses PrimeVue and PrimeFlex. See the [dashboard developer guide](../../docs/developers/vox-agents/ui.md) for setup and examples.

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
- Keep spacing compact. Use `.section-container` for pages with multiple cards, shared panel and table styles, and the app fonts. Reserve monospace for code and raw diagnostics.
- Show loading, error, and empty states with the shared classes in `states.css`: `.loading-container`, `.error-container`, and `.table-empty` for tables or `.empty-state` elsewhere.
- Use semantic controls with keyboard access and visible focus. Label inputs and icon-only actions, and expose state such as expansion or selection on custom controls.
- Use the configured PrimeVue tokens for text, borders, fills, and shadows. Use `--p-content-*` for data panels, rows, and hover states; never use `--p-surface-0` for a content background. Scope dark overrides under `.dark-mode` and check both themes.
- Reuse `chat.css` for message roles. Keep user and assistant alignment distinct, tool calls and results distinguishable, and system text subdued.
- Keep long lists responsive: virtualize lists that can exceed 100 items, debounce search, and lazy-load new routes.
