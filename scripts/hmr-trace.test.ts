import assert from 'node:assert/strict';
import { test } from 'rstack/test';
import { phasesForUpdate, readBuilds } from './hmr-trace.mjs';
import { phaseTable, summarizeUpdates } from './hmr-summary.mjs';

function update() {
  return {
    file: 'root.jsx',
    start: 100,
    written: 104,
    executed: 155,
    builds: [{
      file: 'root.jsx', changes: ['root.jsx'], invalid: 102, aggregated: 105,
      watchRun: 109, done: 125, hash: 'current',
    }],
    browser: {
      messages: [{ hash: 'previous', received: 101 }, { hash: 'current', received: 130 }],
      resources: [
        { name: 'http://localhost/main.hot-update.js', startTime: 51, responseEnd: 56 },
        { name: 'http://localhost/lazy.hot-update.js', startTime: 53, responseEnd: 57 },
      ],
    },
  };
}

test('matches by file and hash without double-counting overlapping writes or requests', () => {
  const trace = update();
  trace.builds.unshift({ ...trace.builds[0], done: 99, aggregated: 75 });
  const { phases, detail } = phasesForUpdate(trace);
  assert.deepEqual(phases, { detect: 2, aggregate: 3, prepare: 4, compile: 16, notify: 5, followup: 0, apply: 25 });
  assert.deepEqual(detail, { write: 4, chunk: 6 });
  assert.equal(Object.values(phases).reduce((a, b) => a + b), trace.executed - trace.start);
  assert.deepEqual(readBuilds('noise\nHMR_TRACE ' + JSON.stringify(trace.builds[1]) + '\n'), [trace.builds[1]]);
});

test('rejects missing, duplicate, stale and out-of-order events', () => {
  const trace = update();
  assert.throws(() => phasesForUpdate({ ...trace, builds: [] }), /Missing rebuild/);
  assert.throws(() => phasesForUpdate({ ...trace, builds: [...trace.builds, ...trace.builds] }), /Duplicate rebuild/);
  assert.throws(() => phasesForUpdate({ ...trace, file: 'other.jsx' }), /Missing rebuild/);
  trace.browser.messages.pop();
  assert.throws(() => phasesForUpdate(trace), /one notification/);
  trace.browser.messages.push({ hash: 'current', received: 121 });
  assert.throws(() => phasesForUpdate(trace), /Out-of-order/);
});

test('compares the same slow updates across stages and excludes warmup', () => {
  const traces = Array.from({ length: 10 }, (_, i) => ({
    start: 0, executed: i ? 12 : 30, phases: i ? { detect: 10, apply: 2 } : { detect: 5, apply: 25 },
  }));
  const summary = summarizeUpdates(traces);
  assert.deepEqual(summary.map(s => s.tailDelta), [18, -5, 23]);
  assert.equal(summary[0].p50, 12);
  assert.equal(summary[0].p95, 30);
  const invalid = { warmup: true, watcher: 'native', traces: [{ error: 'missing' }] };
  const measured = { warmup: false, watcher: 'native', traces };
  assert.ok(phaseTable([invalid, measured]).some(line => line.includes('native | total | 12 | 30')));
  assert.throws(() => phaseTable([{ ...invalid, warmup: false }]), /unmatched/);
});

test('isolates additional notifications during an edit and ignores later rebuilds', () => {
  const trace = update();
  trace.builds.push({ ...trace.builds[0], hash: 'second', done: 144 });
  trace.builds.push({ ...trace.builds[0], hash: 'late', done: 163 });
  trace.browser.messages.push({ hash: 'second', received: 145 }, { hash: 'late', received: 170 });
  const result = phasesForUpdate(trace);
  assert.equal(result.rebuilds, 2);
  assert.equal(result.notifications, 2);
  assert.equal(result.phases.followup, 15);
  assert.equal(result.phases.apply, 10);
});

test('keeps the batch boundary when invalidation arrives later or is not observed', () => {
  const trace = update();
  const build = trace.builds[0];
  build.invalid = 108;
  const late = phasesForUpdate(trace);
  assert.equal(late.invalidation, 'afterBatch');
  assert.equal(late.phases.detect, 5);
  assert.equal(late.phases.aggregate, 0);
  const { invalid, file, ...batch } = build;
  const missing = phasesForUpdate({ ...trace, builds: [batch] });
  assert.equal(missing.invalidation, 'notObserved');
  assert.deepEqual(missing.phases, late.phases);
  const stale = phasesForUpdate({ ...trace, builds: [{ ...build, invalid: 95 }] });
  assert.equal(stale.invalidation, 'outsideEdit');
  assert.deepEqual(stale.phases, late.phases);
});
