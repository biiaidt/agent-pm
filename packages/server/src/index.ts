import os from 'node:os';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { markStaleRuns } from './service.js';

function getLanIpv4Addresses(): string[] {
  const results: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        results.push(entry.address);
      }
    }
  }
  return results;
}

const instance = createApp();
const { app, config, db } = instance;

const sweepTimer = setInterval(() => {
  try {
    const staleIds = markStaleRuns(db);
    if (staleIds.length > 0) {
      console.log(`[agent-pm] Marked ${staleIds.length} expired run(s) as stale: ${staleIds.join(', ')}`);
    }
  } catch (err) {
    console.error('[agent-pm] Stale sweep error:', err);
  }
  try {
    const recovered = instance.testHub.sweepExpiredExecutions();
    if (recovered.length > 0) {
      console.log(
        `[agent-pm] Recovered ${recovered.length} expired test execution lease(s): ${recovered.join(', ')}`,
      );
    }
  } catch (err) {
    console.error('[agent-pm] Test execution sweep error:', err);
  }
}, config.staleSweepIntervalMs);
sweepTimer.unref();

serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    const port = info.port;
    console.log(`[agent-pm] Server listening on http://${config.host}:${port}`);
    console.log(`[agent-pm]   Local: http://127.0.0.1:${port}`);
    if (config.host === '0.0.0.0' || config.host === '::') {
      for (const ip of getLanIpv4Addresses()) {
        console.log(`[agent-pm]   LAN:   http://${ip}:${port}`);
      }
    }
    console.log(`[agent-pm]   MCP:   http://127.0.0.1:${port}/mcp`);
    console.log(`[agent-pm]   Data:  ${config.dataDir}`);
  },
);

const shutdown = () => {
  clearInterval(sweepTimer);
  instance.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
