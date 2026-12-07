import { loadAssumptions, loadModels, loadRamPrices, loadSystems } from './data.js';
import { evaluate } from './model.js';

const SHEET_URL = 'https://docs.google.com/spreadsheets/d/1MrXuZm-8U1u-OcvqyrgvZ8c5x1nFZvmciqYCmqr-UH8';
const $ = id => document.getElementById(id);
const fmt = (v, d = 1) => v === null || v === undefined || Number.isNaN(v) ? '' :
  v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const money = v => '$' + Math.round(v).toLocaleString('en-US');

const METRICS = {
  uc1tps: { label: 'UC1 decode tok/s per session', get: r => r.uc1.ok ? r.uc1.tps : null, d: 1 },
  uc1agg: { label: 'UC1 aggregate tok/s', get: r => r.uc1.ok ? r.uc1.aggregate : null, d: 1 },
  ttft:   { label: 'UC1 time to first token (s)', get: r => r.uc1.ttft, d: 1 },
  uc2agg: { label: 'UC2 aggregate tok/s', get: r => r.uc2.ok ? r.uc2.aggregate : null, d: 0 },
};
const CONTROL_KEYS = ['uc1Sessions', 'uc1Context', 'uc1Prompt', 'uc2Sessions', 'uc2Context', 'kvFactor'];

let data, base, results = [];
const state = { metric: 'uc1tps', model: null, budget: 2000, sort: { key: 'uc1tps', dir: -1 } };

async function fetchText(f) {
  const res = await fetch(`data/${f}`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
  return res.text();
}

async function init() {
  const [sys, mod, asm, ram, meta] = await Promise.all(
    ['systems.csv', 'models.csv', 'assumptions.csv', 'ram_prices.csv', 'meta.json'].map(fetchText));
  const ramPrices = loadRamPrices(ram);
  data = { systems: loadSystems(sys, ramPrices), models: loadModels(mod), ramPrices };
  base = loadAssumptions(asm);
  $('synced').textContent = JSON.parse(meta).synced?.slice(0, 10) ?? 'unknown';
  $('sheet-link').href = SHEET_URL;
  const m = location.hostname.match(/^([^.]+)\.github\.io$/);
  if (m) document.querySelector('footer a').href = `https://github.com/${m[1]}/${location.pathname.split('/')[1]}`;

  $('model').innerHTML = data.models.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join('');
  state.model = 0;
  readHash();
  for (const k of CONTROL_KEYS) $(k).addEventListener('input', update);
  $('budget').addEventListener('input', () => { state.budget = Number($('budget').value) || Infinity; update(); });
  $('metric').addEventListener('change', () => { state.metric = $('metric').value; update(); });
  $('model').addEventListener('change', () => { state.model = Number($('model').value); update(); });
  $('reset').addEventListener('click', () => { setControls(base); update(); });
  update();
  renderRam();
}

function setControls(a) { for (const k of CONTROL_KEYS) $(k).value = a[k]; }

// Assumptions and view are kept in the URL hash so a link reproduces the view.
function readHash() {
  setControls(base);
  $('budget').value = state.budget;
  const p = new URLSearchParams(location.hash.slice(1));
  for (const k of CONTROL_KEYS) if (p.has(k)) $(k).value = p.get(k);
  if (p.has('metric') && METRICS[p.get('metric')]) state.metric = p.get('metric');
  if (p.has('model')) state.model = Math.max(0, data.models.findIndex(x => x.name === p.get('model')));
  if (p.has('budget')) { state.budget = Number(p.get('budget')) || Infinity; $('budget').value = p.get('budget'); }
  $('metric').value = state.metric;
  $('model').value = state.model;
}

function writeHash(a) {
  const p = new URLSearchParams();
  for (const k of CONTROL_KEYS) if (a[k] !== base[k]) p.set(k, a[k]);
  if (state.metric !== 'uc1tps') p.set('metric', state.metric);
  if (state.model) p.set('model', data.models[state.model].name);
  if (state.budget !== 2000) p.set('budget', state.budget);
  history.replaceState(null, '', p.toString() ? '#' + p : location.pathname);
}

function currentAssumptions() {
  const a = { ...base };
  for (const k of CONTROL_KEYS) { const v = Number($(k).value); if (Number.isFinite(v) && v > 0) a[k] = v; }
  return a;
}

function update() {
  const a = currentAssumptions();
  results = data.systems.map(s => data.models.map(m => evaluate(s, m, a)));
  writeHash(a);
  renderMatrix();
  renderSummary();
}

// ---------- matrix (heatmap table) ----------
function renderMatrix() {
  const metric = METRICS[state.metric];
  $('matrix-title').textContent = metric.label;
  const dm = matchMedia('(prefers-color-scheme: dark)').matches;
  $('matrix-caption').textContent = `Shading is per model column (${dm ? 'lighter' : 'darker'} = larger value in that column). `
    + 'Gray cells: the model does not fit. Hover a cell for the breakdown.';
  const cols = data.models.map((_, j) => {
    const vals = results.map(row => metric.get(row[j])).filter(v => v !== null && v > 0);
    return { min: Math.min(...vals), max: Math.max(...vals) };
  });
  const darkMode = matchMedia('(prefers-color-scheme: dark)').matches;
  const head = `<thead><tr><th class="rowhead">System</th>${data.models.map(m =>
    `<th class="col" title="${esc(m.notes)}">${esc(m.name)}</th>`).join('')}</tr></thead>`;
  const body = results.map((row, i) => `<tr><td class="rowhead" title="${esc(data.systems[i].notes)}">${esc(data.systems[i].name)}</td>${
    row.map((r, j) => {
      const v = metric.get(r);
      if (v === null || v <= 0) return `<td class="cell na" data-i="${i}" data-j="${j}">–</td>`;
      const { min, max } = cols[j];
      const t = max > min ? (v - min) / (max - min) : 1;
      const step = Math.min(6, Math.round(t * 6));
      const ink = (darkMode ? step <= 3 : step >= 3) ? 'light-ink' : 'dark-ink';
      return `<td class="cell ${ink}" style="background:var(--s${step})" data-i="${i}" data-j="${j}">${fmt(v, metric.d)}</td>`;
    }).join('')}</tr>`).join('');
  const table = $('matrix');
  table.innerHTML = head + '<tbody>' + body + '</tbody>';
  table.onmousemove = e => {
    const td = e.target.closest('td.cell');
    if (!td) return hideTip();
    showTip(e, tipHtml(results[td.dataset.i][td.dataset.j]));
  };
  table.onmouseleave = hideTip;
}

function tipHtml(r) {
  const u1 = r.uc1, u2 = r.uc2, st = u1.step;
  const rows = [
    ['Fits (UC1)', u1.fits],
    ['Weights + KV needed', fmt(u1.need, 1) + ' GB'],
    ['Lookup table', r.sizes.tableGB ? fmt(r.sizes.tableGB, 1) + ' GB' : 'none'],
    ['UC1 tok/s per session', u1.ok ? fmt(u1.tps) : '–'],
    ['  read from fast tier', fmt(st.fastRead, 2) + ' GB/step'],
    ['  read from system RAM', fmt(st.ramRead, 2) + ' GB/step'],
    ['  memory / compute', `${fmt(st.memMs, 1)} / ${fmt(st.computeMs, 1)} ms`],
    ['  link + overhead', `${fmt(st.linkMs, 1)} + ${fmt(st.overheadMs, 1)} ms`],
    ['Prefill', u1.prefill ? fmt(u1.prefill, 0) + ' tok/s' : '–'],
    ['Time to first token', u1.ttft ? fmt(u1.ttft, 1) + ' s' : '–'],
    ['UC2 aggregate', u2.ok ? `${fmt(u2.aggregate, 0)} tok/s (${u2.replicas} replica${u2.replicas > 1 ? 's' : ''})` : 'does not fit'],
    ['All-in cost', money(r.cost)],
  ];
  return `<b>${esc(r.system)}<br>${esc(r.model)}</b><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(String(v))}</dd>`).join('')}</dl>`;
}

function showTip(e, html) {
  const tip = $('tip');
  tip.innerHTML = html; tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(e.clientX + 14, innerWidth - w - 8) + 'px';
  tip.style.top = (e.clientY + 14 + h > innerHeight ? e.clientY - h - 10 : e.clientY + 14) + 'px';
}
function hideTip() { $('tip').hidden = true; }

// ---------- one model across systems ----------
const SUMMARY_COLS = [
  { key: 'system', label: 'System', get: (r, s) => s.name, text: true },
  { key: 'tier', label: 'Budget tier', get: (r, s) => s.tier, text: true },
  { key: 'cost', label: 'All-in cost', get: r => r.cost, show: v => money(v) },
  { key: 'power', label: 'Power (W)', get: (r, s) => s.powerW, show: v => fmt(v, 0) },
  { key: 'fits', label: 'UC1 fits?', get: r => r.uc1.fits, text: true },
  { key: 'uc1tps', label: 'UC1 tok/s', get: r => r.uc1.ok ? r.uc1.tps : null, show: v => fmt(v) },
  { key: 'ttft', label: 'TTFT (s)', get: r => r.uc1.ttft, show: v => fmt(v) },
  { key: 'uc2agg', label: 'UC2 aggregate tok/s', get: r => r.uc2.ok ? r.uc2.aggregate : null, show: v => fmt(v, 0) },
  { key: 'perTps', label: '$ per UC1 tok/s', get: r => r.uc1.ok && r.cost ? r.cost / r.uc1.tps : null, show: v => money(v) },
];

function renderSummary() {
  const j = state.model;
  const rows = data.systems.map((s, i) => ({ s, r: results[i][j] }));
  const col = SUMMARY_COLS.find(c => c.key === state.sort.key);
  rows.sort((x, y) => {
    const a = col.get(x.r, x.s), b = col.get(y.r, y.s);
    if (a === null || a === '') return 1;
    if (b === null || b === '') return -1;
    return (col.text ? String(a).localeCompare(String(b)) : a - b) * state.sort.dir;
  });
  const head = `<thead><tr>${SUMMARY_COLS.map(c => `<th data-key="${c.key}" class="${c.key === 'system' ? 'rowhead' : ''}"${
    c.key === state.sort.key ? ` aria-sort="${state.sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}>${c.label}${
    c.key === state.sort.key ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>`;
  const body = rows.map(({ s, r }) => `<tr class="${r.cost > state.budget ? 'over' : ''}">${SUMMARY_COLS.map(c => {
    const v = c.get(r, s);
    const cls = c.key === 'system' ? 'rowhead' : '';
    const title = c.key === 'system' ? ` title="${esc(s.notes)}"` : '';
    return `<td class="${cls}"${title}>${v === null ? '–' : esc(c.show ? c.show(v) : String(v))}</td>`;
  }).join('')}</tr>`).join('');
  const table = $('summary');
  table.innerHTML = head + '<tbody>' + body + '</tbody>';
  table.querySelectorAll('th').forEach(th => th.onclick = () => {
    const key = th.dataset.key;
    state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : (SUMMARY_COLS.find(c => c.key === key).text ? 1 : -1) };
    renderSummary();
  });
}

// ---------- RAM prices ----------
function renderRam() {
  const head = '<thead><tr><th class="rowhead">Key</th><th>$ per stick</th><th>$/GB</th><th>GB/s per channel</th><th>$ per GB/s</th><th>8 sticks</th><th>Price type</th><th>Checked</th></tr></thead>';
  const body = data.ramPrices.map(r => `<tr><td class="rowhead" title="${esc(r.notes)}">${esc(r.key)}</td>${[
    r.pricePerStick === null ? '–' : money(r.pricePerStick),
    r.perGB === null ? '–' : '$' + fmt(r.perGB, 2),
    fmt(r.gbsPerChannel, 1),
    r.pricePerStick === null ? '–' : '$' + fmt(r.pricePerStick / r.gbsPerChannel, 2),
    r.pricePerStick === null ? '–' : money(r.pricePerStick * 8),
    r.priceType, r.checked].map(v => `<td>${esc(String(v))}</td>`).join('')}</tr>`).join('');
  $('ram').innerHTML = head + '<tbody>' + body + '</tbody>';
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

init().catch(err => {
  document.querySelector('main').insertAdjacentHTML('afterbegin', `<p role="alert">Could not load data: ${esc(err.message)}</p>`);
});
