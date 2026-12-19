/**
 * Utility functions for detecting changes in MutableKnowledge entries
 */

const metadataFields = ['ID', 'Turn', 'Key', 'Version', 'IsLatest', 'CreatedAt', 'Changes', 'CheckpointEventID'];

/**
 * Detect changes between two objects for MutableKnowledge versioning
 * Returns an array of field names that have changed
 *
 * @param oldData - Previous version data (null if first version)
 * @param newData - New version data
 * @param ignoreFields - Optional array of field names to ignore when detecting changes
 * @returns Array of changed field names
 */
export function detectChanges<T extends Record<string, any>>(
  oldData: T | null,
  newData: T,
  ignoreFields?: string[]
): string[] {
  if (!oldData) {
    // If no previous version exists, all fields are considered changes
    return Object.keys(newData).filter(key =>
      !metadataFields.includes(key) && !ignoreFields?.includes(key)
    );
  }

  const changes: string[] = [];
  for (const key in newData) {
    if (metadataFields.includes(key) || ignoreFields?.includes(key)) continue;

    // Compare values (handle JSON fields properly)
    const oldValue = oldData[key];
    const newValue = newData[key];
    const oldNull = oldValue === undefined || oldValue === null;
    const newNull = newValue === undefined || newValue === null;

    if (oldNull !== newNull || (!oldNull && JSON.stringify(oldValue) !== JSON.stringify(newValue))) {
      changes.push(key);
    }
  }

  return changes;
}
