// D-2026-11-19-98: INPUT — this tool reads artifacts/api-server/data/store.json, the live
// warehouse file, which is NOT in the repo (gitignored). Copy the live store.json from the
// server disk (or from a local api-server run's data/ dir) into artifacts/api-server/data/
// before running. Never commit store.json.
// NOTE (D-2026-11-12-08): this tool groups by uniqueTournament.name, so it
// emits 21 rows and NO DTA row — DTA (tournament.name "DTA", 12 games) is a
// hand-maintained tournament-name split inside the "Divisional Tercera de
// Ascenso" unique family, whose 17 games DIV_TERCERA already counts. Do NOT
// overwrite lib/range-engine/src/leagueDnaMeasured.ts from this tool's
// output without re-adding the DTA row + profile, or DTA fixtures fall back
// to the DEFAULT proxy (the bug a588ba7 fixed). See that file's header.
const fs = require("fs"), path = require("path");
const storePath = path.join(__dirname, "..", "data", "store.json");
if (!fs.existsSync(storePath)) { console.error("missing store:", storePath); process.exit(1); }
let s;
try {
  s = JSON.parse(fs.readFileSync(storePath, "utf8"));
} catch {
  console.error("unreadable store:", storePath);
  process.exit(1);
}
// D-2026-11-30-208: shape guard — a non-object store, or a
// non-object games map, used to throw a bare TypeError below.
if (!s || typeof s !== "object" || Array.isArray(s)) { console.error("store must be a JSON object with a games map"); process.exit(1); }
if (s.games !== undefined && (typeof s.games !== "object" || s.games === null)) { console.error("store games must be an object map"); process.exit(1); }
const games = Object.values(s.games || {});
const key = e => e?.tournament?.uniqueTournament?.name || e?.tournament?.name || "UNKNOWN";
const num = v => (typeof v === "number" && isFinite(v) ? v : null);
const hs = e => num(e?.homeScore?.current);
const as = e => num(e?.awayScore?.current);

let dup = 0, noScore = 0;
const seen = new Set(), byLeague = {};
for (const e of games) {
  if (seen.has(e.id)) { dup++; continue; }
  seen.add(e.id);
  if (hs(e) === null || as(e) === null) { noScore++; continue; }
  const k = key(e);
  (byLeague[k] = byLeague[k] || []).push(e);
}
console.log("store:", games.length, "| dup:", dup, "| missing final score:", noScore,
            "| SCORED:", games.length - dup - noScore);
console.log("");

const mean = a => a.reduce((x, v) => x + v, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((x, v) => x + (v - m) ** 2, 0) / (a.length > 1 ? a.length - 1 : 1)); };
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); const i = (b.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return lo === hi ? b[lo] : b[lo] + (b[hi] - b[lo]) * (i - lo); };
const r1 = v => Math.round(v * 10) / 10;

for (const [league, g] of Object.entries(byLeague).sort((a, b) => b[1].length - a[1].length)) {
  const totals = g.map(e => hs(e) + as(e));
  const homes = g.map(hs), aways = g.map(as);
  const margins = g.map(e => Math.abs(hs(e) - as(e)));
  const qtr = [];
  for (const e of g) for (const p of ["period1", "period2", "period3", "period4"]) {
    const h = num(e?.homeScore?.[p]), a = num(e?.awayScore?.[p]);
    if (h !== null && a !== null) qtr.push(h + a);
  }
  const ot = g.filter(e => num(e?.homeScore?.overtime) !== null || num(e?.awayScore?.overtime) !== null).length;
  console.log(JSON.stringify({
    league, n: g.length,
    lastGame: new Date(Math.max(...g.map(e => e.startTimestamp || 0)) * 1000).toISOString().slice(0, 10),
    avgTotal: r1(mean(totals)), sdTotal: r1(sd(totals)),
    p10: r1(q(totals, 0.1)), median: r1(q(totals, 0.5)), p90: r1(q(totals, 0.9)),
    min: Math.min(...totals), max: Math.max(...totals),
    avgHomePts: r1(mean(homes)), avgAwayPts: r1(mean(aways)),
    homeEdge: r1(mean(homes) - mean(aways)),
    homeWinPct: r1(100 * g.filter(e => hs(e) > as(e)).length / g.length),
    avgMargin: r1(mean(margins)),
    blowout20Pct: r1(100 * margins.filter(m => m >= 20).length / g.length),
    otPct: r1(100 * ot / g.length),
    avgQuarterTotal: qtr.length ? r1(mean(qtr)) : null, qtrSamples: qtr.length
  }));
}
