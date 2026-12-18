/**
 * @module tests/helpers/hold-database
 *
 * A separate Vox Agents process that holds a SQLite database open through a supported reader, for
 * cross-process archive cleanup tests. Run it with `node --import tsx hold-database.ts <mode> <file>`
 * from the vox-agents folder:
 *
 * - `replay` opens the file as the newspaper's Recorded replay does (`openReplayDatabase`).
 * - `telemetry` opens it as `npm run telepathist -- -d <file>` and the telemetry viewer do.
 *
 * It reads once, prints `ready`, and closes the connection and exits when its input ends.
 */

import { sql } from 'kysely';
import { openReplayDatabase } from '../../src/newspaper/replay/database.js';
import { openSqliteKyselyReadonly } from '../../src/agents/telemetry/sqlite-helpers.js';

const [mode, file] = process.argv.slice(2);
const db = mode === 'replay' ? await openReplayDatabase(file!) : openSqliteKyselyReadonly(file!).db;
await sql`SELECT COUNT(*) FROM sqlite_master`.execute(db);
process.stdout.write('ready\n');
process.stdin.resume();
process.stdin.on('end', async () => {
  await db.destroy();
  process.exit(0);
});
