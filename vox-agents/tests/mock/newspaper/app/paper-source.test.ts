import { describe, expect, it } from 'vitest';
import { issueAddress, readIssueRequest } from '../../../../newspaper/src/app/paper-source.js';

const origin = 'http://127.0.0.1:5555';

/** Write the embedded reader's query for a paper. */
function search(paper: string, more: Record<string, string> = {}): string {
  return `?${new URLSearchParams({ paper, issue: 'game/live/receiver/3/issue/7', ...more })}`;
}

describe('embedded reader address', () => {
  it('asks a paper for an issue and keeps the paper\'s query', () => {
    const request = readIssueRequest(search('/api/newspaper/game/papers/3?gameID=x&reveal=true', { item: 'war', still: '' }), origin);
    expect(request).toMatchObject({ issueId: 'game/live/receiver/3/issue/7', itemId: 'war', still: true });
    expect(issueAddress(request.paper, request.issueId))
      .toBe(`${origin}/api/newspaper/game/papers/3/issues/game%2Flive%2Freceiver%2F3%2Fissue%2F7?gameID=x&reveal=true`);
  });

  it('opens papers of past games', () => {
    const { paper, still, itemId } = readIssueRequest(search('/api/newspaper/past/b1bf4d7c/papers/0'), origin);
    expect([paper.pathname, still, itemId]).toEqual(['/api/newspaper/past/b1bf4d7c/papers/0', false, undefined]);
  });

  it.each([
    '', 'http://[', 'https://example.com/api/newspaper/game/papers/3', '//example.com/api/newspaper/game/papers/3',
    '/api/newspaper/game/../../config', '/api/newspaper/past/%2e%2e/%2e%2e/config', '/api/newspaper/replay', 'javascript:alert(1)',
    '/api/newspaper/game/papers/3/issues/x',
  ])('refuses %j', paper => {
    expect(() => readIssueRequest(search(paper), origin)).toThrow();
  });

  it('refuses an address without an issue', () => {
    expect(() => readIssueRequest('?paper=/api/newspaper/game/papers/3', origin)).toThrow();
  });
});
