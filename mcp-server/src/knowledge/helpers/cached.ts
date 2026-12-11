import { knowledgeManager } from '../../server.js';
import { stripMutableKnowledgeMetadata, stripPublicKnowledgeMetadata } from './strip-metadata.js';

/**
 * Read cached knowledge for a player, with automatic fetching if not found.
 *
 * @param playerId - The player ID to read knowledge for
 * @param table - The table name in the knowledge database
 * @param fetch - Callback to fetch the knowledge if not found in cache
 * @returns The knowledge data or null if not found/not visible
 */
export async function readPlayerKnowledge<T>
  (playerId: number | undefined, table: string, fetch: (playerId: number) => Promise<T | null>): Promise<T | null | undefined> {
  if (playerId === undefined) return undefined;

  const store = knowledgeManager.getStore();
  const cached = await store.getMutableKnowledge(
    table as any,
    playerId,
    undefined,
    async () => {
      await fetch(playerId);
    }
  );

  return stripMutableKnowledgeMetadata(cached as any) as T | null;
}

/**
 * Read cached public knowledge in batch, with automatic fetching if not found.
 *
 * @param table - The table name in the knowledge database
 * @param fetch - Callback to fetch the knowledge if not found in cache
 * @returns The knowledge data array or the fetch result when the cache is empty
 */
export async function readPublicKnowledgeBatch<T>
  (table: string, fetch: () => Promise<T[]>): Promise<T[]> {
  const store = knowledgeManager.getStore();
  const cached = await store.getAllPublicKnowledge(table as any);

  if (cached.length === 0) return fetch();

  return cached.map(item => stripPublicKnowledgeMetadata(item as any)) as T[];
}
