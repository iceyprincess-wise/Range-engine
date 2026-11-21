import { Router, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { updateQuotaFromResponse, quota } from "../lib/quotaTracker";
import { rememberGames, persist, store, resolveDataDir } from "../lib/warehouse";

const router = Router();
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY;
const RAPIDAPI_HOST = process.env.RAPIDAPI_HOST || "basketapi1.p.rapidapi.com";
const WAT_OFFSET_MS = 60 * 60 * 1000; // WAT = UTC+1 — same constant as basket.ts / freefeed.ts (D-2026-11-19-95)
const CACHE_PATH = path.join(resolveDataDir(), "games-cache.json");
const BANK_PATH = path.join(resolveDataDir(), "tournaments-bank.json");

type DiskCache = { tournaments?: any; schedules: Record<string, any> };
// D-2026-11-15-10: the tournaments payload lived ONLY in
// games-cache.json on the ephemeral disk, so a server restart lost
// the whole list until the next paid UPDATE. The bank file is the
// repo-tracked mirror (same pattern as hybrid-inbox.json): it is
// written on every COMPLETE tournaments UPDATE and read back here
// when the disk cache is missing or has no tournaments. Boot never
// spends quota to re-fetch.
const loadBankTournaments = (): any | null => {
  try {
    const parsed = JSON.parse(fs.readFileSync(BANK_PATH, "utf8"));
    if (Array.isArray(parsed?.tournaments)) return parsed;
    console.error("[games] tournaments-bank.json has no tournaments array — bank fallback ignored");
    return null;
  } catch (e) {
    if ((e as any)?.code !== "ENOENT") console.error("[games] tournaments-bank.json unreadable — bank fallback unavailable:", (e as any)?.message ?? e);
    return null;
  }
};
const loadDisk = (): DiskCache => {
  let cache: DiskCache;
  try {
    cache = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
  } catch (e) {
    if ((e as any)?.code !== "ENOENT") console.error("[games] games-cache.json unreadable:", (e as any)?.message ?? e);
    cache = { schedules: {} };
  }
  if (!cache.tournaments) {
    const bank = loadBankTournaments();
    if (bank) {
      cache.tournaments = bank;
      console.log("[games] tournaments restored from repo-tracked tournaments-bank.json (disk cache had none)");
    }
  }
  return cache;
};
const disk: DiskCache = loadDisk();
if (!disk.schedules) disk.schedules = {};
const saveDisk = () => { try { fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true }); fs.writeFileSync(CACHE_PATH, JSON.stringify(disk)); } catch (e) { console.error("[games] games-cache.json write FAILED — disk cache not saved:", (e as any)?.message ?? e); } };
// D-2026-11-15-10: persist the tournaments payload to the
// repo-tracked bank file. A failed bank write is logged, never
// silent: without this file the next restart loses the list.
const saveBank = (payload: any) => { try { fs.mkdirSync(path.dirname(BANK_PATH), { recursive: true }); fs.writeFileSync(BANK_PATH, JSON.stringify(payload)); } catch (e) { console.error("[games] tournaments-bank.json write FAILED — repo-tracked bank not updated:", (e as any)?.message ?? e); } };

const apiFetch = async (p: string): Promise<any> => {
  const response = await fetch("https" + "://" + RAPIDAPI_HOST + p, {
    headers: { "x-rapidapi-key": RAPIDAPI_KEY ?? "", "x-rapidapi-host": RAPIDAPI_HOST },
  });
  updateQuotaFromResponse(response);
  if (response.status === 204) return null;
  if (!response.ok) throw new Error("BasketAPI " + response.status);
  return response.json();
};

// The provider's day segment is D/M/YYYY. "Today" must be the USER's
// day: the server clock is UTC, so between 00:00 and 00:59 WAT the
// server's own date is still yesterday and every tournaments/schedule
// request fetched (and cached under) the wrong day. The client sends
// its local date as ?date=YYYY-MM-DD; when present and valid it wins,
// otherwise the server date remains the fallback for dateless callers.
const segOf = (d: Date) => d.getDate() + "/" + (d.getMonth() + 1) + "/" + d.getFullYear();
const daySegments = (req?: Request) => {
  const raw = typeof req?.query?.date === "string" ? req.query.date : "";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
    const d = new Date(y, mo - 1, da);
    if (d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === da) return segOf(d);
  }
  return segOf(new Date(Date.now() + WAT_OFFSET_MS));
};

// TOURNAMENTS — opening is ALWAYS free (serves last saved update from disk).
// Only ?update=1 spends quota. Response reports the REAL cost via quota delta.
router.get("/v1/games/tournaments", async (req: Request, res: Response) => {
  const seg = daySegments(req);
  // "force" is the alias the mockup's Master Refresh sends (?force=1);
  // "update" is the documented one. Both refresh.
  if (req.query.update !== "1" && req.query.force !== "1") {
    if (disk.tournaments) return res.json({ ...disk.tournaments, stale: disk.tournaments.date !== seg, fromDisk: true, quotaSpent: 0 });
    return res.json({ date: seg, updatedAt: null, count: 0, tournaments: [], stale: true, fromDisk: true, quotaSpent: 0 });
  }
  if (!RAPIDAPI_KEY) return res.status(500).json({ error: "Missing RAPIDAPI_KEY" });
  // D-2026-11-17-44: the 6-page UPDATE had no quota gate — at known-zero
  // remaining it fired all 6 calls for a 502. Refuse when the remaining
  // is known-exhausted (null = unknown after a fresh boot, so proceed);
  // the client-side D-15 rule only protects the UI path.
  if (quota.remaining !== null && quota.remaining <= 0) {
    return res.status(429).json({ error: "API quota exhausted — tournaments update refused; retry after reset", remaining: quota.remaining, resetAt: quota.resetAt, resetInSec: quota.resetInSec });
  }
  const before = quota.remaining;
  // Track the lowest remaining seen while the 6 pages resolve
  // (D-2026-11-15-04): each apiFetch mutates the shared quota
  // from its own response headers, so the last-ARRIVING response
  // wins — which need not be the last-PROCESSED one, and the
  // reported cost could understate the true spend by up to 5.
  // Every snapshot is a real response's remaining, so the
  // minimum is provably no lower than the true post-batch
  // remaining and no higher than the old single-read value:
  // the estimate can only move toward the truth.
  const seenRemaining: number[] = [];
  try {
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((pg) => apiFetch("/api/basketball/scheduled-tournaments/" + seg + "/page/" + pg).catch(() => null).then((r) => { if (quota.remaining != null) seenRemaining.push(quota.remaining); return r; })));
    const pagesFailed = results.filter((r) => r === null).length;
    if (results.every((r) => r === null)) {
      // Every upstream page failed: report the failure instead of
      // presenting an empty list as fresh ("0 tournaments today").
      return res.status(502).json({ error: "tournaments update failed: BasketAPI unreachable" });
    }
    const tours: { id: number; name: string; country: string; uniqueName: string }[] = [];
    const seen = new Set<number>();
    for (const data of results) for (const s of data?.scheduled || []) {
      const uid = s?.tournament?.uniqueTournament?.id;
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      // D-2026-11-15-08: carry the provider league name
      // (uniqueTournament.name — the same field hybrid.ts leagueOf()
      // already trusts as the league) so two tournaments that share
      // a (name, country) label can still be told apart downstream.
      tours.push({ id: uid, name: s.tournament?.name ?? "Unknown", country: s.tournament?.category?.name ?? "", uniqueName: s.tournament?.uniqueTournament?.name ?? "" });
    }
    const payload = { date: seg, updatedAt: new Date().toISOString(), count: tours.length, tournaments: tours, partial: pagesFailed > 0, pagesFailed };
    // A partial list is reported as partial and is NOT cached: caching
    // it used to overwrite the last complete list with an incomplete
    // one presented as fresh. A COMPLETE list IS cached even when it
    // is empty: a genuine 0-tournament day is the provider's real
    // answer (the schedule route already caches a genuine 0-game day
    // for the same reason), and leaving it uncached made every app
    // entry re-fire the 6-page force. D-2026-11-10-08.
    if (pagesFailed === 0) { disk.tournaments = payload; saveDisk(); saveBank(payload); } // D-2026-11-15-10: bank mirrors the complete payload so a restart restores it with 0 quota
    // Lowest remaining observed across the batch (plus the final
    // read); clamped at 0 so a mid-batch provider reset can never
    // report a negative cost.
    const minRemaining = seenRemaining.length > 0 ? Math.min(...seenRemaining, quota.remaining ?? Infinity) : quota.remaining;
    const spent = before != null && minRemaining != null && minRemaining !== Infinity ? Math.max(0, before - minRemaining) : null;
    return res.json({ ...payload, stale: false, fromDisk: false, quotaSpent: spent });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : "update failed" });
  }
});

// D-2026-11-16-01: the bank file is written only to the live server's
// ephemeral data dir, and no route served it — after a restart the only
// copy was gone and nothing could pull it into git (the UPDATE response
// body was the only retrieval path, and only at tap time). This free
// read endpoint (0 quota) returns the bank payload any time after a
// complete UPDATE, so it can be pulled and committed:
//   curl -s https://<host>/api/v1/games/tournaments-bank -o artifacts/api-server/data/tournaments-bank.json
// .gitignore already un-ignores tournaments-bank.json (Round 25, same
// pattern as hybrid-inbox.json); store.json / quota.json /
// games-cache.json stay ignored and are never committed. A 404 means no
// complete UPDATE has banked a payload yet.
router.get("/v1/games/tournaments-bank", (_req: Request, res: Response) => {
  const bank = loadBankTournaments();
  if (bank) return res.json({ ...bank, fromBank: true, quotaSpent: 0 });
  if (disk.tournaments) return res.json({ ...disk.tournaments, fromDisk: true, quotaSpent: 0 });
  return res.status(404).json({ error: "no saved tournaments bank yet — run a complete tournaments UPDATE first (?update=1), then pull this endpoint and commit artifacts/api-server/data/tournaments-bank.json" });
});

// SCHEDULE — 1 call first tap per tournament per day, disk forever after (disk-cached schedules work quota-dead; a cache miss still spends 1 call).
router.get("/v1/games/schedule", async (req: Request, res: Response) => {
  const tid = Number(req.query.tid);
  if (!tid) return res.status(400).json({ error: "tid is required" });
  const key = tid + "-" + daySegments(req);
  if (disk.schedules[key]) return res.json({ ...disk.schedules[key], fromDisk: true, quotaSpent: 0 });
  if (!RAPIDAPI_KEY) return res.status(500).json({ error: "Missing RAPIDAPI_KEY" });
  // D-2026-11-21-132: refuse at known-zero quota — the old code spent a
  // provider call at remaining 0. (Disk-cached schedules above already
  // returned, so reaching here always spends 1 call.)
  if (quota.remaining !== null && quota.remaining <= 0) {
    return res.status(429).json({ error: "API quota exhausted — schedule refused; retry after reset", remaining: quota.remaining, resetAt: quota.resetAt, resetInSec: quota.resetInSec });
  }
  try {
    const data = await apiFetch("/api/basketball/tournament/" + tid + "/schedules/" + daySegments(req));
    rememberGames(data?.events || []);
    persist();
    const games = (data?.events || []).map((e: any) => ({
      id: e.id, home: e.homeTeam?.name ?? "?", away: e.awayTeam?.name ?? "?",
      startTimestamp: e.startTimestamp ?? null, status: e.status?.type ?? "notstarted",
      tournament: e.tournament?.name ?? "", country: e.tournament?.category?.name ?? "",
    }));
    const payload = { tid, date: daySegments(req), count: games.length, games };
    // Cache EVERY successful fetch, including a genuine 0-game day:
    // apiFetch already throws on a non-OK response, so reaching here
    // means the empty list is the provider's real answer. The old
    // length gate left empty schedules uncached, so a 0-game
    // tournament cost 1 provider call on EVERY tap, forever.
    disk.schedules[key] = payload; saveDisk();
    return res.json({ ...payload, fromDisk: false, quotaSpent: 1 });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : "schedule fetch failed" });
  }
});

// BANKCHECK — free finals confirmation from warehouse. 0 API, always.
router.get("/v1/games/bankcheck", (req: Request, res: Response) => {
  const ids = String(req.query.ids ?? "").split(",").map(Number).filter(Boolean);
  const finals: any[] = [];
  for (const id of ids) {
    const g: any = (store.games as any)[id];
    if (g?.homeScore?.current != null && g?.awayScore?.current != null) finals.push({ id, hs: g.homeScore.current, as: g.awayScore.current });
  }
  return res.json({ finals, quotaSpent: 0 });
});
export default router;
