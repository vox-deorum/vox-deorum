/** Check responsive paper geometry and game viewport negotiation independently of browser capture. */
import { describe, expect, it } from 'vitest';
import { computeRenderLayout, computeRenderProfileForView } from '../../../../src/newspaper/renderer/layout.js';
import { parseRenderProfile, validateRenderProfileForDesign } from '../../../../src/newspaper/renderer/validation.js';
import { renderCacheKey } from '../../../../src/newspaper/export/cache.js';
import { createNewspaperIssue, newspaperTestProfile } from '../../../helpers/newspaper-fixtures.js';

describe('newspaper responsive layout', () => {
  it.each([
    { width: 1780, zoom: 1, wholePaperWidth: 1200 },
    { width: 1000, zoom: 2, wholePaperWidth: 500 },
    { width: 801, zoom: 1.3, wholePaperWidth: 616 },
  ])('should fit physical width $width at zoom $zoom without shrinking text', ({ width, zoom, wholePaperWidth }) => {
    const profile = computeRenderProfileForView({ width, height: 600, zoom });
    expect(Math.floor(profile.paperWidth)).toBe(wholePaperWidth);
    expect(profile.paperWidth).toBeLessThanOrEqual(1200);
    expect(profile.paperWidth * zoom).toBeLessThanOrEqual(width);
    expect(profile.displayScale).toBe(zoom);
    expect(profile.textScale).toBe(1);
    expect(profile.rasterScale).toBeGreaterThan(1);
    expect(profile.viewportWidth).toBeGreaterThanOrEqual(profile.paperWidth);
  });

  it('should reuse expanded publication pixels and cache identity when only the game view height changes', () => {
    const shorterView = computeRenderProfileForView({ width: 1140, height: 558, zoom: 1.25 });
    const tallerView = computeRenderProfileForView({ width: 1140, height: 918, zoom: 1.25 });
    expect(shorterView).toEqual(tallerView);
    const issue = createNewspaperIssue();
    expect(renderCacheKey(issue, shorterView, 'assets', 'B8G8R8A8_UNORM'))
      .toBe(renderCacheKey(issue, tallerView, 'assets', 'B8G8R8A8_UNORM'));
  });

  it('should fit content, margins, and the gutter inside narrow and wide paper', () => {
    for (const paperWidth of [360, 960]) {
      const capture = computeRenderProfileForView({ width: paperWidth, height: 600, zoom: 1 });
      const profile = { ...capture, scrollbarGutter: 20 };
      for (const design of ['broadsheet', 'feed'] as const) {
        const label = `${design} at ${paperWidth} CSS px`;
        const { regionWidth, paperPadding, contentWidth, scrollbarGutter } = computeRenderLayout(design, profile);
        expect(regionWidth, label).toBe(paperWidth);
        expect(paperPadding, label).toBeGreaterThan(0);
        expect(contentWidth, label).toBeGreaterThan(0);
        expect(scrollbarGutter, label).toBe(20);
        expect(contentWidth + 2 * paperPadding + scrollbarGutter, label).toBe(paperWidth);
        expect(() => validateRenderProfileForDesign(profile, design), label).not.toThrow();
      }
    }
  });

  it('should reject profiles with no content space, inadequate capture space, or alignment beyond texture limits', () => {
    const capture = { ...newspaperTestProfile, paperWidth: 601, rasterScale: 2, maxTextureWidth: 2048 };
    expect(() => computeRenderLayout('feed', { ...capture, paperWidth: 20 }), 'no room for content').toThrow();
    expect(() => validateRenderProfileForDesign({ ...capture, viewportWidth: 601 }, 'feed'), 'no capture padding').toThrow();
    expect(() => validateRenderProfileForDesign({ ...capture, maxTextureWidth: 1202 }, 'feed'), 'no texture padding').toThrow();
    const obsolete = { ...capture, paperWidth: undefined, displayScale: undefined, contentWidth: 900 };
    expect(() => parseRenderProfile(obsolete), 'obsolete profile shape').toThrow();
  });
});
