import assert from 'node:assert/strict';
import { median } from './memory.ts';

const total = trace => trace.executed - trace.start;
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;

export function summarizeUpdates(traces) {
  assert.ok(traces.length >= 10);
  const ordered = [...traces].sort((a, b) => total(a) - total(b));
  const split = ordered.length - Math.ceil(ordered.length / 10);
  const metrics = { total };
  for (const key of Object.keys(ordered[0].phases)) {
    metrics[key] = t => t.phases[key];
  }
  return Object.entries(metrics).map(([name, read]) => {
    const values = ordered.map(read);
    const sorted = [...values].sort((a, b) => a - b);
    return {
      name,
      p50: median(values),
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      max: sorted.at(-1),
      tailDelta: mean(values.slice(split)) - mean(values.slice(0, split)),
    };
  });
}

export function phaseTable(runs) {
  const counts = [];
  const lines = [
    '', '### Update latency (ms)',
    'The last column compares the slowest 10% of updates with the rest, by total HMR time within each watcher. Phase differences add up before rounding.',
    '', '| Watcher | Stage | P50 | P95 | Max | Slowest 10% − rest (mean) |',
    '| --- | --- | ---: | ---: | ---: | ---: |',
  ];
  const measured = runs.filter(r => !r.warmup);
  for (const watcher of new Set(measured.map(r => r.watcher))) {
    const traces = measured.filter(r => r.watcher === watcher).flatMap(r => r.traces);
    const errors = traces.filter(t => t.error);
    assert.equal(errors.length, 0, `${watcher}: ${errors.length} unmatched updates, inspect runs.json`);
    const repeated = traces.filter(t => t.rebuilds > 1).length;
    const orders = new Map();
    for (const t of traces) orders.set(t.invalidation, (orders.get(t.invalidation) ?? 0) + 1);
    const events = [...orders].map(([key, count]) => `${key}=${count}`).join(', ');
    counts.push(`- ${watcher} — multiple builds: ${repeated}/${traces.length}. Invalidation: ${events}`);
    for (const { name, p50, p95, max, tailDelta } of summarizeUpdates(traces)) {
      lines.push(`| ${watcher} | ${name} | ${p50} | ${p95} | ${max} | ${tailDelta.toFixed(1)} |`);
    }
  }
  return [
    ...lines, '',
    'Detect ends at the first matching invalidation or batch. Aggregate measures the remaining wait for the batch.',
    '', ...counts,
  ];
}
