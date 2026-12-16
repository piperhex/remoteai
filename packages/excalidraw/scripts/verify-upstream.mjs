import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../upstream/', import.meta.url));
const manifest = new URL('../upstream.json', import.meta.url);
const record = JSON.parse(fs.readFileSync(manifest, 'utf8'));
const origin = process.argv[2];
const files = fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .sort();

// Updating a pin requires a complete, byte-for-byte copy of all selected Git trees.
function listBlobs() {
  const output = execFileSync('git', ['-C', origin, 'ls-tree', '-r', '-z', record.revision, '--', ...record.includes],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return new Map(output.split('\0').filter(Boolean).map(row => {
    const [meta, file] = row.split('\t');
    return [file, meta.split(' ')[2]];
  }));
}
const blobs = origin && listBlobs();
if (blobs) assert.deepEqual(files, [...blobs.keys()].sort());
const hash = createHash('sha256');
for (const file of files) {
  const data = fs.readFileSync(path.join(root, file));
  if (blobs) {
    const blob = createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
    assert.equal(blob, blobs.get(file), file);
  }
  hash.update(file + '\0' + data.length + '\0').update(data);
}
const sha256 = hash.digest('hex');
if (origin && process.argv[3] === '--record') {
  fs.writeFileSync(manifest, JSON.stringify({ ...record, files: files.length, sha256 }, null, 2) + '\n');
} else {
  assert.equal(files.length, record.files);
  assert.equal(sha256, record.sha256, 'Excalidraw source changed');
}
console.log('Verified ' + files.length + ' Excalidraw source files at ' + record.revision);
