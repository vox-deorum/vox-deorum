/** Moves focus and scrolling between the levels of a page that opens lists inside each other. */

import { nextTick, onUnmounted, watch, type Ref } from 'vue';
import { useRoute, useRouter, type RouteLocationNormalized } from 'vue-router';

/** Where the person was before they went one level deeper. */
interface ReturnPoint {
  page: number;
  list?: number;
  /** The `data-key` of the control that had the focus. */
  key?: string;
}

/** How deep an address is. Each level adds a parameter. */
function levelOf({ params }: RouteLocationNormalized): number {
  return Object.values(params).filter(Boolean).length;
}

/**
 * Going deeper starts at the top, with the focus on the element with `data-start`. Coming back restores the
 * place, including the scrolling of an element with `data-scroll` and the focus of one with a `data-key`.
 * @param root - The page's root element
 * @param ready - Whether what the address asks for is on the page
 */
export function useReturnPoints(root: Ref<HTMLElement | null>, ready: () => boolean): void {
  const route = useRoute();
  const points = new Map<string, ReturnPoint>();
  let next: ReturnPoint | undefined;

  const scroller = () => root.value?.closest('.main-content');
  const list = () => root.value?.querySelector('[data-scroll]');

  // Each level is its own route, so the hooks for a route that stays do not run between them.
  onUnmounted(useRouter().beforeEach((to, from) => {
    if (to.path === from.path) return;
    if (levelOf(to) > levelOf(from)) {
      points.set(from.path, {
        page: scroller()?.scrollTop ?? 0,
        list: list()?.scrollTop,
        key: document.activeElement?.closest<HTMLElement>('[data-key]')?.dataset.key,
      });
      next = { page: 0 };
    } else {
      next = points.get(to.path) ?? { page: 0 };
    }
  }));

  watch([() => route.path, ready], async () => {
    if (!next || !ready()) return;
    const { page, list: inner, key } = next;
    next = undefined;
    await nextTick();
    const keyed = [...root.value?.querySelectorAll<HTMLElement>('[data-key]') ?? []].find(({ dataset }) => key && dataset.key === key);
    (keyed ?? root.value?.querySelector<HTMLElement>('[data-start]'))?.focus({ preventScroll: true });
    const frame = list();
    if (frame && inner !== undefined) frame.scrollTop = inner;
    const outer = scroller();
    if (outer) outer.scrollTop = page;
  }, { flush: 'post' });
}
