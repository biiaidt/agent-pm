import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import { createApp } from '../../src/app.js';

/**
 * Worker-thread helper for the cross-connection concurrent claim test: each thread
 * opens its OWN SQLite connection on the shared data dir, waits on a shared start
 * barrier so all threads race at the same moment, then performs `maxClaims` claims.
 */
interface Input {
  dataDir: string;
  token: string;
  testTaskId: string;
  agent: string;
  maxClaims: number;
  barrier: SharedArrayBuffer;
  threads: number;
}

const input = workerData as Input;
const instance = createApp({
  dataDir: input.dataDir,
  silentBootstrap: true,
  webDistDir: path.join(input.dataDir, 'no-web-dist'),
});

// Start barrier: increment the ready counter, then spin-wait until every thread is ready.
const counter = new Int32Array(input.barrier);
Atomics.add(counter, 0, 1);
Atomics.notify(counter, 0);
while (Atomics.load(counter, 0) < input.threads) {
  Atomics.wait(counter, 0, Atomics.load(counter, 0), 50);
}

const assigned: string[] = [];
const statuses: string[] = [];
for (let i = 0; i < input.maxClaims; i++) {
  const res = await instance.app.request(`/api/test-runs/${input.testTaskId}/claim`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${input.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent_name: input.agent, host: `host-${input.agent}` }),
  });
  const data = (await res.json()) as { status?: string; execution?: { id: string } };
  statuses.push(`${res.status}:${data.status ?? 'error'}`);
  if (res.status === 200 && data.status === 'assigned' && data.execution) {
    assigned.push(data.execution.id);
  }
}
instance.close();
parentPort?.postMessage({ agent: input.agent, assigned, statuses });
