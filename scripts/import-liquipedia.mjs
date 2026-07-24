import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { translateCountry } from "../src/countries.js";
import {
  canonicalTeamKey,
  canonicalTeamName,
  rawTeamKey
} from "../src/teams.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const dataDir = path.join(root, "data");
const cacheDir = path.join(dataDir, ".import-cache");
const outputPath = path.join(dataDir, "players.json");
const overridesPath = path.join(dataDir, "player-overrides.json");
const API_URL = "https://liquipedia.net/counterstrike/api.php";
const userAgent =
  process.env.LIQUIPEDIA_USER_AGENT ||
  "weekends/1.0 (local data import; set LIQUIPEDIA_USER_AGENT with contact details)";
const refreshCache = process.env.LIQUIPEDIA_REFRESH === "1";
const delayMs = Math.max(
  2000,
  Number(process.env.LIQUIPEDIA_REQUEST_DELAY_MS || 2100)
);

let lastRequestAt = 0;

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function cacheKey(params) {
  return crypto.createHash("sha1").update(params.toString()).digest("hex");
}

async function api(params, { cache = true } = {}) {
  const query = new URLSearchParams({
    format: "json",
    formatversion: "2",
    ...params
  });
  const cachePath = path.join(cacheDir, `${cacheKey(query)}.json`);
  if (cache && !refreshCache) {
    try {
      return JSON.parse(await fs.readFile(cachePath, "utf8"));
    } catch {
      // A cache miss falls through to the rate-limited API call.
    }
  }

  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const waitFor = delayMs - (Date.now() - lastRequestAt);
    if (waitFor > 0) await sleep(waitFor);
    lastRequestAt = Date.now();
    try {
      const response = await fetch(`${API_URL}?${query}`, {
        headers: {
          "Accept-Encoding": "gzip",
          "User-Agent": userAgent
        },
        signal: AbortSignal.timeout(45_000)
      });
      if (!response.ok) {
        const error = new Error(
          `Liquipedia API ${response.status}: ${await response.text()}`
        );
        if (response.status < 500 && response.status !== 429) throw error;
        lastError = error;
      } else {
        const document = await response.json();
        if (document.error) throw new Error(document.error.info || "Liquipedia API error");
        if (cache) await fs.writeFile(cachePath, JSON.stringify(document));
        return document;
      }
    } catch (error) {
      lastError = error;
      if (error.message?.startsWith("Liquipedia API 4")) throw error;
    }
    console.warn(`\nAPI request failed (attempt ${attempt}/4); retrying...`);
    await sleep(attempt * 3000);
  }
  throw lastError;
}

function normalizeKey(value) {
  return rawTeamKey(value);
}

function normalizeMajorKey(value) {
  return normalizeKey(value).replaceAll("0", "o").replaceAll("1", "i");
}

function slugify(value) {
  return (
    String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || crypto.randomUUID()
  );
}

function stripWiki(value) {
  return String(value || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\[\[(?:[^|\]]+\|)?([^\]]+)\]\]/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/'''?/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/\{\{(?:flag|country)\|([^}]+)\}\}/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractInfobox(wikitext) {
  const start = wikitext.search(/\{\{Infobox player\b/i);
  if (start < 0) return "";
  let depth = 0;
  for (let index = start; index < wikitext.length - 1; index += 1) {
    const pair = wikitext.slice(index, index + 2);
    if (pair === "{{") {
      depth += 1;
      index += 1;
    } else if (pair === "}}") {
      depth -= 1;
      index += 1;
      if (depth === 0) return wikitext.slice(start, index + 1);
    }
  }
  return "";
}

function extractTemplates(wikitext, templateName) {
  const templates = [];
  const source = String(wikitext || "");
  const lowerSource = source.toLocaleLowerCase();
  const needle = `{{${templateName.toLocaleLowerCase()}`;
  let searchFrom = 0;

  while (searchFrom < source.length) {
    const start = lowerSource.indexOf(needle, searchFrom);
    if (start < 0) break;
    const boundary = lowerSource[start + needle.length];
    if (boundary && !/[\s|}]/.test(boundary)) {
      searchFrom = start + needle.length;
      continue;
    }

    let depth = 0;
    let end = -1;
    for (let index = start; index < source.length - 1; index += 1) {
      const pair = source.slice(index, index + 2);
      if (pair === "{{") {
        depth += 1;
        index += 1;
      } else if (pair === "}}") {
        depth -= 1;
        index += 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    if (end < 0) break;
    templates.push(source.slice(start, end + 1));
    searchFrom = end + 1;
  }
  return templates;
}

function splitTemplateArguments(template) {
  const inner = String(template || "").replace(/^\{\{|\}\}$/g, "");
  const parts = [];
  let current = "";
  let templateDepth = 0;
  let linkDepth = 0;

  for (let index = 0; index < inner.length; index += 1) {
    const pair = inner.slice(index, index + 2);
    if (pair === "{{") {
      templateDepth += 1;
      current += pair;
      index += 1;
    } else if (pair === "}}") {
      templateDepth -= 1;
      current += pair;
      index += 1;
    } else if (pair === "[[") {
      linkDepth += 1;
      current += pair;
      index += 1;
    } else if (pair === "]]") {
      linkDepth -= 1;
      current += pair;
      index += 1;
    } else if (inner[index] === "|" && templateDepth === 0 && linkDepth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += inner[index];
    }
  }
  parts.push(current.trim());
  return parts;
}

function parseTemplate(template) {
  const [name = "", ...parts] = splitTemplateArguments(template);
  const positional = [];
  const named = {};
  for (const part of parts) {
    const match = part.match(/^([a-zA-Z0-9_]+)\s*=([\s\S]*)$/);
    if (match) named[match[1].toLocaleLowerCase()] = match[2].trim();
    else if (part) positional.push(part);
  }
  return { name: name.trim(), positional, named };
}

function parseInfobox(wikitext) {
  const infobox = extractInfobox(wikitext);
  const fields = {};
  const fieldPattern = /^\|([a-zA-Z0-9_]+)\s*=\s*([\s\S]*?)(?=^\|[a-zA-Z0-9_]+\s*=|^\}\})/gm;
  for (const match of infobox.matchAll(fieldPattern)) fields[match[1]] = match[2].trim();
  return fields;
}

function parseTeamHistory(rawValue) {
  const history = [];
  for (const template of extractTemplates(rawValue, "TH")) {
    const { positional, named } = parseTemplate(template);
    const range = stripWiki(positional[0]);
    const [from = null, to = null] = range.split(/\s+[–—-]\s+/);
    const linkedTeam = stripWiki(named.link);
    history.push({
      team: canonicalTeamName(linkedTeam || stripWiki(positional[1])),
      from: from?.replace(/\?+/g, "01") || null,
      to: /present/i.test(to || "") ? null : to?.replace(/\?+/g, "01") || null,
      status:
        positional
          .slice(2)
          .map(stripWiki)
          .filter(Boolean)
          .join(" · ") || null
    });
  }
  return history.filter((entry) => entry.team);
}

function parseBirthDate(rawValue) {
  const value = stripWiki(rawValue);
  const direct = value.match(/\b(19|20)\d{2}-\d{1,2}-\d{1,2}\b/);
  if (direct) {
    const [year, month, day] = direct[0].split("-").map(Number);
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  const template = rawValue?.match(
    /\{\{Birth date and age\|(\d{4})\|(\d{1,2})\|(\d{1,2})/i
  );
  if (!template) return null;
  return `${template[1]}-${template[2].padStart(2, "0")}-${template[3].padStart(2, "0")}`;
}

function mapRole(fields) {
  const roles = stripWiki(fields.roles || fields.role || "").toLocaleLowerCase();
  const status = stripWiki(fields.status || "").toLocaleLowerCase();
  if (roles.includes("coach") || status.includes("coach")) return "教练";
  if (roles.includes("awp") || roles.includes("sniper")) return "狙击手";
  return "步枪手";
}

function mapTeamStatus(fields, team, teamHistory) {
  const status = stripWiki(fields.status || "").toLocaleLowerCase();
  if (status.includes("retired")) return "retired";
  const currentEntries = teamHistory.filter((entry) => !entry.to);
  const teamKey = canonicalTeamKey(team);
  const matchingCurrentEntry = [...currentEntries].reverse().find((entry) => {
    if (!team) return true;
    const entryKey = canonicalTeamKey(entry.team);
    return Boolean(
      entryKey &&
        teamKey &&
        (entryKey === teamKey ||
          entryKey.includes(teamKey) ||
          teamKey.includes(entryKey))
    );
  });
  const currentTeamStatus = String(matchingCurrentEntry?.status || "").toLocaleLowerCase();
  if (currentTeamStatus.includes("inactive") || currentTeamStatus.includes("benched")) {
    return "benched";
  }
  if (
    !matchingCurrentEntry &&
    currentEntries.length &&
    currentEntries.every((entry) => /inactive|benched/i.test(entry.status || ""))
  ) {
    return "benched";
  }
  if (status.includes("inactive") || status.includes("benched")) return "benched";
  const roles = stripWiki(fields.roles || fields.role || "").toLocaleLowerCase();
  if (roles.includes("coach") || status.includes("coach")) return "coach";
  return team ? "active" : "free_agent";
}

function parsePlayerTemplate(template) {
  const parts = template
    .replace(/^\{\{player\||\}\}$/gi, "")
    .split("|")
    .map((part) => part.trim());
  const positional = parts.filter((part) => part && !part.includes("="));
  return positional.at(-1) || "";
}

function parseMajorDatabase(wikitext) {
  const stats = new Map();
  const blockPattern =
    /!\s+colspan="2"[^|]*\|\s*\{\{player\|([^}]+)\}\}([\s\S]*?)(?=\n\s*\|\}\s*\n)/gi;
  for (const match of wikitext.matchAll(blockPattern)) {
    const handle = parsePlayerTemplate(`{{player|${match[1]}}}`);
    if (!handle) continue;
    const eventRows = [...match[2].matchAll(/\|- data-filter-group="major-players-filters"/g)];
    const wins = [...match[2].matchAll(/\{\{Placement\|1\}\}/gi)];
    stats.set(normalizeMajorKey(handle), {
      majorAppearances: eventRows.length,
      majorWins: wins.length
    });
  }
  return stats;
}

function normalizePageTitle(value) {
  return String(value || "")
    .replaceAll("_", " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}

function parseMajorEvents(wikitext) {
  const events = new Map();
  const blockPattern =
    /!\s+colspan="2"[^|]*\|\s*\{\{player\|([^}]+)\}\}([\s\S]*?)(?=\n\s*\|\}\s*\n)/gi;
  for (const match of wikitext.matchAll(blockPattern)) {
    const handle = parsePlayerTemplate(`{{player|${match[1]}}}`);
    if (!handle) continue;
    const handleKey = normalizeMajorKey(handle);
    const rowPattern =
      /\|- data-filter-group="major-players-filters"[^\n]*\n\s*\|\s*([^\n]*?)\s*\|\|\s*([^\n]*)/gi;
    for (const row of match[2].matchAll(rowPattern)) {
      const link = row[1].match(/\[\[([^|\]#]+)(?:#[^|\]]*)?(?:\|[^\]]*)?\]\]/);
      if (!link) continue;
      const title = link[1].trim();
      const key = normalizePageTitle(title);
      const event = events.get(key) || {
        title: title.replaceAll("_", " "),
        date: null,
        players: new Set(),
        winners: new Set(),
        winningRosterPlayers: new Set()
      };
      event.players.add(handleKey);
      const teamPart = extractTemplates(row[1], "TeamPart")[0];
      const teamPartArguments = teamPart ? parseTemplate(teamPart).positional : [];
      if (!event.date && /^\d{4}-\d{2}-\d{2}$/.test(teamPartArguments[1] || "")) {
        event.date = teamPartArguments[1];
      }
      if (/\{\{Placement\|1(?:\||\})/i.test(row[2])) event.winners.add(handleKey);
      events.set(key, event);
    }
  }
  return events;
}

function parseMajorMvpWinners(wikitext) {
  const winners = new Map();
  const section =
    wikitext
      .split(/===HLTV\s+Major MVP Awards===/i)[1]
      ?.split(/\n===/)[0] || "";
  const rowPattern =
    /\[\[([^|\]#]+)(?:#[^|\]]*)?\|[^\]]+\]\][^\n]*\|\|\s*\{\{player\|([^}]+)\}\}/gi;
  for (const match of section.matchAll(rowPattern)) {
    const handle = parsePlayerTemplate(`{{player|${match[2]}}}`);
    if (handle) winners.set(normalizePageTitle(match[1]), normalizeMajorKey(handle));
  }
  return winners;
}

function cleanTemplateValue(value) {
  const nestedPlayer = extractTemplates(value, "player")[0];
  if (nestedPlayer) return parsePlayerTemplate(nestedPlayer);
  return stripWiki(value)
    .replace(/\{\{[^{}]+\}\}/g, "")
    .trim();
}

function parseTournamentRosters(wikitext) {
  const rosters = [];

  for (const template of extractTemplates(wikitext, "TeamCard")) {
    const { named } = parseTemplate(template);
    const players = Object.entries(named)
      .filter(([key]) => /^(?:p|s)\d+$/.test(key))
      .map(([, value]) => cleanTemplateValue(value))
      .filter(Boolean);
    const coaches = Object.entries(named)
      .filter(([key]) => /^(?:c|c\d+|coach|coach\d+)$/.test(key))
      .map(([, value]) => cleanTemplateValue(value))
      .filter(Boolean);
    if (players.length || coaches.length) {
      rosters.push({
        team: cleanTemplateValue(named.team),
        players,
        coaches
      });
    }
  }

  for (const template of extractTemplates(wikitext, "Opponent")) {
    const opponent = parseTemplate(template);
    const players = [];
    const coaches = [];
    for (const personTemplate of extractTemplates(template, "Person")) {
      const person = parseTemplate(personTemplate);
      const handle = cleanTemplateValue(person.positional[0]);
      if (!handle) continue;
      if (String(person.named.role || "").toLocaleLowerCase() === "coach") {
        coaches.push(handle);
      } else {
        players.push(handle);
      }
    }
    if (players.length || coaches.length) {
      rosters.push({
        team: cleanTemplateValue(opponent.positional[0]),
        players,
        coaches
      });
    }
  }

  return rosters;
}

function parseCoachMajorStats(eventPages, majorEvents) {
  const stats = new Map();
  for (const page of eventPages) {
    const event = majorEvents.get(normalizePageTitle(page.title));
    if (!event) continue;
    const seenCoaches = new Set();
    const rosters = parseTournamentRosters(page.wikitext);
    for (const roster of rosters) {
      const isWinner = roster.players.some((handle) =>
        event.winners.has(normalizeMajorKey(handle))
      );
      if (isWinner) {
        for (const handle of roster.players) {
          event.winningRosterPlayers.add(normalizeMajorKey(handle));
        }
      }
      for (const coach of roster.coaches) {
        const key = normalizeMajorKey(coach);
        if (!key || seenCoaches.has(key)) continue;
        seenCoaches.add(key);
        const current = stats.get(key) || { majorAppearances: 0, majorWins: 0 };
        current.majorAppearances += 1;
        if (isWinner) current.majorWins += 1;
        current.events ||= new Set();
        current.events.add(normalizePageTitle(page.title));
        stats.set(key, current);
      }
    }
  }
  return stats;
}

function wasCoachAt(teamHistory, date) {
  if (!date) return false;
  return teamHistory.some(
    (entry) =>
      /coach/i.test(entry.status || "") &&
      (!entry.from || entry.from <= date) &&
      (!entry.to || entry.to >= date)
  );
}

function statsForCoach(handle, teamHistory, coachMajorStats, majorEvents) {
  const key = normalizeMajorKey(handle);
  const source = coachMajorStats.get(key);
  const stats = {
    majorAppearances: source?.majorAppearances || 0,
    majorWins: source?.majorWins || 0
  };
  const countedEvents = new Set(source?.events || []);
  for (const [eventKey, event] of majorEvents) {
    if (
      countedEvents.has(eventKey) ||
      !event.players.has(key) ||
      !wasCoachAt(teamHistory, event.date)
    ) {
      continue;
    }
    stats.majorAppearances += 1;
    if (event.winningRosterPlayers.has(key)) stats.majorWins += 1;
    countedEvents.add(eventKey);
  }
  return stats;
}

function parseMajorWinners(wikitext) {
  const winners = new Map();
  const section = wikitext.split("===Titles Won per Player===")[1]?.split("\n===")[0] || "";
  const rowPattern =
    /\|\{\{player\|([^}]+)\}\}\s*\n\|class="bg-first" align=center\|'''(\d+)'''/gi;
  for (const match of section.matchAll(rowPattern)) {
    const handle = parsePlayerTemplate(`{{player|${match[1]}}}`);
    if (handle) winners.set(normalizeMajorKey(handle), Number(match[2]));
  }
  return winners;
}

async function fetchAllPersonPages() {
  const pagesById = new Map();
  for (const category of ["Players", "Coaches"]) {
    let continuation = {};
    do {
      const document = await api({
        action: "query",
        list: "categorymembers",
        cmtitle: `Category:${category}`,
        cmnamespace: "0",
        cmlimit: "max",
        ...continuation
      });
      for (const page of document.query.categorymembers) {
        pagesById.set(page.pageid, page);
      }
      continuation = document.continue
        ? { cmcontinue: document.continue.cmcontinue, continue: document.continue.continue }
        : null;
      process.stdout.write(
        `\rDiscovered ${pagesById.size} unique player/coach pages`
      );
    } while (continuation);
  }
  process.stdout.write("\n");
  return [...pagesById.values()];
}

async function fetchWikitextBatch(titles) {
  const document = await api({
    action: "query",
    prop: "revisions",
    titles: titles.join("|"),
    rvprop: "content",
    rvslots: "main"
  });
  return document.query.pages.map((page) => ({
    pageid: page.pageid,
    title: page.title,
    wikitext: page.revisions?.[0]?.slots?.main?.content || ""
  }));
}

function buildPlayer(page, majorStats, coachMajorStats, majorEvents) {
  const fields = parseInfobox(page.wikitext);
  const handle = stripWiki(fields.id) || page.title;
  const team = canonicalTeamName(stripWiki(fields.team));
  const birthDate = parseBirthDate(fields.birth_date);
  const rawNationality = stripWiki(fields.country || fields.nationality) || null;
  const nationality = translateCountry(rawNationality);
  const role = mapRole(fields);
  const teamHistory = parseTeamHistory(fields.team_history);
  const stats =
    (role === "教练"
      ? statsForCoach(
          coachMajorStats.has(normalizeMajorKey(handle)) ? handle : page.title,
          teamHistory,
          coachMajorStats,
          majorEvents
        )
      : majorStats.get(normalizeMajorKey(handle)) ||
        majorStats.get(normalizeMajorKey(page.title))) ||
    { majorWins: 0, majorAppearances: 0 };
  const player = {
    id: slugify(handle),
    handle,
    aliases: [...new Set([page.title, handle].filter((value) => value !== handle))],
    realName: stripWiki(fields.romanized_name || fields.name),
    birthDate,
    nationality,
    team,
    teamStatus: mapTeamStatus(fields, team, teamHistory),
    role,
    majorWins: stats.majorWins,
    majorAppearances: stats.majorAppearances,
    teamHistory,
    source: {
      name: "Liquipedia",
      url: `https://liquipedia.net/counterstrike/${encodeURIComponent(
        page.title.replaceAll(" ", "_")
      )}`,
      pageId: page.pageid
    }
  };
  player.playable = Boolean(player.handle && player.birthDate && player.nationality);
  return player;
}

function mergeOverrides(players, overrides) {
  const byId = new Map(players.map((player) => [player.id, player]));
  for (const override of overrides) {
    const current =
      byId.get(override.id) ||
      players.find((player) => normalizeKey(player.handle) === normalizeKey(override.handle));
    if (current) {
      Object.assign(current, override, {
        source: override.source || current.source,
        teamHistory: override.teamHistory || current.teamHistory
      });
    } else {
      players.push({ playable: true, aliases: [], teamHistory: [], ...override });
    }
  }
  return players;
}

async function main() {
  await fs.mkdir(cacheDir, { recursive: true });
  const majorDocument = await api({
    action: "query",
    prop: "revisions",
    titles: "Majors/Player Database",
    rvprop: "content",
    rvslots: "main"
  });
  const majorWikitext =
    majorDocument.query.pages[0]?.revisions?.[0]?.slots?.main?.content || "";
  const majorStats = parseMajorDatabase(majorWikitext);
  const majorEvents = parseMajorEvents(majorWikitext);
  const winnersDocument = await api({
    action: "query",
    prop: "revisions",
    titles: "Majors/Player Statistics",
    rvprop: "content",
    rvslots: "main"
  });
  const winnersWikitext =
    winnersDocument.query.pages[0]?.revisions?.[0]?.slots?.main?.content || "";
  const majorWinners = parseMajorWinners(winnersWikitext);
  const majorMvpWinners = parseMajorMvpWinners(winnersWikitext);
  for (const [eventKey, winner] of majorMvpWinners) {
    majorEvents.get(eventKey)?.winners.add(winner);
  }
  for (const [handle, wins] of majorWinners) {
    const current = majorStats.get(handle) || { majorAppearances: 0, majorWins: 0 };
    majorStats.set(handle, { ...current, majorWins: wins });
  }
  console.log(
    `Parsed Major records for ${majorStats.size} players (${majorWinners.size} champions)`
  );
  const eventPages = await fetchWikitextBatch(
    [...majorEvents.values()].map((event) => event.title)
  );
  const coachMajorStats = parseCoachMajorStats(eventPages, majorEvents);
  console.log(
    `Parsed Major records for ${coachMajorStats.size} coaches across ${eventPages.length} events`
  );

  const pageReferences = await fetchAllPersonPages();
  const pages = [];
  const batchSize = 50;
  for (let index = 0; index < pageReferences.length; index += batchSize) {
    const batch = pageReferences.slice(index, index + batchSize);
    pages.push(...(await fetchWikitextBatch(batch.map((page) => page.title))));
    process.stdout.write(
      `\rFetched ${Math.min(index + batchSize, pageReferences.length)}/${pageReferences.length} profiles`
    );
  }
  process.stdout.write("\n");

  const overrides = JSON.parse(await fs.readFile(overridesPath, "utf8")).players;
  const players = mergeOverrides(
    pages.map((page) => buildPlayer(page, majorStats, coachMajorStats, majorEvents)),
    overrides
  )
    .filter((player) => player.handle)
    .sort((a, b) => a.handle.localeCompare(b.handle, "en", { sensitivity: "base" }));

  const seenIds = new Set();
  for (const player of players) {
    if (seenIds.has(player.id)) player.id = `${player.id}-${player.source?.pageId || crypto.randomUUID()}`;
    seenIds.add(player.id);
  }

  const document = {
    meta: {
      updatedAt: new Date().toISOString(),
      source: "Liquipedia Counter-Strike Wiki via the official MediaWiki API",
      sourceUrl: "https://liquipedia.net/counterstrike/Main_Page",
      majorSourceUrl: "https://liquipedia.net/counterstrike/Majors/Player_Database",
      license: "CC-BY-SA 3.0",
      attribution: "Player facts adapted from Liquipedia contributors.",
      totalRecords: players.length,
      playableRecords: players.filter((player) => player.playable).length,
      difficultyRecords: {
        hard: players.filter((player) => player.playable).length,
        medium: players.filter(
          (player) => player.playable && Number(player.majorAppearances || 0) >= 1
        ).length,
        easy: players.filter(
          (player) =>
            player.playable &&
            Number(player.majorAppearances || 0) >= 2 &&
            !["retired", "benched"].includes(player.teamStatus)
        ).length,
        baby: players.filter(
          (player) => player.playable && Number(player.majorWins || 0) >= 1
        ).length
      },
      notes:
        "Age is calculated at runtime from birthDate. Records without a published birth date remain searchable in the data file but are excluded from the answer pool."
    },
    players
  };
  await fs.writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`);
  console.log(
    `Wrote ${document.meta.totalRecords} records (${document.meta.playableRecords} playable) to ${outputPath}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

export const __internals = {
  buildPlayer,
  mapTeamStatus,
  parseCoachMajorStats,
  parseMajorDatabase,
  parseMajorEvents,
  parseMajorMvpWinners,
  parseInfobox,
  parseTeamHistory,
  parseTournamentRosters,
  statsForCoach,
  stripWiki,
  translateCountry
};
