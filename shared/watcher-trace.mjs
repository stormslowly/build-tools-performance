export function traceWatcher(compiler) {
  const name = 'HmrTrace';
  let trace = {};
  let cpu;
  compiler.hooks.invalid.tap({ name, stage: -1000 }, file => {
    trace.invalid = Date.now();
    trace.file = file;
  });
  compiler.watchFileSystem.on('change', file => {
    (trace.changesObserved ??= []).push({ file, at: Date.now() });
  });
  compiler.watchFileSystem.on('aggregated', changes => {
    trace.aggregated = Date.now();
    trace.changes = [...changes];
  });
  compiler.hooks.watchRun.tap({ name, stage: -1000 }, () => {
    trace.watchRun = Date.now();
    cpu = process.cpuUsage();
  });
  for (const hook of ['beforeCompile', 'afterCompile', 'emit', 'afterEmit']) {
    compiler.hooks[hook].tap(name, () => {
      trace[hook] = Date.now();
    });
  }
  compiler.hooks.done.tap({ name, stage: -1000 }, () => {
    trace.done = Date.now();
    if (cpu) trace.compileCpuUs = process.cpuUsage(cpu);
  });
  // Emit once the dev server has notified clients, outside the compilation interval.
  compiler.hooks.afterDone.tap(name, stats => {
    if (trace.invalid !== undefined || trace.aggregated !== undefined) {
      console.log('HMR_TRACE ' + JSON.stringify({ ...trace, hash: stats.hash }));
    }
    trace = {};
  });
}
