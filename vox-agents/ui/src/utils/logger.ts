/**
 * Browser-side logger for the UI. Winston does not run in the browser, so UI diagnostics go to the
 * browser console through this one module.
 */
export const logger = {
  /** Report a failure the user may need diagnosed, such as a failed request. */
  error: (...args: unknown[]): void => console.error(...args),
  /** Report unexpected but recoverable input, such as an unknown stream event. */
  warn: (...args: unknown[]): void => console.warn(...args),
};
