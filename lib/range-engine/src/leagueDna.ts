import {
  LEAGUE_DNA_MEASURED,
  MEASURED_PROFILES,
  resolveMeasuredKey,
  blendDna,
  dnaWeight,
  isStale,
} from "./leagueDnaMeasured";

export const LEAGUE_DNA_PROFILES: Record<
  string,
  {
    name: string;
    proxyPPG: number;
    hbDNA: number;
    lbDNA: number;
    maxWidth: number;
    hammerEdge: number;
    buffer: number;
    grind: boolean;
    noOT?: boolean;
  }
> = {
  WNBA: {
    name: "WNBA (women's pro)",
    proxyPPG: 81,
    hbDNA: 0,
    lbDNA: 0,
    maxWidth: 18,
    hammerEdge: 8,
    buffer: 2.0,
    grind: false,
  },
  TBT: {
    name: "TBT Elam Ending (36-min)",
    proxyPPG: 68,
    hbDNA: 0,
    lbDNA: 0,
    maxWidth: 16,
    hammerEdge: 8,
    buffer: 2.0,
    grind: true,
    noOT: true,
  },
  NBA: {
    name: "High-Octane NBA",
    proxyPPG: 113.8,
    hbDNA: 0,
    lbDNA: 0,
    maxWidth: 22,
    hammerEdge: 8,
    buffer: 3.0,
    grind: false,
  },
  EUROLEAGUE: {
    name: "Structured EuroLeague",
    proxyPPG: 82.0,
    hbDNA: 0,
    lbDNA: 0,
    maxWidth: 18,
    hammerEdge: 8,
    buffer: 1.5,
    grind: false,
  },
  ACB: {
    name: "Technical ACB Spain",
    proxyPPG: 85.0,
    hbDNA: 0,
    lbDNA: 2,
    maxWidth: 18,
    hammerEdge: 8,
    buffer: 1.5,
    grind: false,
  },
  RUSSIA: {
    name: "Defensive Grind (Russia)",
    proxyPPG: 78.5,
    hbDNA: -3,
    lbDNA: 0,
    maxWidth: 16,
    hammerEdge: 15,
    buffer: 1.5,
    grind: true,
  },
  GERMANY: {
    name: "Efficiency/Transition BBL",
    proxyPPG: 80.0,
    hbDNA: 0,
    lbDNA: 2,
    maxWidth: 17,
    hammerEdge: 15,
    buffer: 1.5,
    grind: false,
  },
  ISRAEL: {
    name: "Defensive Grind (Israel)",
    proxyPPG: 78.5,
    hbDNA: -3,
    lbDNA: 0,
    maxWidth: 16,
    hammerEdge: 15,
    buffer: 1.5,
    grind: true,
  },
  PBA: {
    name: "Philippine High-Pace",
    proxyPPG: 95.0,
    hbDNA: 0,
    lbDNA: 0,
    maxWidth: 24,
    hammerEdge: 8,
    buffer: 2.0,
    grind: false,
  },
  NBL: {
    name: "Australian NBL",
    proxyPPG: 88.0,
    hbDNA: 0,
    lbDNA: 0,
    maxWidth: 24,
    hammerEdge: 10,
    buffer: 2.0,
    grind: false,
  },
  NCAA: {
    name: "College NCAA",
    proxyPPG: 74.0,
    hbDNA: 0,
    lbDNA: 0,
    maxWidth: 16,
    hammerEdge: 10,
    buffer: 1.5,
    grind: false,
  },
  DEFAULT: {
    name: "Generic Proxy League",
    proxyPPG: 78.5,
    hbDNA: -2,
    lbDNA: 0,
    maxWidth: 22,
    hammerEdge: 15,
    buffer: 1.5,
    grind: true,
  },
};

export function getLeagueDNA(league: string) {
  const lg = league.toUpperCase();

  // Warehouse-measured DNA takes precedence over generic proxies.
  const mk = resolveMeasuredKey(lg);
  if (mk && MEASURED_PROFILES[mk] && LEAGUE_DNA_MEASURED[mk]) {
    const meas = LEAGUE_DNA_MEASURED[mk];
    const stale = isStale(meas.lastGame);
    return {
      ...blendDna(MEASURED_PROFILES[mk], LEAGUE_DNA_PROFILES.DEFAULT, meas.n, stale),
      key: mk,
      measured: true,
      sample: meas.n,
      weight: dnaWeight(meas.n),
      stale,
      lastGame: meas.lastGame,
    };
  }
  if (lg.includes("TBT") || lg.includes("BASKETBALL TOURNAMENT"))
    return { ...LEAGUE_DNA_PROFILES.TBT, key: "TBT" };
  if (lg.includes("WNBA"))
    return { ...LEAGUE_DNA_PROFILES.WNBA, key: "WNBA" };
  if (lg.includes("NBA")) return { ...LEAGUE_DNA_PROFILES.NBA, key: "NBA" };
  if (
    lg.includes("EUROLEAGUE") ||
    lg.includes("EURO LEAGUE") ||
    lg.includes("EUROCUP")
  )
    return { ...LEAGUE_DNA_PROFILES.EUROLEAGUE, key: "EUROLEAGUE" };
  if (lg.includes("ACB") || (lg.includes("SPAIN") && lg.includes("BASKET")))
    return { ...LEAGUE_DNA_PROFILES.ACB, key: "ACB" };
  // SUPERLIGA / SUPER LIGA / PBL / PARI were dropped as bare tokens:
  // "Superliga" is the top-flight name in many countries - Albania's
  // Superliga was served this Russian grind profile (proven against
  // the warehouse, 2026-11-08). A genuine Russian entry carries
  // RUSSIA in the league string (country-prefixed) or plays in the
  // VTB United League.
  if (lg.includes("RUSSIA") || lg.includes("VTB"))
    return { ...LEAGUE_DNA_PROFILES.RUSSIA, key: "RUSSIA" };
  if (lg.includes("GERMAN") || lg.includes("BBL") || lg.includes("BUNDESLIGA"))
    return { ...LEAGUE_DNA_PROFILES.GERMANY, key: "GERMANY" };
  if (
    lg.includes("ISRAEL") ||
    lg.includes("BSL") ||
    lg.includes("WINNER") ||
    lg.includes("LIGAT")
  )
    return { ...LEAGUE_DNA_PROFILES.ISRAEL, key: "ISRAEL" };
  if (lg.includes("PBA") || lg.includes("PHILIPPINES"))
    return { ...LEAGUE_DNA_PROFILES.PBA, key: "PBA" };
  // D-2026-11-21-159: WNBL is the women's league — it must never be
  // priced on the Australian men's NBL profile. Bare "NBL" with no
  // Australia token also falls through to DEFAULT: a bare-typed "NBL"
  // cannot be told apart from Bulgaria/Czech/Latvian NBLs (the genuine
  // Australian NBL typed without a country is the honest cost).
  if (lg.includes("WNBL"))
    return { ...LEAGUE_DNA_PROFILES.WNBA, name: "WNBL (women's pro)", key: "WNBL" };
  if (lg.includes("NBL") && lg.includes("AUSTRALIA"))
    return { ...LEAGUE_DNA_PROFILES.NBL, key: "NBL" };
  if (lg.includes("NCAA") || lg.includes("COLLEGE"))
    return { ...LEAGUE_DNA_PROFILES.NCAA, key: "NCAA" };
  return { ...LEAGUE_DNA_PROFILES.DEFAULT, key: "DEFAULT" };
}

