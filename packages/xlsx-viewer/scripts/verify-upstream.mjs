import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[3] === '--check-dir'
  ? path.resolve(process.argv[4]) : fileURLToPath(new URL('../upstream/', import.meta.url));
const manifest = new URL('../upstream.json', import.meta.url);
const record = JSON.parse(fs.readFileSync(manifest, 'utf8'));
const hash = createHash('sha256');
const paths = fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .sort();
const from = process.argv[2];

// During an update compare every vendored file to its actual git blob, including the license files.
function gitBlobs(directory) {
  const tree = execFileSync('git', ['-C', directory, 'ls-tree', '-r', '-z', record.revision], {
    maxBuffer: 64 * 1024 * 1024, encoding: 'utf8',
  });
  const entries = tree.split('\0').filter(Boolean).map(line => {
    const [meta, file] = line.split('\t');
    return [file, meta.split(' ')[2]];
  });
  return new Map(entries);
}

const expected = from && gitBlobs(from);
for (const file of paths) {
  const contents = fs.readFileSync(path.join(root, file));
  const id = createHash('sha1').update('blob ' + contents.length + '\0').update(contents).digest('hex');
  if (expected) assert.equal(id, expected.get(file), file);
  hash.update(file + '\0' + id + '\n');
}
const digest = hash.digest('hex');
if (expected && process.argv[3] === '--record') {
  fs.writeFileSync(manifest, JSON.stringify({ ...record, files: paths.length, sha256: digest }, null, 2) + '\n');
} else {
  assert.equal(paths.length, record.files, 'Upstream file count changed');
  assert.equal(digest, record.sha256, 'Upstream source changed');
}
console.log('Verified ' + paths.length + ' upstream files from ' + record.revision);
