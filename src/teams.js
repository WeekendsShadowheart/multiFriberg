const TEAM_ALIASES = new Map(
  [
    "BC.Game",
    "bc.game",
    "BCGame",
    "BC Game",
    "BC.Game Esports"
  ].map((name) => [
    String(name).toLocaleLowerCase().replace(/[^a-z0-9]/g, ""),
    "BC.Game Esports"
  ])
);

export function rawTeamKey(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function canonicalTeamName(value) {
  const name = String(value || "").trim();
  if (!name) return null;
  return TEAM_ALIASES.get(rawTeamKey(name)) || name;
}

export function canonicalTeamKey(value) {
  return rawTeamKey(canonicalTeamName(value));
}
