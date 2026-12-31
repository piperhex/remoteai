import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { bundle } from './dual-p2p-bundle.mjs';
import { chromium } from 'playwright';
import { testBrowserLaunchOptions } from './test-browser.mjs';

const [output, ref, count = '5', option] = process.argv.slice(2);
const compare = option === '--compare';
const runs = Number(count);
if (!output || !ref || ref !== 'current' && !/^[0-9a-f]{7,40}$/.test(ref)
  || option && (!compare || ref === 'current') || !Number.isInteger(runs) || runs < 1 || runs > 20) {
  throw new Error('Usage: node scripts/benchmark-dual-p2p.mjs output.json current|shared-hash [runs] [--compare]');
}

async function measure(browser, script, warmup) {
  const page = await browser.newPage();
  const errors = [];
  try {
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://127.0.0.1/**', route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto('http://127.0.0.1/');
    await page.addScriptTag({ content: script });
    const sample = await page.evaluate(warm => window.exerciseP2p.run(warm), warmup);
    if (errors.length) throw new Error(errors.join('\n'));
    return sample;
  } finally { await page.close(); }
}

function checkTraffic(sample, lanes) {
  for (const bytes of [sample.chatWire, sample.downloadWire]) {
    const total = bytes.reduce((sum, value) => sum + value, 0);
    if (bytes.length !== lanes || !total || bytes.some(value => value < total / 10)) {
      throw new Error('Insufficient traffic on a measured path ' + JSON.stringify(bytes));
    }
  }
}

function medians(samples) {
  return Object.fromEntries(['chatMiBps', 'downloadMiBps'].map(key => {
    const sorted = samples.map(sample => sample[key]).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return [key, (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2];
  }));
}

const versions = compare ? [ref, 'current'] : [ref];
const scripts = new Map();
const results = {};
for (const version of versions) {
  scripts.set(version, await bundle(version));
  results[version] = { samples: [] };
}
const browser = await chromium.launch(testBrowserLaunchOptions({ headless: true }));
try {
  await mkdir(path.dirname(output), { recursive: true });
  // Alternate order to spread browser warmup, background load and thermal drift between versions.
  for (let index = 0; index <= runs; index++) {
    for (const version of index % 2 ? versions : versions.slice().reverse()) {
      const sample = await measure(browser, scripts.get(version), index === 0);
      console.info(version, index ? 'sample ' + index : 'warmup', JSON.stringify(sample));
      if (!index) continue;
      checkTraffic(sample, version === 'current' ? 2 : 1);
      results[version].samples.push(sample);
      results[version].median = medians(results[version].samples);
    }
    const report = { chromium: browser.version(), results };
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  }
  for (const version of versions) console.info(version, 'median', results[version].median);
  if (compare) {
    const before = results[ref].median, after = results.current.median;
    for (const key of Object.keys(before)) {
      console.info(key, 'change', ((after[key] / before[key] - 1) * 100).toFixed(2) + '%');
      if (after[key] < before[key]) process.exitCode = 1;
    }
  }
} finally { await browser.close(); }
