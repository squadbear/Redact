// Clustering metrics: pairwise P/R/F1 (via contingency counts, no O(n²) pairs) and B-cubed.
//   items: Array<{ gold: string, pred: string }>

const c2 = (n) => (n * (n - 1)) / 2;

export function clusterMetrics(items) {
  const gold = new Map(),
    pred = new Map(),
    cell = new Map();
  for (const { gold: g, pred: p } of items) {
    gold.set(g, (gold.get(g) ?? 0) + 1);
    pred.set(p, (pred.get(p) ?? 0) + 1);
    const k = g + "\u0000" + p;
    cell.set(k, (cell.get(k) ?? 0) + 1);
  }
  let tp = 0,
    goldPairs = 0,
    predPairs = 0;
  for (const n of cell.values()) tp += c2(n);
  for (const n of gold.values()) goldPairs += c2(n);
  for (const n of pred.values()) predPairs += c2(n);
  const pP = predPairs ? tp / predPairs : 1,
    pR = goldPairs ? tp / goldPairs : 1;
  // B-cubed
  let bP = 0,
    bR = 0;
  for (const { gold: g, pred: p } of items) {
    const both = cell.get(g + "\u0000" + p);
    bP += both / pred.get(p);
    bR += both / gold.get(g);
  }
  const n = items.length || 1;
  bP /= n;
  bR /= n;
  const f = (a, b) => (a + b ? (2 * a * b) / (a + b) : 0);
  // entity-level: gold entities fully kept together (no split) and predicted clusters that are pure (no merge)
  const goldToPreds = new Map(),
    predToGolds = new Map();
  for (const { gold: g, pred: p } of items) {
    (goldToPreds.get(g) ?? goldToPreds.set(g, new Set()).get(g)).add(p);
    (predToGolds.get(p) ?? predToGolds.set(p, new Set()).get(p)).add(g);
  }
  const unsplit = [...goldToPreds.values()].filter((s) => s.size === 1).length;
  const pure = [...predToGolds.values()].filter((s) => s.size === 1).length;
  return {
    mentions: items.length,
    goldEntities: gold.size,
    predEntities: pred.size,
    pairwise: { precision: pP, recall: pR, f1: f(pP, pR), tp, goldPairs, predPairs },
    bcubed: { precision: bP, recall: bR, f1: f(bP, bR) },
    goldUnsplit: unsplit / (gold.size || 1),
    predPure: pure / (pred.size || 1),
  };
}
