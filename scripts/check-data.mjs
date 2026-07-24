import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHINESE_COUNTRY_NAMES } from "../src/countries.js";
import { canonicalTeamName } from "../src/teams.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const document = JSON.parse(fs.readFileSync(path.join(root, "data", "players.json"), "utf8"));
const required = [
  "id",
  "handle",
  "birthDate",
  "nationality",
  "teamStatus",
  "role",
  "majorWins",
  "majorAppearances"
];
const ids = new Set();
const errors = [];
const allowedTeamStatuses = new Set([
  "active",
  "benched",
  "coach",
  "free_agent",
  "retired"
]);

for (const [index, player] of document.players.entries()) {
  if (!player.id || ids.has(player.id)) errors.push(`record ${index}: duplicate/missing id`);
  ids.add(player.id);
  if (!player.playable) continue;
  for (const field of required) {
    if (player[field] === null || player[field] === undefined || player[field] === "") {
      errors.push(`${player.id}: missing ${field}`);
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(player.birthDate)) {
    errors.push(`${player.id}: invalid birthDate`);
  }
  if (!["步枪手", "狙击手", "教练"].includes(player.role)) {
    errors.push(`${player.id}: invalid role`);
  }
  if (!allowedTeamStatuses.has(player.teamStatus)) {
    errors.push(`${player.id}: invalid teamStatus`);
  }
  if (!CHINESE_COUNTRY_NAMES.has(player.nationality)) {
    errors.push(`${player.id}: nationality is not normalized Chinese`);
  }
  if (player.majorWins < 0 || player.majorAppearances < 0) {
    errors.push(`${player.id}: negative Major count`);
  }
  if (player.majorWins > player.majorAppearances) {
    errors.push(`${player.id}: Major wins exceed appearances`);
  }
  if (player.team && canonicalTeamName(player.team) !== player.team) {
    errors.push(`${player.id}: current team name is not canonical`);
  }
  for (const entry of player.teamHistory || []) {
    if (canonicalTeamName(entry.team) !== entry.team) {
      errors.push(`${player.id}: team history name is not canonical`);
      break;
    }
  }
  const normalizeTeam = (value) =>
    String(value || "").toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
  const currentEntries = (player.teamHistory || []).filter((entry) => !entry.to);
  const teamKey = normalizeTeam(player.team);
  const currentTeamEntry = [...currentEntries].reverse().find((entry) => {
    if (!player.team) return true;
    const entryKey = normalizeTeam(entry.team);
    return Boolean(
      entryKey &&
        teamKey &&
        (entryKey === teamKey ||
          entryKey.includes(teamKey) ||
          teamKey.includes(entryKey))
    );
  });
  if (
    (/inactive|benched/i.test(currentTeamEntry?.status || "") ||
      (!currentTeamEntry &&
        currentEntries.length > 0 &&
        currentEntries.every((entry) =>
          /inactive|benched/i.test(entry.status || "")
        ))) &&
    player.teamStatus !== "retired" &&
    player.teamStatus !== "benched"
  ) {
    errors.push(`${player.id}: current inactive team history is not benched`);
  }
}

if (document.meta.totalRecords !== document.players.length) {
  errors.push("meta.totalRecords does not match player count");
}
if (
  document.meta.playableRecords !==
  document.players.filter((player) => player.playable).length
) {
  errors.push("meta.playableRecords does not match playable count");
}

const zonic = document.players.find((player) => player.id === "zonic");
if (!zonic || zonic.majorWins !== 6 || zonic.majorAppearances !== 16) {
  errors.push("zonic: expected 6 Major wins and 16 Major appearances as coach");
}
const nota = document.players.find(
  (player) => player.id === "nota" && player.handle.toLocaleLowerCase() === "nota"
);
if (!nota || nota.teamStatus !== "benched") {
  errors.push("nota: expected current inactive status to map to benched");
}

if (errors.length) {
  console.error(errors.slice(0, 50).join("\n"));
  console.error(`${errors.length} data errors`);
  process.exit(1);
}

console.log(
  `Data OK: ${document.players.length} total, ${
    document.players.filter((player) => player.playable).length
  } playable; difficulty pools ${JSON.stringify(document.meta.difficultyRecords)}`
);
