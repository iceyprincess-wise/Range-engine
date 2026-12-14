import { Router, type Request, type Response } from "express";
import { quota, updateQuotaFromResponse } from "../lib/quotaTracker";
import { expandTeamAlias } from "../lib/teamNames";

const router = Router();
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY;
const RAPIDAPI_HOST = process.env.RAPIDAPI_HOST || "basketapi1.p.rapidapi.com";

// User timezone (WAT, UTC+1 — the same local-date convention the
// client uses for fixtureDate and freefeed.ts uses for lineups,
// D-2026-11-15-11). D-2026-11-16-06: /v1/resolve "today" below.
const WAT_OFFSET_MS = 60 * 60 * 1000;

if (!RAPIDAPI_KEY) {
  console.warn(
    "RAPIDAPI_KEY is not configured. BasketAPI routes will return 500 until the key is provided.",
  );
}

const cache = new Map<string, { expiresAt: number; value: any }>();

const getCached = (cacheKey: string) => {
  const item = cache.get(cacheKey);
  if (!item || item.expiresAt < Date.now()) return undefined;
  return item.value;
};

const setCache = (cacheKey: string, value: any, ttl = 15_000) => {
  cache.set(cacheKey, { value, expiresAt: Date.now() + ttl });
};

// D-2026-11-17-04: a not-found answer is cacheable too. Every poll for
// a not-yet-live game used to spend 1 provider call; a brief negative
// cache (~30s) replays the 404 without spending.
const NOT_FOUND_TTL_MS = 30_000;

const basketFetch = async (path: string): Promise<any> => {
  const url = `https://${RAPIDAPI_HOST}${path}`;
  const response = await fetch(url, {
    headers: {
      "x-rapidapi-key": RAPIDAPI_KEY ?? "",
      "x-rapidapi-host": RAPIDAPI_HOST,
    },
  });

  // Every live-route call spends provider quota; it must reach the
  // tracker or /v1/quota (and every quota gate) decides on numbers
  // that ignore all live spend. Other route modules already do this.
  updateQuotaFromResponse(response);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`BasketAPI ${response.status} ${response.statusText}: ${text}`);
  }
  return response.json();
};

const safeMatch = (event: any, homeSearch: string, awaySearch: string) => {
  // D-2026-11-18-53: canonicalise both sides through the shared
  // normaliser — a bare substring match never equated "LA Clippers"
  // with the stored "Los Angeles Clippers", so a live game 404'd.
  const homeName = expandTeamAlias(event?.homeTeam?.name ?? "");
  const awayName = expandTeamAlias(event?.awayTeam?.name ?? "");
  // BOTH sides must match (each side allows either direction, so
  // "Lakers" still finds "Los Angeles Lakers"). The old OR logic
  // returned the first live game involving EITHER team, e.g. a
  // Lakers-vs-Celtics query matched a live Lakers-vs-Bulls game.
  const side = (stored: string, query: string) =>
    stored.length > 0 && query.length > 0 && (stored.includes(query) || query.includes(stored));
  return side(homeName, homeSearch) && side(awayName, awaySearch);
};

const getTargetMatch = (events: any[], homeTeam: string, awayTeam: string) => {
  const homeSearch = expandTeamAlias(homeTeam || "");
  const awaySearch = expandTeamAlias(awayTeam || "");

  return events.find((event) => safeMatch(event, homeSearch, awaySearch));
};

router.get("/v1/sync", async (req: Request, res: Response) => {
  const { league, homeTeam, awayTeam } = req.query as Record<string, string>;

  if (!homeTeam || !awayTeam) {
    return res.status(400).json({ error: "homeTeam and awayTeam are required" });
  }

  if (!RAPIDAPI_KEY) {
    return res.status(500).json({ error: "Missing RAPIDAPI_KEY environment variable" });
  }

  try {
    // D-2026-11-30-206: the key used to omit league, so the same
        // two teams in two leagues shared one cached payload.
    const cacheKey = `live-${league || ""}-${homeTeam}-${awayTeam}`;
    const cached = getCached(cacheKey);
    if (cached) {
      if (cached.__notFound) return res.status(404).json({ error: "Live match not found for the requested teams" });
      return res.json(cached);
    }

    // D-2026-11-19-96: quota-exhausted pre-gate (games.ts tournaments
    // UPDATE precedent) — refuse before spending a call the tracker
    // already knows we cannot afford. Cached hits above already returned.
    if (quota.remaining !== null && quota.remaining <= 0) {
      return res.status(429).json({ error: "API quota exhausted — live sync refused; retry after reset", remaining: quota.remaining });
    }

    const liveResponse = await basketFetch("/api/basketball/matches/live");
    const events = liveResponse?.events || [];
    const target = getTargetMatch(events, homeTeam, awayTeam);

    if (!target) {
      setCache(cacheKey, { __notFound: true }, NOT_FOUND_TTL_MS);
      return res.status(404).json({ error: "Live match not found for the requested teams" });
    }

    const homeScore = target.homeScore?.current ?? 0;
    const awayScore = target.awayScore?.current ?? 0;
    const payload = {
      homeForm: target.homeTeam?.name || homeTeam,
      awayForm: target.awayTeam?.name || awayTeam,
      h2h: `${homeScore} - ${awayScore}`,
      status: target.status?.type || "UNKNOWN",
      matchId: target.id,
      league: league || "",
      score: { home: homeScore, away: awayScore },
      // Period scores + status detail from the SAME live event the
      // score came from. The payload used to flatten the event to a
      // single score pair, so no consumer could show the game's
      // shape. Research now carries these through to the UI.
      periods: {
        home: [target.homeScore?.period1 ?? null, target.homeScore?.period2 ?? null, target.homeScore?.period3 ?? null, target.homeScore?.period4 ?? null],
        away: [target.awayScore?.period1 ?? null, target.awayScore?.period2 ?? null, target.awayScore?.period3 ?? null, target.awayScore?.period4 ?? null],
        // D-2026-11-16-04: overtime is a SEPARATE field, not a 5th
        // quarter — the Q1-Q4 arrays stay 4 long so the UI map over
        // them stays honest, and OT points (5 in the harness: 100
        // vs 105 live) stop vanishing from the quarters line.
        overtime: { home: target.homeScore?.overtime ?? null, away: target.awayScore?.overtime ?? null },
      },
      statusDescription: target.status?.description ?? null,
      // Live clock from the SAME event: the provider time object
      // (played seconds, period length/count, current-period start)
      // — the shape every banked game object carries. Elapsed
      // prefers the provider's played counter; the fallback derives
      // it from the current period's start + completed period
      // scores. This is the input the Live Projection prices from.
      clock: (() => {
        const t: any = (target as any).time ?? {};
        const periodLength = typeof t.periodLength === "number" ? t.periodLength : null;
        if (!periodLength) return null;
        const totalPeriods = typeof t.totalPeriodCount === "number" ? t.totalPeriodCount : 4;
        const overtimeLength = typeof t.overtimeLength === "number" ? t.overtimeLength : 300;
        const otActive = target.homeScore?.overtime != null || target.awayScore?.overtime != null;
        // D-2026-11-30-205: number of OT periods so far, from
        // totalPeriodCount when the provider increments it per OT
        // (5 = 1OT, 6 = 2OT); 1 when it stays at 4 (no signal).
        const otPeriods = otActive ? Math.max(1, totalPeriods - 4) : 0;
        let elapsed: number | null = typeof t.played === "number" && t.played > 0 ? t.played : null;
        if (elapsed == null && typeof t.currentPeriodStartTimestamp === "number") {
          const started = [target.homeScore?.period1, target.homeScore?.period2, target.homeScore?.period3, target.homeScore?.period4].filter((v: any) => v != null).length;
          const inPeriod = Math.max(0, Math.min(periodLength, Math.floor(Date.now() / 1000) - t.currentPeriodStartTimestamp));
          // D-2026-11-16-05: in OT the current period IS overtime, so
          // inPeriod is OT elapsed, not Q4 elapsed. Regulation is 4
          // full periods, then OT time (capped at overtimeLength).
          // The old (started-1)*periodLength counted OT as Q4 and
          // understated elapsed by a full period (harness: 1920 vs
          // true 2520 at 10-min periods). Assumes the provider's
          // currentPeriodStartTimestamp is the OT start once an
          // overtime score exists — the same assumption the old
          // fallback already made for Q4.
          elapsed = otActive ? 4 * periodLength + Math.max(0, otPeriods - 1) * overtimeLength + Math.min(inPeriod, overtimeLength) : started > 0 ? (started - 1) * periodLength + inPeriod : inPeriod;
        }
        if (elapsed == null) return null;
        const gameSeconds = otActive ? 4 * periodLength + otPeriods * overtimeLength : periodLength * totalPeriods;
        return { elapsedSeconds: Math.max(0, Math.min(elapsed, gameSeconds)), gameSeconds, periodLength, totalPeriods };
      })(),
      // No statistics payload: this handler used to spend a second
      // quota call fetching the live match's statistics, and NO
      // consumer ever read the field (research reads none of the sync
      // fields for values; revalidation reads closing-line fields).
      // A fetched-then-discarded result is waste, not a feature.
      statistics: null,
    };

    setCache(cacheKey, payload, 20_000);
    return res.json(payload);
  } catch (error: any) {
    console.error("/api/v1/sync error:", error);
    return res.status(502).json({ error: error.message || "BasketAPI sync failed" });
  }
});

router.get("/v1/resolve", async (req: Request, res: Response) => {
  const { homeTeam, awayTeam, date } = req.query as Record<string, string>;

  if (!homeTeam || !awayTeam) {
    return res.status(400).json({ error: "homeTeam and awayTeam are required" });
  }

  // Every other BasketAPI route in this file guards the key first;
  // resolve did not, so a keyless server answered 502 (upstream 403)
  // instead of a clean 500 "Missing RAPIDAPI_KEY".
  if (!RAPIDAPI_KEY) {
    return res.status(500).json({ error: "Missing RAPIDAPI_KEY environment variable" });
  }

  // Resolve searches LIVE matches only: a dated query cannot be
  // answered from the live feed, so say so instead of silently
  // returning today's match (or a 404) for another day. Use
  // /api/v1/games/schedule for dated fixtures.
  // D-2026-11-16-06: "today" is the USER's day (WAT, UTC+1), not UTC:
  // same bug class as D-2026-11-15-11 (freefeed lineups) — between
  // 00:00 and 00:59 WAT the server's UTC date is still yesterday, so
  // a dated query for today 400'd. The payload default below reuses
  // this same WAT date.
  const today = new Date(Date.now() + WAT_OFFSET_MS).toISOString().split("T")[0];
  if (date) {
    if (date !== today) {
      return res.status(400).json({ error: "resolve only searches live matches; use /api/v1/games/schedule for dated fixtures", date, today });
    }
  }

  try {
    const cacheKey = `resolve-${homeTeam}-${awayTeam}-${date || ""}`;
    const cached = getCached(cacheKey);
    if (cached) {
      if (cached.__notFound) return res.status(404).json({ error: "Match resolution failed: no live event found" });
      return res.json(cached);
    }

    // D-2026-11-19-96: quota-exhausted pre-gate (games.ts tournaments
    // UPDATE precedent) — refuse before spending a call the tracker
    // already knows we cannot afford. Cached hits above already returned.
    if (quota.remaining !== null && quota.remaining <= 0) {
      return res.status(429).json({ error: "API quota exhausted — live resolve refused; retry after reset", remaining: quota.remaining });
    }

    const liveResponse = await basketFetch("/api/basketball/matches/live");
    const events = liveResponse?.events || [];
    const target = getTargetMatch(events, homeTeam, awayTeam);

    if (!target) {
      setCache(cacheKey, { __notFound: true }, NOT_FOUND_TTL_MS);
      return res.status(404).json({ error: "Match resolution failed: no live event found" });
    }

    const payload = {
      matchId: target.id,
      homeTeam: target.homeTeam?.name,
      awayTeam: target.awayTeam?.name,
      status: target.status?.type,
      score: {
        home: target.homeScore?.current ?? 0,
        away: target.awayScore?.current ?? 0,
      },
      date: date || today,
    };

    setCache(cacheKey, payload, 20_000);
    return res.json(payload);
  } catch (error: any) {
    console.error("/api/v1/resolve error:", error);
    return res.status(502).json({ error: error.message || "BasketAPI resolve failed" });
  }
});

router.get("/basket/live", async (_req, res: Response) => {
  if (!RAPIDAPI_KEY) {
    return res.status(500).json({ error: "Missing RAPIDAPI_KEY environment variable" });
  }
  try {
    const cacheKey = "basket-live";
    const cached = getCached(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    // D-2026-11-19-96: quota-exhausted pre-gate (games.ts tournaments
    // UPDATE precedent) — refuse before spending a call the tracker
    // already knows we cannot afford. Cached hits above already returned.
    if (quota.remaining !== null && quota.remaining <= 0) {
      return res.status(429).json({ error: "API quota exhausted — live board refused; retry after reset", remaining: quota.remaining });
    }

    const response = await basketFetch("/api/basketball/matches/live");
    setCache(cacheKey, response, 10_000);
    return res.json(response);
  } catch (error: any) {
    console.error("/api/basket/live error:", error);
    return res.status(502).json({ error: error.message || "BasketAPI live fetch failed" });
  }
});

router.get("/basket/match/:id/statistics", async (req: Request, res: Response) => {
  if (!RAPIDAPI_KEY) {
    return res.status(500).json({ error: "Missing RAPIDAPI_KEY environment variable" });
  }

  const { id } = req.params;
  if (!id) {
    return res.status(400).json({ error: "Match ID is required" });
  }

  try {
    const cacheKey = `basket-match-stats-${id}`;
    const cached = getCached(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    // D-2026-11-19-96: quota-exhausted pre-gate (games.ts tournaments
    // UPDATE precedent) — refuse before spending a call the tracker
    // already knows we cannot afford. Cached hits above already returned.
    if (quota.remaining !== null && quota.remaining <= 0) {
      return res.status(429).json({ error: "API quota exhausted — match statistics refused; retry after reset", remaining: quota.remaining });
    }

    const response = await basketFetch(`/api/basketball/match/${encodeURIComponent(String(id))}/statistics`);
    setCache(cacheKey, response, 15_000);
    return res.json(response);
  } catch (error: any) {
    console.error("/api/basket/match/:id/statistics error:", error);
    return res.status(502).json({ error: error.message || "BasketAPI match stats failed" });
  }
});

export default router;
