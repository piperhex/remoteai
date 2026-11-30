import { resolve } from 'node:path';
import { editorService } from '../project-editor-harness/client.mjs';

const [root, query] = process.argv.slice(2);
if (!root || !query) throw new Error('Usage: node scripts/project-file-search-harness/measure.mjs <root> <query>');
const executable = resolve(import.meta.dirname, 'target/release',
  `project-file-search-harness${process.platform === 'win32' ? '.exe' : ''}`);
const service = editorService(executable);
const started = performance.now();
const pages = [];
let searchCursor;
try {
  do {
    const response = await service.request({ cwd: resolve(root), query, searchAllDirectories: true, searchCursor });
    searchCursor = response.data.searchCursor;
    pages.push({ ms: response.ms, matches: response.data.entries.length });
    // First-match latency is the user-visible result; later pages may still search dependencies and caches.
    if (response.data.entries.length || !searchCursor) {
      console.log(JSON.stringify({ ms: Math.round(performance.now() - started), pages, ...response.data }, null, 2));
      if (!response.data.entries.length) process.exitCode = 1;
      break;
    }
  } while (searchCursor);
} finally { service.close(); }
