/**
 * @module web/loopback
 *
 * Loopback request policy shared by the dashboard server and other local hosts.
 * Keeping it here lets a local host reject cross-origin and DNS-rebinding requests without
 * importing the dashboard app.
 */

import type { NextFunction, Request, Response } from 'express';
import type { ErrorResponse } from '../types/index.js';
import { sendError } from './http-utils.js';

/** Reports whether a hostname names one of the local loopback interfaces. */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

/** Reports whether an Origin header identifies a canonical loopback browser origin. */
export function isAllowedLoopbackOrigin(origin: string | undefined): boolean {
  if (origin === undefined) return true;

  try {
    const originUrl = new URL(origin);
    return origin === originUrl.origin
      && ['http:', 'https:'].includes(originUrl.protocol)
      && isLoopbackHostname(originUrl.hostname);
  } catch {
    return false;
  }
}

/** Reports whether a request may access a sensitive local-dashboard endpoint. */
export function isAllowedDashboardRequest(hostname: string, origin: string | undefined): boolean {
  return isLoopbackHostname(hostname) && isAllowedLoopbackOrigin(origin);
}

/** Resolves the browser-origin CORS policy using the middleware callback contract. */
export function allowLoopbackCorsOrigin(
  origin: string | undefined,
  callback: (error: Error | null, allowed?: boolean) => void,
): void {
  callback(null, isAllowedLoopbackOrigin(origin));
}

/** Rejects browser and Host-header requests that do not identify a loopback host. */
export function requireLoopbackRequest(req: Request, res: Response<ErrorResponse>, next: NextFunction): void {
  if (!isAllowedDashboardRequest(req.hostname, req.get('origin'))) {
    sendError(res, 403, 'This request is not allowed to access the local service.');
    return;
  }
  next();
}
