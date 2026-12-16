/**
 * Utility functions for converting game enums to human-readable formats
 */

const eraNames: Record<string, string> = {
  ERA_ANCIENT: 'Ancient',
  ERA_CLASSICAL: 'Classical',
  ERA_MEDIEVAL: 'Medieval',
  ERA_RENAISSANCE: 'Renaissance',
  ERA_INDUSTRIAL: 'Industrial',
  ERA_MODERN: 'Modern',
  ERA_POSTMODERN: 'Atomic',
  ERA_FUTURE: 'Information',
};

/**
 * Converts an era enum value to its display name. Empty input gives "Ancient"; an unknown era gives undefined.
 *
 * @param eraType The era type enum value to convert
 * @returns The human-readable era name, or undefined when unknown
 */
export function getEraName(eraType: string | null | undefined): string | undefined {
  if (!eraType) return 'Ancient';
  return Object.hasOwn(eraNames, eraType) ? eraNames[eraType] : undefined;
}
