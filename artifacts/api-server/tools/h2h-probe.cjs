// D-2026-11-19-98: INPUT — this tool reads artifacts/api-server/data/store.json, the live
// warehouse file, which is NOT in the repo (gitignored). Copy the live store.json from the
// server disk (or from a local api-server run's data/ dir) into artifacts/api-server/data/
// before running. Never commit store.json.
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
const g = Object.values(s.games || {});
// Usage: node h2h-probe.cjs [home-substring] [away-substring]  (defaults: portland fever)
const homeNeed = (process.argv[2] || "portland").toLowerCase();
const awayNeed = (process.argv[3] || "fever").toLowerCase();
const hasHome = (e, n) => (e.homeTeam?.name ?? "").toLowerCase().includes(n);
const hasAway = (e, n) => (e.awayTeam?.name ?? "").toLowerCase().includes(n);
const hits = g.filter(e => hasHome(e, homeNeed) && hasAway(e, awayNeed));
const scored = hits.filter(e => e.homeScore?.current != null && e.awayScore?.current != null);
console.log(homeNeed + " x " + awayNeed + " meetings banked:", hits.length, "| scored:", scored.length, "| unscored skipped:", hits.length - scored.length);
for (const e of scored.sort((a, b) => (a.startTimestamp ?? 0) - (b.startTimestamp ?? 0))) {
  const h = e.homeScore?.current, a = e.awayScore?.current;
  console.log(new Date((e.startTimestamp ?? 0) * 1000).toISOString(), "|",
    e.homeTeam?.name, h, "-", a, e.awayTeam?.name, "| total", h + a,
    "|", e.status?.type, "| id", e.id);
}
