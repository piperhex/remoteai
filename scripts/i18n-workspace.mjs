import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const name = '@remoteai/i18n';
const workspace = 'packages/i18n';

/** Check the local package before npm tries to resolve a stale pin from the registry. */
export function checkI18nWorkspace(root) {
  const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const language = read(`${workspace}/package.json`);
  if (language.name !== name || !language.version) throw new Error(`Invalid ${workspace}/package.json`);

  const { packages } = read('package-lock.json');
  const issues = [];
  const check = (source, version) => {
    if (version !== language.version) issues.push(`${source} specifies ${version ?? 'no version'}`);
  };
  check(`package-lock.json (${workspace})`, packages[workspace]?.version);
  const link = packages[`node_modules/${name}`];
  if (!link?.link || link.resolved !== workspace) issues.push(`package-lock.json must link ${name} to ${workspace}`);

  for (const app of ['apps/desktop', 'apps/website']) {
    const file = `${app}/package.json`;
    check(file, read(file).dependencies?.[name]);
    check(`package-lock.json (${app})`, packages[app]?.dependencies?.[name]);
  }
  if (issues.length) {
    throw new Error([
      `Expected ${name}@${language.version} from ${workspace}.`,
      ...issues,
      'Align the Desktop and Website dependencies, then run npm install --package-lock-only --ignore-scripts.',
    ].join('\n'));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkI18nWorkspace(fileURLToPath(new URL('../', import.meta.url)));
}
