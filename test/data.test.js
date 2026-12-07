// Sanity checks on the live data/ folder (whatever the last sync wrote).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadAssumptions, loadModels, loadRamPrices, loadSystems } from '../src/data.js';
import { evaluate } from '../src/model.js';

const read = f => readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8');

test('data/ loads and every system x model evaluates to finite numbers', () => {
  const ram = loadRamPrices(read('ram_prices.csv'));
  const systems = loadSystems(read('systems.csv'), ram);
  const models = loadModels(read('models.csv'));
  const a = loadAssumptions(read('assumptions.csv'));
  assert.ok(systems.length > 0 && models.length > 0);
  for (const s of systems) {
    if (s.ramKey) assert.ok(ram.some(r => r.key === s.ramKey), `${s.name}: unknown RAM part "${s.ramKey}"`);
    for (const m of models) {
      const r = evaluate(s, m, a);
      for (const v of [r.cost, r.uc1.tps, r.uc1.prefill, r.uc2.aggregate])
        assert.ok(Number.isFinite(v), `${s.name} | ${m.name}: non-finite result`);
    }
  }
});
