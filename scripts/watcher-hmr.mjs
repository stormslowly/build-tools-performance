import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import fse from 'fs-extra';
import puppeteer from 'puppeteer';
import { monitorProcess, runPhase } from './benchmark-utils.ts';
import { median } from './memory.ts';
import { caseName } from '../shared/constants.mjs';

const { config } = await import(`../cases/${caseName}/benchmark-config.mjs`);
const cwd = path.resolve('cases', caseName);
const files = [config.rootFile, config.leafFile].map((file, i) => {
  const name = path.join(cwd, 'src', file);
  const original = readFileSync(name, 'utf8');
  const baseline = `${original}\nconsole.log("benchmark-restored-${i}", Date.now());\n`;
  return { name, original, baseline };
});
const output = path.resolve('results', caseName);
mkdirSync(output, { recursive: true });

async function measure(page) {
  let navigated = false;
  page.on('pageerror', error => console.error(error));
  page.on('console', event => {
    if (event.type() === 'error') console.error(event.text());
  });
  const idle = () => page.waitForNetworkIdle({ idleTime: 500 });
  await page.goto(`http://localhost:${config.port ?? 8080}`, { timeout: 60000 });
  await page.waitForSelector(config.readySelector ?? '#root > *', { timeout: 60000 });
  await idle();
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) navigated = true;
  });
  const samples = [];
  for (let i = 0; i < 10; i++) {
    const file = files[i % 2];
    const marker = `benchmark-hmr-cold-${i}`;
    const source = `${file.baseline}\nconsole.log("${marker}", Date.now());\n`;
    const duration = await runPhase(marker, 60000, signal => new Promise(resolve => {
      const started = Date.now();
      const onConsole = event => {
        const [name, time] = event.text().split(' ');
        if (name === marker && Number(time) >= started) resolve(Number(time) - started);
      };
      page.on('console', onConsole);
      signal.addEventListener('abort', () => page.off('console', onConsole), { once: true });
      writeFileSync(file.name, source);
    }));
    if (navigated) throw new Error('Full page reload during HMR');
    samples.push(duration);
    await idle();
  }
  const rootHmr = median(samples.filter((_, i) => i % 2 === 0));
  const leafHmr = median(samples.filter((_, i) => i % 2 === 1));
  return { rootHmr, leafHmr, hmr: (rootHmr + leafHmr) / 2, samples };
}

async function session(browser, watcher) {
  for (const dir of [process.cwd(), cwd]) fse.removeSync(path.join(dir, 'node_modules/.cache'));
  fse.removeSync(path.join(cwd, 'dist'));
  for (const file of files) writeFileSync(file.name, file.baseline);
  const context = await browser.createBrowserContext();
  const child = spawn(process.execPath, ['--run', 'start:rspack'], {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, BENCH_WATCHER: watcher, NO_COLOR: '1' },
  });
  const { output, exited } = monitorProcess(child);
  const failed = exited.then(exit => { throw new Error(JSON.stringify(exit)); });
  try {
    await runPhase('dev server', 90000, async signal => {
      while (!output.stdout.includes('Watcher benchmark ready')) {
        await once(child.stdout, 'data', { signal });
      }
    }, failed);
    console.log(output.stdout);
    return await Promise.race([measure(await context.newPage()), failed]);
  } catch (error) {
    console.error(output.stdout, output.stderr);
    throw error;
  } finally {
    await context.close();
    if (child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, 'SIGTERM');
      await runPhase('shutdown', 15000, () => exited);
    }
  }
}

const browser = await puppeteer.launch();
const runs = [];
const watchers = ['watchpack', 'native'];
try {
  for (let round = 0; round <= 6; round++) {
    for (const watcher of round % 2 ? watchers.toReversed() : watchers) {
      const result = { round, warmup: round === 0, watcher, ...await session(browser, watcher) };
      console.log(result);
      runs.push(result);
      writeFileSync(path.join(output, 'runs.json'), JSON.stringify(runs, null, 2));
    }
  }
} finally {
  for (const file of files) writeFileSync(file.name, file.original);
  await browser.close();
}

const table = [
  `## ${caseName} · HMR (ms) · aggregateTimeout = 0`,
  'Six rounds after one warmup per watcher. Each round alternates five root and five leaf edits.',
  '', '| Watcher | Root | Leaf | HMR |', '| --- | ---: | ---: | ---: |',
];
for (const watcher of watchers) {
  const measured = runs.filter(r => !r.warmup && r.watcher === watcher);
  const values = ['rootHmr', 'leafHmr', 'hmr'].map(key => median(measured.map(r => r[key])));
  table.push(`| ${watcher} | ${values.join(' | ')} |`);
}
console.log(table.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table.join('\n') + '\n');
