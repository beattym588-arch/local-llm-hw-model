// Pull the Google Sheet's input tabs into data/*.csv.
// Needs the sheet shared as "Anyone with the link: Viewer" (no API key).
// Usage: node scripts/sync-sheet.mjs   (or: npm run sync)
// Validates each tab with the same loaders the page uses before overwriting anything.
import { writeFileSync } from 'node:fs';
import { loadAssumptions, loadModels, loadRamPrices, loadSystems } from '../src/data.js';

const SHEET_ID = process.env.SHEET_ID || '1MrXuZm-8U1u-OcvqyrgvZ8c5x1nFZvmciqYCmqr-UH8';
// Header row is row 4 on every tab. Ranges start there so the CSV's first line is the header.
const TABS = {
  'systems.csv':     { gid: 893568287,  range: 'A4:AF80' },
  'models.csv':      { gid: 378273414,  range: 'A4:P60' },
  'assumptions.csv': { gid: 1025558380, range: 'A4:C25' },
  'ram_prices.csv':  { gid: 1200000001, range: 'A4:M60' },
};

async function fetchTab(file, { gid, range }) {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${gid}&range=${range}`;
  const res = await fetch(url, { redirect: 'follow' });
  const text = await res.text();
  if (!res.ok || text.trimStart().startsWith('<')) {
    throw new Error(`${file}: could not export (HTTP ${res.status}). Is the sheet shared "Anyone with the link: Viewer"?`);
  }
  return text.endsWith('\n') ? text : text + '\n';
}

const out = {};
for (const [file, tab] of Object.entries(TABS)) out[file] = await fetchTab(file, tab);

// Validate before writing: these throw or return empty on a broken export.
const ram = loadRamPrices(out['ram_prices.csv']);
const systems = loadSystems(out['systems.csv'], ram);
const models = loadModels(out['models.csv']);
loadAssumptions(out['assumptions.csv']);
if (!systems.length || !models.length) throw new Error('Export parsed to zero systems or models; not writing.');
const unknown = systems.filter(s => s.ramKey && !ram.some(r => r.key === s.ramKey)).map(s => s.name);
if (unknown.length) throw new Error(`Systems with an unknown RAM part: ${unknown.join('; ')}`);

for (const [file, text] of Object.entries(out)) writeFileSync(new URL(`../data/${file}`, import.meta.url), text);
writeFileSync(new URL('../data/meta.json', import.meta.url),
  JSON.stringify({ synced: new Date().toISOString(), source: `Google Sheet ${SHEET_ID}` }, null, 2) + '\n');
console.log(`Synced ${systems.length} systems, ${models.length} models, ${ram.length} RAM parts.`);
