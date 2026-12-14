// D-2026-11-18-53: ONE shared team-name normaliser for every route
// that matches a user-typed team name against a stored/provider name
// (basket.ts safeMatch, results.ts pick(), prematch.ts searchTeam,
// freefeed.ts NAME_ALIASES lookups). Before this, each file had its
// own substring/equality match and none of them equated
// "LA Clippers" with the stored "Los Angeles Clippers": /v1/sync
// and /v1/resolve 404'd on a live game, and /v1/result missed a
// banked one. The expansion precedents live here in one place:
// freefeed's sideTokens la -> los angeles token expansion, and its
// NAME_ALIASES table (moved here verbatim).

// Proven provider name variants (ESPN short name vs the warehouse's
// BasketAPI name). An alias is only a lookup hint: the game still
// banks solely when the aliased name exists in the warehouse map.
export const NAME_ALIASES: Record<string, string> = {
  "la clippers": "los angeles clippers",
  // D-2026-11-30-210: the generic "la" expansion is gone (it corrupted
  // "La Laguna Tenerife"); LA teams are listed explicitly instead.
  "la lakers": "los angeles lakers",
};

// Plain normalisation: strip diacritics, trim, lowercase, collapse
// whitespace. D-2026-11-18-87: the NFD strip lives here so every
// consumer inherits it — expandTeamAlias("Beşiktaş JK") used to be
// "beşiktaş jk", which matched nothing the UI offers ("Besiktas JK").
// D-2026-11-30-211: strip periods too — "St. John's" must equal
// "St Johns", "U.S.A" must equal "USA".
export const normTeamName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\./g, "").trim().toLowerCase().replace(/\s+/g, " ");

// Canonical store key for a team name: alias expansion on top of the
// shared normaliser (D-2026-11-18-88). Every store.teams reader and
// writer must key through this one function.
export const teamKey = (s: string): string => expandTeamAlias(s);

// Canonical form for matching: a leading "la" token expands to
// "los angeles" (freefeed sideTokens precedent), then the alias
// table applies. Idempotent on already-normalised input.
export const expandTeamAlias = (s: string): string => {
  const normed = normTeamName(s);
  // D-2026-11-30-210: expand ONLY via the explicit alias table above.
  // Any other "La …" team (e.g. "La Laguna Tenerife") passes through
  // unchanged; the old /^la\s+/ rewrite corrupted all of them.
  return NAME_ALIASES[normed] ?? normed;
};
