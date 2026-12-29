import assert from 'node:assert/strict';

// Puppeteer serializes this function into the page before the dev client starts.
export function observeUpdates() {
  const messages = [];
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      let hash;
      this.addEventListener('message', event => {
        const received = Date.now();
        const { type, data } = JSON.parse(event.data);
        if (type === 'hash') hash = data;
        if (type === 'ok' || type === 'warnings') messages.push({ hash, received });
      });
    }
  };
  window.takeHmrTrace = () => {
    const resources = performance.getEntriesByType('resource')
      .filter(entry => entry.name.includes('.hot-update.'))
      .map(({ name, startTime, responseStart, responseEnd }) => ({
        name, startTime, responseStart, responseEnd,
      }));
    performance.clearResourceTimings();
    return { messages: messages.splice(0), resources };
  };
}

// The batch identifies a rebuild even if the independent invalid hook fires late.
function invalidationOrder(build, file, start) {
  if (build.invalid === undefined) return 'notObserved';
  if (build.file !== file || build.invalid < start) return 'outsideEdit';
  if (build.invalid > build.aggregated) return 'afterBatch';
  if (build.invalid === build.aggregated) return 'sameMillisecond';
  return 'beforeBatch';
}

export function phasesForUpdate({ file, start, written, executed, browser, builds }) {
  const matches = builds.filter(build =>
    build.changes?.includes(file) && build.aggregated >= start && build.done <= executed
  );
  assert.ok(matches.length, 'Missing rebuild for the edited file');
  const hashes = new Set(matches.map(b => b.hash));
  assert.equal(hashes.size, matches.length, 'Duplicate rebuild hash');
  const { invalid, aggregated, watchRun, done, hash } = matches[0];
  const invalidation = invalidationOrder(matches[0], file, start);
  const firstSignal = invalidation === 'beforeBatch' ? invalid : aggregated;
  const messages = browser.messages.filter(m => m.hash === hash);
  assert.ok(hash && messages.length === 1, 'Expected one notification for the build hash');
  const { received } = messages[0];
  const deliveries = browser.messages.filter(m => hashes.has(m.hash) && m.received <= executed);
  assert.ok(deliveries.length, 'No notification before module execution');
  const last = deliveries.at(-1).received;
  const times = [start, firstSignal, aggregated, watchRun, done, received, last, executed];
  assert.ok(times.every(Number.isFinite), 'Missing HMR timestamp');
  assert.ok(times.every((t, i) => !i || t >= times[i - 1]), 'Out-of-order HMR timestamps');
  const phases = {
    detect: firstSignal - start,
    aggregate: aggregated - firstSignal,
    prepare: watchRun - aggregated,
    compile: done - watchRun,
    notify: received - done,
    followup: last - received,
    apply: executed - last,
  };
  // A file event can precede writeFileSync returning. Resource requests can overlap.
  const detail = { write: written - start };
  for (const [kind, ext] of [['manifest', '.json'], ['chunk', '.js']]) {
    const entries = browser.resources.filter(r => new URL(r.name).pathname.endsWith(ext));
    if (entries.length) {
      detail[kind] = Math.max(...entries.map(r => r.responseEnd)) -
        Math.min(...entries.map(r => r.startTime));
    }
  }
  return { phases, detail, invalidation, rebuilds: matches.length, notifications: deliveries.length };
}

export function readBuilds(stdout) {
  return stdout.split('\n').filter(line => line.startsWith('HMR_TRACE '))
    .map(line => JSON.parse(line.slice('HMR_TRACE '.length)));
}
