import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function attempt(name) {
  const path = join(process.env.RETRY_FIXTURE_STATE, name);
  let count = 0;
  try { count = readFileSync(path, 'utf8').trim().split('\n').length; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  appendFileSync(path, 'attempt\n');
  return count;
}

export const hang = () => new Promise(() => {});
