#!/usr/bin/env node
/**
 * Famelack Live TV addon server entry point.
 *
 *   node server.js
 *
 * Configuration comes from environment variables; see README.md / .env.example.
 */
import { loadConfig, createLogger } from './src/config.js';
import { startServer } from './src/app.js';

const config = loadConfig(process.env);
const logger = createLogger(config.logLevel);

let app;
try {
  app = await startServer(config, { logger });
} catch (error) {
  logger.error(`[server] failed to start on ${config.host}:${config.port}: ${error.message}`);
  process.exit(1);
}

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`[server] ${signal} received, shutting down`);
  const force = setTimeout(() => {
    logger.warn('[server] connections did not close in time, exiting');
    process.exit(1);
  }, 8000);
  force.unref();
  app.server.close(() => {
    clearTimeout(force);
    process.exit(0);
  });
  // Open keep-alive sockets would otherwise hold the close() callback back.
  if (typeof app.server.closeIdleConnections === 'function') app.server.closeIdleConnections();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
