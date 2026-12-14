import { upgradeWithWarehouse } from "@workspace/range-engine";
import { minutesToTipoff, nextCountdownSec } from "@workspace/range-engine";
import { useState, useRef, useEffect, useMemo } from "react";
import { LiveMatrixHub } from "./LiveMatrixHub";
import { WarehousePage } from "./WarehousePage";
import { HybridPage } from "./HybridPage";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { Input as UiInput } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";


import {
  generateLineOptions,
  formatDataValue, formatPercentValue, safeStringArray,
  getLeagueDNA, lookupTeam, autoCorrectTeamName,
  loadHistory, loadAnalysisArchive, saveHistory, isSettleAttemptDue, recordSettleAttempt,
  saveTournamentsBank, loadTournamentsBank,
  runEngine, fetchResearchDataCached,
} from "./engine/core";
import type { EngineOutput, HistoryEntry, ResearchData } from "./engine/core";
import { tourLabelExtra } from "./engine/tournamentLabels";
import type { GameTournament } from "./engine/tournamentLabels";

function decisionStyle(d: string) {
  if (d.includes("HAMMER"))
    return {
      border: "border-yellow-400",
      bg: "bg-yellow-950/60",
      text: "text-yellow-300",
      badge: "bg-yellow-500 text-black",
      dot: "bg-yellow-400",
    };
  if (d.includes("OVER"))
    return {
      border: "border-yellow-500",
      bg: "bg-yellow-950/60",
      text: "text-yellow-300",
      badge: "bg-yellow-500 text-black",
      dot: "bg-yellow-400",
    };
  if (d.includes("UNDER"))
    return {
      border: "border-yellow-500",
      bg: "bg-yellow-950/60",
      text: "text-yellow-300",
      badge: "bg-yellow-500 text-black",
      dot: "bg-yellow-400",
    };
  return {
    border: "border-yellow-900",
    bg: "bg-zinc-900/60",
    text: "text-zinc-400",
    badge: "bg-zinc-700 text-zinc-300",
    dot: "bg-zinc-600",
  };
}
function AdjStatusDot({ s }: { s: "triggered" | "checked" | "n/a" }) {
  if (s === "triggered")
    return (
      <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 flex-shrink-0 mt-0.5" />
    );
  if (s === "checked")
    return (
      <span className="w-1.5 h-1.5 rounded-full bg-yellow-700 flex-shrink-0 mt-0.5" />
    );
  return (
    <span className="w-1.5 h-1.5 rounded-full bg-zinc-800 flex-shrink-0 mt-0.5" />
  );
}

const HUNT_STEPS = [
  { icon: "⏱", label: "Rule 1 — Time Sync: parsing fixture & WAT timestamps" },
  {
    icon: "📊",
    label:
      "Rule 2 — Reliability + Proxy Cap: DB lookup / cap enforcement (anti-hallucination)",
  },
  {
    icon: "🧬",
    label:
      "Rule 3/4 — Statistical DNA: FT%, 3PT%, Arena splits, 60/40 H2H weighting",
  },
  { icon: "⚡", label: "Rule 5/6 — Efficiency, Pace & Defensive Safety Lock" },
  {
    icon: "💥",
    label: "Rule 7 — Stall Sensor & Collapse % — Q3/Q4 risk assessment",
  },
  {
    icon: "🏀",
    label:
      "Rule 8/9 — League DNA profile applied (anti-template differentiation)",
  },
  {
    icon: "🏥",
    label: "Rule 10/11/18 — Foul Engine, Injury Vacuum & OT Hazard",
  },
  {
    icon: "⚙️",
    label:
      "Block 3 — Hook Shield (±1.5) → Volatility Kill → Hammer Play (15pt threshold if Proxy)",
  },
];

// ─── Sub-Components ───────────────────────────────────────────────────────────
function Divider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 py-1">
      <Separator className="flex-1 bg-zinc-800" />
      <span className="text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-600">
        {label}
      </span>
      <Separator className="flex-1 bg-zinc-800" />
    </div>
  );
}
function CheckRow({ label, ok = true }: { label: string; ok?: boolean }) {
  return (
    <div className="flex items-start gap-2 py-0.5">
      <span
        className={`text-[11px] flex-shrink-0 leading-none mt-0.5 ${ok ? "text-yellow-400" : "text-red-400"}`}
      >
        {ok ? "✓" : "✗"}
      </span>
      <span className="text-[11px] text-zinc-400 leading-relaxed">{label}</span>
    </div>
  );
}
// D-2026-11-16-02: the audit table sliced adj_log by fixed position
// (rows 0-7 / 7-12 / 12+), but runEngine does not push one row per rule
// in numeric order — "Gender Adjustment" is always pushed after Rule 2
// (runEngine.ts:215-216; genderNote is set in both branches, so the
// guard is always true) and live rows land before Rule 4 (:252,
// :276/:278). Fixed slices therefore filed foundation rules under the
// environment header and decision rules under the wrong block on every
// analysis. Group by rule identity instead: every row lands in exactly
// one block, so a future push-order change cannot misfile a row again.
// "Rule 8/9" / "Rule 10/11" group by their first number; "Rule 5b" by
// 5; unparseable rows (none today) fall into Block 1 so no row is ever
// dropped. Block 3 sorts numerically so Rule 14 no longer renders
// after Rule 16.
function auditRuleNum(rule: string): number | null {
  const m = /^Rule\s+(\d+)/.exec(rule);
  return m ? Number(m[1]) : null;
}
function auditBlockOf(rule: string): 1 | 2 | 3 {
  if (
    rule === "Gender Adjustment" ||
    rule === "Live Match Variance" ||
    rule.startsWith("Live Projection")
  )
    return 1;
  const n = auditRuleNum(rule);
  if (n == null) return 1;
  if (n <= 7) return 1;
  if (n === 8 || n === 9 || n === 10 || n === 11 || n === 12 || n === 18)
    return 2;
  return 3;
}
function groupAuditLog(rows: EngineOutput["adj_log"]): {
  block1: EngineOutput["adj_log"];
  block2: EngineOutput["adj_log"];
  block3: EngineOutput["adj_log"];
} {
  const block1: EngineOutput["adj_log"] = [];
  const block2: EngineOutput["adj_log"] = [];
  const block3: EngineOutput["adj_log"] = [];
  for (const row of rows) {
    const b = auditBlockOf(row.rule);
    if (b === 1) block1.push(row);
    else if (b === 2) block2.push(row);
    else block3.push(row);
  }
  block3.sort(
    (a, b) => (auditRuleNum(a.rule) ?? 99) - (auditRuleNum(b.rule) ?? 99),
  );
  return { block1, block2, block3 };
}
function AdjRow({
  rule,
  lb,
  hb,
  note,
  status,
}: {
  rule: string;
  lb: number;
  hb: number;
  note: string;
  status: "triggered" | "checked" | "n/a";
}) {
  const f = (n: number) =>
    n === 0 ? (
      <span className="text-zinc-700">0</span>
    ) : n > 0 ? (
      <span className="text-yellow-400">+{n}</span>
    ) : (
      <span className="text-red-400">{n}</span>
    );
  return (
    <div className="grid grid-cols-[10px_160px_44px_44px_1fr] gap-2 text-xs font-mono py-1 border-b border-yellow-950/40 last:border-0 items-start">
      <AdjStatusDot s={status} />
      <span
        className={`text-[10px] leading-tight ${status === "triggered" ? "text-zinc-200" : status === "n/a" ? "text-zinc-700" : "text-zinc-500"}`}
      >
        {rule}
      </span>
      {f(lb)}
      {f(hb)}
      <span className="text-zinc-600 text-[10px] leading-tight">{note}</span>
    </div>
  );
}
function Input({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <Label className="text-[9px] uppercase tracking-widest text-zinc-600 block mb-1 font-normal leading-normal">
        {label}
      </Label>
      {children}
    </div>
  );
}
function Field({
  value,
  onChange,
  placeholder,
  type = "text",
  className = "",
  onBlur,
  list,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  className?: string;
  onBlur?: () => void;
  list?: string;
}) {
  return (
    <UiInput
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      list={list}
      placeholder={placeholder}
      className={`w-full bg-zinc-800 border border-yellow-900 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-zinc-500 transition placeholder:text-zinc-700 ${className} h-auto shadow-none md:text-xs focus-visible:ring-0 focus-visible:border-zinc-500`}
    />
  );
}

function SplendorLogo() {
  return (
    <div className="flex items-center gap-3 flex-shrink-0">
      <img
        src="/logo.png"
        alt="Splendor Hub"
        className="w-16 h-16 rounded-full object-cover shadow-2xl border border-red-900/60"
      />
      <div className="text-left">
        <h1 className="text-2xl font-black text-transparent bg-clip-text bg-gradient-to-r from-red-500 via-red-400 to-yellow-400" style={{ textShadow: '0 0 30px rgba(220, 38, 38, 0.55)' }}>SPLENDOR HUB</h1>
        <p className="text-sm text-zinc-300">Premium Sportsbook Suite</p>
        <p className="text-xs text-zinc-400">18+ Bet Responsibly</p>
      </div>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────
export function RangeEngine() {
  // Local calendar date, NOT toISOString(): that is UTC, so in WAT
  // (UTC+1) the first hour after midnight still showed yesterday —
  // the auto-selected fixture date was wrong exactly when late-night
  // fixtures are entered.
  const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
  const [tab, setTab] = useState<"analyzer" | "live" | "history" | "football">("analyzer"); // ─── BASKETAPI LIVE ENGINE (FINAL MATRIX) ───

  const API_BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/+$/, "");

  // Mathematical Extractor
  // Core fields
  const [date, setDate] = useState(today);
  const [koTime, setKoTime] = useState("20:00");
  const [currentTime, setCurrentTime] = useState("19:30");
  const [tipOff, setTipOff] = useState(""); // auto-calculated
  // Date-aware: `date` is the fixture's local date, `today` is the
  // local date now. The old minutes-since-midnight subtraction read a
  // tomorrow 01:00 kick-off at 23:50 today as -1370 min, so the
  // EARLY READ badge, minutes_to_tipoff and the revalidation watch
  // were all wrong for post-midnight tipoffs (D-2026-11-10-02).
  const tipOffMinutes = minutesToTipoff(koTime, currentTime, date, today);
  const isEarlyPreMatch = tipOffMinutes != null && tipOffMinutes > 45;

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentTime(
        String(now.getHours()).padStart(2, "0") +
          ":" +
          String(now.getMinutes()).padStart(2, "0"),
      );
    };
    updateTime();
    const interval = setInterval(updateTime, 60000);
    return () => clearInterval(interval);
  }, []);
  const [league, setLeague] = useState(""); // universal — no default
  const [homeTeam, setHomeTeam] = useState("");
  const [awayTeam, setAwayTeam] = useState("");
  const [bookmaker, setBookmaker] = useState<string>("Sportybet");
  const [gameId, setGameId] = useState<string>("");
  const [matchGender, setMatchGender] = useState<'Men' | 'Women'>('Men');
  const [isLiveMatch, setIsLiveMatch] = useState(false);
  const [research, setResearch] = useState({
    scanning: false,
    progress: 0,
    node: -1,
    done: false,
    cameo: "",
    confidence: "0.00",
    failed: false,
  });
  // ─── Truth Protocol: Scanner Authenticity & Dynamic Data ───────────────────
  const [scanPhase, setScanPhase] = useState("Awaiting Target...");
  const [liveMatrixData, setLiveMatrixData] = useState<{ homeForm: string; awayForm: string; h2h: string; sourceNodes: string[] }>({ homeForm: "", awayForm: "", h2h: "", sourceNodes: [] });
  // ── News Scout: real injury/lineup headlines per team ─────────────────────
  const [homeNews, setHomeNews] = useState<{ title: string; source: string; published: string }[]>([]);
  const [awayNews, setAwayNews] = useState<{ title: string; source: string; published: string }[]>([]);
  const [homeManualOut, setHomeManualOut] = useState("");
  const [awayManualOut, setAwayManualOut] = useState("");
  // ── Games Browser (STATUS panel): today's covered tournaments & fixtures ──
  const [showGames, setShowGames] = useState(false);
  const [gTours, setGTours] = useState<GameTournament[]>([]);
  const [gGames, setGGames] = useState<any[]>([]);
  const [gSel, setGSel] = useState<GameTournament | null>(null);
  const [gLoading, setGLoading] = useState(false);
  const [quotaInfo, setQuotaInfo] = useState<{ limit: number | null; remaining: number | null; resetAt: number | null }>({ limit: null, remaining: null, resetAt: null });
  // When the provider says the daily quota returns (banked server-side
  // from its reset header), say so next to the quota numbers instead
  // of leaving the user to guess while remaining sits at 0.
  const quotaResetLabel = quotaInfo.resetAt && quotaInfo.resetAt > Date.now()
    ? `resets in ${Math.floor((quotaInfo.resetAt - Date.now()) / 3600000)}h ${Math.floor(((quotaInfo.resetAt - Date.now()) % 3600000) / 60000)}m`
    : null;
  // (No standalone quota effect: the AUTO-LOAD effect below owns entry
  // loading — quota included — and retries, where this one-shot fetch
  // used to swallow a cold-start failure silently and never retry.)

  // Re-read the server quota snapshot. EVERY provider call already
  // reports its spend to the tracker server-side — the display simply
  // never re-read it after spending, so the header kept showing the
  // pre-spend number (Analyze, the biggest spender, never refreshed
  // at all). Call this after any action that may have spent.
  const refreshQuota = async () => {
    try {
      const q = await fetch(`${API_BASE}/api/v1/quota`).then((r) => (r.ok ? r.json() : null));
      if (q) setQuotaInfo({ limit: (q as any).limit ?? null, remaining: (q as any).remaining ?? null, resetAt: (q as any).resetAt ?? null });
    } catch { /* best-effort */ }
  };

  // ── MASTER REFRESH: re-pull quota, force-refresh games list, clear research cache ──
  const [refreshing, setRefreshing] = useState(false);
  const refreshAll = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      try {
        Object.keys(localStorage).filter((k) => k.startsWith("rangengine_v3_research_v1:")).forEach((k) => localStorage.removeItem(k));
      } catch { /* best-effort */ }
      let remaining: number | null = null;
      try {
        const q = await fetch(`${API_BASE}/api/v1/quota`).then((r) => (r.ok ? r.json() : null));
        if (q) { remaining = (q as any).remaining ?? null; setQuotaInfo({ limit: (q as any).limit ?? null, remaining, resetAt: (q as any).resetAt ?? null }); }
      } catch { /* best-effort */ }
      const url = remaining !== null && remaining <= 0
        ? `${API_BASE}/api/v1/games/tournaments?date=${today}`
        : `${API_BASE}/api/v1/games/tournaments?force=1&date=${today}`;
      try {
        const t = await fetch(url).then((r) => (r.ok ? r.json() : null));
        if (t && Array.isArray(t.tournaments) && t.stale === false && t.partial !== true) {
          setGTours(t.tournaments);
          setGMeta(t);
          saveTournamentsBank(t, today);
        } else {
          // A failed force must not wipe the list on screen:
          // keep it, or fall back to the banked list for
          // today (D-2026-11-11-10).
          const banked = loadTournamentsBank(today);
          if (banked && banked.tournaments.length > 0) { setGTours(banked.tournaments); setGMeta(banked); }
        }
      } catch {
        const banked = loadTournamentsBank(today);
        if (banked && banked.tournaments.length > 0) { setGTours(banked.tournaments); setGMeta(banked); }
      }
      setGSel(null);
      setGGames([]);
    } finally {
      void refreshQuota();
      setRefreshing(false);
    }
  };
  // ── AUTO-LOAD ON ENTRY: the page arrives updated, no ⟳ tap needed ──
  // Entry spends ZERO BasketAPI calls. The free loads below (quota
  // + today's tournaments from the server's disk cache, quotaSpent
  // 0, up to 3 attempts with backoff so a sleeping Render instance
  // waking up still lands the data) are the ONLY entry reads. The
  // ?force=1 that used to run here spent 6 provider calls whenever
  // the free payload was empty/stale, yet the force feeds nothing
  // to the warehouse or the engine — it only lists tournament names
  // for the Games Browser (D-2026-11-11-05). A fresh list is now
  // fetched only on an explicit UPDATE / Master Refresh tap.
  // When the server disk was wiped the free payload comes back
  // empty with updatedAt null; the list then falls back to this
  // browser's banked copy for today instead of vanishing until
  // someone pays for an update (D-2026-11-11-06). The research
  // cache is NOT cleared here: clearing it is the manual ⟳'s
  // explicit force-fresh act, and entry loads must not defeat the
  // 6h research cache on every visit.
  const autoLoadRef = useRef(false);
  useEffect(() => {
    if (autoLoadRef.current) return;
    autoLoadRef.current = true;
    void (async () => {
      setRefreshing(true);
      try {
        // D-2026-11-10-06: every entry fetch gets a 20 s timeout.
        // Render's free tier takes ~60 s to wake, and a fetch with
        // no timeout hangs the whole auto-load on attempt 1, so the
        // 4 s / 8 s retry backoff below never runs. An aborted
        // attempt returns null and the loop retries; once Render is
        // awake a later attempt lands the data.
        const fetchJson = async (url: string, ms = 20000): Promise<any> => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), ms);
          try {
            const r = await fetch(url, { signal: ctrl.signal });
            return r.ok ? await r.json() : null;
          } catch { return null; } finally { clearTimeout(timer); }
        };
        let tours: any = null;
        for (let attempt = 0; attempt < 3 && !tours; attempt++) {
          try {
            const [t, q] = await Promise.all([
              fetchJson(`${API_BASE}/api/v1/games/tournaments?date=${today}`),
              fetchJson(`${API_BASE}/api/v1/quota`),
            ]);
            if (q) { setQuotaInfo({ limit: (q as any).limit ?? null, remaining: (q as any).remaining ?? null, resetAt: (q as any).resetAt ?? null }); }
            if (t) tours = t;
          } catch { /* cold start / network — the loop retries */ }
          if (!tours && attempt < 2) await new Promise((resolve) => setTimeout(resolve, 4000 * (attempt + 1)));
        }
        if (tours) {
          // No ?force=1 here anymore (D-2026-11-11-05): entry
          // spends 0 BasketAPI calls. A fresh server payload is
          // shown and banked; an empty/stale one falls back to
          // this browser's banked list for today, so the list
          // survives reloads and server wipes (D-2026-11-11-06).
          // The old once-a-day flag is gone with the force — its
          // key (`<today>:none`) could not tell a wiped server
          // from a fresh one, so after a wipe it blocked the
          // re-force all day while the list stayed empty.
          if (Array.isArray(tours.tournaments) && tours.stale === false) {
            setGTours(tours.tournaments);
            setGMeta(tours);
            saveTournamentsBank(tours, today);
          } else {
            const banked = loadTournamentsBank(today);
            if (banked && banked.tournaments.length > 0) {
              setGTours(banked.tournaments);
              setGMeta(banked);
            } else {
              setGTours(tours.tournaments || []);
              setGMeta(tours);
            }
          }
        }
      } finally {
        void refreshQuota();
        setRefreshing(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // ── MY WAREHOUSE: self-refreshes the instant it opens — local backend, zero quota ──
  const [showWh, setShowWh] = useState(false);
  const [wh, setWh] = useState<any>(null);
  const [whAt, setWhAt] = useState<number>(0);
  const openWarehouse = async () => {
    setShowWh(true);
    setWh(null);
    try {
      const d = await fetch(`${API_BASE}/api/v1/warehouse`).then((r) => (r.ok ? r.json() : null));
      setWh(d);
      // D-2026-11-20-112: the warehouse payload carries live quota, but
      // the header chip reads quotaInfo - refresh it here or chip and
      // footer disagree until a full reload.
      void refreshQuota();
      setWhAt(Date.now());
    } catch { setWh(null); }
  };
  // ── HYBRID SYNC: staged inbox moves between Termux and Render — zero quota ──
  const [showHybrid, setShowHybrid] = useState(false);
  const openHybrid = () => { setShowHybrid(true); };
  const [gMeta, setGMeta] = useState<any>(null);
  const [gStatuses, setGStatuses] = useState<Record<number, any>>({});
  const updateTournaments = async () => {
    if (refreshing) return;
    // D-2026-11-17-15: refuse a quota-spending UPDATE when the quota is
    // already known-exhausted, and never let an empty payload wipe the
    // on-screen list — restore the banked list instead, like openGames.
    if (quotaInfo.remaining != null && quotaInfo.remaining <= 0) return;
    setRefreshing(true);
    try {
      const t = await fetch(`${API_BASE}/api/v1/games/tournaments?update=1&date=${today}`).then((r) => (r.ok ? r.json() : null));
      if (t && Array.isArray(t.tournaments) && t.tournaments.length > 0 && t.partial !== true) { setGTours(t.tournaments); setGMeta(t); saveTournamentsBank(t, today); }
      else if (t) {
        const banked = loadTournamentsBank(today);
        if (banked && banked.tournaments.length > 0) { setGTours(banked.tournaments); setGMeta(banked); }
      }
      const q = await fetch(`${API_BASE}/api/v1/quota`).then((r) => (r.ok ? r.json() : null));
      if (q) setQuotaInfo({ limit: (q as any).limit ?? null, remaining: (q as any).remaining ?? null, resetAt: (q as any).resetAt ?? null });
    } catch { /* best-effort */ } finally { setRefreshing(false); }
  };
  // FREE self-ticker (every 30s while page open): clock-derived phase + warehouse-confirmed finals. Zero quota, always.
  useEffect(() => {
    if (!showGames || gGames.length === 0) { setGStatuses({}); return; }
    let stop = false;
    const tick = async () => {
      const now = Date.now() / 1000;
      const st: Record<number, any> = {};
      for (const g of gGames) {
        if (!g.startTimestamp) continue;
        if (now < g.startTimestamp) st[g.id] = { phase: "UPCOMING" };
        else if (now < g.startTimestamp + 3 * 3600) st[g.id] = { phase: "LIVE (clock est.)" };
        else st[g.id] = { phase: "ENDED (unconfirmed)" };
      }
      try {
        const ids = gGames.map((g: any) => g.id).join(",");
        const b = await fetch(`${API_BASE}/api/v1/games/bankcheck?ids=${ids}`).then((r) => (r.ok ? r.json() : null));
        for (const f of b?.finals || []) st[f.id] = { phase: "FT", hs: f.hs, as: f.as };
      } catch { /* free check, best-effort */ }
      if (!stop) setGStatuses(st);
    };
    tick();
    const iv = setInterval(tick, 30000);
    return () => { stop = true; clearInterval(iv); };
  }, [showGames, gGames]);
  const openGames = async () => {
    setShowGames(true);
    setGSel(null);
    setGGames([]);
    try {
      const [t, q] = await Promise.all([
        fetch(`${API_BASE}/api/v1/games/tournaments?date=${today}`).then((r) => (r.ok ? r.json() : { tournaments: [] })),
        fetch(`${API_BASE}/api/v1/quota`).then((r) => (r.ok ? r.json() : {})),
      ]);
      if (Array.isArray(t.tournaments) && t.stale === false) {
        setGTours(t.tournaments);
        setGMeta(t);
        saveTournamentsBank(t, today);
      } else {
        const banked = loadTournamentsBank(today);
        if (banked && banked.tournaments.length > 0) { setGTours(banked.tournaments); setGMeta(banked); }
        else { setGTours(t.tournaments || []); setGMeta(t); }
      }
      setQuotaInfo({ limit: (q as any).limit ?? null, remaining: (q as any).remaining ?? null, resetAt: (q as any).resetAt ?? null });
    } catch {
      const banked = loadTournamentsBank(today);
      if (banked && banked.tournaments.length > 0) { setGTours(banked.tournaments); setGMeta(banked); }
      else setGTours([]);
    }
  };

  const openTournament = async (t: GameTournament) => {
    setGSel(t);
    setGLoading(true);
    try {
      const d = await fetch(`${API_BASE}/api/v1/games/schedule?tid=${t.id}&date=${today}`).then((r) => (r.ok ? r.json() : { games: [] }));
      setGGames((d.games || []).slice().sort((x: any, y: any) => (x.startTimestamp ?? 0) - (y.startTimestamp ?? 0)));
      void refreshQuota();
    } catch {
      setGGames([]);
    } finally {
      setGLoading(false);
    }
  };

  const betFill = (g: any) => {
    // D-2026-11-21-150: picking a second game must not leave the old
    // fixture's verdict under the new fixture's inputs.
    if (phase !== "idle") { handleReset(); setResearchData(null); }
    setHomeTeam(g.home);
    setAwayTeam(g.away);
    setLeague(`${g.country} - ${g.tournament}`);
    if (g.startTimestamp) {
      const d = new Date(g.startTimestamp * 1000);
      setKoTime(String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"));
      setDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    }
    setShowGames(false);
  };
  useEffect(() => {
    if (!homeTeam || !awayTeam) { setHomeNews([]); setAwayNews([]); return; }
    // D-2026-11-17-14: a slow fetch for old teams used to overwrite the
    // new teams' news. The cleanup flag drops stale resolutions.
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const [h, a] = await Promise.all([
          fetch(`${API_BASE}/api/v1/news?team=${encodeURIComponent(homeTeam)}`).then((r) => (r.ok ? r.json() : { items: [] })),
          fetch(`${API_BASE}/api/v1/news?team=${encodeURIComponent(awayTeam)}`).then((r) => (r.ok ? r.json() : { items: [] })),
        ]);
        if (cancelled) return;
        setHomeNews(h.items || []);
        setAwayNews(a.items || []);
      } catch { /* news is best-effort */ }
    }, 2500);
    return () => { cancelled = true; clearTimeout(t); };
  }, [homeTeam, awayTeam]);
  // ─────────────────────────────────────────────────────────────────────────
  const [isReportOpen, setIsReportOpen] = useState(false);
  // --- Auto-Refresh Sync Timer ---
  // D-2026-11-17-10: initialise from the real next-poll delay instead
  // of a hardcoded 60s (first poll used to fire at 60s, not 600/270s).
  // D-2026-11-17-17: when the phase is IDLE (delay null) the display
  // freezes instead of ticking 1:00 -> 0:00 forever with no sync.
  const [refreshCountdown, setRefreshCountdown] = useState(() => nextCountdownSec(koTime, currentTime, date, today) ?? 60);
  // D-2026-11-21-149: the previous phase target — the old updater
  // snapped back to the phase delay on every tick, so the countdown
  // oscillated 600 -> 599 -> 600 forever and never reached 0.
  const prevTargetRef = useRef<number | null>(null);
  const [isReanalyzing, setIsReanalyzing] = useState(false);
  const [reanalysisProgress, setReanalysisProgress] = useState(0);
  // D-2026-11-17-18: the message was set 6x but its value was discarded
  // ([, setter]) so it never rendered. It is a real value now.
  const [reanalysisMessage, setReanalysisMessage] = useState<string | null>(null);
  const reanalysisResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // D-2026-11-17-39: the spinner interval lives here, not in the effect
  // closure — the effect cleanup used to clear it the moment
  // isReanalyzing flipped true, freezing the bar at 1%.
  const reanalysisProgressRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // --- POINT 11: TOP NOTCH AUTO-SYNC ENGINE TIMER (SURGICALLY INJECTED) ---
  // This is the single, bulletproof source of truth for the 60s countdown.
  useEffect(() => {
    const mainSyncTimer = setInterval(() => {
      // D-2026-11-21-149: snap ONLY when the phase delay itself changes.
      // The old updater re-read the target inside setState and snapped
      // whenever |target - (prev-1)| > 1, so a 600s phase re-snapped to
      // 600 on every second tick and 0 was unreachable (D-56(b)).
      const target = nextCountdownSec(koTime, currentTime, date, today);
      if (target === null) return; // IDLE: freeze the display, poll nothing
      if (prevTargetRef.current !== target) {
        prevTargetRef.current = target;
        setRefreshCountdown(target);
        return;
      }
      setRefreshCountdown((prev) => {
        const next = prev - 1;
        if (next < 0) return target; // wrap to the CURRENT phase delay
        return next;
      });
    }, 1000);

    // 100% Red Screen Prevention: Clear interval on unmount
    return () => clearInterval(mainSyncTimer);
  }, [koTime, currentTime, date, today]);


  // 2. LIVE SYNC TICKER (60s loop)
  // (Reanalysis effect relocated below after researchData state declaration)

  const [overLow, setOverLow] = useState("");
  const [overHigh, setOverHigh] = useState("");
  const [underLow, setUnderLow] = useState("");
  const [underHigh, setUnderHigh] = useState("");
  const [showAltLines, setShowAltLines] = useState(false);
  const [altLines, setAltLines] = useState<number[]>([]);
  const [showAltLinesU, setShowAltLinesU] = useState(false);
  const [altLinesU, setAltLinesU] = useState<number[]>([]);

  const MARKET_LINE_LOW_BOUND = 120.5;
  const MARKET_LINE_HIGH_BOUND = 300.5;

  const marketLineItems = generateLineOptions(
    MARKET_LINE_LOW_BOUND,
    MARKET_LINE_HIGH_BOUND,
  ).map((value) => (
    <SelectItem key={value} value={String(value)}>
      {value.toFixed(1)}
    </SelectItem>
  ));

  // Alternative market line picker options (expandable)
  // --- MARKET LINES AUTO-SYNC ---
  useEffect(() => {
    if (overLow && overLow !== underLow) setUnderLow(overLow);
  }, [overLow]);
  useEffect(() => {
    if (overHigh && overHigh !== underHigh) setUnderHigh(overHigh);
  }, [overHigh]);

  // Auto-Research state
  const [researchPhase, setResearchPhase] = useState<
    "idle" | "researching" | "done"
  >("idle");
  const [researchData, setResearchData] = useState<ResearchData | null>(null);
  const [researchError, setResearchError] = useState<string | null>(null);
  const [researchProgress, setResearchProgress] = useState(0);
  const researchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // When the countdown reaches 0 we must run a final bypassing re-analysis
  useEffect(() => {
    // D-2026-11-17-10: never re-enter while a reanalysis is running —
    // the effect used to re-fire 2-4x per cycle with no guard.
    if (isReanalyzing) return;

    async function performFinalReanalysis() {
      if (!homeTeam || !awayTeam || !league) {
        // Nothing to reanalyse
        setRefreshCountdown(nextCountdownSec(koTime, currentTime, date, today) ?? 60);
        return;
      }

      try {
        setIsReanalyzing(true);
        setReanalysisProgress(1);
        setReanalysisMessage("Reanalyzing (final sweep)");

        // Start a faux-progress spinner while we fetch fresh data
        reanalysisProgressRef.current = setInterval(() => {
          setReanalysisProgress((p) => Math.min(95, p + Math.floor(Math.random() * 6) + 1));
        }, 200);

        // Force bypass cache and fetch fresh research payload
        const fresh = await fetchResearchDataCached(homeTeam, awayTeam, league, gameId, bookmaker, true, date);

        // finalize progress
        setReanalysisProgress(100);

        // Compare with existing researchData and apply if updates present
        try {
          const prev = researchData ?? null;
          const prevJson = prev ? JSON.stringify(prev) : null;
          const freshJson = JSON.stringify(fresh);
          if (prevJson !== freshJson) {
            setResearchData(fresh);
            setReanalysisMessage("Updates applied");
          } else {
            setReanalysisMessage("No updates applied");
          }
        } catch (e) {
          // if compare fails, just apply fresh
          setResearchData(fresh);
          setReanalysisMessage("Updates applied");
        }
      } catch (err) {
        console.error("Final reanalysis failed:", err);
        setReanalysisMessage("Reanalysis failed — network or API error");
      } finally {
        // D-2026-11-17-39: stop the spinner here (success AND failure —
        // the old code only cleared it on success and relied on the
        // effect cleanup, which is what froze it).
        if (reanalysisProgressRef.current) { clearInterval(reanalysisProgressRef.current); reanalysisProgressRef.current = null; }
        void refreshQuota();
        // keep the status visible briefly before reset
        reanalysisResetRef.current = setTimeout(() => {
          setIsReanalyzing(false);
          setReanalysisProgress(0);
          setTimeout(() => setReanalysisMessage(null), 1200);
          // Restart countdown from the real next-poll delay
          setRefreshCountdown(nextCountdownSec(koTime, currentTime, date, today) ?? 60);
        }, 800);
      }
    }

    if (refreshCountdown === 0) {
      const delaySec = nextCountdownSec(koTime, currentTime, date, today);
      // The final reanalysis force-refreshes research for the
      // ANALYZER fixture; without a tab guard it also fired while
      // the user sat on the Archive (or any other tab), re-spending
      // prematch + sync every 90–600s for data the open tab never
      // displays (D-2026-11-12-04). Only reanalyse on the analyzer tab.
      if (delaySec === null) {
        // D-2026-11-17-17: IDLE polls nothing — park the display at 0:00
        // instead of restarting a 60s clock that never fires a sync.
        setRefreshCountdown(0);
      } else if (tab !== "analyzer") {
        setRefreshCountdown(60); // off-tab: keep the display clock alive, spend nothing
      } else {
        performFinalReanalysis();
      }
    }

    return () => {
      if (reanalysisResetRef.current) { clearTimeout(reanalysisResetRef.current); reanalysisResetRef.current = null; }
    };
    // D-2026-11-17-10: researchData dropped from deps — it re-fired the
    // effect (and bypassed the 6h research cache) on every data change.
  }, [refreshCountdown, homeTeam, awayTeam, league, tab, isReanalyzing]);
  // Engine state
  const [phase, setPhase] = useState<"idle" | "hunting" | "result">("idle");
  const [huntStep, setHuntStep] = useState(0);
  const huntIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // D-2026-11-17-38: the 350ms completion timeout below is tracked here
  // too — a reset inside that window used to be undone when it fired.
  const huntTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [result, setResult] = useState<EngineOutput | null>(null);
  const [homeInfo, setHomeInfo] = useState<ReturnType<
    typeof lookupTeam
  > | null>(null);
  const [awayInfo, setAwayInfo] = useState<ReturnType<
    typeof lookupTeam
  > | null>(null);
  // RERUN
  const [rerunResult, setRerunResult] = useState<EngineOutput | null>(null);
  const [rerunPhase, setRerunPhase] = useState<"idle" | "running" | "done">(
    "idle",
  );
  // Live Monitor


  // History
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  // Receipts already settle-attempted this page load, so a
  // due-but-unbanked receipt is not re-probed (and re-charged)
  // every time the Archive tab is re-opened.
  const settleAttemptedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setHistory(loadHistory());
  }, []);

  // ── SETTLE & POST-MATCH GRADE — warehouse-first, never overwrites ──
  // Cost is NOT zero: /v1/result spends up to 2 provider calls
  // (settle-fetch) for a due fixture whose game is not banked
  // yet. The auto-settle effect below is what keeps that spend
  // bounded — it only attempts fixtures that should be finished.
  // ── CONFIRM: reopen a receipt as the full Results page ──
  const confirmEntry = (id: string) => {
    const hist: any = history.find((h) => h.id === id);
    if (!hist?.result) return;
    const lg = hist.league ?? "";
    if (lg) setLeague(lg);
    const dna = getLeagueDNA(lg);
    setHomeTeam(hist.homeTeam ?? "");
    setAwayTeam(hist.awayTeam ?? "");
    // D-2026-11-17-11: the receipt stores date/KO/lines/bookmaker/
    // gameId — restore them too, or the reopened Results page shows
    // the wrong fixture's context. (gameId is stored on the entry at
    // save time; older receipts without one simply keep the current.)
    if (hist.date) setDate(hist.date);
    if (hist.koTime) setKoTime(hist.koTime);
    if (hist.overLow != null) setOverLow(hist.overLow);
    if (hist.overHigh != null) setOverHigh(hist.overHigh);
    if (hist.underLow != null) setUnderLow(hist.underLow);
    if (hist.underHigh != null) setUnderHigh(hist.underHigh);
    if (hist.bookmaker) setBookmaker(hist.bookmaker);
    if (hist.gameId) setGameId(hist.gameId);
    if (hist.matchGender) setMatchGender(hist.matchGender);
    if (hist.isLiveMatch != null) setIsLiveMatch(hist.isLiveMatch);
    setHomeInfo(hist.homeInfoSnap ?? lookupTeam(hist.homeTeam ?? "", dna));
    setAwayInfo(hist.awayInfoSnap ?? lookupTeam(hist.awayTeam ?? "", dna));
    setRerunResult(hist.rerunResult ?? null);
    setRerunPhase(hist.rerunResult ? "done" : "idle");
    setResult(hist.result);
    setPhase("result");
    setTab("analyzer");
  };
  const settleAndGrade = async (entry: HistoryEntry) => {
    try {
      // koTime pins the settlement to THIS fixture: without it
      // the server's +-1-day window could answer with a
      // back-to-back pair's other meeting (D-2026-11-11-08).
      const r = await fetch(`${API_BASE}/api/v1/result?homeTeam=${encodeURIComponent(entry.homeTeam)}&awayTeam=${encodeURIComponent(entry.awayTeam)}&date=${encodeURIComponent(entry.date)}${entry.koTime ? `&koTime=${encodeURIComponent(entry.koTime)}` : ""}`).then((x) => (x.ok ? x.json() : null));
      // Surface the server's low-quota note to the caller: the
      // auto-settle effect must NOT record this attempt
      // (D-2026-11-12-05) — recording it would block the receipt
      // for 24h even though the quota resets daily (~13:22 WAT)
      // and the server itself says "retry after reset".
      if (!r?.settled || r.total == null) return r?.note?.includes("quota too low") ? "low-quota" : false;
      // Settlement identity, verified client-side too: the returned
      // game must have started within a day of THIS fixture's date.
      // Without the date, the warehouse answered with the pair's
      // previous meeting and receipts "settled" before tip-off.
      if (r.startTimestamp != null && entry.date) {
        const gameDay = new Date(r.startTimestamp * 1000).toISOString().slice(0, 10);
        if (Math.abs(Date.parse(gameDay) - Date.parse(entry.date)) > 86400000) return false;
      }
      const res: any = entry.result;
      const dec: string = res?.decision ?? "";
      let outcome: HistoryEntry["outcome"] = "PUSH";
      if (dec.includes("OVER")) outcome = r.total > res.best_over_line ? "WIN" : r.total === res.best_over_line ? "PUSH" : "LOSS";
      else if (dec.includes("UNDER")) outcome = r.total < res.best_under_line ? "WIN" : r.total === res.best_under_line ? "PUSH" : "LOSS";
      const within = res ? r.total >= res.lb && r.total <= res.hb : null;
      const err = res ? +(r.total - res.midpoint).toFixed(1) : null;
      const postMatch = {
        actualTotal: r.total,
        ftScore: `${r.home}-${r.away}`,
        quarters: r.quarters,
        withinRange: within,
        midpointError: err,
        grade: within ? "RANGE HIT" : "RANGE MISS",
        note: within
          ? `Actual ${r.total} landed inside ${res?.lb}–${res?.hb} — the pre-match study captured this game.`
          : `Actual ${r.total} vs range ${res?.lb}–${res?.hb} (mid ${res?.midpoint}) — missed by ${err} pts. Logged for recalibration.`,
      };
      // Functional update: every PENDING receipt settles
      // concurrently on opening the Archive, and each call
      // closed over the same stale `history` snapshot — the
      // last fetch to resolve overwrote the others' outcomes
      // in state AND in localStorage. Deriving the new list
      // from the previous state keeps every settlement
      // (D-2026-11-11-09).
      setHistory((prev) => {
        const updated = prev.map((h) => (h.id === entry.id ? ({ ...h, outcome, actualTotal: r.total, ftScore: postMatch.ftScore, postMatch } as any) : h));
        saveHistory(updated);
        return updated;
      });
      return true;
    } catch { return false; }
  };

  // Auto-settle: opening the Archive tries DUE PENDING receipts
  // against the warehouse — and ONLY due ones. A fixture that
  // has not finished cannot be settled: its /v1/result lookup
  // misses, and the server's settle-fetch then spends up to 2
  // BasketAPI calls fetching previous matches that can never
  // contain it, on EVERY Archive open (D-2026-11-11-07). Due =
  // kickoff + 3h has passed (a full game plus overtime buffer);
  // without a usable kickoff time, only a fixture dated before
  // today can be finished. Each receipt is attempted at most
  // once per page load, and a failed attempt is not retried for
  // 24h (persisted in localStorage — D-2026-11-11-13): the
  // in-memory set alone reset on every reload, so an unbanked
  // receipt was re-probed on every load.
  useEffect(() => {
    if (tab !== "history") return;
    const due = history
      .filter((h) => h.outcome === "PENDING")
      .filter((h) => {
        const mins = minutesToTipoff(h.koTime, currentTime, h.date, today);
        if (mins != null) return mins <= -180;
        return !!h.date && h.date < today;
      })
      .filter((h) => !settleAttemptedRef.current.has(h.id))
      .filter((h) => isSettleAttemptDue(h.id));
    // Settle concurrently, then refresh quota ONCE for the whole
    // batch (D-2026-11-12-06): settleAndGrade used to refresh quota
    // per receipt. An attempt is recorded only after the call, and
    // never on the server's low-quota answer (D-2026-11-12-05) — the
    // in-memory set still bounds this load, and the receipt retries
    // after the reset.
    void Promise.allSettled(due.map((h) =>
      settleAndGrade(h).then((res) => {
        // D-2026-11-17-16: mark the attempt only on a real outcome — a
        // low-quota answer must not block the receipt after the reset.
        if (res !== "low-quota") { settleAttemptedRef.current.add(h.id); recordSettleAttempt(h.id); }
      }),
    )).then(() => { void refreshQuota(); });
    // currentTime ticks every 60s, so due receipts are now re-checked
    // while the Archive stays open — not only when the tab is entered.
  }, [tab, currentTime]);
  // Early-read revalidation used to call /api/v1/sync expecting
  // closing lines (closing_over / final_over / over_line) and
  // scratch notices — but the sync payload is a live-score payload
  // (basket.ts) that never carries any of those fields, so every
  // call ended on the inconclusive branch; and a pre-tipoff game is
  // not in /matches/live, so the call 404'd and retried every minute
  // for the whole 15-minute window (up to ~15 provider calls per
  // entry, D-2026-11-12-03). No provider endpoint returns closing
  // lines, so there is nothing to fetch: mark the entry
  // AWAITING_SYNC once, with the same message the old success path
  // wrote. If a closing-lines source is ever wired, restore the
  // fetch here and gate it on that source.
  // D-2026-11-18-66: mark ALL due entries in ONE history.map pass.
  // The old per-entry calls each rebuilt setHistory on the same
  // fixed `history` snapshot, so the second call overwrote the
  // first call's marking and all but the last entry lost its flag.
  const revalidateEarlyEntries = (entries: HistoryEntry[]) => {
    const ids = new Set(entries.map((e) => e.id));
    const inconclusive = history.map((item) => {
      if (!ids.has(item.id)) return item;
      return {
        ...item,
        revalidationRequested: true,
        revalidationStatus: "AWAITING_SYNC" as HistoryEntry["revalidationStatus"],
        lastRevalidationMsg: "Final sync returned no closing-line data — revalidation inconclusive; no shift claimed.",
      };
    });
    setHistory(inconclusive);
    saveHistory(inconclusive);
  };

  useEffect(() => {
    if (!history.length || !currentTime) return;
    // D-2026-11-18-66: collect every due entry first, then mark them
    // in a single pass (see revalidateEarlyEntries) — the old loop
    // called the per-entry marker once per entry on one snapshot.
    // Date-aware against the ENTRY's own fixture date: a tomorrow
    // 01:00 game at 23:50 today is 70 min out (no revalidation
    // yet), not -1370 min (which never satisfied this window at
    // all — and at 00:45 it is 15 min out, which does).
    const due = history.filter((entry) => {
      if (
        !entry.earlyRead ||
        entry.outcome !== "PENDING" ||
        entry.revalidationRequested
      ) {
        return false;
      }
      const minsToTipoff = minutesToTipoff(entry.koTime, currentTime, entry.date, today);
      return minsToTipoff != null && minsToTipoff <= 15 && minsToTipoff >= 0;
    });
    if (due.length) revalidateEarlyEntries(due);
  }, [history, currentTime]);

  // ── Auto Tip-Off Calculation (KO time − current time) ─────────────────────
  useEffect(() => {
    if (!koTime || !currentTime) return;
    const diff = minutesToTipoff(koTime, currentTime, date, today);
    if (diff == null) return;
    if (diff > 0) {
      const h = Math.floor(diff / 60);
      const m = diff % 60;
      setTipOff(
        h > 0
          ? `~${h}h ${m > 0 ? m + "m " : ""}to tip-off`
          : `~${m} min to tip-off`,
      );
    } else if (diff === 0) {
      setTipOff("TIP-OFF NOW");
    } else {
      setTipOff(`In progress (${Math.abs(diff)} min elapsed)`);
    }
  }, [koTime, currentTime, date]);

  // ── Auto-Research trigger — fires 1.8s after teams + league are entered ────
  useEffect(() => {
    // D-2026-11-17-40: a slow fetch for the previous fixture used to
    // overwrite the new fixture's data. The cleanup flag drops stale
    // resolutions — same pattern as the D-14 news fix.
    let cancelled = false;
    if (researchTimer.current) clearTimeout(researchTimer.current);
    if (!homeTeam.trim() || !awayTeam.trim() || !league.trim()) {
      setResearchPhase("idle");
      setResearchData(null);
      setResearchError(null);
      return;
    }
    setResearchPhase("researching");
    setResearchError(null);

    // Genuine async research scan — the fetch below IS the scan
    const timer = setTimeout(async () => {
      try {
        // Phase 1: Initialize research scan
        setResearchData(null);
        setResearchProgress(0);

        // League DNA, team profiles and H2H arrive in the single real
        // fetch below — progress tracks that fetch, with no artificial
        // delays staged in front of it.
        // Progress tracks the fetch honestly: 40 while the real
        // fetch below is in flight, 100 when it lands. (The 80/90
        // sets used to sit here synchronously before the await —
        // React batches them, so only 90 ever painted and the bar
        // sat at "90% Complete" for the whole fetch.)
        setResearchProgress(40);

        // Retrieve expanded 50-game analytics from the live telemetry payload
        const data = await fetchResearchDataCached(homeTeam, awayTeam, league, gameId, bookmaker, false, date);
        if (cancelled) return;
        setResearchData(data);
        void refreshQuota();
        setResearchError(null);
        setResearchProgress(100);
        setResearchPhase("done");
      } catch (err: any) {
        if (cancelled) return;
        console.error("Research error:", err);
        setResearchData(null);
        setResearchError(err?.message || "Research API failed.");
        void refreshQuota();
        setResearchProgress(100);
        setResearchPhase("done");
      }
    }, 1800);

    researchTimer.current = timer;
    return () => {
      cancelled = true;
      if (researchTimer.current) clearTimeout(researchTimer.current);
    };
  }, [homeTeam, awayTeam, league, gameId, bookmaker, date]);

  // ─── Deep Scan panel: derived from the REAL research pipeline ────
  // (Replaces the legacy duplicate scan effect, which ran its own
  // prematch fetch behind ~5-7s of staged delays and duplicated the
  // research effect. The panel now mirrors researchPhase/researchData:
  // one fetch path, progress = the real pipeline, completion = its
  // real source count and duration.)
  useEffect(() => {
    if (!homeTeam || !awayTeam) {
      setResearch({ scanning: false, progress: 0, node: -1, done: false, cameo: "", confidence: "0.00", failed: false });
      setScanPhase("Awaiting Target...");
      return;
    }
    const forThisFixture = researchData && researchData.homeTeam === homeTeam && researchData.awayTeam === awayTeam;
    if (researchPhase === "researching" || (researchPhase === "done" && !forThisFixture && !researchError)) {
      setResearch((r) => ({ ...r, scanning: true, progress: 45, node: 2, done: false, cameo: "> RESEARCH PIPELINE RUNNING — PREMATCH + LEAGUE DNA + SYNC + FREE FEEDS", confidence: "0.00", failed: false }));
      setScanPhase("Researching…");
      return;
    }
    if (researchPhase === "done" && forThisFixture && researchData) {
      setLiveMatrixData({
        homeForm: researchData.homeRecentForm.length ? researchData.homeRecentForm.join("") : "Data Unavailable",
        awayForm: researchData.awayRecentForm.length ? researchData.awayRecentForm.join("") : "Data Unavailable",
        h2h: researchData.h2hMeetings ? `${researchData.h2hMeetings} meeting(s) · avg total ${Math.round(researchData.h2hAvgTotal ?? 0)}` : "No recent H2H found",
        sourceNodes: [`Research pipeline — ${researchData.sourcesScanned} source(s) returned data in ${researchData.researchMs}ms (prematch warehouse/provider, league DNA, sync, ESPN free feeds)`],
      });
      setResearch({ scanning: false, progress: 100, node: 8, done: true, cameo: `> RESEARCH COMPLETE — ${researchData.sourcesScanned} SOURCE(S) · ${researchData.researchMs}MS`, confidence: researchData.sourcesScanned > 0 ? "100.00" : "0.00", failed: false });
      setScanPhase("Scan Complete ✓");
      return;
    }
    if (researchPhase === "done" && researchError) {
      setLiveMatrixData({ homeForm: "DATA UNAVAILABLE", awayForm: "DATA UNAVAILABLE", h2h: "DATA UNAVAILABLE", sourceNodes: [`Research failed for ${homeTeam} vs ${awayTeam}: ${researchError}`] });
      setResearch({ scanning: false, progress: 100, node: 8, done: true, cameo: "> RESEARCH FAILED — DATA UNAVAILABLE (NO PAYLOAD SECURED)", confidence: "0.00", failed: true });
      setScanPhase("Scan Failed — Research Unavailable");
    }
  }, [researchPhase, researchData, researchError, homeTeam, awayTeam]);

  // ── Auto Key-Player-Out detection: manual override first, else strong signals in real headlines ──
  const detectKeyOut = () => {
    const manual = (homeManualOut || awayManualOut).trim();
    if (manual) return { out: true, name: manual };
    const strong = /(ruled out|will miss|out for the season|out indefinitely|sidelined|undergoes? surgery)/i;
    const hit = [...homeNews, ...awayNews].find((n) => strong.test(n.title));
    if (hit) return { out: true, name: hit.title.slice(0, 60) + " (auto-detected from news)" };
    return { out: false, name: "" };
  };
  // ── HUNT step receipts: real numbers per step (no theater) ──
  function huntDetail(i: number): string {
    const hg = researchData?.homeQuarters?.gamesWithQuarters ?? 0;
    const ag = researchData?.awayQuarters?.gamesWithQuarters ?? 0;
    const news = homeNews.length + awayNews.length;
    switch (i) {
      case 0: return `KO ${koTime} · ${tipOff || "syncing"}`;
      case 1: return hg + ag > 0 ? `${hg + ag} warehouse games loaded` : "awaiting warehouse data";
      case 2: return researchData?.homeFt ? `FT ${researchData.homeFt}% · 3PT ${researchData.homePt3 ?? "—"}% (home side)` : "shooting splits pending";
      case 3: return (researchData?.homeArenaPPG ?? 0) > 0 || (researchData?.awayRoadPPG ?? 0) > 0 ? `Rule 5/6 — arena ${researchData?.homeArenaPPG ?? "—"} · road ${researchData?.awayRoadPPG ?? "—"} PPG (efficiency & pace inputs ready)` : "Rule 5/6 — efficiency & pace inputs pending";
      case 4: return `peak collapse ${researchData?.collapsePct ?? "—"}% across ${hg + ag} studied games`;
      case 5: return `${getLeagueDNA(league).name} · width cap ${getLeagueDNA(league).maxWidth} pts`;
      case 6: return news > 0 ? `${news} real news reports scanned${detectKeyOut().out ? " · KEY-OUT SIGNAL" : ""}` : "no injury reports found — nothing invented";
      case 7: return `Block 3 — hook ±1.5 · ${getLeagueDNA(league).name} hammer edge ${getLeagueDNA(league).hammerEdge} pts · peak collapse ${researchData?.collapsePct ?? "—"}%`;
      default: return "";
    }
  }
  function handleAnalyze() {
    if (!homeTeam || !awayTeam || !overLow || !underHigh || !tipOff) return;
    const dna = getLeagueDNA(league);
    const hInfo = upgradeWithWarehouse(lookupTeam(homeTeam, dna), "home", researchData);
    const aInfo = upgradeWithWarehouse(lookupTeam(awayTeam, dna), "away", researchData);
    setHomeInfo(hInfo);
    setAwayInfo(aInfo);
    setPhase("hunting");
    setHuntStep(0);
    setResult(null);
    setRerunResult(null);
    setRerunPhase("idle");

    // D-2026-11-17-40 (belt-and-braces): only consume research that
    // belongs to this fixture — a stale payload must not feed analysis.
    const rd = researchData && researchData.homeTeam === homeTeam && researchData.awayTeam === awayTeam ? researchData : null; // snapshot auto-researched data
    let step = 0;
    // D-2026-11-17-13: cancel any hunt already running, then track the
    // new one in a ref so handleReset / unmount can cancel it.
    if (huntIntervalRef.current) clearInterval(huntIntervalRef.current);
    const iv = setInterval(() => {
      step++;
      setHuntStep(step);
      if (step >= HUNT_STEPS.length) {
        clearInterval(iv);
        huntIntervalRef.current = null;
        const res = runEngine({
          home_name: homeTeam,
          away_name: awayTeam,
          home_stats: hInfo,
          away_stats: aInfo,
          league,
          gender: matchGender,
          is_live_match: isLiveMatch,
          key_player_out: detectKeyOut().out,
          key_player_name: detectKeyOut().name || "Key Scorer",
          over_low: parseFloat(overLow),
          over_high: parseFloat(overHigh || overLow),
          under_low: parseFloat(underLow || underHigh),
          under_high: parseFloat(underHigh),
          home_ft: rd?.homeFt ?? undefined,
          away_ft: rd?.awayFt ?? undefined,
          home_pt3: rd?.homePt3 ?? undefined,
          away_pt3: rd?.awayPt3 ?? undefined,
          home_arena_ppg: rd?.homeArenaPPG ?? undefined,
          away_arena_ppg: rd?.awayRoadPPG ?? undefined,
          h2h_avg_total: rd?.h2hAvgTotal ?? undefined,
          homeFoulRate: rd?.homeFoulRate,
          awayFoulRate: rd?.awayFoulRate,
          homeFtAttempts: rd?.homeFtAttempts,
          awayFtAttempts: rd?.awayFtAttempts,
          leagueFoulAverage: rd?.leagueFoulAverage,
          refereeStrictness: rd?.refereeStrictness,
          homeRestDays: rd?.homeRestDays ?? undefined,
          awayRestDays: rd?.awayRestDays ?? undefined,
          homeFoulWeightedAvg: rd?.homeFoulWeightedAvg,
          awayFoulWeightedAvg: rd?.awayFoulWeightedAvg,
          homeFtAttemptWeightedAvg: rd?.homeFtAttemptWeightedAvg,
          awayFtAttemptWeightedAvg: rd?.awayFtAttemptWeightedAvg,
          use_weighted: !!(
            rd?.homeArenaPPG &&
            rd?.awayRoadPPG &&
            rd?.h2hAvgTotal
          ),
          collapse_pct: rd?.collapsePct ?? 0,
          recent_totals: rd?.recentTotals,
          league_measured: rd?.leagueDnaMeasured ?? null,
          home_def_ppg: rd?.homeDefPpg ?? undefined,
          away_def_ppg: rd?.awayDefPpg ?? undefined,
          ot_rate: rd?.otRate ?? undefined,
          minutes_to_tipoff: tipOffMinutes,
          live_score: rd?.liveScore ? { home: rd.liveScore.home, away: rd.liveScore.away } : undefined,
          live_clock: rd?.liveScore?.clock ?? undefined,
        });
        huntTimeoutRef.current = setTimeout(() => {
          setResult(res);
          setPhase("result");
          const minsToTipoff = minutesToTipoff(koTime, currentTime, date, today);
          const earlyRead = minsToTipoff != null && minsToTipoff > 45;
          const entry: HistoryEntry = {
            id: Date.now().toString(),
            timestamp: new Date().toLocaleString("en-GB"),
            date,
            league,
            homeTeam,
            awayTeam,
            overLow,
            overHigh,
            underLow,
            underHigh,
            koTime,
            result: res,
            outcome: "PENDING",
          homeInfoSnap: hInfo,
          awayInfoSnap: aInfo,
            earlyRead,
            bookmaker,
            gameId: gameId || undefined,
            matchGender,
            isLiveMatch,
            revalidationRequested: false,
            revalidationStatus: earlyRead ? "AWAITING_SYNC" : "OK",
            lastRevalidationMsg: earlyRead
              ? "EARLY READ: AWAITING FINAL SYNC"
              : "No pre-match watch needed",
          };
          const updated = [entry, ...history];
          setHistory(updated);
          saveHistory(updated);
        }, 350);
      }
    }, 400);
    // D-2026-11-17-38: track the interval so handleReset / unmount can
    // cancel it — the ref used to be cleared but never assigned.
    huntIntervalRef.current = iv;
  }

  // ── AUTO-RECONFIRM: silent cold recompute the moment a verdict lands ──
  const [reconfirm, setReconfirm] = useState<"pending" | "match" | "variance" | null>(null);
  useEffect(() => {
    if (phase !== "result" || !result || !homeInfo || !awayInfo || !overLow || !underHigh) { setReconfirm(null); return; }
    // D-2026-11-21-152: do not reconfirm against an unmeasured
    // recompute — wait for this fixture's research to land, and do
    // not overwrite the stored rerun while rd is null.
    if (researchPhase !== "done" || !(researchData && researchData.homeTeam === homeTeam && researchData.awayTeam === awayTeam)) { setReconfirm(null); return; }
    // D-2026-11-18-65: only this fixture's research may feed the
    // recompute — the same guard as the primary analysis. A stale
    // payload (e.g. a reopened receipt, research for another
    // fixture) reads as no measured inputs, never as wrong inputs.
    const rd = researchData && researchData.homeTeam === homeTeam && researchData.awayTeam === awayTeam ? researchData : null;
    setReconfirm("pending");
    const t = setTimeout(() => {
      try {
        const res = runEngine({
          home_name: homeTeam, away_name: awayTeam,
          home_stats: homeInfo, away_stats: awayInfo,
          league, gender: matchGender, is_live_match: isLiveMatch,
          key_player_out: detectKeyOut().out,
          key_player_name: detectKeyOut().name || "Key Scorer",
          over_low: parseFloat(overLow), over_high: parseFloat(overHigh || overLow),
          under_low: parseFloat(underLow || underHigh), under_high: parseFloat(underHigh),
          home_ft: rd?.homeFt ?? undefined, away_ft: rd?.awayFt ?? undefined,
          home_pt3: rd?.homePt3 ?? undefined, away_pt3: rd?.awayPt3 ?? undefined,
          home_arena_ppg: rd?.homeArenaPPG ?? undefined, away_arena_ppg: rd?.awayRoadPPG ?? undefined,
          h2h_avg_total: rd?.h2hAvgTotal ?? undefined,
          // Same inputs as the primary analysis — the reconfirm previously
          // omitted every foul/rest/referee/weighted field, so Rule 10 ran
          // on different data and any "variance" could be an artifact of
          // the missing inputs, not of the game.
          homeFoulRate: rd?.homeFoulRate, awayFoulRate: rd?.awayFoulRate,
          homeFtAttempts: rd?.homeFtAttempts, awayFtAttempts: rd?.awayFtAttempts,
          leagueFoulAverage: rd?.leagueFoulAverage, refereeStrictness: rd?.refereeStrictness,
          homeRestDays: rd?.homeRestDays ?? undefined, awayRestDays: rd?.awayRestDays ?? undefined,
          homeFoulWeightedAvg: rd?.homeFoulWeightedAvg, awayFoulWeightedAvg: rd?.awayFoulWeightedAvg,
          homeFtAttemptWeightedAvg: rd?.homeFtAttemptWeightedAvg, awayFtAttemptWeightedAvg: rd?.awayFtAttemptWeightedAvg,
          use_weighted: !!(rd?.homeArenaPPG && rd?.awayRoadPPG && rd?.h2hAvgTotal),
          collapse_pct: rd?.collapsePct ?? 0,
          recent_totals: rd?.recentTotals,
          league_measured: rd?.leagueDnaMeasured ?? null,
          home_def_ppg: rd?.homeDefPpg ?? undefined,
          away_def_ppg: rd?.awayDefPpg ?? undefined,
          ot_rate: rd?.otRate ?? undefined,
          minutes_to_tipoff: tipOffMinutes,
          live_score: rd?.liveScore ? { home: rd.liveScore.home, away: rd.liveScore.away } : undefined,
          live_clock: rd?.liveScore?.clock ?? undefined,
          is_rerun: true,
          rerun_timestamp: new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        });
        setRerunResult(res);
        setRerunPhase("done");
        const same = res.decision.split("★")[0].trim() === result.decision.split("★")[0].trim();
        setReconfirm(same ? "match" : "variance");
      } catch { setReconfirm(null); }
    }, 900);
    return () => clearTimeout(t);
  }, [result, phase, researchData, researchPhase]);
  function handleReset() {
    // D-2026-11-17-13: "New Analysis" cancels the running hunt — the
    // orphaned interval used to keep running the engine and saving
    // history after the reset.
    if (huntIntervalRef.current) { clearInterval(huntIntervalRef.current); huntIntervalRef.current = null; }
    if (huntTimeoutRef.current) { clearTimeout(huntTimeoutRef.current); huntTimeoutRef.current = null; }
    setPhase("idle");
    setResult(null);
    setRerunResult(null);
    setRerunPhase("idle");
  }
  // An orphaned hunt interval must not survive unmount either.
  useEffect(() => () => { if (huntIntervalRef.current) clearInterval(huntIntervalRef.current); if (huntTimeoutRef.current) clearTimeout(huntTimeoutRef.current); }, []);
  function clearHistory() {
    setHistory([]);
    saveHistory([]);
  }

  const s = result ? decisionStyle(result.decision) : null;
  const rs = rerunResult ? decisionStyle(rerunResult.decision) : null;
  const archiveEntries = useMemo(() => loadAnalysisArchive(), [history]);

  const histStats = {
    total: archiveEntries.length,
    wins: archiveEntries.filter((entry) => entry.outcome === "WIN").length,
    losses: archiveEntries.filter((entry) => entry.outcome === "LOSS").length,
    pending: archiveEntries.filter((entry) => entry.outcome === "PENDING").length,
  };
  const winRate =
    histStats.wins + histStats.losses > 0
      ? Math.round((histStats.wins / (histStats.wins + histStats.losses)) * 100)
      : null;

  return (
    <div className="min-h-screen bg-black text-white font-mono flex flex-col text-sm select-none" style={{ background: '#000000' }}>
      {tab === "football" && (
        <div className="fixed inset-0 bg-black/95 z-9998 flex flex-col items-center justify-center p-6 overflow-y-auto border border-yellow-500/20" style={{ background: 'rgba(0, 0, 0, 0.95)',  }}>
          <h1 className="text-4xl font-black text-center mb-4 text-transparent bg-clip-text bg-gradient-to-r from-yellow-300 to-yellow-500" style={{ textShadow: '0 0 30px rgba(16, 185, 129, 0.4)' }}>⚽ Football Analyser</h1>
          <h2 className="text-zinc-400 font-normal mb-8 text-center text-lg">Coming Soon — Premier Soccer Integration</h2>
          <div className="bg-zinc-900/40 p-6 rounded-xl border border-yellow-900/50 max-w-xl text-left leading-relaxed">
            <p className="text-yellow-400 font-bold mb-3">🚀 Advanced Soccer Analysis Engine</p>
            <ul className="text-zinc-300 text-sm space-y-2">
              <li>✓ xG & Post-Shot xG Models</li>
              <li>✓ Momentum & Defensive Pressure Analysis</li>
              <li>✓ Tactical Formation Detection</li>
              <li>✓ Live 90-Minute Pacing Dynamics</li>
            </ul>
          </div>
          <Button onClick={() => setTab("analyzer")} variant="brand" className="mt-8 px-8 py-3 text-base transition">Return to Basketball</Button>
        </div>
      )}
      {showWh && <WarehousePage wh={wh} whAt={whAt} onClose={() => setShowWh(false)} />}
      {showHybrid && <HybridPage apiBase={API_BASE} onClose={() => setShowHybrid(false)} />}
      {/* ── GAMES BROWSER — today's covered games (STATUS panel) ── */}
      {showGames && (
        <div className="fixed inset-0 bg-black/95 flex flex-col p-4 overflow-y-auto" style={{ zIndex: 9999 }}>
          <div className="flex items-center justify-between mb-3">
            <p className="text-yellow-400 font-black text-sm uppercase tracking-widest">{gMeta?.date === today ? "📡 Covered Games — Today" : `📡 Covered Games — ${gMeta?.date ?? "—"}`}</p>
            <span className="flex items-center gap-2"><Button onClick={() => updateTournaments()} className="text-yellow-300 text-[10px] font-black px-2 py-1 rounded border border-yellow-700 bg-yellow-950/40 uppercase h-auto min-h-0">{refreshing ? "⬆ UPDATING…" : "⬆ UPDATE (spends quota)"}</Button><Button onClick={() => setShowGames(false)} className="text-zinc-400 text-xl px-2 py-0 h-auto min-h-0 border-0 bg-transparent">✕</Button></span>
          </div>
          <p className="text-[10px] text-zinc-500 mb-3">API quota: {quotaInfo.remaining ?? "—"}/{quotaInfo.limit ?? "—"} remaining · {gMeta?.fromDisk === false ? (gMeta?.partial === true ? "partial UPDATE — incomplete list" : "fresh UPDATE") : (gMeta?.updatedAt != null && gTours.length > 0 ? "showing last saved update" + (gMeta?.date ? " · " + gMeta.date : " · " + String(gMeta.updatedAt).slice(0, 10)) : "no saved update yet")}{typeof gMeta?.quotaSpent === "number" ? ` — cost ${gMeta.quotaSpent} call${gMeta.quotaSpent === 1 ? "" : "s"}` : ""}{quotaResetLabel ? ` · ${quotaResetLabel}` : ""}</p>
          {!gSel ? (
            <div className="space-y-1.5">
              {gTours.length === 0 && refreshing && <p className="text-zinc-500 text-xs">Loading today's tournaments…</p>}
              {gTours.length === 0 && !refreshing && quotaInfo.remaining !== null && quotaInfo.remaining <= 0 && <p className="text-zinc-500 text-xs">No tournaments loaded — daily API quota is exhausted{quotaResetLabel ? ` (${quotaResetLabel})` : ""}.</p>}
              {gTours.length === 0 && !refreshing && (quotaInfo.remaining === null || quotaInfo.remaining > 0) && <p className="text-zinc-500 text-xs">No tournaments loaded yet — tap ⬆ UPDATE above to fetch today's list (spends quota).</p>}
              {gTours.map((t) => {
                // D-2026-11-15-08: rows sharing a (name, country)
                // label get the provider league name appended; a
                // missing league name falls back to the id, so two
                // rows can never look identical. Other rows unchanged.
                const extra = tourLabelExtra(t, gTours);
                return (
                  <Button key={t.id} onClick={() => openTournament(t)} className="w-full text-left bg-zinc-900 border border-yellow-950 rounded-lg px-3 py-2 hover:border-yellow-700 transition h-auto min-h-0 justify-start">
                    <span className="text-xs text-zinc-200 font-bold">{t.name}</span>
                    <span className="text-[10px] text-zinc-500 ml-2">{t.country}</span>
                    {extra ? <span className="text-[10px] text-yellow-600/80 ml-2">{extra}</span> : null}
                  </Button>
                );
              })}
            </div>
          ) : (
            <div>
              <Button onClick={() => { setGSel(null); setGGames([]); }} className="text-[10px] text-yellow-400 mb-2 px-0 py-0 h-auto min-h-0 border-0 bg-transparent">← All tournaments</Button>
              <p className="text-xs text-zinc-300 font-bold mb-2">{gSel.country} - {gSel.name}{(() => { const extra = tourLabelExtra(gSel, gTours); return extra ? ` — ${extra}` : ""; })()}</p>
              {gLoading && <p className="text-zinc-500 text-xs">Loading fixtures…</p>}
              {!gLoading && gGames.length === 0 && <p className="text-zinc-500 text-xs">No fixtures returned for today.</p>}
              <div className="space-y-1.5">
                {gGames.map((g) => (
                  <div key={g.id} className="bg-zinc-900 border border-yellow-950 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs text-zinc-200">{g.home} vs {g.away}</p>
                      <p className="text-[10px] text-zinc-500">{g.startTimestamp ? new Date(g.startTimestamp * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "TBD"} · {gStatuses[g.id]?.phase === "FT" ? `FT ${gStatuses[g.id].hs}-${gStatuses[g.id].as}` : (gStatuses[g.id]?.phase ?? g.status)}</p>
                    </div>
                    <Button onClick={() => betFill(g)} className="bg-yellow-600 hover:bg-yellow-500 text-white text-[10px] font-black px-3 py-1.5 rounded uppercase h-auto min-h-0 border-0">Bet</Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {/* ─── Premium Header with Global Navigation ─────────────────────────────────────── */}
      <div className="border-b border-yellow-500/10 px-5 py-4 flex flex-col items-center justify-center bg-black/60 flex-shrink-0" style={{ background: 'rgba(0, 0, 0, 0.85)', borderImage: 'linear-gradient(90deg, transparent, rgba(16, 185, 129, 0.2), transparent) 1' }}>
        <SplendorLogo />
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as typeof tab)}
          className="flex items-center gap-3 mt-4 flex-wrap justify-center"
        >
          <TabsList className="contents bg-transparent p-0 h-auto">
            {[
              { key: "analyzer", label: "Basketball Analyser 🏀" },
              { key: "football", label: "Football Analyser ⚽" },
              { key: "live", label: "Live Matrix 📡" },
              { key: "history", label: "Analysis Archive 🗄️" }
            ].map((item) => (
              <TabsTrigger
                key={item.key}
                value={item.key}
                className={`text-[10px] px-4 py-2 rounded-lg font-bold uppercase tracking-widest transition border data-[state=active]:text-white data-[state=active]:shadow-lg ${
                  tab === item.key
                    ? "bg-gradient-to-r from-yellow-600 to-yellow-500 text-white border-yellow-400 shadow-lg shadow-yellow-500/50"
                    : item.key === "football"
                    ? "text-zinc-300 border-yellow-600/30 hover:border-yellow-500 hover:text-yellow-300 bg-yellow-950/20"
                    : "text-zinc-400 border-yellow-900 hover:border-zinc-500 hover:text-white bg-zinc-900/30"
                }`}
                title={item.key === "football" ? "Coming Soon" : ""}
              >
                {item.label}
                {item.key === "history" ? ` (${histStats.total})` : ""}
              </TabsTrigger>
            ))}
          </TabsList>
          {tab === "analyzer" && phase !== "idle" && (
            <Button
              onClick={handleReset}
              className="text-[10px] text-zinc-400 hover:text-white border border-zinc-600 hover:border-zinc-400 rounded-lg px-3 py-2 transition bg-zinc-900/30 h-auto min-h-0"
            >
              ← New Analysis
            </Button>
          )}
        </Tabs>
        {/* Battery Pill - Telemetry Node */}
        <div className="mt-3 px-4 py-2 rounded-full border border-yellow-500/40 bg-yellow-950/30 flex items-center gap-2">
          <span onClick={openGames} className="text-yellow-400 font-bold text-xs uppercase tracking-widest cursor-pointer">System Status</span><span onClick={() => refreshAll()} className={"ml-2 text-yellow-300 font-black text-xs cursor-pointer border border-yellow-700 rounded px-1.5 py-0.5" + (refreshing ? " animate-spin inline-block" : "")}>⟳</span><span onClick={openWarehouse} className="ml-2 text-yellow-300 text-sm cursor-pointer border border-yellow-700 rounded px-1.5 py-0.5">🏢</span><span onClick={openHybrid} className="ml-2 text-yellow-300 text-sm cursor-pointer border border-yellow-700 rounded px-1.5 py-0.5">🔀</span>
          <div className="w-6 h-3 rounded border border-yellow-400 flex items-center px-0.5 bg-yellow-950/50">
            <div className="w-full h-full bg-yellow-500 rounded-sm"></div>
          </div>
          <span onClick={openGames} className="text-yellow-300 font-black text-xs cursor-pointer">{quotaInfo.remaining != null ? Math.max(0, quotaInfo.remaining) : "—"}/{quotaInfo.limit ?? "—"}</span>
        </div>
      </div>

      {/* ─── HISTORY TAB ────────────────────────────────────────────────────── */}

      {/* ─── LIVE TAB ─────────────────────────────────────────────────────── */}
      {/* ─── LIVE TAB ─────────────────────────────────────────────────────── */}
      {tab === "live" ? (
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <LiveMatrixHub
            history={history}
            setHistory={setHistory}
            saveHistory={saveHistory}
            onSpend={() => { void refreshQuota(); }}
            quotaRemaining={quotaInfo.remaining}
          />
        </div>
      ) : null}

      {/* ─── ANALYSIS ARCHIVE TAB ─────────────────────────────────────────────── */}
      {tab === "history" && (
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <div className="w-full max-w-none space-y-4">
            <div className="grid grid-cols-5 gap-2">
              {(
                [
                  ["Analyses", histStats.total, "text-white"],
                  ["Wins", histStats.wins, "text-yellow-400"],
                  ["Losses", histStats.losses, "text-red-400"],
                  ["Pending", histStats.pending, "text-yellow-300"],
                  [
                    "Win Rate",
                    winRate !== null ? `${winRate}%` : "—",
                    winRate !== null && winRate >= 60
                      ? "text-yellow-400"
                      : "text-zinc-400",
                  ],
                ] as const
              ).map(([lbl, val, cls]) => (
                <div
                  key={String(lbl)}
                  className="bg-black/40 border border-yellow-500/20 rounded-xl p-3 text-center hover:border-yellow-500/40 transition shadow-lg shadow-yellow-500/10"
                  style={{ background: "rgba(24, 23, 37, 0.4)", backdropFilter: "blur(8px)" }}
                >
                  <p className={`text-lg font-black ${cls}`}>{val}</p>
                  <p className="text-[9px] uppercase tracking-widest text-zinc-500 mt-0.5">
                    {lbl}
                  </p>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between">
              <p className="text-[9px] uppercase tracking-widest text-zinc-600">
                Local Archive — {histStats.total} receipts · <span className="text-yellow-400">{history.filter((h: any) => h.postMatch).length}/{histStats.total} DNA-banked ✓</span>
              </p>
              <Button
                onClick={clearHistory}
                className="text-[9px] text-red-400 hover:text-red-300 transition px-0 py-0 h-auto min-h-0 border-0 bg-transparent"
              >
                Clear all
              </Button>
            </div>

            {archiveEntries.length === 0 ? (
              <div className="text-center py-16 space-y-2">
                <p className="text-4xl">📋</p>
                <p className="text-xs text-zinc-400">
                  No local archive entries yet. Complete an analysis to populate this tab.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {archiveEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="border border-yellow-500/20 rounded-xl bg-black/60 p-4 shadow-lg shadow-yellow-500/5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <p className="text-sm font-black text-white">{entry.teams}</p>
                        <p className="text-[10px] uppercase tracking-widest text-zinc-500 mt-1">
                          {entry.league} · {entry.date}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] uppercase tracking-widest text-zinc-500">Final Range</p>
                        <p className="text-sm font-bold text-yellow-300">{entry.finalRange}</p>
                      </div>
                    </div>
                    {(() => {
                      const hist: any = history.find((h) => h.id === entry.id);
                      const pm = hist?.postMatch;
                      return (
                        <div className="mt-3 space-y-2">
                          {pm ? (
                            <div className={`rounded-lg border px-3 py-2 ${pm.withinRange ? "border-yellow-700 bg-yellow-950/30" : "border-red-800 bg-red-950/20"}`}>
                              <p className={`text-[10px] font-black tracking-widest uppercase ${pm.withinRange ? "text-yellow-300" : "text-red-300"}`}>
                                FT {pm.ftScore} · Total {pm.actualTotal} · {pm.grade}
                              </p>
                              <p className="text-[10px] text-zinc-400 mt-1">{pm.note}</p>
                              {Array.isArray(pm.quarters?.home) && pm.quarters.home[0] != null && (
                                <p className="text-[9px] text-zinc-500 font-mono mt-1">Quarters: {pm.quarters.home.join(" / ")} — {pm.quarters.away.join(" / ")}{(pm.quarters.overtime?.home != null || pm.quarters.overtime?.away != null) ? ` · OT ${pm.quarters.overtime.home ?? "—"}-${pm.quarters.overtime.away ?? "—"}` : ""}</p>
                              )}
                            </div>
                          ) : (
                            <p className="text-[9px] text-zinc-600">Not settled yet — settles automatically from the warehouse once the game is finished and banked; reopen this tab after full time. Only finished fixtures settle — a fixture still to play stays pending.</p>
                          )}
                          <Button onClick={() => confirmEntry(entry.id)} className="w-full bg-yellow-700 hover:bg-yellow-600 text-black text-[10px] font-black py-2 rounded-lg uppercase tracking-widest transition h-auto min-h-0 border-0">
                            Confirm → Full Results
                          </Button>
                        </div>
                      );
                    })()}
                    <div className="mt-3 grid grid-cols-2 gap-3 text-[11px]">
                      <div className="rounded-lg border border-yellow-950/70 bg-black/40 px-3 py-2">
                        <span className="block text-[9px] uppercase tracking-widest text-zinc-500">Bookmaker</span>
                        <span className="text-zinc-200 font-bold">{entry.bookmaker}</span>
                      </div>
                      <div className="rounded-lg border border-yellow-950/70 bg-black/40 px-3 py-2">
                        <span className="block text-[9px] uppercase tracking-widest text-zinc-500">Decision</span>
                        <span className="text-yellow-300 font-bold">{entry.decision}</span>
                      </div>
                      <div className="rounded-lg border border-yellow-950/70 bg-black/40 px-3 py-2">
                        <span className="block text-[9px] uppercase tracking-widest text-zinc-500">Outcome</span>
                        <span className="text-zinc-200 font-bold">{entry.outcome}</span>
                      </div>
                      <div className="rounded-lg border border-yellow-950/70 bg-black/40 px-3 py-2">
                        <span className="block text-[9px] uppercase tracking-widest text-zinc-500">Confidence</span>
                        <span className="text-yellow-300 font-bold">{entry.confidence}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── ANALYZER TAB ───────────────────────────────────────────────────── */}
      {tab === "analyzer" && (
        <>
          {/* ── INPUT FORM ── */}
          {phase === "idle" && (
            <div className="flex-1 overflow-y-auto px-5 py-5">
              <div className="max-w-2xl mx-auto space-y-4">
                <div className="text-center pb-1">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                    Pre-Match Analysis · V3 · Anti-Template · Master Rulebook
                  </p>
                  <p className="text-[10px] text-zinc-700 mt-0.5">
                    Zero hallucination · Regulation-only base · League DNA
                    differentiated
                  </p>
                </div>

                {/* Auto-Sync Timer — the label reflects whether polling is live (270 s live / 600 s pre-tipoff; nothing polls while IDLE/FINAL) */}
                <div className="bg-black border border-yellow-950 rounded-lg p-3 mb-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-yellow-500 animate-pulse">⏳</span>
                    <span className="text-[10px] font-bold text-zinc-300 uppercase tracking-wider">
                      {nextCountdownSec(koTime, currentTime, date, today) === null ? "Auto-Sync Idle" : "Live Sync Active"}
                    </span>
                    {reanalysisMessage ? <span className="text-[10px] font-mono text-yellow-400 normal-case tracking-normal">· {reanalysisMessage}</span> : null}
                  </div>
                  <div className="text-xs font-mono text-yellow-400 font-bold">
                    {isReanalyzing ? (
                      <div className="flex items-center gap-3">
                        <div className="text-[11px] font-bold text-yellow-300">Reanalyzing</div>
                        <Progress
                          value={reanalysisProgress}
                          max={100}
                          className="w-28 bg-zinc-900 rounded overflow-hidden h-2"
                          indicatorClassName="bg-yellow-500"
                        />
                        <div className="text-[10px] font-mono text-yellow-400">{reanalysisProgress}%</div>
                      </div>
                    ) : (
                      `${Math.floor(refreshCountdown / 60)}:${(refreshCountdown % 60).toString().padStart(2, "0")}`
                    )}
                  </div>
                </div>

                {/* Match Context */}
                <div className="bg-zinc-900/50 border border-yellow-950 rounded-xl p-4 space-y-3">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500 border-b border-yellow-950 pb-2">
                    ⏱ 
    <datalist id="leagues">
      {/* D-2026-11-30-203: the old 6 hardcodes ignored the banked
          tournaments list (gTours, up to 175). Offer every banked
          tournament as "Country - Name"; the hardcodes are only the
          fallback while no bank has loaded yet. */}
      {gTours.length > 0 ? (
        gTours.map((t) => <option key={t.id} value={`${t.country} - ${t.name}`} />)
      ) : (
        <>
          <option value="Turkiye - Super Lig" />
          <option value="USA - NBA Regular Season" />
          <option value="Russia - Super League" />
          <option value="EuroLeague Basketball" />
          <option value="England - Premier League (Football)" />
          <option value="Mexico - CIBACOPA" />
        </>
      )}
    </datalist>
    <datalist id="teams">
      <option value="Fenerbahce Istanbul" />
      <option value="Besiktas JK" />
      <option value="Los Angeles Lakers" />
      <option value="Khimki" />
      <option value="Lokomotiv" />
      <option value="Zonkeys de Tijuana" />
      <option value="Halcones de Ciudad Victoria" />
    </datalist>
MATCH CONTEXT — Rule 1 (Time Sync)
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <Input label="Date *">
                      <Field type="date" value={date} onChange={setDate} />
                    </Input>
                    <Input label="🏀 BASKETBALL League / Competition *">
                      <Field
                        value={league}
                        onChange={setLeague}
                        list="leagues"
                        placeholder="Auto-search Global Leagues..."
                      />
                    </Input>
                    <Input label="Bookmaker">
                      <Select value={bookmaker} onValueChange={setBookmaker}>
                        <SelectTrigger className="w-full bg-zinc-800 border border-yellow-900 rounded-lg px-3 py-2 text-xs text-white h-auto shadow-none">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Sportybet">Sportybet</SelectItem>
                          <SelectItem value="Bet365">Bet365</SelectItem>
                          <SelectItem value="Betway">Betway</SelectItem>
                          <SelectItem value="Other">Other</SelectItem>
                        </SelectContent>
                      </Select>
                    </Input>
                    <Input label="OFFICIAL KICK-OFF TIME">
                      <Field type="time" value={koTime} onChange={setKoTime} />
                    </Input>
                    <Input label="Time to Tip-off (auto-calculated)">
                      <div
                        className={`w-full rounded-lg px-3 py-2 text-xs font-bold border transition ${
                          tipOff.includes("NOW")
                            ? "bg-yellow-950/50 border-yellow-700 text-yellow-300"
                            : tipOff.includes("progress")
                              ? "bg-yellow-950/50 border-yellow-700 text-yellow-300"
                              : tipOff
                                ? "bg-zinc-800 border-zinc-600 text-white"
                                : "bg-zinc-900 border-yellow-950 text-zinc-700"
                        }`}
                      >
                        {tipOff || "Set KO Time + Current Time above →"}
                      </div>
                      {isEarlyPreMatch && (
                        <div className="mt-2 px-3 py-2 rounded-lg border border-red-800 bg-red-950/40 text-[10px] font-bold uppercase tracking-widest text-red-300">
                          EARLY READ: AWAITING FINAL SYNC
                        </div>
                      )}
                    </Input>
                    <Input label="Game ID (optional)">
                      <Field
                        value={gameId}
                        onChange={setGameId}
                        placeholder="Sportybet Game ID or provider ID"
                      />
                    </Input>
                    <div className="flex items-end">
                      {league ? (
                        <div
                          className={`text-[9px] px-2 py-2 rounded border font-bold w-full text-center ${getLeagueDNA(league).key === "DEFAULT" ? "border-yellow-800 text-yellow-600 bg-yellow-950/30" : "border-yellow-900 text-yellow-600 bg-yellow-950/20"}`}
                        >
                          🧬 {getLeagueDNA(league).name}
                        </div>
                      ) : (
                        <div className="text-[9px] px-2 py-2 rounded border border-yellow-950 text-zinc-700 w-full text-center">
                          DNA profile loads when league entered
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Fixture */}
                <div className="bg-zinc-900/50 border border-yellow-950 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between border-b border-yellow-950 pb-2">
                    <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                      🏀 FIXTURE — Rule 3/4
                    </p>
                    {researchPhase === "researching" && (
                      <div className="flex items-center gap-1.5 text-[9px] text-yellow-400">
                        <span className="flex gap-0.5">
                          {[0, 1, 2].map((d) => (
                            <span
                              key={d}
                              className="w-1 h-1 bg-yellow-400 rounded-full animate-bounce"
                              style={{ animationDelay: `${d * 0.15}s` }}
                            />
                          ))}
                        </span>
                        Scanning millions of sources…
                      </div>
                    )}
                    {researchPhase === "done" && (
                      <span className="text-[9px] text-yellow-500 font-bold">
                        ✓ Research complete
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Input label="Home Team *">
                      <Field
                        value={homeTeam}
                        onChange={setHomeTeam}
                        onBlur={() => {
                          const corrected = autoCorrectTeamName(homeTeam);
                          if (corrected !== homeTeam) setHomeTeam(corrected);
                        }}
                        list="teams"
                        placeholder="Auto-search Global Teams..."
                      />
                    </Input>
                    <Input label="Away Team *">
                      <Field
                        value={awayTeam}
                        onChange={setAwayTeam}
                        onBlur={() => {
                          const corrected = autoCorrectTeamName(awayTeam);
                          if (corrected !== awayTeam) setAwayTeam(corrected);
                        }}
                        list="teams"
                        placeholder="Auto-search Global Teams..."
                      />
                    </Input>
                  </div>

                  {/* Context Checkboxes */}
                  <div className="flex items-center gap-4 pt-2 border-t border-yellow-950">
                    <RadioGroup
                      value={matchGender}
                      onValueChange={(v) => setMatchGender(v as "Men" | "Women")}
                      className="flex items-center gap-4"
                    >
                      <div className="flex items-center gap-2">
                        <RadioGroupItem value="Men" id="men" className="h-4 w-4 border-yellow-900 text-yellow-600" />
                        <Label htmlFor="men" className="text-xs text-zinc-300 font-normal leading-normal">Men's Game</Label>
                      </div>
                      <div className="flex items-center gap-2">
                        <RadioGroupItem value="Women" id="women" className="h-4 w-4 border-yellow-900 text-yellow-600" />
                        <Label htmlFor="women" className="text-xs text-zinc-300 font-normal leading-normal">Women's Game</Label>
                      </div>
                    </RadioGroup>
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="live"
                        checked={isLiveMatch}
                        onCheckedChange={(c) => setIsLiveMatch(c === true)}
                        className="h-4 w-4 border-yellow-900 bg-zinc-800 rounded shadow-none data-[state=checked]:bg-yellow-600 data-[state=checked]:text-white"
                      />
                      <Label htmlFor="live" className="text-xs text-zinc-300 font-normal leading-normal">Live Match</Label>
                    </div>
                  </div>
                  {isLiveMatch && (
                    <div className="px-3 py-2 rounded-lg border border-red-800 bg-red-950/40 text-[10px] font-bold uppercase tracking-widest text-red-300">
                      ● Live Match selected — the engine prices this as a LIVE game (HB +3 variance widening, Rule 1 clock check armed){researchData?.liveScore ? ` · Live score: ${researchData.liveScore.home}–${researchData.liveScore.away}` : ""}{researchData?.liveScore?.periods ? ` · Quarters: ${researchData.liveScore.periods.home.map((h, i) => `${h ?? "–"}:${researchData.liveScore!.periods!.away[i] ?? "–"}`).join(" ")}` : ""}{researchData?.liveScore?.periods?.overtime && (researchData.liveScore.periods.overtime.home != null || researchData.liveScore.periods.overtime.away != null) ? " · OT: " + (researchData.liveScore.periods.overtime.home ?? "–") + "–" + (researchData.liveScore.periods.overtime.away ?? "–") : ""}{researchData?.liveScore?.clock ? ` · ${Math.floor(researchData.liveScore.clock.elapsedSeconds / 60)}:${String(researchData.liveScore.clock.elapsedSeconds % 60).padStart(2, "0")} played` : ""}
                    </div>
                  )}
                  {researchData?.detectedGender && researchData.detectedGender !== matchGender && (
                    <p className="text-[11px] text-amber-400 font-mono">
                      ⚠ Warehouse records mark this fixture as a {researchData.detectedGender === "Women" ? "women's" : "men's"} game — the gender selector is set to {matchGender}. The engine prices what you selected; switch the selector if the warehouse is right.
                    </p>
                  )}
                  {researchData?.venue && (
                    <p className="text-[11px] text-zinc-400 font-mono">
                      Venue (latest banked game): {researchData.venue}
                    </p>
                  )}
                  {league && (
                    <p className="text-[9px] text-zinc-700">
                      Universal engine · Unknown teams → Proxy cap{" "}
                      {getLeagueDNA(league).proxyPPG} PPG (
                      {getLeagueDNA(league).name}) · Anti-hallucination active
                    </p>
                  )}
                </div>

                {/* ── Auto-Research Intelligence Panel ────────────────────────── */}
                {(researchPhase === "researching" ||
                  researchPhase === "done") && (
                  <div className="bg-black border border-yellow-900/60 rounded-xl overflow-hidden">
                    <div className="px-4 py-3 border-b border-yellow-900/40 flex items-center justify-between">
                      <div>
                        <p className="text-[9px] font-black uppercase tracking-widest text-yellow-400">
                          🔬 RESEARCH INTELLIGENCE ENGINE — Auto-Scan
                        </p>
                        {researchPhase === "done" && researchData && (
                          <p className="text-[8px] text-zinc-600 mt-0.5">
                            {researchData.sourcesScanned.toLocaleString()}{" "}
                            sources scanned ·{" "}
                            {researchData.researchMs.toLocaleString()}ms ·
                            View-only · Cannot be edited
                          </p>
                        )}
                        {researchPhase === "done" && researchError && (
                          <p className="text-[8px] text-rose-400 mt-0.5">
                            API Error: {researchError}
                          </p>
                        )}
                      </div>
                      {researchPhase === "researching" ? (
                        <span className="text-[8px] text-yellow-500 bg-yellow-950/60 px-2 py-1 rounded-full animate-pulse">
                          SCANNING…
                        </span>
                      ) : (
                        <span className="text-[8px] text-yellow-500 bg-yellow-950/60 px-2 py-1 rounded-full">
                          RESEARCH DONE ✓
                        </span>
                      )}
                    </div>

                    {researchPhase === "researching" && (
                      <div className="px-4 py-6 text-center space-y-3">
                        <Progress
                          value={researchProgress}
                          max={100}
                          className="w-full bg-zinc-900 rounded-full h-2"
                          indicatorClassName="bg-gradient-to-r from-yellow-600 to-yellow-400 duration-300 ease-out"
                        />
                        <p className="text-xs text-yellow-400 font-bold animate-pulse">
                          Cross-referencing team databases, league archives &
                          H2H records…
                        </p>
                        <p className="text-[9px] text-zinc-600">
                          {homeTeam} · {awayTeam} · {league}
                        </p>
                        <p className="text-[10px] text-yellow-500 font-mono">
                          {researchProgress}% Complete
                        </p>
                      </div>
                    )}

                    {researchPhase === "done" && (
                      <div className="divide-y divide-zinc-900">
                        { !researchData && (
                          <div className="px-4 py-3 rounded-xl border border-yellow-700/20 bg-yellow-950/10 text-yellow-200 text-[10px]">
                            <p className="font-bold uppercase tracking-widest mb-1">⚠️ Live API Bridge Warning</p>
                            <p className="text-zinc-400">
                              The research scan completed, but live API metrics were not available. The dashboard remains visible to preserve analysis flow while the connector is restored.
                            </p>
                          </div>
                        ) }
                        {/* STATISTICAL DNA & THERMAL MOMENTUM TIMELINE (V3 Upgraded) */}
                        <div className="px-4 py-3 space-y-3">
                          <div className="flex items-center justify-between border-b border-yellow-950 pb-1.5">
                            <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                              🧬 STATISTICAL DNA — Rules 3/5/7
                            </p>
                            <span className="text-[8px] text-yellow-500 font-mono tracking-widest animate-pulse">
                              MOMENTUM SENSOR ACTIVE
                            </span>
                          </div>

                          <div className="grid grid-cols-3 gap-3">
                            {[
                              [
                                "Home Arena PPG",
                                formatDataValue(researchData?.homeArenaPPG),
                                "text-yellow-300",
                              ],
                              [
                                "Away Road PPG",
                                formatDataValue(researchData?.awayRoadPPG),
                                "text-yellow-300",
                              ],
                              [
                                "H2H Avg Total",
                                formatDataValue(researchData?.h2hAvgTotal),
                                "text-yellow-300",
                              ],
                            ].map(([lbl, val, cls]) => (
                              <div
                                key={String(lbl)}
                                className="bg-zinc-900 rounded-lg px-3 py-2 border border-yellow-950"
                              >
                                <p className="text-[8px] uppercase tracking-widest text-zinc-600">
                                  {lbl}
                                </p>
                                <p
                                  className={`text-sm font-black mt-0.5 ${cls}`}
                                >
                                  {val}
                                </p>
                              </div>
                            ))}
                          </div>
                          <div className="grid grid-cols-4 gap-2">
                            {[
                              [
                                "Home FT%",
                                formatPercentValue(researchData?.homeFt),
                                "text-zinc-300",
                              ],
                              [
                                "Away FT%",
                                formatPercentValue(researchData?.awayFt),
                                "text-zinc-300",
                              ],
                              [
                                "Home 3PT%",
                                formatPercentValue(researchData?.homePt3),
                                "text-zinc-300",
                              ],
                              [
                                "Away 3PT%",
                                formatPercentValue(researchData?.awayPt3),
                                "text-zinc-300",
                              ],
                            ].map(([lbl, val, cls]) => (
                              <div
                                key={String(lbl)}
                                className="bg-zinc-900 rounded-lg px-2 py-1.5 border border-yellow-950 text-center"
                              >
                                <p className="text-[7px] uppercase tracking-widest text-zinc-600">
                                  {lbl}
                                </p>
                                <p
                                  className={`text-xs font-bold mt-0.5 ${cls}`}
                                >
                                  {val}
                                </p>
                              </div>
                            ))}
                          </div>

                          {/* THERMAL MOMENTUM TIMELINE */}
                          <div className="bg-black p-2 rounded-lg border border-yellow-950">
                            <div className="flex items-center justify-between mb-2">
                              <p className="text-[9px] text-zinc-400 uppercase tracking-widest font-bold">
                                Historical Collapse Risk (Q1-Q4)
                              </p>
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${(researchData?.collapsePct ?? 0) > 20 ? "bg-red-500 shadow-[0_0_5px_rgba(239,68,68,0.8)]" : "bg-yellow-500"}`}
                                ></span>
                                <span className="text-[8px] text-zinc-500">
                                  {researchData?.collapsePct ?? "—"}% peak · {(researchData?.homeQuarters?.gamesWithQuarters ?? 0) + (researchData?.awayQuarters?.gamesWithQuarters ?? 0)} games studied
                                </span>
                              </div>
                            </div>

                            <div className="grid grid-cols-4 gap-1.5">
                              {(["q1", "q2", "q3", "q4"] as const).map((qk, qi) => {
                                const hq = researchData?.homeQuarters?.collapsePct?.[qk] ?? null;
                                const aq = researchData?.awayQuarters?.collapsePct?.[qk] ?? null;
                                const risk = hq == null && aq == null ? null : Math.max(hq ?? 0, aq ?? 0);
                                const hot = (risk ?? 0) > 20;
                                return (
                                  <div
                                    key={qk}
                                    className={`relative h-7 rounded border flex items-center justify-center overflow-hidden transition-all duration-300 ${hot ? "bg-yellow-950/40 border-yellow-800/80 shadow-[inset_0_0_10px_rgba(30,58,138,0.3)]" : "bg-zinc-900 border-yellow-950"}`}
                                  >
                                    {hot && (
                                      <>
                                        <div className="absolute inset-0 bg-yellow-600/10 animate-pulse"></div>
                                        <div className="absolute bottom-0 left-0 h-[2px] w-full bg-yellow-500 shadow-[0_0_8px_rgba(59,130,246,0.8)]"></div>
                                      </>
                                    )}
                                    <span className={`text-[10px] font-extrabold z-10 tracking-widest ${hot ? "text-yellow-300" : "text-zinc-600"}`}>
                                      Q{qi + 1}{risk != null ? ` ${risk}%` : ""}{hot ? " ❄️" : ""}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                            <div className="flex justify-between mt-1.5 px-1">
                              <span className="text-[7px] text-zinc-600 font-mono">
                                EARLY GAME (1H)
                              </span>
                              <span className="text-[7px] text-zinc-600 font-mono">
                                LATE GAME (2H)
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Injury / Vacuum */}

                        {homeTeam && awayTeam && (
                          <div className="mt-6 border-t border-yellow-900/30 pt-5 mb-2">
                            <div className="text-[9px] text-yellow-500 uppercase tracking-widest mb-3 flex justify-between items-center">
                              <span className="flex items-center gap-2">
                                <span className="w-1.5 h-1.5 bg-yellow-500 rounded-full shadow-[0_0_5px_#10b981]"></span>{" "}
                                Deep Historical Matrix (H2H & Form)
                              </span>
                              <span className="text-zinc-500 bg-black/50 px-2 py-1 rounded border border-yellow-900/20">
                                WAREHOUSE FEED
                              </span>
                            </div>
                            <div className="space-y-4 bg-[#050807] p-5 rounded-xl border border-yellow-900/20 shadow-[inset_0_0_20px_rgba(0,0,0,0.4)]">
                              {(() => {
                                const hs = researchData?.homeArenaPPG ?? null;
                                const asc = researchData?.awayRoadPPG ?? null;
                                const ha = (researchData as any)?.homeDefPpg ?? null;
                                const aa = (researchData as any)?.awayDefPpg ?? null;
                                if (hs == null || asc == null) {
                                  return <p className="text-[10px] text-zinc-500">No warehouse scoring history for these teams — matrix declines. Nothing invented.</p>;
                                }
                                const pct = (l: number, r: number) => (l + r === 0 ? 50 : Math.round((l / (l + r)) * 100));
                                const rows: [string, number | null, number | null][] = [
                                  ["Points Scored", hs, asc],
                                  ["Points Allowed", ha, aa],
                                ];
                                return rows.map(([lbl, l, r]) =>
                                  l == null || r == null ? null : (
                                    <div key={lbl}>
                                      <div className="flex justify-between text-[9px] font-mono text-zinc-400 mb-1.5">
                                        <span className="text-yellow-400 font-bold">{l.toFixed(1)}</span>
                                        <span className="uppercase tracking-widest text-zinc-500">{lbl}</span>
                                        <span className="text-red-400 font-bold">{r.toFixed(1)}</span>
                                      </div>
                                      <div className="flex h-1.5 w-full bg-zinc-900 rounded-full overflow-hidden">
                                        <div className="bg-yellow-500" style={{ width: `${pct(l, r)}%` }}></div>
                                        <div className="bg-red-600 ml-auto" style={{ width: `${100 - pct(l, r)}%` }}></div>
                                      </div>
                                    </div>
                                  ),
                                );
                              })()}
                            </div>
                          </div>
                        )}

                        <div className="px-4 py-3 space-y-2">
                          {/* ===================================================================== */}
                          {/* 🎯 POINT 3: DEEP HISTORICAL MATRIX H2H & FORM (SPORTYBET PRE-MATCH)   */}
                          {/* ===================================================================== */}
                          <div className="mt-4 border border-yellow-900/60 bg-black/50 rounded-xl p-5 shadow-[0_0_20px_rgba(79,70,229,0.15)] relative overflow-hidden">
                            <div className="absolute top-0 right-0 bg-yellow-900/40 text-yellow-300 text-[10px] px-2 py-1 rounded-bl-lg font-mono flex items-center gap-1 border-b border-l border-yellow-900/60">
                              <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 animate-pulse"></span>
                              REAL DATA · WAREHOUSE + NEWS
                            </div>

                            <h3 className="text-yellow-400 font-bold tracking-[0.15em] mb-4 border-b border-yellow-900/60 pb-2 text-sm uppercase flex items-center">
                              <svg
                                className="w-4 h-4 mr-2"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                                xmlns="http://www.w3.org/2000/svg"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
                                />
                              </svg>
                              SportyBet Pre-Match Matrix: H2H & Form
                            </h3>

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                              <div className="space-y-4">
                                <div className="bg-zinc-900/50 rounded p-3 border border-yellow-950/50">
                                  <h4 className="text-xs text-zinc-400 font-mono mb-2 uppercase">
                                      {researchData?.h2hMeetings != null ? `Head-to-Head (${researchData.h2hMeetings} Banked Matchups)` : "Head-to-Head (Last 50 Matchups)"}
                                    </h4>
                                  <div className="flex justify-between items-center bg-black/40 p-2 rounded border border-yellow-950">
                                    <span className="text-yellow-400 font-bold text-sm">
                                      HOME TEAM
                                    </span>
                                    <div className="flex gap-1 text-xs font-mono font-bold">
                                      <span className="text-green-500">{researchData?.h2hMeetings != null ? `${researchData.h2hHomeWins ?? 0}W` : "--"}</span>
                                      <span className="text-zinc-600">-</span>
                                      <span className="text-red-500">{researchData?.h2hMeetings != null ? `${researchData.h2hAwayWins ?? 0}L` : "--"}</span>
                                    </div>
                                    <span className="text-yellow-400 font-bold text-sm">
                                      AWAY TEAM
                                    </span>
                                  </div>
                                  <p className="text-[10px] text-zinc-500 mt-1 italic">
                                    * Includes Temporal Degradation Weights &
                                    [VACUUM VARIANCE] scans.
                                  </p>
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                  <div className="bg-zinc-900/50 rounded p-3 border border-yellow-950/50">
                                    <h4 className="text-[10px] text-zinc-400 font-mono mb-1 uppercase">
                                      {researchData?.homeVsOtherGames != null ? `Home vs Other (L5 · ${researchData.homeVsOtherGames} banked)` : "Home vs Other (L5)"}
                                    </h4>
                                    <div className="text-sm font-mono font-bold flex gap-1">
                                      {(researchData?.homeVsOtherForm ? researchData.homeVsOtherForm.split("") : researchData?.homeRecentForm ?? []).map((item, index) => (
                                        <span key={index} className={item === "W" ? "text-green-500" : "text-red-500"}>
                                          {item}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                  <div className="bg-zinc-900/50 rounded p-3 border border-yellow-950/50">
                                    <h4 className="text-[10px] text-zinc-400 font-mono mb-1 uppercase">
                                      {researchData?.awayVsOtherGames != null ? `Away vs Other (L5 · ${researchData.awayVsOtherGames} banked)` : "Away vs Other (L5)"}
                                    </h4>
                                    <div className="text-sm font-mono font-bold flex gap-1">
                                      {(researchData?.awayVsOtherForm ? researchData.awayVsOtherForm.split("") : researchData?.awayRecentForm ?? []).map((item, index) => (
                                        <span key={index} className={item === "W" ? "text-green-500" : "text-red-500"}>
                                          {item}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              </div>

                              <div className="bg-zinc-900/50 rounded p-3 border border-yellow-950/50">
                                <h4 className="text-xs text-zinc-400 font-mono mb-3 uppercase flex justify-between">
                                  <span>Advanced Form DNA</span>
                                  <span className="text-yellow-400">
                                    HOME vs AWAY
                                  </span>
                                </h4>

                                <div className="space-y-2 text-xs font-mono">
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {formatPercentValue(researchData?.homeFreeThrowPct)}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      FREE THROW %
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {formatPercentValue(researchData?.awayFreeThrowPct)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {formatPercentValue(researchData?.homeThreePtPct)}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      3-POINT %
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {formatPercentValue(researchData?.awayThreePtPct)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {formatPercentValue(researchData?.homeFgPct)}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      FIELD GOALS %
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {formatPercentValue(researchData?.awayFgPct)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeSteals ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      STEALS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awaySteals ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeTurnovers ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      TURNOVERS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayTurnovers ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeRebounds ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      REBOUNDS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayRebounds ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeAssists ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      ASSISTS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayAssists ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeBlocks ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      BLOCKS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayBlocks ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeOffReb ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      OFF REBOUNDS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayOffReb ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeDefReb ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      DEF REBOUNDS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayDefReb ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeBiggestLead ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      BIGGEST LEAD /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayBiggestLead ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeLeadChanges ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      LEAD CHANGES /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayLeadChanges ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeMaxRun ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      MAX RUN /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayMaxRun ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeTimeouts ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      TIMEOUTS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayTimeouts ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homePaintPts ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      PTS IN PAINT /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayPaintPts ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeFastBreakPts ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      FAST BREAK /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayFastBreakPts ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeTurnoverPts ?? "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      TURNOVER PTS /G
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayTurnoverPts ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center bg-black/30 rounded py-1 px-2 mt-2">
                                    <span className="text-yellow-400 font-bold w-12 text-center">
                                      {researchData?.homeOffPpg ?? "--"}
                                    </span>
                                    <span className="text-zinc-400 flex-1 text-center text-[10px]">
                                      PPG OFFENSE
                                    </span>
                                    <span className="text-yellow-400 font-bold w-12 text-center">
                                      {researchData?.awayOffPpg ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center bg-black/30 rounded py-1 px-2">
                                    <span className="text-yellow-400 font-bold w-12 text-center">
                                      {researchData?.homeDefPpg ?? "--"}
                                    </span>
                                    <span className="text-zinc-400 flex-1 text-center text-[10px]">
                                      PPG DEFENSE
                                    </span>
                                    <span className="text-yellow-400 font-bold w-12 text-center">
                                      {researchData?.awayDefPpg ?? "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center border-b border-yellow-950 pb-1 mt-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homePointDiff != null
                                        ? researchData.homePointDiff > 0
                                          ? `+${researchData.homePointDiff.toFixed(1)}`
                                          : researchData.homePointDiff.toFixed(1)
                                        : "--"}
                                    </span>
                                    <span className="text-zinc-500 flex-1 text-center text-[10px]">
                                      POINT DIFF
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayPointDiff != null
                                        ? researchData.awayPointDiff > 0
                                          ? `+${researchData.awayPointDiff.toFixed(1)}`
                                          : researchData.awayPointDiff.toFixed(1)
                                        : "--"}
                                    </span>
                                  </div>
                                  <div className="flex justify-between items-center pt-1 bg-yellow-900/20 rounded py-1 px-1">
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.homeLeadTime ?? "--"}
                                    </span>
                                    <span className="text-yellow-300 flex-1 text-center text-[10px] font-bold">
                                      TIME IN LEAD
                                    </span>
                                    <span className="text-yellow-300 w-12 text-center">
                                      {researchData?.awayLeadTime ?? "--"}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                          {/* ===================================================================== */}

                          <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                            🏥 INJURY / VACUUM — Rule 11
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="bg-zinc-900 border border-yellow-950 rounded-lg px-3 py-2">
                              <p className="text-[8px] uppercase tracking-widest text-zinc-600 mb-1">
                                {homeTeam} (Home) · News Scout
                              </p>
                              {homeNews.length === 0 ? (
                                <p className="text-[10px] text-zinc-500 mb-2">No injury reports found yet</p>
                              ) : (
                                <div className="flex flex-col gap-1 mb-2">
                                  {homeNews.slice(0, 3).map((n, i) => (
                                    <p key={i} className="text-[9px] leading-snug text-zinc-300">
                                      {n.title}
                                      <span className="text-zinc-500"> — {n.source}{n.published ? ` · ${n.published.slice(0, 16)}` : ""}</span>
                                    </p>
                                  ))}
                                </div>
                              )}
                              <UiInput
                                value={homeManualOut}
                                onChange={(e) => setHomeManualOut(e.target.value)}
                                placeholder="CONFIRMED OUT (you verify) — e.g. J. Smith"
                                className="w-full bg-black border border-yellow-950 rounded px-2 py-1 text-[10px] text-yellow-300 placeholder:text-zinc-600 h-auto shadow-none md:text-[10px] focus-visible:ring-0"
                              />
                            </div>
                            <div className="bg-zinc-900 border border-yellow-950 rounded-lg px-3 py-2">
                              <p className="text-[8px] uppercase tracking-widest text-zinc-600 mb-1">
                                {awayTeam} (Away) · News Scout
                              </p>
                              {awayNews.length === 0 ? (
                                <p className="text-[10px] text-zinc-500 mb-2">No injury reports found yet</p>
                              ) : (
                                <div className="flex flex-col gap-1 mb-2">
                                  {awayNews.slice(0, 3).map((n, i) => (
                                    <p key={i} className="text-[9px] leading-snug text-zinc-300">
                                      {n.title}
                                      <span className="text-zinc-500"> — {n.source}{n.published ? ` · ${n.published.slice(0, 16)}` : ""}</span>
                                    </p>
                                  ))}
                                </div>
                              )}
                              <UiInput
                                value={awayManualOut}
                                onChange={(e) => setAwayManualOut(e.target.value)}
                                placeholder="CONFIRMED OUT (you verify) — e.g. J. Smith"
                                className="w-full bg-black border border-yellow-950 rounded px-2 py-1 text-[10px] text-yellow-300 placeholder:text-zinc-600 h-auto shadow-none md:text-[10px] focus-visible:ring-0"
                              />
                            </div>
                          </div>
                        </div>

                        {/* Lineups */}
                        <div className="px-4 py-3 space-y-2">
                          <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                            📋 LINEUPS
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="bg-zinc-900 border border-yellow-950 rounded-lg px-3 py-2">
                              <p className="text-[8px] uppercase tracking-widest text-zinc-600 mb-1">
                                {homeTeam}
                              </p>

                              <div className={`flex items-center gap-1.5 mb-2 border p-1 rounded ${researchData?.lineupStatus ? "bg-emerald-950/30 border-emerald-900/50" : "bg-yellow-950/30 border-yellow-900/50"}`}>
                                <div className={`w-1.5 h-1.5 rounded-full animate-pulse ${researchData?.lineupStatus ? "bg-emerald-500" : "bg-yellow-500"}`}></div>
                                <span className={`text-[8px] font-bold uppercase tracking-wider ${researchData?.lineupStatus ? "text-emerald-500" : "text-yellow-500"}`}>
                                  {researchData?.lineupStatus ? `${researchData.lineupStatus} lineup — ${researchData.lineupSource ?? "feed"}` : "No lineup feed — unverified"}
                                </span>
                              </div>
                              <div className="flex flex-col gap-1">
                                {researchData?.homeLineup?.map((p, i) => (
                                  <div
                                    key={i}
                                    className="flex justify-between items-center text-[10px] border-b border-yellow-950/50 pb-0.5"
                                  >
                                    <span className="text-zinc-500 font-mono w-6">
                                      {p.pos}
                                    </span>
                                    <span className="text-zinc-300 font-medium text-right">
                                      {p.name}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                            <div className="bg-zinc-900 border border-yellow-950 rounded-lg px-3 py-2">
                              <p className="text-[8px] uppercase tracking-widest text-zinc-600 mb-1">
                                {awayTeam}
                              </p>

                              <div className={`flex items-center gap-1.5 mb-2 border p-1 rounded ${researchData?.lineupStatus ? "bg-emerald-950/30 border-emerald-900/50" : "bg-yellow-950/30 border-yellow-900/50"}`}>
                                <div className={`w-1.5 h-1.5 rounded-full animate-pulse ${researchData?.lineupStatus ? "bg-emerald-500" : "bg-yellow-500"}`}></div>
                                <span className={`text-[8px] font-bold uppercase tracking-wider ${researchData?.lineupStatus ? "text-emerald-500" : "text-yellow-500"}`}>
                                  {researchData?.lineupStatus ? `${researchData.lineupStatus} lineup — ${researchData.lineupSource ?? "feed"}` : "No lineup feed — unverified"}
                                </span>
                              </div>
                              <div className="flex flex-col gap-1">
                                {researchData?.awayLineup?.map((p, i) => (
                                  <div
                                    key={i}
                                    className="flex justify-between items-center text-[10px] border-b border-yellow-950/50 pb-0.5"
                                  >
                                    <span className="text-zinc-500 font-mono w-6">
                                      {p.pos}
                                    </span>
                                    <span className="text-zinc-300 font-medium text-right">
                                      {p.name}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Defensive Stalling (OVER → UNDER risk) */}
                        <div className="px-4 py-3 space-y-2">
                          <div className="flex items-center gap-2">
                            <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                              🛡 DEFENSIVE STALLING RISK
                            </p>
                            <span className="text-[8px] text-zinc-600">
                              If given OVER — could collapse to UNDER
                            </span>
                          </div>
                          <div
                            className={`rounded-lg px-3 py-2 border ${researchData?.defStallRisk === "HIGH" ? "border-red-800 bg-red-950/30" : researchData?.defStallRisk === "MODERATE" ? "border-yellow-800 bg-yellow-950/30" : "border-yellow-950 bg-zinc-900"}`}
                          >
                            <div className="flex items-center gap-2 mb-1">
                              <span
                                className={`text-[9px] font-black ${researchData?.defStallRisk === "HIGH" ? "text-red-400" : researchData?.defStallRisk === "MODERATE" ? "text-yellow-400" : "text-yellow-500"}`}
                              >
                                {researchData?.defStallRisk ?? "—"}
                              </span>
                              <span className="text-zinc-700 text-[9px]">
                                risk level
                              </span>
                            </div>
                            <p className="text-[10px] text-zinc-400 leading-relaxed">
                              {researchData?.defStallNote ?? "No warehouse quarter data — risk not assessed. Nothing invented."}
                            </p>
                          </div>
                        </div>

                        {/* Offensive Surge (UNDER → OVER risk) */}
                        <div className="px-4 py-3 space-y-2">
                          <div className="flex items-center gap-2">
                            <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                              ⚡ OFFENSIVE SURGE RISK
                            </p>
                            <span className="text-[8px] text-zinc-600">
                              If given UNDER — could surge to OVER
                            </span>
                          </div>
                          <div
                            className={`rounded-lg px-3 py-2 border ${researchData?.offSurgeRisk === "HIGH" ? "border-yellow-800 bg-yellow-950/30" : researchData?.offSurgeRisk === "MODERATE" ? "border-yellow-800 bg-yellow-950/30" : "border-yellow-950 bg-zinc-900"}`}
                          >
                            <div className="flex items-center gap-2 mb-1">
                              <span
                                className={`text-[9px] font-black ${researchData?.offSurgeRisk === "HIGH" ? "text-yellow-400" : researchData?.offSurgeRisk === "MODERATE" ? "text-yellow-400" : "text-yellow-500"}`}
                              >
                                {researchData?.offSurgeRisk ?? "—"}
                              </span>
                              <span className="text-zinc-700 text-[9px]">
                                risk level
                              </span>
                            </div>
                            <p className="text-[10px] text-zinc-400 leading-relaxed">
                              {researchData?.offSurgeNote ?? "No warehouse quarter data — risk not assessed. Nothing invented."}
                            </p>
                          </div>
                        </div>

                        {/* Rule 10 Foul Engine */}
                        <div className="px-4 py-3 space-y-2">
                          <div className="flex items-center gap-2">
                            <p className={`text-[9px] font-bold uppercase tracking-widest ${researchData?.foulEngineStatus === "HIGH RISK" ? "text-red-400" : "text-yellow-400"}`}>
                              ⚠️ FOUL ENGINE (RULE 10) - PACE KILLER
                            </p>
                            <span className="text-[8px] text-zinc-600">
                              Free throw volume and league whistle context
                            </span>
                          </div>
                          <div className={`rounded-lg px-3 py-2 border ${researchData?.foulEngineStatus === "HIGH RISK" ? "border-red-800 bg-red-950/30" : "border-yellow-800 bg-yellow-950/30"}`}>
                            <div className="flex items-center gap-2 mb-1">
                              <span className={`text-[9px] font-black ${researchData?.foulEngineStatus === "HIGH RISK" ? "text-red-400" : "text-yellow-500"}`}>
                                {researchData?.foulEngineStatus ?? "—"}
                              </span>
                              <span className="text-zinc-700 text-[9px]">
                                status
                              </span>
                            </div>
                            <p className="text-[10px] text-zinc-300 leading-relaxed">
                              {researchData?.foulEngineNote ?? "Live API data unavailable."}
                            </p>
                          </div>
                        </div>

                        {/* Officials — NBA Official assignments + measured crew strictness */}
                        {researchData?.officials && researchData.officials.length > 0 && (
                          <div className="px-4 py-3 space-y-2">
                            <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                              👨‍⚖️ OFFICIALS — NBA OFFICIAL + ESPN HISTORY
                            </p>
                            <div className="rounded-lg px-3 py-2 border border-yellow-950 bg-black/40">
                              <p className="text-[10px] text-zinc-400 leading-relaxed">
                                Crew: {researchData.officials.join(", ")}. Measured strictness: {researchData.refereeStrictness > 0 ? `${researchData.refereeStrictness}/10` : "not enough banked crew history yet"} (Rule 10's referee branch fires at ≥7).
                              </p>
                            </div>
                          </div>
                        )}

                        {/* Fatigue & Schedule Indicator */}
                        <div className="px-4 py-3 space-y-2">
                          <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                            🛌 FATIGUE & SCHEDULE
                          </p>
                          <div className="rounded-lg px-3 py-2 border border-yellow-950 bg-black/40">
                            <p className="text-[10px] text-zinc-400 leading-relaxed">
                              {researchData?.fatigueNote ?? "Live API data unavailable."} Home rest: {researchData?.homeRestDays != null ? researchData.homeRestDays + "d" : "—"} / Away rest: {researchData?.awayRestDays != null ? researchData.awayRestDays + "d" : "—"}. This schedule stress directly boosts stall and foul-engine risk.
                            </p>
                          </div>
                        </div>

                        {/* Injuries — ESPN free feed (NBA/WNBA) */}
                        <div className="px-4 py-3 space-y-2">
                          <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                            🏥 INJURIES — ESPN FEED
                          </p>
                          <div className="rounded-lg px-3 py-2 border border-yellow-950 bg-black/40 space-y-1">
                            <p className="text-[10px] text-zinc-400 leading-relaxed">
                              <span className="text-zinc-500 font-bold">HOME — </span>{researchData?.homeInjuries ?? "No injury data — awaiting news scan or manual entry"}
                            </p>
                            <p className="text-[10px] text-zinc-400 leading-relaxed">
                              <span className="text-zinc-500 font-bold">AWAY — </span>{researchData?.awayInjuries ?? "No injury data — awaiting news scan or manual entry"}
                            </p>
                          </div>
                        </div>

                        {/* Overtime Possibility */}
                        <div className="px-4 py-3 space-y-2">
                          <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">
                            🕐 OVERTIME POSSIBILITY — Rule 18
                          </p>
                          <div
                            className={`rounded-lg px-3 py-2 border ${researchData?.otRisk === "HIGH" ? "border-yellow-800 bg-yellow-950/30" : researchData?.otRisk === "MODERATE" ? "border-yellow-800 bg-yellow-950/30" : "border-yellow-950 bg-zinc-900"}`}
                          >
                            <div className="flex items-center gap-2 mb-1">
                              <span
                                className={`text-[9px] font-black ${researchData?.otRisk === "HIGH" ? "text-yellow-400" : researchData?.otRisk === "MODERATE" ? "text-yellow-400" : "text-yellow-500"}`}
                              >
                                {researchData?.otRisk ?? "—"}
                              </span>
                              <span className="text-zinc-700 text-[9px]">
                                OT probability
                              </span>
                            </div>
                            <p className="text-[10px] text-zinc-400 leading-relaxed">
                              {researchData?.otNote ?? "Needs ≥10 H2H meetings in warehouse — OT risk not assessed. Nothing invented."}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {researchPhase === "done" && researchData && (
                      <div className="px-4 py-3 border-t border-yellow-950">
                        <Button
                          onClick={() => {
                            alert(`SOURCE REPORT — REAL DATA ONLY

Warehouse history: ${(researchData?.homeQuarters?.gamesWithQuarters ?? 0) + (researchData?.awayQuarters?.gamesWithQuarters ?? 0)} stored games (quarter-level)
News scan: ${homeNews.length + awayNews.length} reports — ${[...new Set([...homeNews, ...awayNews].map((n) => n.source))].slice(0, 5).join(", ") || "no outlets found"}
H2H: ${researchData?.h2hAvgTotal ? `avg total ${researchData.h2hAvgTotal}` : "no recent meetings found"}
Feeds: BasketAPI + Google News index
Unavailable data is labeled — never invented.`);
                          }}
                          className="w-full py-2 bg-yellow-600/20 hover:bg-yellow-600/40 border border-yellow-500/50 rounded text-[10px] text-yellow-300 font-bold tracking-widest uppercase transition-all duration-300 flex justify-center items-center gap-2 h-auto min-h-0 [&_svg]:size-3 whitespace-normal"
                        >
                          <svg
                            className="w-3 h-3"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                            />
                          </svg>
                          View Verified Source Report
                        </Button>
                      </div>
                    )}
                    {researchPhase === "done" && !researchData && (
                      <div className="px-4 py-6 space-y-4 border-t border-zinc-900 bg-black/70">
                        <div className="rounded-xl border border-rose-700 bg-rose-950/30 p-4 text-center">
                          <p className="text-sm font-bold text-rose-300">
                            Live research data is unavailable.
                          </p>
                          <p className="text-[10px] text-zinc-400 mt-2">
                            The research scan completed, but the API bridge did not return live payloads. Confirm the backend connection or retry with a real live data source.
                          </p>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="rounded-xl border border-yellow-950 bg-zinc-900 p-4">
                            <p className="text-[9px] uppercase tracking-widest text-zinc-500 mb-2">
                              🧬 Statistical DNA
                            </p>
                            <p className="text-[10px] text-zinc-500">
                              No live metrics available until a genuine API source is connected.
                            </p>
                          </div>
                          <div className="rounded-xl border border-yellow-950 bg-zinc-900 p-4">
                            <p className="text-[9px] uppercase tracking-widest text-zinc-500 mb-2">
                              🕐 Overtime Risk
                            </p>
                            <p className="text-[10px] text-zinc-500">
                              Overtime and fatigue models are pending real API payloads.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Market Lines */}

                <div className="bg-zinc-900/50 border border-yellow-950 rounded-xl p-4 space-y-3">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500 border-b border-yellow-950 pb-2">
                    💰 MARKET LINES — Rule 12
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <p className="text-[9px] text-yellow-400 font-bold uppercase tracking-widest">
                        OVER — Between *
                      </p>
                      <div className="flex items-center gap-2">
                        <Select value={overLow} onValueChange={setOverLow}>
                          <SelectTrigger className="flex-1 rounded border border-yellow-950 bg-black px-3 py-2 text-sm text-zinc-100 h-auto shadow-none">
                            <SelectValue placeholder="Select low" />
                          </SelectTrigger>
                          <SelectContent>{marketLineItems}</SelectContent>
                        </Select>
                        <span className="text-zinc-700 text-xs flex-shrink-0">to</span>
                        <Select value={overHigh} onValueChange={setOverHigh}>
                          <SelectTrigger className="flex-1 rounded border border-yellow-950 bg-black px-3 py-2 text-sm text-zinc-100 h-auto shadow-none">
                            <SelectValue placeholder="Select high" />
                          </SelectTrigger>
                          <SelectContent>{marketLineItems}</SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center justify-between mt-2">
                        <p className="text-[9px] text-zinc-700">Engine uses LOWEST (best OVER edge)</p>
                        <Button
                          onClick={() => {
                            // toggle alt-lines
                            setShowAltLines((s) => !s);
                            // generate alt lines immediately when opening
                            if (!showAltLines) {
                              const low = parseFloat(overLow || "NaN");
                              const high = parseFloat(overHigh || "NaN");
                              const list: number[] = [];
                              if (!isNaN(low) && !isNaN(high) && low < high) {
                                for (let v = low + 0.5; v < high; v += 0.5) {
                                  // include only x.5 increments for compactness
                                  if (Math.abs(v % 1 - 0.5) < 1e-9) list.push(parseFloat(v.toFixed(1)));
                                }
                              }
                              setAltLines(list);
                            }
                          }}
                          className="text-[10px] px-2 py-1 rounded border border-yellow-950 text-zinc-300 bg-zinc-900 h-auto min-h-0"
                        >
                          {showAltLines ? "Hide alternatives" : "Show alternatives"}
                        </Button>
                      </div>
                      {showAltLines && altLines.length > 0 && (
                        <div className="mt-2 grid grid-cols-4 gap-2">
                          {altLines.map((val) => (
                            <div key={val} className="flex items-center gap-2 text-[11px]">
                              
                              <div className="flex-1">
                                <div className="text-zinc-100 font-mono text-center text-xs bg-zinc-900 rounded-md py-1.5 border border-yellow-950">{val.toFixed(1)}</div>
                                <div className="text-[10px] flex gap-1.5 mt-1">
                                  <Button
                                    onClick={() => {
                                      // set over to this exact value (narrow to point)
                                      setOverLow(String(val));
                                      setOverHigh(String(val));
                                    }}
                                    className="flex-1 py-1.5 rounded-md bg-yellow-950/40 border border-yellow-700 text-yellow-300 font-bold text-center text-[10px] h-auto min-h-0"
                                  >
                                    O
                                  </Button>
                                  <Button
                                    onClick={() => {
                                      setUnderLow(String(val));
                                      setUnderHigh(String(val));
                                    }}
                                    className="flex-1 py-1.5 rounded-md bg-yellow-950/40 border border-yellow-700 text-yellow-300 font-bold text-center text-[10px] h-auto min-h-0"
                                  >
                                    U
                                  </Button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="space-y-2">
                      <p className="text-[9px] text-yellow-400 font-bold uppercase tracking-widest">
                        UNDER — Between *
                      </p>
                      <div className="flex items-center gap-2">
                        <Select value={underLow} onValueChange={setUnderLow}>
                          <SelectTrigger className="flex-1 rounded border border-yellow-950 bg-black px-3 py-2 text-sm text-zinc-100 h-auto shadow-none">
                            <SelectValue placeholder="Select low" />
                          </SelectTrigger>
                          <SelectContent>{marketLineItems}</SelectContent>
                        </Select>
                        <span className="text-zinc-700 text-xs flex-shrink-0">to</span>
                        <Select value={underHigh} onValueChange={setUnderHigh}>
                          <SelectTrigger className="flex-1 rounded border border-yellow-950 bg-black px-3 py-2 text-sm text-zinc-100 h-auto shadow-none">
                            <SelectValue placeholder="Select high" />
                          </SelectTrigger>
                          <SelectContent>{marketLineItems}</SelectContent>
                        </Select>
                      </div>
                      <p className="text-[9px] text-zinc-700">
                        Engine uses HIGHEST (best UNDER edge)
                      </p>
                      <div className="flex items-center justify-between mt-2">
                        <p className="text-[9px] text-zinc-700">Alternates auto-fill from your window</p>
                        <Button
                          onClick={() => {
                            setShowAltLinesU((s) => !s);
                            if (!showAltLinesU) {
                              const low = parseFloat(underLow || "NaN");
                              const high = parseFloat(underHigh || "NaN");
                              const list: number[] = [];
                              if (!isNaN(low) && !isNaN(high) && low < high) {
                                for (let v = low + 0.5; v < high; v += 0.5) {
                                  if (Math.abs(v % 1 - 0.5) < 1e-9) list.push(parseFloat(v.toFixed(1)));
                                }
                              }
                              setAltLinesU(list);
                            }
                          }}
                          className="text-[10px] px-2 py-1 rounded border border-yellow-950 text-zinc-300 bg-zinc-900 h-auto min-h-0"
                        >
                          {showAltLinesU ? "Hide alternatives" : "Show alternatives"}
                          </Button>
                      </div>
                      {showAltLinesU && altLinesU.length > 0 && (
                        <div className="mt-2 grid grid-cols-4 gap-2">
                          {altLinesU.map((val) => (
                            <div key={val} className="flex items-center gap-2 text-[11px]">
                              
                              <div className="flex-1">
                                <div className="text-zinc-100 font-mono text-center text-xs bg-zinc-900 rounded-md py-1.5 border border-yellow-950">{val.toFixed(1)}</div>
                                <div className="text-[10px] flex gap-1.5 mt-1">
                                  <Button onClick={() => { setOverLow(String(val)); setOverHigh(String(val)); }} className="flex-1 py-1.5 rounded-md bg-yellow-950/40 border border-yellow-700 text-yellow-300 font-bold text-center text-[10px] h-auto min-h-0">O</Button>
                                  <Button onClick={() => { setUnderLow(String(val)); setUnderHigh(String(val)); }} className="flex-1 py-1.5 rounded-md bg-yellow-950/40 border border-yellow-700 text-yellow-300 font-bold text-center text-[10px] h-auto min-h-0">U</Button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* --- DEEP SCAN INTELLIGENCE UI --- */}
                {homeTeam && awayTeam && (
                  <div className="w-full bg-[#0a0f1a] border border-yellow-500/30 rounded-xl p-4 mb-4 flex flex-col gap-3 shadow-[0_0_20px_rgba(79,70,229,0.1)]">
                    <div className="flex justify-between items-center border-b border-yellow-500/20 pb-2">
                      <h4 className="text-[10px] font-black tracking-widest text-yellow-400 uppercase flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${research.scanning ? "bg-yellow-400 animate-pulse" : research.done ? "bg-yellow-500" : "bg-slate-600"}`}
                        ></span>
                        {research.scanning ? "Syncing Deep Scan..." : research.failed ? "Deep Scan Failed" : research.done ? "Deep Scan Live" : "Deep Scan Standby"}
                      </h4>
                      <span className="text-[9px] text-yellow-300/70 font-mono tracking-widest uppercase">
                        REAL CHANNELS · WAREHOUSE + NEWS + H2H + QUOTA
                      </span>
                    </div>

                    {/* The 9 Primary Root Nodes */}
                    <div className="flex justify-between items-center w-full px-1 py-1">
                      {[...Array(9)].map((_, i) => (
                        <div
                          key={i}
                          className={`h-2 w-2 rounded-full transition-all duration-300 ${
                            research.node >= i
                              ? "bg-yellow-400 shadow-[0_0_8px_rgba(129,140,248,0.9)] scale-110"
                              : "bg-slate-800 opacity-40"
                          }`}
                        />
                      ))}
                    </div>

                    {/* Real-channel terminal — every row is an actual feed */}
                    <div className="bg-black/80 rounded p-2 border border-yellow-900/40 h-[140px] overflow-hidden relative mt-1 flex flex-col">
                      <div className="absolute top-0 left-0 w-full h-4 bg-gradient-to-b from-black/80 to-transparent z-10 pointer-events-none"></div>
                      <div className="absolute bottom-0 left-0 w-full h-4 bg-gradient-to-t from-black/80 to-transparent z-10 pointer-events-none"></div>

                      <ul className="text-[8px] text-zinc-500 space-y-1.5 font-mono overflow-y-auto scrollbar-none pb-4 pt-2">
                        {(() => {
                          const wg = (researchData?.homeQuarters?.gamesWithQuarters ?? 0) + (researchData?.awayQuarters?.gamesWithQuarters ?? 0);
                          const reports = homeNews.length + awayNews.length;
                          const outlets = [...new Set([...homeNews, ...awayNews].map((n) => n.source))].slice(0, 3).join(", ");
                          const channels: [string, string, boolean][] = [
                            ["WAREHOUSE — stored match history", researchData ? `${wg} games (quarter-level)` : "pending", !!researchData],
                            ["NEWS — Google News index", reports > 0 ? `${reports} reports · ${outlets}` : "no reports found", reports > 0],
                            ["H2H — warehouse archive", researchData?.h2hAvgTotal ? `avg total ${researchData.h2hAvgTotal}` : "none found", !!researchData?.h2hAvgTotal],
                            ["QUOTA — BasketAPI", quotaInfo.remaining != null ? `${Math.max(0, quotaInfo.remaining)}/${quotaInfo.limit ?? "—"} calls left` : "unknown", quotaInfo.remaining != null],
                          ];
                          return channels.map(([label, detail, ok], i) => (
                            <li key={label} className="flex items-center justify-between">
                              <span className={research.scanning && !ok ? "text-yellow-300 animate-pulse" : "text-zinc-500"}>
                                [{String(i + 1).padStart(2, "0")}] {label} — {detail}
                              </span>
                              <span className={ok ? "text-yellow-500 font-bold" : "text-zinc-600"}>{ok ? "LIVE" : "—"}</span>
                            </li>
                          ));
                        })()}
                      </ul>
                    </div>

                    {/* Data Readout & Micro-Jitter */}
                    <div className="flex flex-col mt-1">
                      <div className="flex justify-between text-[10px] font-mono">
                        <span
                          className={`${research.done ? "text-yellow-400" : "text-yellow-300 animate-pulse"}`}
                        >
                          {research.scanning
                            ? "Real-time aggregation active. Delay for accuracy..."
                            : research.done
                              ? research.failed
                                ? "SCAN FAILED — no payload secured"
                                : "SCAN COMPLETE"
                              : "AWAITING PARAMS..."}
                        </span>
                        <span
                          className={
                            research.scanning && research.progress >= 98
                              ? "text-yellow-400 font-bold"
                              : research.done
                                ? "text-yellow-400"
                                : "text-slate-500"
                          }
                        >
                          {research.progress}%
                        </span>
                      </div>

                      {/* Truth Protocol: Scanner Status Text */}
                      <div className="text-[10px] text-yellow-400 font-semibold mt-2 font-mono">
                        {scanPhase}
                      </div>

                      <div className="text-[9px] text-slate-500 font-mono mt-1 truncate">
                        {research.cameo}
                      </div>

                      {research.node >= 0 && (
                        <div className="text-[9px] text-right text-yellow-400/70 font-mono mt-1">
                          SCAN COMPLETION:{" "}
                          <span
                            className={
                              research.progress >= 98
                                ? "text-yellow-400 font-bold"
                                : ""
                            }
                          >
                            {research.confidence}%
                          </span>
                        </div>
                      )}
                    </div>
                    {research.done && (
                      <>
                        {/* Truth Protocol: Dynamic Form Data Display */}
                        <div className="mt-3 bg-zinc-900/50 border border-yellow-500/30 rounded-lg p-3 space-y-2">
                          <p className="text-[9px] uppercase tracking-widest text-yellow-500 font-bold">
                            ✓ Dynamic Data Matrix (Anti-Static)
                          </p>
                          <div className="grid grid-cols-2 gap-2 text-[9px]">
                            <div className="bg-black border border-yellow-500/20 rounded px-2 py-1">
                              <span className="text-zinc-600">Home Form:</span>{" "}
                              <span className="text-yellow-300 font-bold">{liveMatrixData.homeForm || "—"}</span>
                            </div>
                            <div className="bg-black border border-yellow-500/20 rounded px-2 py-1">
                              <span className="text-zinc-600">Away Form:</span>{" "}
                              <span className="text-yellow-300 font-bold">{liveMatrixData.awayForm || "—"}</span>
                            </div>
                            <div className="bg-black border border-yellow-500/20 rounded px-2 py-1">
                              <span className="text-zinc-600">H2H:</span>{" "}
                              <span className="text-yellow-300 font-bold">{liveMatrixData.h2h || "—"}</span>
                            </div>
                            <div className="bg-black border border-yellow-500/20 rounded px-2 py-1">
                              <span className="text-zinc-600">Pace Volatility:</span>{" "}
                              {/* D-2026-11-18-70: "API-Driven" was a hard-coded constant — no measured pace-volatility value exists; "—" until one is measured. */}
                              <span className="text-yellow-300 font-bold">—</span>
                            </div>
                          </div>
                          <p className="text-[8px] text-zinc-600 italic">
                            Data regenerates per scan — verifies anti-template authenticity
                          </p>
                        </div>
                        </>
                    )}
                    {research.done && (
                      <Button
                        onClick={() => {
                          // D-2026-11-19-103: modal only — the alert() fired
                          // first and the modal second: one tap, two dialogs.
                          setIsReportOpen(true);
                        }}
                        className="mt-3 w-full py-2 bg-yellow-600/20 hover:bg-yellow-600/40 border border-yellow-500/50 rounded text-[10px] text-yellow-300 font-bold tracking-widest uppercase transition-all duration-300 flex justify-center items-center gap-2 h-auto min-h-0 [&_svg]:size-3 whitespace-normal"
                      >
                        <svg
                          className="w-3 h-3"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                          />
                        </svg>
                        View Authentic Source Report (API Node Dump)
                      </Button>
                    )}
                  </div>
                )}
                {/* --- END DEEP SCAN INTELLIGENCE UI --- */}

                {/* --- CLASSIFIED REPORT MODAL --- */}
                <Dialog open={isReportOpen} onOpenChange={setIsReportOpen}>
                  <DialogContent className="bg-[#05080f] border-yellow-500/50 max-w-lg max-h-[85vh] flex flex-col shadow-[0_0_50px_rgba(79,70,229,0.15)] overflow-hidden p-0 gap-0 sm:rounded-xl">
                      {/* Modal Header */}
                      <div className="bg-yellow-950/40 border-b border-yellow-500/30 p-4 flex justify-between items-center">
                        <div>
                          <DialogTitle className="text-xs font-black tracking-widest text-yellow-400 uppercase flex items-center gap-2 leading-normal">
                            <span className="w-2 h-2 rounded-full bg-yellow-500 shadow-[0_0_8px_#10b981]"></span>
                            Post-Scan Extraction Report
                          </DialogTitle>
                          <DialogDescription className="text-[9px] text-zinc-500 font-mono mt-1">
                            REAL-DATA REPORT — warehouse history + live news index · nothing simulated
                          </DialogDescription>
                        </div>
                      </div>

                      {/* Modal Body - The Data Readout */}
                      <div className="p-4 overflow-y-auto scrollbar-thin scrollbar-thumb-yellow-900/50 space-y-4 font-mono">
                        {/* Executive Summary — real counts */}
                        <div className="bg-yellow-950/20 border border-yellow-500/30 rounded p-3 mb-2">
                          <p className="text-[10px] text-yellow-300 mb-1 font-bold">
                            RESEARCH OVERVIEW — REAL DATA
                          </p>
                          <p className="text-[9px] text-zinc-400">
                            Warehouse: {(researchData?.homeQuarters?.gamesWithQuarters ?? 0) + (researchData?.awayQuarters?.gamesWithQuarters ?? 0)} stored games analyzed (quarter-level). News scan: {homeNews.length + awayNews.length} reports. H2H: {researchData?.h2hAvgTotal ? `found — avg total ${researchData.h2hAvgTotal}` : "none found"}. Unavailable data is labeled — never invented.
                          </p>
                        </div>

                        <div className="space-y-3">
                          <h4 className="text-[10px] font-bold text-yellow-500 border-b border-yellow-900/50 pb-1">
                            DATA CHANNELS
                          </h4>

                          <div className="bg-black/50 border border-yellow-950 rounded p-3">
                            <div className="flex justify-between items-center mb-1">
                              <span className="text-[10px] text-yellow-400 font-bold">
                                [WAREHOUSE] Match History
                              </span>
                              <span className="text-[8px] bg-yellow-900/50 text-yellow-300 px-1.5 py-0.5 rounded">
                                STORED LOCALLY
                              </span>
                            </div>
                            <p className="text-[9px] text-zinc-400 leading-relaxed">
                              {homeTeam}: {researchData?.homeQuarters?.gamesWithQuarters ?? 0} finished games · {awayTeam}: {researchData?.awayQuarters?.gamesWithQuarters ?? 0} finished games. Quarter-level scores, permanent store — grows with every scan.
                            </p>
                          </div>

                          <div className="bg-black/50 border border-yellow-950 rounded p-3">
                            <div className="flex justify-between items-center mb-1">
                              <span className="text-[10px] text-yellow-400 font-bold">
                                [NEWS SCOUT] Injury & Lineup Reports
                              </span>
                              <span className="text-[8px] bg-yellow-900/50 text-yellow-300 px-1.5 py-0.5 rounded">
                                {detectKeyOut().out ? "KEY-OUT SIGNAL" : "NO STRONG SIGNALS"}
                              </span>
                            </div>
                            <p className="text-[9px] text-zinc-400 leading-relaxed">
                              {homeNews.length + awayNews.length > 0
                                ? `${homeNews.length + awayNews.length} reports from ${[...new Set([...homeNews, ...awayNews].map((n) => n.source))].slice(0, 4).join(", ")}. ${detectKeyOut().out ? `Signal: ${detectKeyOut().name}` : "No ruled-out/will-miss phrases detected."}`
                                : "No reports found for these teams in the news index."}
                            </p>
                          </div>

                          <div className="bg-black/50 border border-yellow-950 rounded p-3">
                            <div className="flex justify-between items-center mb-1">
                              <span className="text-[10px] text-yellow-400 font-bold">
                                [H2H & COLLAPSE] Historical Patterns
                              </span>
                              <span className="text-[8px] bg-yellow-900/50 text-yellow-300 px-1.5 py-0.5 rounded">
                                {(researchData?.collapsePct ?? 0) > 20 ? "COLLAPSE RISK" : "STABLE PROFILE"}
                              </span>
                            </div>
                            <p className="text-[9px] text-zinc-400 leading-relaxed">
                              {researchData?.h2hAvgTotal ? `H2H avg total ${researchData.h2hAvgTotal}. ` : "No recent H2H meetings found. "}Peak quarter-collapse rate {researchData?.collapsePct ?? "—"}% across studied games.
                            </p>
                          </div>
                        </div>

                        <div className="mt-4">
                          <h4 className="text-[10px] font-bold text-zinc-500 border-b border-yellow-950 pb-1 mb-2">
                            PIPELINE LOG — ACTUAL EVENTS
                          </h4>
                          <div className="bg-[#020305] border border-yellow-950 rounded p-2">
                            {[
                              { label: "Prematch data fetch", status: researchData ? "OK" : "NOT LOADED" },
                              { label: "Quarter-level history", status: (researchData?.homeQuarters?.gamesWithQuarters ?? 0) + (researchData?.awayQuarters?.gamesWithQuarters ?? 0) > 0 ? "OK" : "EMPTY" },
                              { label: "News scout", status: homeNews.length + awayNews.length > 0 ? `${homeNews.length + awayNews.length} REPORTS` : "NO REPORTS" },
                              { label: "H2H lookup", status: researchData?.h2hAvgTotal ? "FOUND" : "NONE FOUND" },
                            ].map((row, i) => (
                              <div key={i} className="flex justify-between items-center py-1.5 border-b border-yellow-950/50 last:border-0">
                                <span className="text-[9px] text-zinc-400">{row.label}</span>
                                <span className="text-[8px] px-1 rounded bg-yellow-950/20 text-yellow-500">{row.status}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>

                      {/* Modal Footer */}
                      <div className="bg-yellow-950/20 border-t border-yellow-900/50 p-3">
                        <Button
                          onClick={() => setIsReportOpen(false)}
                          className="w-full bg-yellow-600 hover:bg-yellow-500 text-white text-[10px] font-black tracking-widest uppercase py-2.5 rounded transition h-auto min-h-0 border-0 whitespace-normal"
                        >
                          Acknowledge & Close Report
                        </Button>
                      </div>
                  </DialogContent>
                </Dialog>
                {/* --- END CLASSIFIED REPORT MODAL --- */}

                <Button
                  onClick={handleAnalyze}
                  disabled={
                    !homeTeam ||
                    !awayTeam ||
                    !overLow ||
                    !underHigh ||
                    !tipOff ||
                    research.scanning ||
                    !research.done ||
                    isReanalyzing
                  }
                  className="w-full bg-yellow-600 hover:bg-yellow-500 disabled:opacity-20 disabled:cursor-not-allowed text-white font-black text-xs rounded-xl py-3.5 tracking-widest uppercase transition h-auto min-h-0 border-0 disabled:pointer-events-auto whitespace-normal"
                >
                  ⚙ Execute Analysis — Splendor Engine V3
                </Button>
              </div>
            </div>
          )}

          {/* ── HUNT ── */}
          {phase === "hunting" && (
            <div className="flex-1 flex flex-col items-center justify-center gap-6 px-5">
              <div className="text-center">
                <p className="text-[9px] uppercase tracking-[0.2em] text-zinc-600 mb-1">
                  Splendor Data Hunt Protocol · Anti-Template · Rules 1–18
                </p>
                <p className="text-xs text-zinc-300 font-bold">
                  {awayTeam} @ {homeTeam}
                </p>
                <p className="text-[10px] text-zinc-600">
                  {league} · {date} · KO {koTime} WAT · DNA:{" "}
                  {getLeagueDNA(league).name}
                </p>
              </div>
              <div className="w-full max-w-md space-y-1.5">
                {HUNT_STEPS.map((st, i) => {
                  const done = i < huntStep - 1,
                    active = i === huntStep - 1;
                  return (
                    <div
                      key={i}
                      className={`flex items-center gap-3 rounded-lg px-3.5 py-2.5 border transition-all duration-300 ${done ? "opacity-35 bg-zinc-900/20 border-zinc-900" : active ? "bg-zinc-900 border-yellow-700 shadow-lg" : "bg-zinc-900/10 border-zinc-900"}`}
                    >
                      <span className="text-sm flex-shrink-0">{st.icon}</span>
                      <span
                        className={`text-[11px] flex-1 leading-tight ${active ? "text-white" : "text-zinc-600"}`}
                      >
                        {st.label}
                        {(done || active) && huntDetail(i) ? (<span className="block text-[9px] text-yellow-600/80 mt-0.5 font-mono">{huntDetail(i)}</span>) : null}
                      </span>
                      {done && (
                        <span className="text-yellow-500 text-[10px] flex-shrink-0">
                          ✓
                        </span>
                      )}
                      {active && (
                        <span className="flex gap-0.5 flex-shrink-0">
                          {[0, 1, 2].map((d) => (
                            <span
                              key={d}
                              className="w-1 h-1 bg-yellow-400 rounded-full animate-bounce"
                              style={{ animationDelay: `${d * 0.15}s` }}
                            />
                          ))}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── RESULT ── */}
          {phase === "result" && result && homeInfo && awayInfo && (
            <div className="flex-1 overflow-y-auto">
              <div className="max-w-2xl mx-auto px-5 py-4 space-y-3">
                {/* Time Sync */}
                <div className="bg-zinc-900/50 border border-yellow-950 rounded-xl px-4 py-3">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-600 mb-1.5">
                    ⏱ RULE 1 — TIME SYNC
                  </p>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    <span className="text-zinc-600">Date:</span> {date}{" "}
                    &nbsp;|&nbsp;
                    <span className="text-zinc-600">KO (WAT):</span> {koTime}{" "}
                    &nbsp;|&nbsp;
                    <span className="text-zinc-600">Current:</span>{" "}
                    {currentTime} &nbsp;|&nbsp;
                    <span className="text-zinc-600">Tip-off:</span>{" "}
                    <span className="text-white font-bold">{tipOff}</span>
                  </p>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    <span className="text-zinc-600">League:</span> {league}{" "}
                    &nbsp;|&nbsp;
                    <span className="font-bold">{homeTeam}</span>{" "}
                    <span className="text-zinc-600">(H)</span> vs{" "}
                    <span className="font-bold">{awayTeam}</span>{" "}
                    <span className="text-zinc-600">(A)</span>
                  </p>
                </div>

                {/* Data Reliability + DNA */}
                <div className="bg-zinc-900/50 border border-yellow-950 rounded-xl px-4 py-3 space-y-2">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-600 mb-1.5">
                    📊 RULE 2 — DATA RELIABILITY & LEAGUE DNA
                  </p>
                  <div className="flex items-start gap-3">
                    <span
                      className={`text-xs font-black px-3 py-1 rounded-full border flex-shrink-0 ${result.reliability === "Strong" ? "text-yellow-400 border-yellow-800 bg-yellow-950/50" : result.reliability === "Moderate" ? "text-yellow-400 border-yellow-800 bg-yellow-950/50" : "text-red-400 border-red-800 bg-red-950/50"}`}
                    >
                      {result.reliability}
                    </span>
                    <p className="text-[11px] text-zinc-500 leading-relaxed">
                      {result.reliability_reason}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap mt-1">
                    <span
                      className={`text-[9px] font-bold px-2 py-0.5 rounded border ${result.proxyCapped ? "border-yellow-800 text-yellow-500 bg-yellow-950/30" : "border-yellow-950 text-zinc-600"}`}
                    >
                      {result.proxyCapped
                        ? `🛡 PROXY CAP: ${result.capValue} PPG max`
                        : "✓ DB Data — No Cap"}
                    </span>
                    <span className="text-[9px] font-bold px-2 py-0.5 rounded border border-yellow-900 text-yellow-500 bg-yellow-950/30">
                      🧬 {result.leagueDNAName}
                    </span>
                    <span className="text-[9px] font-bold px-2 py-0.5 rounded border border-yellow-950 text-zinc-500">
                      Hammer threshold: {result.hammer_edge_used}pt
                    </span>
                    <span className="text-[9px] font-bold px-2 py-0.5 rounded border border-yellow-950 text-zinc-500">
                      Hook buffer: ±{result.hook_buffer}pt
                    </span>
                  </div>
                  {result.reliability === "Weak" && (
                    <p className="text-[10px] text-red-400/80">
                      ⚠ Weak: Rules 5–11 ×0.6 · Hammer BLOCKED · NO ACTION
                      forced
                    </p>
                  )}
                </div>

                {/* Recent Form */}
                <div className="bg-zinc-900/50 border border-yellow-950 rounded-xl px-4 py-3">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-600 mb-2">
                    📋 RULE 3 — STATISTICAL FORM SUMMARY
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    {(
                      [
                        [homeTeam, homeInfo, "Home"],
                        [awayTeam, awayInfo, "Away"],
                      ] as const
                    ).map(([name, info, side]) => {
                      const st = info.stats;
                      return (
                        <div key={String(name)}>
                          <p className="text-[10px] font-bold text-zinc-300">
                            {String(name)}{" "}
                            <span className="text-zinc-600 font-normal">
                              ({String(side)})
                            </span>{" "}
                            <span
                              className={`text-[9px] ml-1 ${info.source === "DB" ? "text-yellow-600" : "text-yellow-600"}`}
                            >
                              [{info.source}]
                            </span>
                          </p>
                          <div className="text-[10px] text-zinc-600 mt-1 space-y-0.5">
                            <p>
                              PPG:{" "}
                              <span className="text-zinc-300">
                                {st.avg_pts}
                              </span>{" "}
                              · Allowed:{" "}
                              <span className="text-zinc-300">
                                {st.avg_allowed}
                              </span>
                            </p>
                            <p>
                              FT%:{" "}
                              <span
                                className={`font-bold ${st.ft_pct < 0.7 ? "text-red-400" : "text-zinc-300"}`}
                              >
                                {(st.ft_pct * 100).toFixed(0)}%
                              </span>{" "}
                              · 3PT%:{" "}
                              <span
                                className={`font-bold ${st.pt3_pct < 0.33 ? "text-red-400" : "text-zinc-300"}`}
                              >
                                {(st.pt3_pct * 100).toFixed(0)}%
                              </span>
                            </p>
                            <p>
                              Pace:{" "}
                              <span className="text-zinc-300">{st.pace}</span> ·
                              Def:{" "}
                              <span className="text-zinc-300">
                                {st.def_rating}
                              </span>
                            </p>
                            {info.proxyCapped && (
                              <p className="text-yellow-600">
                                ⛔ Capped @ {info.capValue} PPG
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {researchData?.collapsePct != null && (
                    <div
                      className={`mt-2 px-2 py-1.5 rounded text-[9px] font-bold ${researchData.collapsePct > 30 ? "bg-red-950/40 text-red-400" : researchData.collapsePct > 20 ? "bg-yellow-950/40 text-yellow-400" : "bg-zinc-900 text-zinc-500"}`}
                    >
                      Collapse % (auto-researched): {researchData.collapsePct}%
                      Q1-Q4 Structural Collapse{" "}
                      {researchData.collapsePct > 30
                        ? "→ UNDER bias active"
                        : researchData.collapsePct > 20
                          ? "→ Hammer override active"
                          : "→ Monitored"}
                    </div>
                  )}
                </div>

                <Divider label="Mandatory Compliance Verification Block" />

                {/* Compliance Block */}
                <div className="bg-zinc-900/50 border border-yellow-900 rounded-xl px-4 py-4 space-y-4">
                  <p className="text-[9px] font-black uppercase tracking-[0.2em] text-white">
                    ✅ MANDATORY PRE-MATCH COMPLIANCE VERIFICATION — V3
                  </p>
                  <div className="space-y-1">
                    <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500 mb-1.5">
                      — V3 Engine Instructions Applied —
                    </p>
                    <CheckRow label="CRITICAL: Splendor Engine V3 decision overrides ALL — zero intuition, pure math, zero hallucination" />
                    <CheckRow
                      label={`Proxy Cap Enforcement: PPG hard-capped at ${result.capValue || getLeagueDNA(league).proxyPPG} PPG for ${result.leagueDNAName} — Ghost Data eliminated`}
                      ok={true}
                    />
                    <CheckRow
                      label={`Anti-Over-Bias: Mid-point rule active — market above midpoint ${result.midpoint} → UNDER lean enforced`}
                    />
                    <CheckRow
                      label={`Hook Shield (Rule 13): ±${result.hook_buffer} buffer + 0.5 surcharge on .5 lines — 0.5pt hook losses blocked`}
                    />
                    <CheckRow
                      label={`Proxy Reality Check: Hammer threshold = ${result.hammer_edge_used}pt (${result.reliability === "Strong" ? "8pt — Strong data" : `${result.hammer_edge_used}pt — Moderate/Weak, elevated threshold`})`}
                    />
                    <CheckRow
                      label={`Collapse Override: ${result.collapsePctApplied > 20 ? `${result.collapsePctApplied}% > 20% — Hammer overridden` : result.collapsePctApplied > 0 ? `${result.collapsePctApplied}% ≤ 20% — monitored` : "No collapse data — default 0%"}`}
                      ok={result.collapsePctApplied <= 20}
                    />
                    <CheckRow
                      label={`OT Hazard (Rule 18): ${result.otHazard ? "ACTIVE — margin ≤5, HB+8 applied (LB grounded)" : "Inactive — margin >5"}`}
                    />
                  </div>
                  <div className="border-t border-yellow-950 pt-3 space-y-1">
                    <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-500 mb-1.5">
                      — Master Rulebook V3 — Block 1 → 2 → 3 —
                    </p>
                    <CheckRow label="Block 1 (Foundation): R1 Time Sync · R2 Reliability+Cap · R3 DNA Anchor · R4 Base Range · R5 Eff/Pace · R6 Defense Safety Lock · R7 Margin/Stall/Collapse%" />
                    <CheckRow label="Block 2 (Environment): R8/9 League DNA + Pace Hijack (differentiated per league) · R10 Foul Engine · R11 Injury · R18 OT Hazard · R12 Market Position" />
                    <CheckRow label="Block 3 (Decision): R13 Hook Shield ±1.5 · R14 Volatility Kill · R15 Mid-Point Lean · R16 Hammer (8pt Strong / 15pt Proxy)" />
                    <CheckRow
                      label={`No Forced Bets: Engine returned ${result.decision.includes("NO ACTION") ? "NO ACTION (respected)" : result.decision + " — math confirmed"}`}
                    />
                  </div>
                </div>

                <Divider label="Mandatory Numeric Validation Report — Full Chain Audit Rules 1–18" />

                {/* Full-Chain Audit */}
                <div className="bg-zinc-900/50 border border-yellow-950 rounded-xl px-4 py-4">
                  <div className="flex items-center justify-between mb-3">
                    <p className="text-[9px] font-black uppercase tracking-[0.2em] text-white">
                      📐 MANDATORY NUMERIC VALIDATION — FULL AUDIT
                    </p>
                    <div className="flex items-center gap-3 text-[9px] text-zinc-600">
                      <span className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 inline-block" />
                        Triggered
                      </span>
                      <span className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-yellow-700 inline-block" />
                        Checked/Pass
                      </span>
                      <span className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-800 inline-block" />
                        N/A
                      </span>
                    </div>
                  </div>

                  <div className="space-y-0">
                    <p className="text-[8px] font-bold uppercase tracking-widest text-zinc-600 py-1.5 border-b border-yellow-950 mb-1">
                      BLOCK 1 — FOUNDATION (Rules 1–7)
                    </p>
                    {groupAuditLog(result.adj_log).block1.map((row, i) => (
                      <AdjRow
                        key={row.rule + "|" + i}
                        rule={row.rule}
                        lb={row.lb_adj}
                        hb={row.hb_adj}
                        note={row.note}
                        status={row.status}
                      />
                    ))}
                    <p className="text-[8px] font-bold uppercase tracking-widest text-zinc-600 py-1.5 border-b border-yellow-950 mt-2 mb-1">
                      BLOCK 2 — ENVIRONMENT (Rules 8–12/18)
                    </p>
                    {groupAuditLog(result.adj_log).block2.map((row, i) => (
                      <AdjRow
                        key={row.rule + "|" + i}
                        rule={row.rule}
                        lb={row.lb_adj}
                        hb={row.hb_adj}
                        note={row.note}
                        status={row.status}
                      />
                    ))}
                    <p className="text-[8px] font-bold uppercase tracking-widest text-zinc-600 py-1.5 border-b border-yellow-950 mt-2 mb-1">
                      BLOCK 3 — DECISION CORE (Rules 13–16)
                    </p>
                    {groupAuditLog(result.adj_log).block3.map((row, i) => (
                      <AdjRow
                        key={row.rule + "|" + i}
                        rule={row.rule}
                        lb={row.lb_adj}
                        hb={row.hb_adj}
                        note={row.note}
                        status={row.status}
                      />
                    ))}
                  </div>

                  <div className="mt-4 pt-3 border-t border-yellow-900 grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-[9px] text-zinc-600 uppercase tracking-widest mb-0.5">
                        Final Scoring Range
                      </p>
                      <p className="text-2xl font-black text-white">
                        {result.lb.toFixed(1)} – {result.hb.toFixed(1)}
                      </p>
                      <p className="text-[9px] text-zinc-600 mt-0.5">
                        Mid-point: {result.midpoint}
                      </p>
                    </div>
                    <div>
                      <p className="text-[9px] text-zinc-600 uppercase tracking-widest mb-0.5">
                        Range Width
                      </p>
                      <p
                        className={`text-2xl font-black ${result.range_width > getLeagueDNA(league).maxWidth ? "text-red-400" : result.range_width > getLeagueDNA(league).maxWidth - 4 ? "text-yellow-400" : "text-zinc-300"}`}
                      >
                        {result.range_width} pts
                      </p>
                      <p className="text-[9px] text-zinc-600 mt-0.5">
                        Limit: {getLeagueDNA(league).maxWidth} pts
                      </p>
                    </div>
                  </div>

                  {/* Market Position */}
                  <div className="mt-3 pt-3 border-t border-yellow-950">
                    <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-600 mb-2">
                      💰 RULE 12 — MARKET LINE POSITION
                    </p>
                    <div className="grid grid-cols-2 gap-3 text-[11px] mb-2">
                      <div>
                        <span className="text-zinc-600">Best OVER line: </span>
                        <span
                          className={`font-bold ${result.best_over_line < result.lb - result.hammer_edge_used ? "text-yellow-400" : result.best_over_line < result.lb ? "text-yellow-400" : "text-zinc-500"}`}
                        >
                          {overLow}
                        </span>
                        <span className="text-zinc-700 ml-1 text-[10px]">
                          {result.best_over_line <
                          result.lb - result.hammer_edge_used
                            ? `≥${result.hammer_edge_used}pt below LB (HAMMER)`
                            : result.best_over_line < result.lb
                              ? `${(result.lb - result.best_over_line).toFixed(1)}pt below LB`
                              : "Inside range"}
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-600">Best UNDER line: </span>
                        <span
                          className={`font-bold ${result.best_under_line > result.hb + result.hammer_edge_used ? "text-yellow-400" : result.best_under_line > result.hb ? "text-yellow-400" : "text-zinc-500"}`}
                        >
                          {underHigh}
                        </span>
                        <span className="text-zinc-700 ml-1 text-[10px]">
                          {result.best_under_line >
                          result.hb + result.hammer_edge_used
                            ? `≥${result.hammer_edge_used}pt above HB (HAMMER)`
                            : result.best_under_line > result.hb
                              ? `${(result.best_under_line - result.hb).toFixed(1)}pt above HB`
                              : "Inside range"}
                        </span>
                      </div>
                    </div>
                    <div className="text-[10px] text-zinc-600">
                      Market position:{" "}
                      <span
                        className={`font-bold ${result.line_position === "Inside" ? "text-zinc-500" : "text-yellow-400"}`}
                      >
                        {result.line_position}
                      </span>
                      &nbsp;|&nbsp; Market ref vs midpoint:{" "}
                      <span className="text-zinc-400">
                        {(
                          (result.best_over_line + result.best_under_line) /
                          2
                        ).toFixed(1)}{" "}
                        vs {result.midpoint}
                      </span>
                      &nbsp;|&nbsp; Lean:{" "}
                      <span className="text-yellow-400 font-bold">
                        {result.lean !== "NONE"
                          ? result.lean.includes("UNDER")
                            ? "UNDER"
                            : "OVER"
                          : "—"}
                      </span>
                  {reconfirm && (
                    <p className={`text-[10px] font-bold mb-2 ${reconfirm === "match" ? "text-yellow-400" : reconfirm === "variance" ? "text-red-400" : "text-zinc-500"}`}>
                      {reconfirm === "pending" ? "⟳ Auto-reconfirm running…" : reconfirm === "match" ? "✓ RECONFIRMED — cold recompute agrees (Heavy-Adj limits enforced)" : "⚠ VARIANCE — recompute disagrees. Review audit before staking."}
                    </p>
                  )}
                  {result.alt_line_note && (
                    <div className="bg-yellow-950/30 border border-yellow-700/60 rounded-lg px-3 py-2 mb-2">
                      <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-yellow-500 mb-1">
                        🎯 Alt-Line Watch
                      </p>
                      <p className="text-[11px] text-yellow-200 leading-snug">{result.alt_line_note}</p>
                    </div>
                  )}
                    </div>
                  </div>
                </div>

                {/* Final Decision */}
                <div
                  className={`rounded-xl border-2 ${s!.border} ${s!.bg} p-5 shadow-2xl`}
                >
                  <div className="flex items-start justify-between gap-4 mb-3">
                    <div>
                      <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-500 mb-1">
                        Final Decision · Splendor Engine V3
                      </p>
                      <p
                        className={`text-3xl font-black tracking-tight leading-none ${s!.text}`}
                      >
                        {result.decision}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-black px-3 py-1.5 rounded-full flex-shrink-0 ${s!.badge}`}
                    >
                      {result.confidence}
                    </span>
                  </div>
                  {result.lean !== "NONE" && (
                    <p className="text-[11px] text-zinc-400 mb-2">
                      Mid-point Lean (Rule 15):{" "}
                      <span className="text-zinc-200 font-semibold">
                        {result.lean}
                      </span>
                    </p>
                  )}
                  <div className="space-y-0.5">
                    {result.vol_killed && (
                      <p className="text-[11px] text-red-400">
                        ⛔ Rule 14 (Volatility Kill): Width {result.range_width}
                        pts {">"} {getLeagueDNA(league).maxWidth}pt limit → Hard
                        Kill
                      </p>
                    )}
                    {result.buf_blocked && (
                      <p className="text-[11px] text-yellow-400">
                        🛡 Rule 13 (Hook Shield): Line outside range but within
                        ±{result.hook_buffer}pt — BLOCKED
                      </p>
                    )}
                    {result.hammer && (
                      <p className="text-[11px] text-yellow-400">
                        ★ Rule 16 Hammer: {result.hammer_edge_used}pt edge
                        confirmed — Buffer & Volatility overridden
                      </p>
                    )}
                  </div>
                  {/* Why It Might Fail */}
                  <div className="mt-3 pt-3 border-t border-white/10">
                    <p className="text-[9px] uppercase tracking-widest text-zinc-600 mb-1">
                      ⚠ Why It Might Fail
                    </p>
                    <p className="text-[10px] text-zinc-500">
                      {result.whyMightFail}
                    </p>
                  </div>
                </div>

                {/* ── HYBRID PRE-MATCH STALL SENSOR — fully automated ── */}
                <div className="bg-black/60 border border-yellow-900 rounded-xl px-4 py-3">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-400 mb-2">
                    🧊 Hybrid Stall Sensor — Automated (warehouse quarter history)
                  </p>
                  {(() => {
                    const hq = researchData?.homeQuarters?.avgCombined;
                    const aq = researchData?.awayQuarters?.avgCombined;
                    const hn = researchData?.homeQuarters?.gamesWithQuarters ?? 0;
                    const an = researchData?.awayQuarters?.gamesWithQuarters ?? 0;
                    if (!hq?.q1 || !aq?.q1) {
                      return <p className="text-[10px] text-zinc-500">No quarter history in warehouse for these teams — sensor declines. Nothing invented.</p>;
                    }
                    const fadeH = +((hq.q1 + hq.q2) - (hq.q3 + hq.q4)).toFixed(1);
                    const fadeA = +((aq.q1 + aq.q2) - (aq.q3 + aq.q4)).toFixed(1);
                    const worst = Math.max(fadeH, fadeA);
                    const level = worst > 6 ? "HIGH" : worst > 3 ? "MODERATE" : "LOW";
                    return (
                      <div className="space-y-1">
                        <p className="text-[10px] text-zinc-300">2nd-half fade: {homeTeam} {fadeH} pts ({hn}g) · {awayTeam} {fadeA} pts ({an}g)</p>
                        <p className={`text-[10px] font-bold ${level === "HIGH" ? "text-red-400" : level === "MODERATE" ? "text-yellow-400" : "text-zinc-400"}`}>
                          STALL RISK: {level} — fused with Collapse % {researchData?.collapsePct ?? "—"}% feeding Rule 7 automatically.
                        </p>
                      </div>
                    );
                  })()}
                </div>

                {/* ─── RERUN ── */}
                <div className="bg-black/70 border border-yellow-900 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-yellow-950">
                    <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-400">
                      🔁 AUTO-RECONFIRM — COLD RECOMPUTE · AUTOMATIC
                    </p>
                    <p className="text-[9px] text-zinc-700 mt-0.5">
                      Runs itself after every verdict · fresh timestamp · Heavy Adj Limit active ·
                      Hammer: {result.hammer_edge_used}pt threshold
                    </p>
                  </div>

                  {rerunPhase === "running" && (
                    <div className="px-4 pb-3 flex items-center gap-2 text-[11px] text-zinc-500">
                      <span className="flex gap-0.5">
                        {[0, 1, 2].map((d) => (
                          <span
                            key={d}
                            className="w-1 h-1 bg-yellow-500 rounded-full animate-bounce"
                            style={{ animationDelay: `${d * 0.15}s` }}
                          />
                        ))}
                      </span>
                      Cold recompute — fresh timestamp · Block 1 → 2 → 3…
                    </div>
                  )}

                  {rerunPhase === "done" && rerunResult && rs && (
                    <div className="border-t border-yellow-950 px-4 py-4 space-y-3 bg-black/70">
                      <p className="text-[9px] font-bold uppercase tracking-widest text-zinc-400">
                        🔁 RERUN OUTPUT — COLD RECOMPUTE · FRESH TIMESTAMP
                      </p>
                      <div className="text-[10px] text-zinc-500 space-y-0.5 font-mono">
                        <p>
                          <span className="text-zinc-700">
                            Time Sync (fresh):
                          </span>{" "}
                          {date} · KO {koTime} WAT · RERUN at {rerunResult.rerun_timestamp ?? "real-time"} ·{" "}
                          {tipOff} to tip
                        </p>
                        <p>
                          <span className="text-zinc-700">Reliability:</span>{" "}
                          <span
                            className={`font-bold ${rerunResult.reliability === "Strong" ? "text-yellow-400" : rerunResult.reliability === "Moderate" ? "text-yellow-400" : "text-red-400"}`}
                          >
                            {rerunResult.reliability}
                          </span>{" "}
                          | DNA: {rerunResult.leagueDNAName} | Hammer edge:{" "}
                          {rerunResult.hammer_edge_used}pt
                        </p>
                      </div>
                      <div className="bg-zinc-900 border border-yellow-950 rounded-lg px-3 py-2.5">
                        <p className="text-[9px] uppercase tracking-widest text-zinc-600 font-bold mb-1.5">
                          VALIDATION SNAPSHOT
                        </p>
                        <p className="text-[10px] text-zinc-400 font-mono">
                          Base Range:{" "}
                          {rerunResult.adj_log.find(
                            (r) => r.rule === "Rule 4 — Base Range"
                          )?.note ?? "—"}
                        </p>
                        <p className="text-[10px] text-zinc-400 font-mono">
                          After All Adjustments: {rerunResult.lb.toFixed(1)} –{" "}
                          {rerunResult.hb.toFixed(1)} (width:{" "}
                          {rerunResult.range_width}pts)
                        </p>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          [
                            "Final Range",
                            `${rerunResult.lb} – ${rerunResult.hb}`,
                            "text-white",
                          ],
                          [
                            "Width",
                            `${rerunResult.range_width} pts`,
                            rerunResult.range_width >
                            getLeagueDNA(league).maxWidth
                              ? "text-red-400"
                              : "text-zinc-300",
                          ],
                          [
                            "Line Pos",
                            rerunResult.line_position,
                            rerunResult.line_position === "Inside"
                              ? "text-zinc-500"
                              : "text-yellow-400",
                          ],
                        ].map(([lbl, val, cls]) => (
                          <div
                            key={String(lbl)}
                            className="bg-zinc-900 border border-yellow-950 rounded-lg py-2 px-2 text-center"
                          >
                            <p className="text-[8px] uppercase tracking-widest text-zinc-600">
                              {lbl}
                            </p>
                            <p className={`text-xs font-black mt-0.5 ${cls}`}>
                              {val}
                            </p>
                          </div>
                        ))}
                      </div>
                      <div className="space-y-1">
                        <p className="text-[9px] uppercase tracking-widest text-zinc-600 font-bold">
                          Triggered Rules (Sequential)
                        </p>
                        {rerunResult.triggered_rules.map((r, i) => (
                          <p
                            key={i}
                            className="text-[10px] font-mono text-zinc-500 leading-relaxed"
                          >
                            <span className="text-zinc-700 mr-1">{i + 1}.</span>
                            {r}
                          </p>
                        ))}
                      </div>
                      {rerunResult.heavy_adj_kill && (
                        <p className="text-[11px] text-red-400 font-bold">
                          ⛔ Heavy Adj Limit: HB+
                          {rerunResult.total_hb_expansion.toFixed(1)} or LB-
                          {rerunResult.total_lb_reduction.toFixed(1)} exceeded →
                          NO ACTION
                        </p>
                      )}
                      <div
                        className={`rounded-lg border-2 ${rs.border} ${rs.bg} p-4 flex items-start justify-between`}
                      >
                        <div>
                          <p className="text-[9px] uppercase tracking-widest text-zinc-500 mb-1">
                            RERUN Final Decision
                          </p>
                          <p className={`text-xl font-black ${rs.text}`}>
                            {rerunResult.decision}
                          </p>
                          {rerunResult.lean !== "NONE" && (
                            <p className="text-[10px] text-zinc-500 mt-1">
                              Lean: {rerunResult.lean}
                            </p>
                          )}
                          <p className="text-[9px] text-zinc-600 mt-1">
                            {rerunResult.whyNote}
                          </p>
                        </div>
                        <span
                          className={`text-[10px] font-black px-2.5 py-1 rounded-full ${rs.badge}`}
                        >
                          {rerunResult.confidence}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// =====================================================================
