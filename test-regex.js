function syncRationaleString(rationale, prob, edge, ev) {
  if (!rationale) return [];
  return rationale.map((str) => {
    let res = str;
    res = res.replace(/vs model \d+(?:\.\d+)?%/, "vs model " + (prob * 100).toFixed(1) + "%");
    if (edge != null) {
      res = res.replace(/— edge [+-]?\d+(?:\.\d+)?%/, "— edge " + (edge >= 0 ? '+' : '') + (edge * 100).toFixed(1) + "%");
    }
    if (ev != null) {
      res = res.replace(/\(EV [+-]?\d+(?:\.\d+)?%\)/, "(EV " + (ev >= 0 ? '+' : '') + (ev * 100).toFixed(1) + "%)");
    }
    return res;
  });
}
console.log(syncRationaleString(["Spread de-vig implies 52.1% at -110 vs model 56.3% (EV +23.9%)."], 0.4607, null, 0.014));
console.log(syncRationaleString(["Shin 3-way de-vig implies 45.2% for Home at +120 — edge +5.1% (EV +8.2%)."], 0.4607, 0.012, 0.014));
