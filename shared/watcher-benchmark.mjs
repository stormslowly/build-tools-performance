import { traceWatcher } from './watcher-trace.mjs';
import assert from 'node:assert/strict';

export function watcherOptions(watcher) {
  assert.ok(['watchpack', 'native'].includes(watcher));
  const nativeWatcher = watcher === 'native';
  return {
    experiments: { nativeWatcher },
    watchOptions: { aggregateTimeout: 0 },
    plugins: [{
      apply(compiler) {
        let verified = false;
        let ready = false;
        compiler.hooks.watchRun.tap('CheckWatcher', () => {
          if (verified) return;
          const implementation = compiler.watchFileSystem.constructor.name;
          const aggregateTimeout = compiler.watching.watchOptions.aggregateTimeout;
          const version = compiler.rspack.rspackVersion;
          assert.equal(version, '2.4.0-canary-8a416dfb-20261228172059');
          assert.equal(implementation, nativeWatcher ? 'NativeWatchFileSystem' : 'NodeWatchFileSystem');
          assert.equal(aggregateTimeout, 0);
          console.log('Verified watcher', { version, implementation, aggregateTimeout });
          traceWatcher(compiler);
          verified = true;
        });
        compiler.hooks.done.tap('CheckWatcher', (stats) => {
          if (verified && !ready && !stats.hasErrors()) {
            ready = true;
            console.log('Watcher benchmark ready');
          }
        });
      },
    }],
  };
}
