import React, { useState, useEffect, useRef } from "react";
import { minutesToTipoff } from "@workspace/range-engine";
import { Button } from "@/components/ui/button";

// D-2026-11-17-25: live linkage, deep telemetry and stall state used to
// vanish on close/reload and cost fresh quota to re-fetch. They persist
// for 10 minutes; stale entries are dropped on load.
const LIVE_MATRIX_CACHE_KEY = "rangengine_v3_livematrix_v1";
const LIVE_MATRIX_LAST_REFRESH_KEY = "rangengine_v3_livematrix_last_refresh_v1";
const LIVE_MATRIX_CACHE_TTL_MS = 10 * 60 * 1000;
function loadLiveMatrixCache(): { matchStats: Record<string, any>; stallStatus: Record<string, any>; apiReferenceMap: Record<string, any>; hasRefreshed: boolean; fetchedAt: Record<string, number> } {
  try {
    const raw = localStorage.getItem(LIVE_MATRIX_CACHE_KEY);
    if (!raw) return { matchStats: {}, stallStatus: {}, apiReferenceMap: {}, hasRefreshed: false, fetchedAt: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { matchStats: {}, stallStatus: {}, apiReferenceMap: {}, hasRefreshed: false, fetchedAt: {} };
    // D-2026-11-18-61: expiry is PER ENTRY, not per blob — one game's
    // refresh used to re-stamp the whole blob and extend every other
    // entry past the 10-min TTL. An entry without its own fetchedAt
    // falls back to the blob ts (caches written before this fix);
    // anything older than the TTL is dropped individually on load.
    const blobTs = typeof parsed.ts === "number" ? parsed.ts : 0;
    const stampMap = parsed.fetchedAt && typeof parsed.fetchedAt === "object" ? parsed.fetchedAt : {};
    const fresh = (id: string) => {
      const at = typeof stampMap[id] === "number" ? stampMap[id] : blobTs;
      return at > 0 && Date.now() - at <= LIVE_MATRIX_CACHE_TTL_MS;
    };
    const keep = (m: any) => {
      const out: Record<string, any> = {};
      if (m && typeof m === "object") for (const [k, v] of Object.entries(m)) if (fresh(k)) out[k] = v;
      return out;
    };
    const fetchedAt: Record<string, number> = {};
    for (const [k, v] of Object.entries(stampMap)) if (typeof v === "number") fetchedAt[k] = v;
    const matchStats = keep(parsed.matchStats);
    const stallStatus = keep(parsed.stallStatus);
    const apiReferenceMap = keep(parsed.apiReferenceMap);
    for (const k of [...Object.keys(matchStats), ...Object.keys(stallStatus), ...Object.keys(apiReferenceMap)]) {
      if (fetchedAt[k] == null && blobTs > 0) fetchedAt[k] = blobTs;
    }
    return {
      matchStats,
      stallStatus,
      apiReferenceMap,
      // D-2026-11-17-43: whether a refresh ever ran survives reload.
      hasRefreshed: parsed.hasRefreshed === true,
      fetchedAt,
    };
  } catch { return { matchStats: {}, stallStatus: {}, apiReferenceMap: {}, hasRefreshed: false, fetchedAt: {} }; }
}

interface LiveMatrixHubProps {
  history: any[];
  setHistory: React.Dispatch<React.SetStateAction<any[]>>;
  saveHistory: (h: any[]) => void;
  // Called after any action that may have spent provider quota, so the
  // parent can re-read the quota snapshot and the header stays accurate.
  onSpend?: () => void;
  // D-2026-11-17-24: remaining quota, so Refresh Board can refuse at zero.
  quotaRemaining?: number | null;
}

export const LiveMatrixHub: React.FC<LiveMatrixHubProps> = ({ history, setHistory, saveHistory, onSpend, quotaRemaining }) => {
  const [liveCache] = useState(loadLiveMatrixCache);
  const [expandedMatch, setExpandedMatch] = useState<string | null>(null);
  const [matchStats, setMatchStats] = useState<Record<string, any>>(liveCache.matchStats);
  const [stallStatus, setStallStatus] = useState<Record<string, any>>(liveCache.stallStatus);
  const [syncing, setSyncing] = useState<Record<string, boolean>>({});
  const [globalLoading, setGlobalLoading] = useState(false);
  const [apiReferenceMap, setApiReferenceMap] = useState<Record<string, any>>(liveCache.apiReferenceMap); // Maps history IDs to API data
  // D-2026-11-18-61/64: per-entry fetch stamps (see the loader) and
  // whether this board was restored from cache — the age line below
  // reads from these, never from the blob ts.
  const [fetchedAt, setFetchedAt] = useState<Record<string, number>>(liveCache.fetchedAt);
  const [restoredFromCache, setRestoredFromCache] = useState(Object.keys(liveCache.apiReferenceMap).length > 0 || Object.keys(liveCache.matchStats).length > 0);
  // D-2026-11-17-23: whether a refresh has ever run, and the last error.
  // D-2026-11-17-43: restored from the cache — a warm board no longer
  // reads "NOT YET CHECKED" after reload.
  const [hasRefreshed, setHasRefreshed] = useState(liveCache.hasRefreshed);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  // D-2026-11-17-24: minimum 30s between Refresh Board taps.
  // D-2026-11-21-144: persisted — a reload used to reset the throttle.
  const lastRefreshAtRef = useRef<number>((() => { try { return Number(localStorage.getItem(LIVE_MATRIX_LAST_REFRESH_KEY) ?? 0) || 0; } catch { return 0; } })());
  // D-2026-11-17-25: persist live state with a short TTL.
  // D-2026-11-17-42: skip the first run — it used to re-stamp ts on
  // mount, so a 9-minute-old entry survived ~10 more minutes.
  // D-2026-11-17-43: hasRefreshed is persisted in the same blob.
  const liveCachePersistedRef = useRef(false);
  useEffect(() => {
    if (!liveCachePersistedRef.current) { liveCachePersistedRef.current = true; return; }
    try {
      // D-2026-11-18-61: persist the per-entry stamps with the blob —
      // and prune stamps for entries no longer in any map, so the
      // stamp map cannot grow stale keys forever.
      const liveIds = new Set([...Object.keys(matchStats), ...Object.keys(stallStatus), ...Object.keys(apiReferenceMap)]);
      const prunedFetchedAt: Record<string, number> = {};
      for (const [k, v] of Object.entries(fetchedAt)) if (liveIds.has(k)) prunedFetchedAt[k] = v;
      localStorage.setItem(LIVE_MATRIX_CACHE_KEY, JSON.stringify({ ts: Date.now(), matchStats, stallStatus, apiReferenceMap, hasRefreshed, fetchedAt: prunedFetchedAt }));
    } catch { /* best-effort */ }
  }, [matchStats, stallStatus, apiReferenceMap, hasRefreshed, fetchedAt]);
  const API_BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/+$/, "");

  // Date-aware: history entries carry their fixture `date`, so a
  // tomorrow 01:00 game at 23:50 today reads as +70 min (EARLY READ
  // stays on) instead of -1370 min (badge wrongly dropped).
  const getTipoffMinutes = (koTime: string, fixtureDate?: string) => {
    const now = new Date();
    const current = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const mins = minutesToTipoff(koTime, current, fixtureDate, today);
    return mins;
  };

  const getEarlyReadBadge = (game: any) => {
    // D-2026-11-17-21: no kickoff time used to read as Infinity > 45,
    // so the EARLY READ badge fired for games with no KO time at all.
    const minutes = game.koTime ? getTipoffMinutes(game.koTime, game.date) : null;
    if (game.earlyRead || (minutes != null && minutes > 45)) {
      return (
        <span className="px-2 py-1 rounded-full text-[9px] font-black uppercase tracking-widest text-red-300 bg-red-950/60 border border-red-800">
          EARLY READ
        </span>
      );
    }
    return null;
  };

  // Safety: ensure history is an array before filtering
  const safeHistory = Array.isArray(history) ? history : [];
  // D-2026-11-18-64 / D-2026-11-21-146: age of the OLDEST restored entry,
  // for the "restored from cache" line — a cached score must never look
  // as fresh as a live one.
  const restoredAgeSecs = restoredFromCache && Object.keys(fetchedAt).length > 0
    ? Math.max(0, Math.round((Date.now() - Math.min(...Object.values(fetchedAt))) / 1000))
    : null;
  const restoredAgeText = restoredAgeSecs == null ? null : restoredAgeSecs < 60 ? `${restoredAgeSecs}s` : `${Math.floor(restoredAgeSecs / 60)}m ${restoredAgeSecs % 60}s`;
  // D-2026-11-21-145: the age/throttle labels read Date.now() at
  // render and never ticked — force a 1s re-render while either can show.
  const [, setClockTick] = useState(0);
  useEffect(() => {
    if (restoredAgeText == null && !refreshError?.startsWith("Refresh available in")) return;
    const iv = setInterval(() => setClockTick((t) => t + 1), 1000);
    return () => clearInterval(iv);
  }, [restoredAgeText, refreshError]);
  // ONLY show games that you have analyzed and are waiting for results
  const pendingGames = safeHistory.filter((h) => h && h.outcome === "PENDING");

  // 📡 THE REFRESH BOARD ALGORITHM (Lightweight Sync + Auto-Full-Time Push)
  const fetchGlobalLive = async () => {
    // D-2026-11-17-24: refuse at known-zero quota, and at most once
    // per 30s — one tap used to cost a call with no check at all.
    if (quotaRemaining != null && quotaRemaining <= 0) {
      setRefreshError("Daily API quota exhausted — Refresh Board disabled until reset");
      return;
    }
    // D-2026-11-18-62: a throttled tap used to be swallowed silently
    // with the button still enabled — say when the next tap is
    // allowed. The window is only spent on a successful fetch: the
    // timestamp moves to after the feed answers, so a failed fetch
    // does not burn the 30 s.
    if (Date.now() - lastRefreshAtRef.current < 30_000) {
      const secs = Math.ceil((30_000 - (Date.now() - lastRefreshAtRef.current)) / 1000);
      setRefreshError(`Refresh available in ${secs}s`);
      return;
    }
    setGlobalLoading(true);
    try {
      // Fetch the global live matches from the backend proxy
      const res = await fetch(`${API_BASE}/api/basket/live`);
      // D-2026-11-17-19: an error payload is not an empty board — keep
      // the last good map and scores, and say so.
      if (!res.ok) {
        setRefreshError(`Live feed error ${res.status} — showing last good board`);
        return;
      }
      let data: any;
      try {
        data = await res.json();
      } catch {
        setRefreshError("Live feed returned an unreadable body — showing last good board");
        return;
      }
      if (!Array.isArray(data?.events)) {
        setRefreshError("Live feed returned no event list — showing last good board");
        return;
      }
      lastRefreshAtRef.current = Date.now();
      try { localStorage.setItem(LIVE_MATRIX_LAST_REFRESH_KEY, String(lastRefreshAtRef.current)); } catch { /* best-effort */ }
      const liveEvents = data.events;

      let updatedHistory = [...history];
      let historyChanged = false;
      let newRefMap: Record<string, any> = {};

      pendingGames.forEach(game => {
        // History entries carry homeTeam/awayTeam as separate fields —
        // there is no `fixture` string on them, so the old parse produced
        // two empty strings and the board could NEVER match a live game
        // (live display + auto-settlement were dead for every current
        // entry). The legacy fixture string stays as a fallback for old
        // saved entries.
        const fixture = String(game.fixture || "");
        const [fixtureHome, fixtureAway] = fixture.split(" vs ");
        const safeHome = String(game.homeTeam || fixtureHome || "").trim().toLowerCase();
        const safeAway = String(game.awayTeam || fixtureAway || "").trim().toLowerCase();

        // Hunt for the matching game in the API response.
        // BOTH sides must match (either direction per side, as in the
        // server's safeMatch): the old OR test linked the first live game
        // involving EITHER team — a wrong game could settle this entry.
        // D-2026-11-19-99: normalise both sides through the same alias
        // expansion the server uses (expandTeamAlias precedent: LA ->
        // Los Angeles, plus GS -> Golden State, NY -> New York) and
        // collapse dotted initials (L.A. -> LA) before comparing — the
        // bare substring test never equated "LA Clippers" with the
        // stored "Los Angeles Clippers", so a live game missed.
        const normSide = (s: string) => {
          // Spaced initials ("L. A.") tokenise to ["l", "a"], so runs of
          // single letters are merged before the alias expansion below.
          const toks = s.replace(/\./g, "").split(/\s+/).filter(Boolean);
          const merged: string[] = [];
          for (const t of toks) {
            const last = merged[merged.length - 1];
            if (t.length === 1 && last !== undefined && last.length === 1) merged[merged.length - 1] = last + t;
            else merged.push(t);
          }
          const t = merged.join(" ");
          if (t.startsWith("la ")) return "los angeles " + t.slice(3);
          if (t.startsWith("gs ")) return "golden state " + t.slice(3);
          if (t.startsWith("ny ")) return "new york " + t.slice(3);
          return t;
        };
        const sideMatch = (stored: string, query: string) => {
          const a = normSide(stored), b = normSide(query);
          return a.length > 0 && b.length > 0 && (a.includes(b) || b.includes(a));
        };
        const matchedApiGame = liveEvents.find((evt: any) =>
          sideMatch((evt.homeTeam?.name || "").toLowerCase(), safeHome) &&
          sideMatch((evt.awayTeam?.name || "").toLowerCase(), safeAway)
        );

        if (matchedApiGame) {
          newRefMap[game.id] = matchedApiGame; // Link them together for the UI

          // 🚨 TRUTH PROTOCOL: AUTO-PUSH TO HISTORY ON FULL TIME
          // Settles with the entry's OWN decision + lines (same rule as
          // RangeEngine settleAndGrade): OVER wins above best_over_line,
          // UNDER wins below best_under_line, exact line is a PUSH. A home-team
          // win says nothing about a totals range, so it must never decide WIN/LOSS.
          if (matchedApiGame.status?.type === "finished" || matchedApiGame.status?.type === "ended") {
            // D-2026-11-21-142: a finished event with no score fields
            // must never settle as 0-0 — bail out, no outcome, no save.
            // (forEach callback, so return skips to the next game.)
            if (typeof matchedApiGame.homeScore?.current !== "number" || typeof matchedApiGame.awayScore?.current !== "number") return;
            const homeScore = matchedApiGame.homeScore.current;
            const awayScore = matchedApiGame.awayScore.current;
            const total = homeScore + awayScore;
            const dec: string = game.result?.decision ?? "";
            const overLine = game.result?.best_over_line;
            const underLine = game.result?.best_under_line;
            let outcome: string | null = null;
            if (dec.includes("OVER") && typeof overLine === "number") {
              outcome = total > overLine ? "WIN" : total === overLine ? "PUSH" : "LOSS";
            } else if (dec.includes("UNDER") && typeof underLine === "number") {
              outcome = total < underLine ? "WIN" : total === underLine ? "PUSH" : "LOSS";
            }

            // D-2026-11-17-28: only stamp type:"FT" (and save) when the
            // outcome is decidable — an undecidable finish used to be
            // saved as a finished result with no outcome.
            if (outcome) {
              updatedHistory = updatedHistory.map(h => {
                if (h.id === game.id) {
                  return {
                    ...h,
                    outcome, actualTotal: total, ftScore: `${homeScore}-${awayScore}`,
                    result: { ...h.result, type: "FT", home: homeScore, away: awayScore }
                  };
                }
                return h;
              });
              historyChanged = true;
            }
          }
        }
      });

      // D-2026-11-21-141: never wipe still-fresh linkage on a zero-match
      // refresh — merge into the previous map instead of replacing it.
      setApiReferenceMap((prev) => ({ ...prev, ...newRefMap }));
      // D-2026-11-18-61: stamp ONLY the games this refresh touched —
      // untouched entries keep their own fetchedAt and still expire.
      const now = Date.now();
      const stamped: Record<string, number> = {};
      for (const id of Object.keys(newRefMap)) stamped[id] = now;
      setFetchedAt((prev) => ({ ...prev, ...stamped }));
      setRestoredFromCache(false);
      setHasRefreshed(true);
      setRefreshError(null);

      if (historyChanged) {
        setHistory(updatedHistory);
        saveHistory(updatedHistory);
      }

    } catch (err) {
      console.error("Global Live Feed Error:", err);
      setRefreshError("Live feed request failed — showing last good board");
    } finally {
      onSpend?.();
      setGlobalLoading(false);
    }
  };

  // TASK D: Auto-fetch DISABLED to prevent silent API rate-limit draining
  // Manual triggering via "Refresh Board" button only
  // ⚠️ SECURITY: Prevents background fetching loops
  // useEffect(() => {
  //   if (pendingGames.length > 0) fetchGlobalLive();
  //   // eslint-disable-next-line
  // }, [pendingGames.length]);

  // ⚡ DEEP LIVE SYNC ALGORITHM (Heavy Statistics Hunt for Specific Game)
  const handleManualSync = async (historyId: string, apiMatchId: string | undefined) => {
    if (!apiMatchId) {
       alert("Target game has not kicked off yet or isn't on the live global feed.");
       return;
    }
    
    setSyncing(prev => ({ ...prev, [historyId]: true }));
    try {
      const res = await fetch(`${API_BASE}/api/basket/match/${apiMatchId}/statistics`);
      // D-2026-11-17-20: an error answer must never fabricate zero stats
      // and stamp them VERIFIED — bail out before touching state.
      if (!res.ok) {
        setRefreshError(`Deep sync failed (${res.status}) — no stats updated`);
        return;
      }
      let data: any;
      try {
        data = await res.json();
      } catch {
        setRefreshError("Deep sync returned an unreadable body — no stats updated");
        return;
      }
      const rawStats = Array.isArray(data?.statistics?.[0]?.groups) ? data.statistics[0].groups : [];
      if (rawStats.length === 0) {
        setRefreshError("Deep sync returned no statistics — no stats updated");
        return;
      }

      // Safe parsing to protect React from crashing (Object mapping).
      // A missing stat renders as "—", never a fabricated "0".
      const getStat = (groupName: string, statName: string) => {
        const group = rawStats.find((g: any) => g.groupName === groupName);
        const item = group?.statisticsItems?.find((s: any) => s.name === statName);
        return { home: item?.home ?? "—", away: item?.away ?? "—" };
      };

      const parsedStats = {
        possession: getStat("Possession", "Ball possession"),
        ftPercent: getStat("Scoring", "Free throws percentage"),
        threePtPercent: getStat("Scoring", "3-pointers percentage"),
        fgPercent: getStat("Scoring", "Field goals percentage"),
        fouls: getStat("Other", "Fouls"),
        rebounds: getStat("Other", "Rebounds"),
        timeouts: getStat("Other", "Timeouts"),
        ppgAllowed: { home: getStat("Scoring", "Points against").home, away: getStat("Scoring", "Points against").away }
      };

      // D-2026-11-21-143: missing possession ("—") is not a verified
      // normal 50% — report UNKNOWN and stamp nothing as verified.
      if (parsedStats.possession.home === "—" || parsedStats.possession.away === "—") {
        setStallStatus(prev => ({ ...prev, [historyId]: { risk: "UNKNOWN", note: "Possession data unavailable — no stall assessment.", verifiedAt: null } }));
        // D-2026-11-30-204: the old early return ran before
        // setMatchStats, so stats stayed undefined and the UNKNOWN
        // stall banner (rendered inside the stats branch) never
        // appeared. Stamp the stats as well, so the stall renders.
        setMatchStats(prev => ({ ...prev, [historyId]: parsedStats }));
        setFetchedAt((prev) => ({ ...prev, [historyId]: Date.now() }));
        return;
      }

      setMatchStats(prev => ({ ...prev, [historyId]: parsedStats }));
      setFetchedAt((prev) => ({ ...prev, [historyId]: Date.now() }));
      // D-2026-11-19-102: a successful manual sync is fresh data, not a
      // cache restore — clear the flag exactly as fetchGlobalLive does.
      setRestoredFromCache(false);

      // STALL SENSOR SYNTHESIS (Mocked logic over deep data to prevent crash, as Q-scores vary by API)
      let stallRisk = "LOW";
      const homePoss = parseInt(parsedStats.possession.home) || 50;
      // Possession-skew heuristic only (one signal, not a full scan): the
      // previous label claimed an "Authentic Deep Scan", which overstated it.
      let stallNote = `Possession-skew check: home possession ${homePoss}% — within the normal band.`;
      
      if (homePoss >= 75 || homePoss <= 25) {
         stallRisk = "HIGH";
         stallNote = "🚨 EXTREME POSSESSION SKEW: Severe offensive lockdown or transition stalling detected.";
      } else if (homePoss > 65 || homePoss < 35) {
         stallRisk = "MODERATE";
         stallNote = "⚠ ELEVATED POSSESSION SKEW: Potential offensive lockdown or transition stalling detected.";
      }

      setStallStatus(prev => ({ ...prev, [historyId]: { risk: stallRisk, note: stallNote, verifiedAt: new Date().toLocaleTimeString() } }));

    } catch (err) {
      console.error("Deep sync error:", err);
      alert("Failed to pull deep telemetry. API may be rate limiting.");
    } finally {
      onSpend?.();
      setSyncing(prev => ({ ...prev, [historyId]: false }));
    }
  };

  return (
    <div className="p-5 rounded-2xl shadow-2xl border border-yellow-500/10" style={{ background: 'linear-gradient(180deg, rgba(24, 23, 37, 0.6) 0%, rgba(24, 23, 37, 0.4) 100%)', backdropFilter: 'blur(12px)' }}>
      <div className="flex justify-between items-center mb-6 border-b border-yellow-500/20 pb-4">
        <h2 className="text-xl font-black uppercase tracking-widest text-transparent bg-clip-text bg-gradient-to-r from-yellow-300 to-amber-500">
          <span className="text-white">📡 Global</span> Live Matrix
        </h2>
        <Button
          onClick={fetchGlobalLive}
          disabled={globalLoading || quotaRemaining === 0}
          variant="brand"
          className="px-5 py-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed text-base disabled:pointer-events-auto"
        >
          {globalLoading ? "Scanning Feed..." : "Refresh Board"}
        </Button>
      </div>
      {restoredAgeText != null && (
        <p className="mb-4 text-[10px] font-bold uppercase tracking-widest text-zinc-500">Updated {restoredAgeText} ago · restored from cache</p>
      )}
      {refreshError && (
        <div className="mb-4 p-3 bg-red-950/40 border border-red-600/50 rounded-lg text-red-300 text-xs font-bold">{refreshError}</div>
      )}

      <div className="space-y-4">
        {!safeHistory.length && (
          <div className="text-center p-8 bg-black/40 backdrop-blur-sm border border-yellow-500/20 rounded-xl text-zinc-400 font-bold tracking-widest uppercase text-sm">
            Awaiting Active Match Streams
            <br />
            <span className="text-xs font-normal opacity-50 mt-2 block">No analyzed fixtures are saved on this device yet — create one in Analyzer and it will appear here for live tracking.</span>
          </div>
        )}

        {pendingGames.map(game => {
          const isExpanded = expandedMatch === game.id;
          const apiMatchData = apiReferenceMap[game.id]; // The live data from the API
          const isLive = !!(apiMatchData && Object.keys(apiMatchData).length > 0);
          
          const stats = matchStats[game.id];
          const stall = stallStatus[game.id];
          const isSyncing = syncing[game.id];

          return (
            <div key={game.id} className="border border-yellow-500/20 rounded-lg bg-black/40 backdrop-blur-sm overflow-hidden shadow-md hover:border-yellow-500/40 transition-all">
              <div 
                className="flex justify-between items-center p-4 cursor-pointer hover:bg-zinc-900/50 transition-colors"
                onClick={() => setExpandedMatch(isExpanded ? null : game.id)}
              >
                  <div className="flex flex-col">
                  <span className="font-bold text-lg text-yellow-300 tracking-wide">
                    {isLive
                      ? `${apiMatchData.homeTeam?.name || 'Home'} vs ${apiMatchData.awayTeam?.name || 'Away'}`
                      : `${game.homeTeam || String(game.fixture || "").split(' vs ')[0] || 'Home'} vs ${game.awayTeam || String(game.fixture || "").split(' vs ')[1] || 'Away'}`}
                  </span>
                  <div className="flex items-center gap-3 mt-1">
                    <span className={`text-[10px] font-black px-2 py-1 rounded border uppercase tracking-widest ${isLive ? 'bg-yellow-900/40 text-yellow-300 border-yellow-500/50' : 'bg-zinc-800/40 text-zinc-400 border-zinc-600/50'}`}>
                      {isLive ? apiMatchData.periods?.current || "LIVE" : hasRefreshed ? "AWAITING KICKOFF" : "NOT YET CHECKED"}
                    </span>
                    {getEarlyReadBadge(game)}
                    {isLive && (
                       <span className="text-sm font-bold text-zinc-300">Score: <span className="text-yellow-300">{apiMatchData.homeScore?.current} - {apiMatchData.awayScore?.current}</span></span>
                    )}
                  </div>
                </div>
                <div className="text-xl text-yellow-400">{isExpanded ? "▲" : "▼"}</div>
              </div>

              {isExpanded && (
                <div className="p-5 border-t border-yellow-500/20 bg-black/30 backdrop-blur-sm">
                  <div className="flex justify-between items-center mb-5">
                    <h3 className="font-bold text-zinc-300 uppercase tracking-wider text-sm">Deep Telemetry & Sensor Output</h3>
                    <Button
                      onClick={() => handleManualSync(game.id, apiMatchData?.id)}
                      disabled={isSyncing || !isLive}
                      className={`px-4 py-2 font-black uppercase text-xs rounded-md shadow-lg border transition-all ${(isSyncing || !isLive) ? 'bg-zinc-800/30 text-zinc-500 border-zinc-600/30 opacity-50 cursor-not-allowed' : 'bg-gradient-to-r from-yellow-600 to-yellow-500 text-white border-yellow-400/50 hover:from-yellow-500 hover:to-yellow-400 hover:shadow-yellow-500/20'} h-auto min-h-0 disabled:pointer-events-auto`}
                    >
                      {isSyncing ? "Syncing..." : "⚡ LIVE SYNC"}
                    </Button>
                  </div>

                  {stats ? (
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">POSSESSION</strong> <span className="text-yellow-400">H: {stats.possession.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.possession.away}</span></div>
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">FIELD GOALS</strong> <span className="text-yellow-400">H: {stats.fgPercent.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.fgPercent.away}</span></div>
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">3PT %</strong> <span className="text-yellow-400">H: {stats.threePtPercent.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.threePtPercent.away}</span></div>
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">FT %</strong> <span className="text-yellow-400">H: {stats.ftPercent.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.ftPercent.away}</span></div>
                      
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">FOULS</strong> <span className="text-yellow-400">H: {stats.fouls.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.fouls.away}</span></div>
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">REBOUNDS</strong> <span className="text-yellow-400">H: {stats.rebounds.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.rebounds.away}</span></div>
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">PPG ALLOWED</strong> <span className="text-yellow-400">H: {stats.ppgAllowed.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.ppgAllowed.away}</span></div>
                      <div className="p-3 bg-black/40 backdrop-blur-sm rounded-lg border border-yellow-500/20 text-center"><strong className="text-zinc-400 text-xs block mb-1">TIMEOUTS</strong> <span className="text-yellow-400">H: {stats.timeouts.home}</span> <span className="text-zinc-600 mx-1">|</span> <span className="text-yellow-400">A: {stats.timeouts.away}</span></div>
                      
                      {stall && (
                        <div className={`col-span-2 md:col-span-4 p-4 mt-2 border rounded-lg font-semibold flex flex-col justify-center ${stall.risk === 'HIGH' ? 'bg-red-950/30 border-red-600/50 text-red-300' : stall.risk === 'MODERATE' ? 'bg-yellow-950/30 border-yellow-600/50 text-yellow-300' : 'bg-zinc-800/40 border-zinc-600/50 text-zinc-300'}`}>
                           <span className="block mb-1">{stall.note}</span> 
                           {stall.verifiedAt ? (<span className="text-[10px] font-black opacity-70 uppercase tracking-widest">VERIFIED SYNC: {stall.verifiedAt}</span>) : null}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-center text-zinc-400 py-8 bg-black/40 rounded-lg border border-zinc-700/30 border-dashed">
                       <span className="block mb-2 text-2xl">📡</span>
                       <span className="text-sm font-bold uppercase tracking-wide">Tap "LIVE SYNC" to execute real-time authentic API data hunt</span>
                       <span className="block text-xs mt-1 opacity-50">Match must be LIVE to pull Deep Telemetry.</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {pendingGames.length === 0 && (
           <div className="text-center p-8 bg-black/40 backdrop-blur-sm border border-yellow-500/20 rounded-lg text-zinc-400 font-bold tracking-widest uppercase text-sm">
             No Pending Analyzed Games.<br/>
             <span className="text-xs font-normal opacity-50 mt-2 block">Go to the Analyzer tab to predict a match, and it will automatically slot in here for Live Tracking.</span>
           </div>
        )}
      </div>
    </div>
  );
};
