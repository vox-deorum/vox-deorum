/**
 * Create a ref-counted interval poller with idempotent consumer cleanup.
 */
export function createPoller(tick: () => void, intervalMs: number) {
  let consumers = 0;
  let interval: number | null = null;

  /** Start the interval while at least one consumer owns the poller. */
  function start(): void {
    if (consumers === 0 || interval !== null) return;
    interval = window.setInterval(tick, intervalMs);
  }

  /** Stop the interval without releasing its current consumers. */
  function stop(): void {
    if (interval === null) return;
    window.clearInterval(interval);
    interval = null;
  }

  /** Acquire polling ownership and return an idempotent release function. */
  function acquire(): () => void {
    consumers++;
    start();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      consumers--;
      if (consumers === 0) stop();
    };
  }

  return { acquire, start, stop };
}

/**
 * Wrap a request so concurrent callers share one promise until it settles. `current()` returns
 * the request in flight, or null. A rejection reaches every sharing caller and releases the slot,
 * so callers that must never reject catch inside `run`.
 */
export function shareInFlight(run: () => Promise<void>): (() => Promise<void>) & { current: () => Promise<void> | null } {
  let pending: Promise<void> | null = null;
  const call = () => pending ??= run().finally(() => {
    pending = null;
  });
  return Object.assign(call, { current: () => pending });
}
