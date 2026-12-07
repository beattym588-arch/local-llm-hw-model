// Parse the CSV exports of the Google Sheet tabs into plain objects.
// Columns are matched by the sheet's header text, so extra (derived) columns are ignored
// and column order does not matter.

export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim() !== ''));
}

// "$1,500" -> 1500, "75%" -> 0.75, "-" or "" -> fallback
export function num(v, fallback = 0) {
  if (v === undefined || v === null) return fallback;
  const s = String(v).trim();
  if (s === '' || s === '-') return fallback;
  const pct = s.endsWith('%');
  const n = Number(s.replace(/[$,%\s]/g, ''));
  if (Number.isNaN(n)) return fallback;
  return pct ? n / 100 : n;
}

function table(text) {
  const [header, ...rows] = parseCSV(text);
  const idx = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
  return rows.map(r => (h) => (idx[h] === undefined ? '' : (r[idx[h]] ?? '').trim()));
}

export function loadRamPrices(text) {
  return table(text).filter(g => g('Key')).map(g => {
    const gb = num(g('GB per stick')), mts = num(g('MT/s'));
    const price = g('$ per stick') === '' ? null : num(g('$ per stick'));
    return {
      key: g('Key'), generation: g('Generation'), formFactor: g('Form factor'),
      gbPerStick: gb, mts, pricePerStick: price, priceType: g('Price type'),
      checked: g('Checked'), notes: g('Source / notes'),
      perGB: price === null || !gb ? null : price / gb,
      gbsPerChannel: mts * 8 / 1000,
    };
  });
}

export function loadModels(text) {
  return table(text).filter(g => g('Model')).map(g => ({
    name: g('Model'), released: g('Released'),
    totalB: num(g('Total params, excl. lookup table (B)')),
    readB: num(g('Params read per token (B)')),
    computeB: num(g('Params computed per token (B)')),
    hotShare: num(g('Always-hot share of read params (est.)')),
    tableB: num(g('Lookup / n-gram table params (B)')),
    kvKB: num(g('KV cache per token at BF16 (KB)')),
    kvReadCap: num(g('KV read cap (tokens attended per step)')),
    layers: num(g('Layer applications (TP all-reduce basis)')),
    hidden: num(g('Hidden size')),
    bpw: num(g('Default weights bpw')),
    tableBpw: num(g('Table bpw')),
    aaIndex: g('AA Intelligence Index') === '' ? null : num(g('AA Intelligence Index')),
    notes: g('Notes and sources'),
  }));
}

export function loadSystems(text, ramPrices = []) {
  const ram = Object.fromEntries(ramPrices.map(r => [r.key, r]));
  return table(text).filter(g => g('System')).map(g => {
    const ramKey = g('RAM part (key from RAM Prices tab)');
    const part = ram[ramKey];
    return {
      name: g('System'), category: g('Category'), tier: g('Budget tier'),
      nodes: num(g('Nodes (N)'), 1), mode: g('Parallel mode'), interconnect: g('Interconnect'),
      linkLatencyUs: num(g('Link latency, one-way small message (us)')),
      linkGBs: num(g('Link bandwidth (GB/s)')),
      fastGB: num(g('Fast tier per node (GB)')),
      fastUsable: num(g('Fast tier usable fraction')),
      fastBW: num(g('Fast tier bandwidth per node (GB/s, theoretical)')),
      fastEff: num(g('Fast tier bandwidth efficiency')),
      fastTflops: num(g('Fast tier compute per node (FP16 TFLOPS, effective peak)')),
      ramGB: num(g('System RAM behind GPU per node (GB)')),
      ramOsGB: num(g('RAM reserved for OS (GB)')),
      ramBW: num(g('System RAM bandwidth (GB/s, theoretical)')),
      ramEff: num(g('RAM bandwidth efficiency')),
      cpuTflops: num(g('CPU compute (TFLOPS, llama.cpp-effective)')),
      pcieGBs: num(g('Host to GPU PCIe (GB/s, effective)')),
      baseCost: num(g('Base cost per node excl. RAM and GPU ($)')),
      ramBoughtGB: num(g('RAM bought per node (GB)')),
      ramKey,
      // A RAM part with a price wins over the sheet's computed $/GB column.
      ramPerGB: part && part.perGB !== null ? part.perGB : num(g('RAM $/GB')),
      gpuCost: num(g('GPU cost per node ($)')),
      networkCost: num(g('Network cost, total ($)')),
      powerW: num(g('Power under load, total (W)')),
      notes: g('Price basis and notes'),
    };
  });
}

// Assumptions tab: rows keyed by the Parameter label.
const ASSUMPTION_KEYS = {
  'UC1: concurrent sessions on the big model': 'uc1Sessions',
  'UC1: context per session (tokens)': 'uc1Context',
  'UC1: prompt length for time-to-first-token (tokens)': 'uc1Prompt',
  'UC2: concurrent sessions': 'uc2Sessions',
  'UC2: context per session (tokens)': 'uc2Context',
  'KV cache precision factor (1 = BF16, 0.5 = 8-bit)': 'kvFactor',
  'Fixed overhead per decode step (ms)': 'fixedOverheadMs',
  'Extra overhead when a step touches both GPU and system RAM (ms)': 'hybridOverheadMs',
  'MoE routing overhead per decode step (ms)': 'moeOverheadMs',
  'Pipeline per-hop software overhead (ms)': 'hopOverheadMs',
  'Decode compute efficiency (fraction of peak TFLOPS)': 'decodeEff',
  'Prefill compute efficiency, GPU or unified (fraction of peak)': 'prefillEff',
  'Prefill compute efficiency, CPU (fraction of peak)': 'cpuPrefillEff',
  'Prefill micro-batch (tokens)': 'ubatch',
  'Multi-node prefill scaling efficiency': 'multiNodeScaling',
};

export function loadAssumptions(text) {
  const out = {};
  for (const g of table(text)) {
    const key = ASSUMPTION_KEYS[g('Parameter')];
    if (key) out[key] = num(g('Value'));
  }
  const missing = Object.values(ASSUMPTION_KEYS).filter(k => !(k in out));
  if (missing.length) throw new Error(`Assumptions missing: ${missing.join(', ')}`);
  return out;
}
