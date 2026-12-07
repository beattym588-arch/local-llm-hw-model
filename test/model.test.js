// Checks the JavaScript port against the Google Sheet. Expected values are the sheet's
// Matrix tab (UC1 decode tok/s per session, 1 decimal) read on 2026-12-07, run against the
// frozen copy of that day's data in test/fixtures/2026-12-07/, so syncing new prices into
// data/ does not break these tests. Change the fixture only when the model math changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadAssumptions, loadModels, loadRamPrices, loadSystems, num, parseCSV } from '../src/data.js';
import { evaluate } from '../src/model.js';

const read = f => readFileSync(new URL(`./fixtures/2026-12-07/${f}`, import.meta.url), 'utf8');
const ram = loadRamPrices(read('ram_prices.csv'));
const systems = loadSystems(read('systems.csv'), ram);
const models = loadModels(read('models.csv'));
const a = loadAssumptions(read('assumptions.csv'));

const MODELS = ['Qwen4-35B-A3B', 'Inkling 2 Mini', 'Ergo 1.0 (1.1T)', 'Qwen3.8-Flash-Next', 'Qwen3.6-35B-A3B',
  'gpt-oss-120b', 'Inkling 2 Small', 'Dense 8B (reference)', 'Qwen3.8-Flash-Next @4.0bpw',
  'Qwen3.8-Flash-Next @3.25bpw', 'DeepSeek-V4.1-Flash @IQ1_S (1.8bpw)', 'DeepSeek-V4.1-Flash @Q2_K_XL (2.9bpw)',
  'GLM-5.3-Flash @Q2_K_XL (2.7bpw)', 'GLM-5.3-Flash @Q3_K_XL (3.7bpw)'];

const EXPECTED = `
4x used 1L mini PC, 2ch DDR4, layer split|16.2|7.3|-|7.2|12.4|7.7|-|3.6|7.8|9.2|-|-|-|-
4x used 1L mini PC, 2ch DDR4, tensor parallel|25.4|15.8|-|15.6|22.7|18.2|-|11.3|16.4|17.8|-|-|-|-
4x SFF DDR4 + ConnectX-4 Lx 25GbE RoCE, tensor parallel|49.6|25.4|-|24.9|40.1|26.9|-|13.9|27.0|30.8|-|-|-|-
4x AMD BC-250, layer split|48.0|24.1|-|-|38.4|-|-|12.8|-|-|-|-|-|-
4x Ryzen 7 7840HS mini PC 32GB, layer split|28.6|13.4|-|13.1|22.2|14.0|-|6.7|14.3|16.6|-|-|-|-
EPYC 7532, 128GB 8ch DDR4 + RTX 3060 12GB|70.0|42.3|-|36.3|60.8|37.9|-|30.3|39.3|45.0|35.2|-|24.7|-
EPYC 7532, 256GB 8ch DDR4 + RTX 3090 24GB|143.7|97.5|-|48.9|128.3|51.0|-|73.5|53.7|62.8|44.8|30.3|31.1|23.4
AM4 desktop, 128GB DDR4 + RTX 3060 12GB|43.1|26.5|-|15.5|39.4|16.0|-|30.3|17.3|21.2|14.4|-|8.9|-
AM4 desktop, 64GB DDR4 + RTX 3090 24GB|143.7|97.5|-|19.7|128.3|20.6|-|73.5|22.6|29.1|-|-|-|-
AM4 desktop, 64GB DDR4 + 2x RTX 3060 (in-box TP)|117.7|72.2|-|18.8|101.5|19.8|-|47.2|21.5|27.5|-|-|-|-
AM5 desktop, 64GB DDR5-5600 + RTX 3060 12GB|55.2|33.7|-|-|49.3|23.8|-|30.3|25.5|30.4|-|-|-|-
Mac Studio M1 Max 64GB|93.8|52.9|-|-|78.4|-|-|31.4|-|-|-|-|-|-
Strix Halo 128GB (Ryzen AI Max+ 395)|79.8|43.0|-|42.2|65.6|44.8|-|24.4|45.6|51.8|-|-|30.1|-
Mac Studio M1 Ultra 128GB|123.5|77.5|-|76.4|107.3|80.1|-|52.1|81.2|89.8|-|-|-|-
Owned laptop: Core 7 155H 96GB + RTX 500 Ada 4GB|33.0|16.2|-|15.5|27.1|16.3|-|7.8|17.0|19.8|-|-|-|-
ThinkPad P1 Gen 4 laptop, RTX 3080 16GB + 64GB DDR4|52.7|39.6|-|-|47.6|16.9|-|32.2|18.3|22.6|-|-|-|-
MacBook Pro M1 Max 64GB (32-core GPU)|93.8|52.9|-|-|78.4|-|-|31.4|-|-|-|-|-|-
MacBook Pro M1 Max 64GB, GPU memory limit raised to 56GB|93.8|52.9|-|-|78.4|-|-|31.4|-|63.0|-|-|-|-
Dual Xeon E5-2680 v2 (Dell R720), 256GB 8ch DDR3, CPU only|28.4|13.1|-|12.9|21.9|13.8|-|6.6|14.1|16.4|12.7|8.5|8.8|6.5
Dual Xeon E5-2680 v2 (Dell R720), 256GB DDR3 + RTX 3060 12GB|53.0|32.3|-|21.4|47.5|22.2|-|30.3|23.8|28.5|20.2|13.0|12.9|9.6
EPYC 7532, 256GB 8ch DDR4 + RTX 3060 12GB|70.0|42.3|-|36.3|60.8|37.9|-|30.3|39.3|45.0|35.2|24.3|24.7|18.9
EPYC 7532, 256GB 8ch DDR4-2666 + RTX 3060 12GB|67.2|40.6|-|33.3|58.6|34.7|-|30.3|36.3|41.9|32.1|21.8|22.1|16.8
`.trim().split('\n').map(l => l.split('|'));

const COSTS = {
  '4x used 1L mini PC, 2ch DDR4, layer split': 1460, '4x SFF DDR4 + ConnectX-4 Lx 25GbE RoCE, tensor parallel': 1900,
  '4x AMD BC-250, layer split': 970, 'EPYC 7532, 128GB 8ch DDR4 + RTX 3060 12GB': 2426,
  'AM5 desktop, 64GB DDR5-5600 + RTX 3060 12GB': 1986, 'ThinkPad P1 Gen 4 laptop, RTX 3080 16GB + 64GB DDR4': 1402,
  'EPYC 7532, 256GB 8ch DDR4 + RTX 3060 12GB': 3066, 'EPYC 7532, 256GB 8ch DDR4-2666 + RTX 3060 12GB': 2546,
};

test('parser handles quotes, $, % and dashes', () => {
  assert.deepEqual(parseCSV('a,"b,c","d ""e"""\n1,2,3\n'), [['a', 'b,c', 'd "e"'], ['1', '2', '3']]);
  assert.equal(num('$1,500'), 1500);
  assert.equal(num('75%'), 0.75);
  assert.equal(num('-', 7), 7);
});

test('UC1 decode tok/s matches the sheet for every system x model', () => {
  assert.equal(EXPECTED.length, systems.length);
  for (const [sysName, ...vals] of EXPECTED) {
    const s = systems.find(x => x.name === sysName);
    assert.ok(s, `system missing: ${sysName}`);
    vals.forEach((v, i) => {
      const m = models.find(x => x.name === MODELS[i]);
      const got = evaluate(s, m, a).uc1.tps;
      const want = v === '-' ? 0 : Number(v);
      assert.ok(Math.abs(got - want) <= 0.051, `${sysName} | ${m.name}: got ${got.toFixed(2)}, sheet ${v}`);
    });
  }
});

test('all-in cost matches the sheet', () => {
  for (const [name, want] of Object.entries(COSTS)) {
    const s = systems.find(x => x.name === name);
    const got = evaluate(s, models[0], a).cost;
    assert.ok(Math.abs(got - want) < 1, `${name}: got ${got}, sheet ${want}`);
  }
});

test('RAM part price flows into system cost', () => {
  const ram2 = ram.map(r => r.key === 'DDR4 RDIMM 32GB 2666' ? { ...r, perGB: 2 } : r);
  const s = loadSystems(read('systems.csv'), ram2).find(x => x.ramKey === 'DDR4 RDIMM 32GB 2666');
  assert.equal(evaluate(s, models[0], a).cost, 1500 + 256 * 2 + 286);
});

// Matrix tab blocks 2 (UC1 time to first token, s) and 3 (UC2 aggregate tok/s), first columns only.
const TTFT = `
4x used 1L mini PC, 2ch DDR4, layer split|58.5|105.3||117.0|58.5
4x AMD BC-250, layer split|8.8|15.8|||8.8
EPYC 7532, 128GB 8ch DDR4 + RTX 3060 12GB|5.5|9.9||19.3|5.5
AM4 desktop, 64GB DDR4 + 2x RTX 3060 (in-box TP)|2.8|5.0||33.0|2.8
Mac Studio M1 Max 64GB|27.0|48.6|||27.0
Owned laptop: Core 7 155H 96GB + RTX 500 Ada 4GB|11.3|20.2||45.1|11.3
Dual Xeon E5-2680 v2 (Dell R720), 256GB 8ch DDR3, CPU only|140.4|252.8||280.9|140.4
Dual Xeon E5-2680 v2 (Dell R720), 256GB DDR3 + RTX 3060 12GB|6.3|9.9||40.2|6.3
`.trim().split('\n').map(l => l.split('|'));

const UC2 = `
4x used 1L mini PC, 2ch DDR4, layer split|139|78|-|20|123|20|-|78
4x used 1L mini PC, 2ch DDR4, tensor parallel|139|78|-|61|123|65|-|78
4x SFF DDR4 + ConnectX-4 Lx 25GbE RoCE, tensor parallel|139|78|-|76|123|76|-|78
4x AMD BC-250, layer split|208|154|-|-|171|-|-|283
4x Ryzen 7 7840HS mini PC 32GB, layer split|259|146|-|37|229|37|-|148
EPYC 7532, 256GB 8ch DDR4 + RTX 3090 24GB|739|700|-|121|658|123|-|232
AM4 desktop, 64GB DDR4 + 2x RTX 3060 (in-box TP)|303|353|-|33|280|33|-|68
Mac Studio M1 Ultra 128GB|819|618|-|296|683|293|-|413
ThinkPad P1 Gen 4 laptop, RTX 3080 16GB + 64GB DDR4|124|110|-|-|118|-|-|48
Dual Xeon E5-2680 v2 (Dell R720), 256GB 8ch DDR3, CPU only|107|78|-|36|88|36|-|49
EPYC 7532, 256GB 8ch DDR4-2666 + RTX 3060 12GB|272|219|-|84|243|85|-|124
`.trim().split('\n').map(l => l.split('|'));

test('UC1 time to first token matches the sheet', () => {
  for (const [sysName, ...vals] of TTFT) {
    const s = systems.find(x => x.name === sysName);
    vals.forEach((v, i) => {
      const r = evaluate(s, models.find(x => x.name === MODELS[i]), a).uc1;
      if (v === '') assert.equal(r.ttft, null, `${sysName} | ${MODELS[i]}`);
      else assert.ok(Math.abs(r.ttft - Number(v)) <= 0.051, `${sysName} | ${MODELS[i]}: got ${r.ttft}, sheet ${v}`);
    });
  }
});

test('UC2 aggregate tok/s matches the sheet', () => {
  for (const [sysName, ...vals] of UC2) {
    const s = systems.find(x => x.name === sysName);
    vals.forEach((v, i) => {
      const got = evaluate(s, models.find(x => x.name === MODELS[i]), a).uc2.aggregate;
      const want = v === '-' ? 0 : Number(v);
      assert.ok(Math.abs(got - want) <= 0.51, `${sysName} | ${MODELS[i]}: got ${got.toFixed(1)}, sheet ${v}`);
    });
  }
});
