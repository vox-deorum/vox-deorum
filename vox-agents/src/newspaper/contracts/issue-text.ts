/** Plain text extracted from validated issue documents for lists and labels. */
import type { InlineText, IssueDocument } from './issue.js';

/** Join inline nodes into plain text, turning a line break into a space. */
export function inlineText(nodes: InlineText): string {
  return nodes.map(node => node.type === 'break' ? ' ' : node.text).join('');
}

/** Read the front page's first story headline as plain text. */
export function leadHeadline(issue: IssueDocument): string {
  const itemId = issue.pages[0].itemIds[0];
  const item = issue.items.find(candidate => candidate.id === itemId);
  if (!item) throw new Error(`The front page leads with missing item "${itemId}".`);
  return inlineText(item.headline);
}
