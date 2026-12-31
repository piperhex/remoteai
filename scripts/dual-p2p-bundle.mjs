import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function bundle(version, entry = 'dual-p2p-client.ts') {
  if (version !== 'current' && !/^[0-9a-f]{7,40}$/.test(version)) throw new Error('Expected a shared git hash');
  const baseline = {
    name: 'shared-baseline',
    setup(builder) {
      const shared = path.resolve(root, 'shared');
      builder.onLoad({ filter: /[\\/]shared[\\/]remote-chat[\\/].*\.ts$/ }, ({ path: source }) => {
        const name = path.relative(shared, source).replaceAll('\\', '/');
        if (!name.startsWith('remote-chat/')) return;
        const contents = execFileSync('git', ['show', version + ':' + name], { cwd: shared, encoding: 'utf8' });
        return { contents, loader: 'ts' };
      });
    },
  };
  const { outputFiles } = await build({ entryPoints: [path.join(root, 'scripts', entry)],
    plugins: version === 'current' ? [] : [baseline], bundle: true, write: false, platform: 'browser',
    format: 'iife', globalName: 'exerciseP2p' });
  return outputFiles[0].text;
}
