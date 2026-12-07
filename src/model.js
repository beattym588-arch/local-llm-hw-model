// The performance model: a port of the Google Sheet's Models, Systems and Grid formulas.
// All sizes in GB (1e9 bytes), times in ms, bandwidths in GB/s, compute in TFLOPS,
// parameter counts in billions. Pure functions, no DOM.

/** Derived sizes for a model (the sheet's Models!Q:W columns). */
export function modelSizes(m, a) {
  const weightsGB = m.totalB * m.bpw / 8;
  const hotGB = m.hotShare * m.readB * m.bpw / 8;
  const expertGB = weightsGB - hotGB;
  const readPerTokenGB = m.readB * m.bpw / 8;
  const expertShare = expertGB > 0 ? (readPerTokenGB - hotGB) / expertGB : 0;
  const kvPerTokenGB = m.kvKB * a.kvFactor / 1048576;
  const tableGB = m.tableB * m.tableBpw / 8;
  return { weightsGB, hotGB, expertGB, readPerTokenGB, expertShare, kvPerTokenGB, tableGB, isMoE: expertGB > 0 };
}

/** Derived per-node figures for a system (Systems!Z:AE). */
export function systemDerived(s) {
  return {
    cost: s.nodes * (s.baseCost + s.ramBoughtGB * s.ramPerGB + s.gpuCost) + s.networkCost,
    fastUsableGB: s.fastGB * s.fastUsable,
    fastEffBW: s.fastBW * s.fastEff,
    ramUsableGB: Math.max(0, s.ramGB - s.ramOsGB),
    ramEffBW: s.ramBW * s.ramEff,
  };
}

// Place KV, then hot weights, then experts into the fast tier; the rest spills to system RAM.
function placement(fastGB, kvGB, hotGB, expertGB) {
  return {
    kvFast: kvGB === 0 ? 1 : Math.min(1, fastGB / kvGB),
    hotFast: hotGB === 0 ? 1 : Math.min(1, Math.max(0, fastGB - kvGB) / hotGB),
    expFast: expertGB === 0 ? 1 : Math.min(1, Math.max(0, fastGB - kvGB - hotGB) / expertGB),
  };
}

// Time for one decode step of `batch` sessions on a group of `groupNodes` nodes.
function decodeStep({ s, d, z, a, batch, context, groupNodes, fastGB }) {
  const kvTotal = z.kvPerTokenGB * context * batch;
  const p = placement(fastGB, kvTotal, z.hotGB, z.expertGB);
  const expRead = 1 - (1 - z.expertShare) ** batch;            // MoE batching: share of experts touched
  const kvRead = z.kvPerTokenGB * Math.min(context, s._kvCap) * batch;
  const fastRead = kvRead * p.kvFast + z.hotGB * p.hotFast + z.expertGB * expRead * p.expFast;
  const ramRead = kvRead * (1 - p.kvFast) + z.hotGB * (1 - p.hotFast) + z.expertGB * expRead * (1 - p.expFast);
  const tp = s.mode === 'TP' && groupNodes > 1 ? groupNodes : 1;
  const memMs = (fastRead / d.fastEffBW + (d.ramEffBW === 0 ? 0 : ramRead / d.ramEffBW)) / tp * 1000;
  const computeMs = batch * 2 * s._computeB / (s.fastTflops * a.decodeEff * tp);
  let linkMs = 0;
  if (groupNodes > 1) {
    linkMs = s.mode === 'TP'
      ? 2 * s._layers * (2 * (groupNodes - 1) * s.linkLatencyUs / 1000
          + 2 * (groupNodes - 1) / groupNodes * (s._hidden * 2 * batch / 1e9) / s.linkGBs * 1000)
      : (groupNodes - 1) * (2 * s.linkLatencyUs / 1000 + a.hopOverheadMs);
  }
  const overheadMs = a.fixedOverheadMs + (z.isMoE ? a.moeOverheadMs : 0)
    + (ramRead > 0 && s.pcieGBs > 0 ? a.hybridOverheadMs : 0);
  const stepMs = Math.max(memMs, computeMs) + linkMs + overheadMs;
  return { kvTotal, placement: p, fastRead, ramRead, memMs, computeMs, linkMs, overheadMs, stepMs };
}

/**
 * Evaluate one system x model pair. Mirrors one row of the sheet's Grid tab.
 * Returns UC1 (big model, few sessions) and UC2 (many sessions) results.
 */
export function evaluate(s, m, a) {
  const z = modelSizes(m, a);
  const d = systemDerived(s);
  const N = s.nodes;
  // Model facts the step function needs, attached so decodeStep stays small.
  const sx = { ...s, _kvCap: m.kvReadCap, _computeB: m.computeB, _layers: m.layers, _hidden: m.hidden };

  // ---- UC1: the whole cluster serves uc1Sessions sessions
  const fastTot = N * d.fastUsableGB, ramTot = N * d.ramUsableGB;
  const kv1 = z.kvPerTokenGB * a.uc1Context * a.uc1Sessions;
  const need1 = z.hotGB + z.expertGB + kv1;
  const fits1 = need1 + z.tableGB <= fastTot + ramTot ? 'Yes'
    : need1 <= fastTot + ramTot ? 'Yes, table on SSD' : 'No';
  const ok1 = fits1 !== 'No';
  const st1 = decodeStep({ s: sx, d, z, a, batch: a.uc1Sessions, context: a.uc1Context, groupNodes: N, fastGB: fastTot });
  const tps1 = ok1 ? 1000 / st1.stepMs : 0;

  // Prefill: GPU compute rate, capped by streaming RAM-resident weights over PCIe,
  // or the CPU computing its own experts if that is faster.
  const leftInRam = z.hotGB * (1 - st1.placement.hotFast) + z.expertGB * (1 - st1.placement.expFast);
  const gpuRate = s.fastTflops * a.prefillEff * 1000 / (2 * m.computeB);
  const pcieCap = leftInRam === 0 || s.pcieGBs === 0 ? gpuRate : a.ubatch * s.pcieGBs / leftInRam;
  const cpuRate = leftInRam === 0 ? gpuRate
    : s.cpuTflops === 0 ? 0
    : s.cpuTflops * a.cpuPrefillEff * 1000 / (2 * m.computeB * leftInRam / (z.hotGB + z.expertGB));
  const prefill = ok1 ? Math.min(gpuRate, Math.max(pcieCap, cpuRate)) * (N > 1 ? N * a.multiNodeScaling : 1) : 0;
  const ttft = prefill === 0 ? null : a.uc1Prompt / prefill;

  // ---- UC2: replicate the model per node if it fits one node, else one replica across all nodes
  const fitsOne = z.hotGB + z.expertGB <= d.fastUsableGB;
  const replicas = fitsOne ? N : 1;
  const perReplicaNodes = fitsOne ? 1 : N;
  const sessPerReplica = a.uc2Sessions / replicas;
  const kv2 = z.kvPerTokenGB * a.uc2Context * sessPerReplica;
  const fast2 = perReplicaNodes * d.fastUsableGB, ram2 = perReplicaNodes * d.ramUsableGB;
  const ok2 = kv2 + z.hotGB + z.expertGB <= fast2 + ram2;
  const st2 = decodeStep({ s: sx, d, z, a, batch: sessPerReplica, context: a.uc2Context, groupNodes: perReplicaNodes, fastGB: fast2 });
  const tps2 = ok2 ? 1000 / st2.stepMs : 0;

  return {
    system: s.name, model: m.name, cost: d.cost, sizes: z, derived: d,
    uc1: { fits: fits1, ok: ok1, need: need1, kv: kv1, step: st1, tps: tps1, aggregate: tps1 * a.uc1Sessions,
           leftInRam, prefill, ttft, gpuRate, pcieCap, cpuRate },
    uc2: { fitsOneNode: fitsOne, replicas, sessPerReplica, kv: kv2, ok: ok2, step: st2,
           tps: tps2, aggregate: tps2 * sessPerReplica * replicas },
  };
}

export function evaluateAll(systems, models, a) {
  return systems.map(s => models.map(m => evaluate(s, m, a)));
}
