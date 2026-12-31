/**
 * Waits of a few milliseconds that are a few milliseconds long: timers on Windows only fire every 15.6 ms.
 * A thread of its own watches the clock, so that the server's thread stays free.
 */
import { Worker } from 'node:worker_threads';

const WATCHER = `
  const { parentPort, receiveMessageOnPort } = require('node:worker_threads');
  const waiting = [];
  const add = ([id, ms]) => waiting.push([id, performance.now() + ms]);
  const idle = () => parentPort.once('message', (message) => (add(message), watch()));
  function watch() {
    for (let next; (next = receiveMessageOnPort(parentPort)); ) add(next.message);
    const now = performance.now();
    for (let i = waiting.length - 1; i >= 0; i--) {
      if (waiting[i][1] <= now) parentPort.postMessage(waiting.splice(i, 1)[0][0]);
    }
    if (waiting.length > 0) setImmediate(watch);
    else idle();
  }
  idle();
`;

export function delayer(): (ms: number) => Promise<void> {
  const watcher = new Worker(WATCHER, { eval: true });
  watcher.unref();
  const pending = new Map<number, () => void>();
  let ids = 0;
  watcher.on('message', (id: number) => {
    pending.get(id)!();
    pending.delete(id);
  });
  return (ms) =>
    new Promise((resolve) => {
      pending.set((ids += 1), resolve);
      watcher.postMessage([ids, ms]);
    });
}
