# Plan 3: archive filters

The browser reader opens saved editions by cutoff turn, and earlier-report links open the linked article (see [Read a recorded newspaper](../../../developers/vox-agents/newspaper/reader/replay.md)).

## Remaining work

Add bounded archive filters for date, page, civilization, and city. Extend the [replay archive](../../../developers/vox-agents/newspaper/editorial/replay.md#source-storage-and-api) and the browser app, using the shared contracts in `mcp-server/src/newspaper/contracts/protocol.ts` and `vox-agents/src/newspaper/contracts/archive.ts`. Keep the filters outside the publication.

Verify in the browser reader that each filter narrows the list of editions. Run `npm run build -w vox-agents` and `npm run test:newspaper`.
