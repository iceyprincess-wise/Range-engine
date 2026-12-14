// D-2026-11-19-97: INPUT — this tool reads artifacts/api-server/data/analysis-archive-export.json,
// which is NOT in the repo (gitignored live data). Produce it first: open the app with
// #export-archive in the URL, tap "Export Analysis Archive JSON", and place the downloaded
// file in artifacts/api-server/data/. Never commit live data files.
const fs = require("fs"), path = require("path");
const p = path.join(__dirname, "..", "data", "analysis-archive-export.json");
if (!fs.existsSync(p)) { console.error("missing archive export:", p); process.exit(1); }
let x;
try {
  x = JSON.parse(fs.readFileSync(p, "utf8"));
} catch {
  console.error("unreadable archive export:", p);
  process.exit(1);
}
// D-2026-11-30-208: shape guard — a non-array history/archive
// used to throw a bare TypeError in flatMap below.
if (!x || typeof x !== "object" || Array.isArray(x)) { console.error("archive export must be a JSON object with history/archive arrays"); process.exit(1); }
if ((x.history !== undefined && !Array.isArray(x.history)) || (x.archive !== undefined && !Array.isArray(x.archive))) { console.error("archive export history/archive must be arrays"); process.exit(1); }
const hist = x.history || [], arch = x.archive || [];
console.log("exportedAt:", x.exportedAt, "| history:", hist.length, "| archive:", arch.length);

const keys = a => [...new Set(a.flatMap(e => Object.keys(e || {})))].join(",");
console.log("\nHISTORY keys:", keys(hist));
console.log("ARCHIVE keys:", keys(arch));

console.log("\n=== FIRST HISTORY ENTRY (structure sample) ===");
console.log(JSON.stringify(hist[0] ?? null).slice(0, 3000));

const g = (o, ...ks) => { for (const k of ks) { const v = k.split(".").reduce((a, b) => a?.[b], o); if (v !== undefined && v !== null) return v; } return "?"; };
console.log("\n=== COMPACT LEDGER ===");
for (const e of [...arch].sort((a, b) => String(g(a,"analyzedAt","createdAt","ts","date","timestamp")).localeCompare(String(g(b,"analyzedAt","createdAt","ts","date","timestamp"))))) {
  console.log([
    g(e, "analyzedAt", "createdAt", "ts", "date"),
    g(e, "league", "leagueName"),
    g(e, "matchup", "teams") !== "?" ? g(e, "matchup", "teams") : g(e, "homeTeam") + " v " + g(e, "awayTeam"),
    "pick=" + JSON.stringify(g(e, "decision")).slice(0, 60),
    "range=" + JSON.stringify(g(e, "finalRange", "predictedRange", "range")).slice(0, 40),
    "midpoint=" + JSON.stringify(g(e, "midpoint")).slice(0, 30),
    "confidence=" + g(e, "confidence"),
    "outcome=" + g(e, "outcome"),
  ].join(" | "));
}
