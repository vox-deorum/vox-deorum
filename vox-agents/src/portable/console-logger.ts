/**
 * @module portable/console-logger
 *
 * Plain console logging for the exporter, setup check and Linux launcher. These run
 * outside any service, so they skip the service logger's web streaming and log folder.
 */

import winston from 'winston';

/** Create a logger that prints "[LEVEL] message" lines and optionally appends to a file. */
export function createConsoleLogger(file?: string): winston.Logger {
  const line = winston.format.printf(({ level, message }) => `[${level.toUpperCase()}] ${String(message)}`);
  const transports: winston.transport[] = [new winston.transports.Console({ format: line, stderrLevels: ['error'] })];
  if (file) {
    transports.push(new winston.transports.File({
      filename: file,
      format: winston.format.combine(winston.format.timestamp(), winston.format.printf(
        ({ timestamp, level, message }) => `${String(timestamp)} [${level.toUpperCase()}] ${String(message)}`)),
    }));
  }
  return winston.createLogger({ level: 'info', transports });
}
