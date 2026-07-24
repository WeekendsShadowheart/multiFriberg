import crypto from "node:crypto";
import { countryRegion } from "./countries.js";
import { canonicalTeamKey, canonicalTeamName } from "./teams.js";

export const ALLOWED_BEST_OF = new Set([3, 5, 7]);
export const MAX_PLAYERS = 6;
export const MAX_SPECTATORS = 32;
export const MIN_PLAYERS = 2;
export const MAX_GUESSES = 8;
export const ROUND_SECONDS = 90;
export const MIN_ROUND_SECONDS = 15;
export const MAX_ROUND_SECONDS = 600;
export const ROUND_REVEAL_SECONDS = 6;
export const EMPTY_ROOM_GRACE_MS = 3 * 60 * 1000;
export const BOT_FINAL_WINDOW_MS = 10 * 1000;
export const COACH_ANSWER_RATE = 0.1;
export const GAME_DIFFICULTIES = Object.freeze({
  hard: { label: "高难" },
  medium: { label: "中难" },
  easy: { label: "简单" },
  baby: { label: "宝宝难度" }
});
export const BOT_DIFFICULTIES = Object.freeze({
  dank1ng_bot: {
    name: "dank1ng_bot",
    level: "低",
    strategy: "random"
  },
  advent_bot: {
    name: "advent_bot",
    level: "中",
    strategy: "staged",
    randomGuesses: 7,
    deductionGuesses: 1,
    finalWindowMs: 10 * 1000
  },
  "玩机器_bot": {
    name: "玩机器_bot",
    level: "高",
    strategy: "staged",
    randomGuesses: 5,
    deductionGuesses: 3,
    finalWindowMs: 15 * 1000
  }
});

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PLAYER_COLORS = [
  "#f5c451",
  "#42d3ba",
  "#ff6b5f",
  "#68a9ff",
  "#b98cff",
  "#ff9f43"
];
const BOT_GUESS_DELAY_MIN_MS = 5_000;
const BOT_GUESS_DELAY_RANGE_MS = 7_000;
const COMPARISON_FIELDS = [
  "team",
  "nationality",
  "age",
  "role",
  "majorWins",
  "majorAppearances"
];

const BOT_STRATEGIES = {
  random({ players, guessedPlayerIds, random }) {
    const available = players.filter((player) => !guessedPlayerIds.has(player.id));
    return available[Math.floor(random() * available.length)] || null;
  },
  deduction({ players, playersById, guesses, guessedPlayerIds, random, now }) {
    const constraints = guesses
      .map((guess) => ({
        player: playersById.get(guess.playerId),
        comparison: guess.comparison
      }))
      .filter((guess) => guess.player && guess.comparison);
    const candidates = players.filter(
      (candidate) =>
        !guessedPlayerIds.has(candidate.id) &&
        constraints.every(({ player, comparison }) =>
          comparisonsMatch(comparePlayers(player, candidate, now), comparison)
        )
    );
    const available = candidates.length
      ? candidates
      : players.filter((player) => !guessedPlayerIds.has(player.id));
    return chooseInformativeCandidate(available, random, now);
  }
};

const GAME_DIFFICULTY_FILTERS = {
  hard: () => true,
  medium: (player) => Number(player.majorAppearances || 0) >= 1,
  easy: (player) =>
    Number(player.majorAppearances || 0) >= 2 &&
    !["retired", "benched"].includes(player.teamStatus),
  baby: (player) => Number(player.majorWins || 0) >= 1
};

function nationalityRegion(nationality) {
  return countryRegion(nationality);
}

function cleanName(value) {
  return String(value ?? "")
    .replace(/[<>&"'`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 18);
}

function createPasswordRecord(value) {
  const password = String(value ?? "");
  if (!password) return null;
  if (password.length < 4 || password.length > 32) {
    throw new Error("房间密码长度需要为 4–32 个字符");
  }
  const salt = crypto.randomBytes(16);
  return {
    salt: salt.toString("hex"),
    hash: crypto.scryptSync(password, salt, 32).toString("hex")
  };
}

function verifyPassword(value, record) {
  if (!record) return true;
  const password = String(value ?? "");
  if (!password) return false;
  const expected = Buffer.from(record.hash, "hex");
  const actual = crypto.scryptSync(
    password,
    Buffer.from(record.salt, "hex"),
    expected.length
  );
  return crypto.timingSafeEqual(expected, actual);
}

function normalizeRoomCode(value) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 6);
}

function normalizeRoundSeconds(value) {
  const seconds = Number(value);
  if (
    !Number.isInteger(seconds) ||
    seconds < MIN_ROUND_SECONDS ||
    seconds > MAX_ROUND_SECONDS
  ) {
    throw new Error(
      `单局时长必须是 ${MIN_ROUND_SECONDS}–${MAX_ROUND_SECONDS} 秒的整数`
    );
  }
  return seconds;
}

function calculateAge(birthDate, now = new Date()) {
  const birth = new Date(`${birthDate}T00:00:00Z`);
  if (Number.isNaN(birth.getTime())) return null;
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const beforeBirthday =
    now.getUTCMonth() < birth.getUTCMonth() ||
    (now.getUTCMonth() === birth.getUTCMonth() &&
      now.getUTCDate() < birth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

export function publicPlayer(player, now = new Date()) {
  const hasCurrentTeam = !["retired", "free_agent"].includes(
    player.teamStatus
  );
  return {
    id: player.id,
    handle: player.handle,
    realName: player.realName || "",
    team: hasCurrentTeam ? canonicalTeamName(player.team) : null,
    teamStatus: player.teamStatus || "free_agent",
    nationality: player.nationality,
    age: calculateAge(player.birthDate, now),
    role: player.role,
    majorWins: Number(player.majorWins || 0),
    majorAppearances: Number(player.majorAppearances || 0)
  };
}

function statusLabel(status) {
  return {
    retired: "已退役",
    benched: "已下放",
    coach: "自由教练",
    free_agent: "自由选手"
  }[status] || "无队伍";
}

function numericComparison(guess, target, closeThreshold) {
  if (guess === target) return { status: "correct", direction: null };
  return {
    status: Math.abs(guess - target) <= closeThreshold ? "close" : "wrong",
    direction: target > guess ? "up" : "down"
  };
}

function historicalTeams(player) {
  return new Set(
    (player.teamHistory || [])
      .map((item) => item.team)
      .filter(Boolean)
      .map(canonicalTeamKey)
  );
}

export function comparePlayers(guess, target, now = new Date()) {
  const guessAge = calculateAge(guess.birthDate, now);
  const targetAge = calculateAge(target.birthDate, now);
  const targetTeams = historicalTeams(target);
  const guessTeam = ["retired", "free_agent"].includes(guess.teamStatus)
    ? ""
    : canonicalTeamKey(guess.team);
  const targetTeam = ["retired", "free_agent"].includes(target.teamStatus)
    ? ""
    : canonicalTeamKey(target.team);
  const sameTeam = guessTeam && targetTeam
    ? guessTeam === targetTeam
    : !guessTeam &&
      !targetTeam &&
      (guess.teamStatus || "free_agent") ===
        (target.teamStatus || "free_agent");
  const targetPlayedForGuessTeam =
    Boolean(guessTeam) && targetTeams.has(guessTeam);
  const sameCountry = guess.nationality === target.nationality;
  const guessRegion = nationalityRegion(guess.nationality);
  const sameRegion =
    guessRegion && guessRegion === nationalityRegion(target.nationality);
  const sameRole = guess.role === target.role;
  const relatedPlayerRole =
    !sameRole && guess.role !== "教练" && target.role !== "教练";

  return {
    team: {
      status: sameTeam
        ? "correct"
        : targetPlayedForGuessTeam
          ? "close"
          : "wrong",
      direction: null
    },
    nationality: {
      status: sameCountry ? "correct" : sameRegion ? "close" : "wrong",
      direction: null
    },
    age:
      guessAge == null || targetAge == null
        ? { status: "wrong", direction: null }
        : numericComparison(guessAge, targetAge, 2),
    role: {
      status: sameRole ? "correct" : relatedPlayerRole ? "close" : "wrong",
      direction: null
    },
    majorWins: numericComparison(
      Number(guess.majorWins || 0),
      Number(target.majorWins || 0),
      1
    ),
    majorAppearances: numericComparison(
      Number(guess.majorAppearances || 0),
      Number(target.majorAppearances || 0),
      3
    )
  };
}

function comparisonsMatch(candidate, observed) {
  return COMPARISON_FIELDS.every(
    (field) =>
      candidate[field]?.status === observed[field]?.status &&
      candidate[field]?.direction === observed[field]?.direction
  );
}

function comparisonSignature(comparison) {
  return COMPARISON_FIELDS.map(
    (field) =>
      `${comparison[field]?.status || "wrong"}:${comparison[field]?.direction || ""}`
  ).join("|");
}

function sampleEvenly(items, limit) {
  if (items.length <= limit) return items;
  const step = items.length / limit;
  return Array.from(
    { length: limit },
    (_, index) => items[Math.floor((index + 0.5) * step)]
  );
}

function chooseInformativeCandidate(candidates, random, now) {
  if (!candidates.length) return null;
  if (candidates.length <= 2) {
    return candidates[Math.floor(random() * candidates.length)];
  }

  const possibleAnswers = sampleEvenly(candidates, 160);
  const probes = sampleEvenly(candidates, 48);
  let bestScore = Number.POSITIVE_INFINITY;
  let bestProbes = [];

  for (const probe of probes) {
    const partitions = new Map();
    for (const possibleAnswer of possibleAnswers) {
      const signature = comparisonSignature(
        comparePlayers(probe, possibleAnswer, now)
      );
      partitions.set(signature, (partitions.get(signature) || 0) + 1);
    }
    const score = [...partitions.values()].reduce(
      (total, size) => total + size * size,
      0
    );
    if (score < bestScore) {
      bestScore = score;
      bestProbes = [probe];
    } else if (score === bestScore) {
      bestProbes.push(probe);
    }
  }

  return bestProbes[Math.floor(random() * bestProbes.length)] || candidates[0];
}

function createRoomCode(existingCodes) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let code = "";
    for (let index = 0; index < 6; index += 1) {
      code += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
    }
    if (!existingCodes.has(code)) return code;
  }
  throw new Error("暂时无法创建房间，请重试");
}

function chooseSecret(players, previousSecretId = null, random = Math.random) {
  const pool = players.filter((player) => player.id !== previousSecretId);
  const index = Math.min(
    pool.length - 1,
    Math.max(0, Math.floor(random() * pool.length))
  );
  return pool[index] || players[0];
}

function shuffle(items, random = Math.random) {
  const shuffled = [...items];
  for (let index = 0; index < shuffled.length - 1; index += 1) {
    const remaining = shuffled.length - index;
    const offset = Math.min(
      remaining - 1,
      Math.max(0, Math.floor(random() * remaining))
    );
    const swapIndex = index + offset;
    [shuffled[index], shuffled[swapIndex]] = [
      shuffled[swapIndex],
      shuffled[index]
    ];
  }
  return shuffled;
}

function isCoach(player) {
  return player.role === "教练" || player.teamStatus === "coach";
}

function buildAnswerDeck(players, random = Math.random) {
  const competitors = shuffle(players.filter((player) => !isCoach(player)), random);
  const coaches = shuffle(players.filter(isCoach), random);
  if (!competitors.length) return coaches;

  const deck = [];
  const competitorsPerCoach = Math.round(
    (1 - COACH_ANSWER_RATE) / COACH_ANSWER_RATE
  );
  let coachIndex = 0;
  for (let index = 0; index < competitors.length; index += competitorsPerCoach) {
    const block = competitors.slice(index, index + competitorsPerCoach);
    if (block.length === competitorsPerCoach && coachIndex < coaches.length) {
      block.push(coaches[coachIndex]);
      coachIndex += 1;
      deck.push(...shuffle(block, random));
    } else {
      deck.push(...block);
    }
  }
  return deck;
}

export class GameManager {
  constructor(players, options = {}) {
    if (!Array.isArray(players) || players.length < 2) {
      throw new Error("至少需要两条可玩选手数据");
    }
    this.searchablePlayers = players.filter((player) => player.handle);
    this.players = this.searchablePlayers.filter(
      (player) => player.playable !== false
    );
    if (this.players.length < 2) {
      throw new Error("至少需要两条可玩选手数据");
    }
    this.playersById = new Map(
      this.searchablePlayers.map((player) => [player.id, player])
    );
    this.rooms = new Map();
    this.now = options.now || (() => Date.now());
    this.random = options.random || Math.random;
  }

  createRoom({
    sessionId,
    socketId,
    name,
    bestOf = 3,
    difficulty = "hard",
    roundSeconds = ROUND_SECONDS,
    password = ""
  }) {
    const playerName = cleanName(name);
    const parsedBestOf = Number(bestOf);
    const parsedRoundSeconds = normalizeRoundSeconds(roundSeconds);
    if (!sessionId || !socketId || playerName.length < 1) {
      throw new Error("请输入昵称");
    }
    if (!ALLOWED_BEST_OF.has(parsedBestOf)) {
      throw new Error("赛制只能选择 Bo3、Bo5 或 Bo7");
    }
    if (!GAME_DIFFICULTIES[difficulty]) {
      throw new Error("无效游戏难度");
    }

    const code = createRoomCode(this.rooms);
    const room = {
      code,
      hostSessionId: sessionId,
      password: createPasswordRecord(password),
      settings: {
        bestOf: parsedBestOf,
        winsNeeded: Math.floor(parsedBestOf / 2) + 1,
        maxGuesses: MAX_GUESSES,
        roundSeconds: parsedRoundSeconds,
        revealSeconds: ROUND_REVEAL_SECONDS,
        difficulty
      },
      phase: "lobby",
      roundNumber: 0,
      secretId: null,
      previousSecretId: null,
      answerDeck: [],
      answerDeckDifficulty: null,
      deadline: null,
      revealEndsAt: null,
      roundResult: null,
      seriesWinnerId: null,
      createdAt: this.now(),
      updatedAt: this.now(),
      noHumansSince: null,
      players: new Map(),
      spectators: new Map()
    };
    room.players.set(sessionId, this.createLobbyPlayer(sessionId, socketId, playerName, 0));
    this.rooms.set(code, room);
    return room;
  }

  joinRoom({ code, sessionId, socketId, name, password = "" }) {
    const room = this.getRoom(code);
    const existing = room.players.get(sessionId);
    if (existing) {
      existing.socketId = socketId;
      existing.connected = true;
      existing.name = cleanName(name) || existing.name;
      room.noHumansSince = null;
      room.updatedAt = this.now();
      return room;
    }
    const existingSpectator = room.spectators.get(sessionId);
    if (existingSpectator) {
      existingSpectator.socketId = socketId;
      existingSpectator.connected = true;
      existingSpectator.name = cleanName(name) || existingSpectator.name;
      room.noHumansSince = null;
      room.updatedAt = this.now();
      return room;
    }

    const playerName = cleanName(name);
    if (!playerName) throw new Error("请输入昵称");
    if (!verifyPassword(password, room.password)) {
      throw new Error("房间密码错误");
    }
    const duplicateName = [
      ...room.players.values(),
      ...room.spectators.values()
    ].some(
      (member) =>
        member.name.toLocaleLowerCase() === playerName.toLocaleLowerCase()
    );
    if (duplicateName) throw new Error("房间内昵称不能重复");

    if (room.phase === "lobby") {
      if (room.players.size >= MAX_PLAYERS) throw new Error("房间已满");
      room.players.set(
        sessionId,
        this.createLobbyPlayer(sessionId, socketId, playerName, room.players.size)
      );
    } else {
      if (room.spectators.size >= MAX_SPECTATORS) throw new Error("观战人数已满");
      room.spectators.set(sessionId, {
        id: sessionId,
        socketId,
        name: playerName,
        connected: true,
        joinedAt: this.now()
      });
    }
    room.noHumansSince = null;
    room.updatedAt = this.now();
    return room;
  }

  listJoinableRooms() {
    return [...this.rooms.values()]
      .filter(
        (room) =>
          room.phase !== "lobby" || room.players.size < MAX_PLAYERS
      )
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((room) => ({
        code: room.code,
        phase: room.phase,
        joinMode: room.phase === "lobby" ? "player" : "spectator",
        hasPassword: Boolean(room.password),
        hostName: room.players.get(room.hostSessionId)?.name || "房主离线",
        players: room.players.size,
        maxPlayers: MAX_PLAYERS,
        spectators: [...room.spectators.values()].filter(
          (spectator) => spectator.connected
        ).length,
        bestOf: room.settings.bestOf,
        difficulty: room.settings.difficulty,
        roundSeconds: room.settings.roundSeconds,
        roundNumber: room.roundNumber,
        createdAt: room.createdAt
      }));
  }

  createLobbyPlayer(sessionId, socketId, name, index) {
    return {
      id: sessionId,
      socketId,
      name,
      color: PLAYER_COLORS[index % PLAYER_COLORS.length],
      connected: true,
      wins: 0,
      attempts: 0,
      surrendered: false,
      guesses: [],
      guessedPlayerIds: new Set(),
      isBot: false,
      botDifficulty: null,
      botInstanceNumber: null,
      nextBotGuessAt: null
    };
  }

  addBot({ code, sessionId, difficulty }) {
    const room = this.getRoom(code);
    if (room.hostSessionId !== sessionId) throw new Error("仅房主可以添加机器人");
    if (room.phase !== "lobby") throw new Error("只能在等待区添加机器人");
    if (room.players.size >= MAX_PLAYERS) throw new Error("房间已满");
    const definition = BOT_DIFFICULTIES[difficulty];
    if (!definition) throw new Error("无效的机器人难度");
    const usedInstanceNumbers = new Set(
      [...room.players.values()]
        .filter((player) => player.botDifficulty === difficulty)
        .map((player) => player.botInstanceNumber || 1)
    );
    let instanceNumber = 1;
    while (usedInstanceNumbers.has(instanceNumber)) instanceNumber += 1;
    const botName =
      instanceNumber === 1
        ? definition.name
        : `${definition.name} #${instanceNumber}`;

    const botId = `bot:${crypto.randomUUID()}`;
    const bot = this.createLobbyPlayer(
      botId,
      null,
      botName,
      room.players.size
    );
    bot.isBot = true;
    bot.botDifficulty = difficulty;
    bot.botInstanceNumber = instanceNumber;
    bot.connected = true;
    room.players.set(botId, bot);
    room.updatedAt = this.now();
    return room;
  }

  removeBot({ code, sessionId, botId }) {
    const room = this.getRoom(code);
    if (room.hostSessionId !== sessionId) throw new Error("仅房主可以移除机器人");
    if (room.phase !== "lobby") throw new Error("只能在等待区移除机器人");
    const bot = room.players.get(botId);
    if (!bot?.isBot) throw new Error("找不到该机器人");
    room.players.delete(botId);
    room.updatedAt = this.now();
    return room;
  }

  getRoom(code) {
    const normalizedCode = normalizeRoomCode(code);
    const room = this.rooms.get(normalizedCode);
    if (!room) throw new Error("找不到该房间");
    return room;
  }

  getEligiblePlayers(difficulty = "hard") {
    const filter = GAME_DIFFICULTY_FILTERS[difficulty];
    if (!filter) throw new Error("无效游戏难度");
    return this.players.filter(filter);
  }

  getSearchablePlayers() {
    return this.searchablePlayers;
  }

  updateSettings({ code, sessionId, bestOf, difficulty, roundSeconds }) {
    const room = this.getRoom(code);
    if (room.hostSessionId !== sessionId) throw new Error("仅房主可以修改房间设置");
    if (room.phase !== "lobby") throw new Error("对局开始后不能修改房间设置");
    let changed = false;
    if (bestOf !== undefined) {
      const parsedBestOf = Number(bestOf);
      if (!ALLOWED_BEST_OF.has(parsedBestOf)) throw new Error("无效赛制");
      room.settings.bestOf = parsedBestOf;
      room.settings.winsNeeded = Math.floor(parsedBestOf / 2) + 1;
      changed = true;
    }
    if (difficulty !== undefined) {
      if (!GAME_DIFFICULTIES[difficulty]) throw new Error("无效游戏难度");
      room.settings.difficulty = difficulty;
      room.answerDeck = [];
      room.answerDeckDifficulty = null;
      changed = true;
    }
    if (roundSeconds !== undefined) {
      room.settings.roundSeconds = normalizeRoundSeconds(roundSeconds);
      changed = true;
    }
    if (!changed) throw new Error("没有可修改的设置");
    room.updatedAt = this.now();
    return room;
  }

  startSeries({ code, sessionId }) {
    const room = this.getRoom(code);
    if (room.hostSessionId !== sessionId) throw new Error("仅房主可以开始");
    if (room.phase !== "lobby" && room.phase !== "series-end") {
      throw new Error("当前不能开始新系列赛");
    }
    if (room.revealEndsAt && this.now() < room.revealEndsAt) {
      throw new Error("请等待答案揭晓结束");
    }
    const connectedPlayers = [...room.players.values()].filter((player) => player.connected);
    if (connectedPlayers.length < MIN_PLAYERS) throw new Error("至少需要 2 名在线玩家");
    for (const player of room.players.values()) player.wins = 0;
    room.roundNumber = 0;
    room.seriesWinnerId = null;
    return this.startRound(room);
  }

  nextRound({ code, sessionId }) {
    const room = this.getRoom(code);
    if (room.hostSessionId !== sessionId) throw new Error("仅房主可以开启下一局");
    if (room.phase !== "round-end") throw new Error("当前不能开启下一局");
    if (room.revealEndsAt && this.now() < room.revealEndsAt) {
      throw new Error("答案揭晓后将自动开始下一局");
    }
    return this.startRound(room);
  }

  startRound(room) {
    const difficulty = room.settings.difficulty || "hard";
    const answerPool = this.getEligiblePlayers(difficulty);
    if (!answerPool.length) throw new Error("该难度没有可用选手");
    if (
      room.answerDeckDifficulty !== difficulty ||
      room.answerDeck.length === 0
    ) {
      room.answerDeck = buildAnswerDeck(answerPool, this.random).map(
        (player) => player.id
      );
      room.answerDeckDifficulty = difficulty;
      if (
        room.answerDeck.length > 1 &&
        room.answerDeck[0] === room.previousSecretId
      ) {
        [room.answerDeck[0], room.answerDeck[1]] = [
          room.answerDeck[1],
          room.answerDeck[0]
        ];
      }
    }
    const secret = this.playersById.get(room.answerDeck.shift());
    if (!secret) throw new Error("无法生成本局答案");
    room.roundNumber += 1;
    room.phase = "playing";
    room.secretId = secret.id;
    room.previousSecretId = secret.id;
    room.deadline = this.now() + room.settings.roundSeconds * 1000;
    room.revealEndsAt = null;
    room.roundResult = null;
    for (const player of room.players.values()) {
      player.attempts = 0;
      player.surrendered = false;
      player.guesses = [];
      player.guessedPlayerIds = new Set();
      player.nextBotGuessAt = player.isBot
        ? this.nextBotGuessTime(room, player)
        : null;
    }
    room.updatedAt = this.now();
    return room;
  }

  submitGuess({ code, sessionId, playerId }) {
    const room = this.getRoom(code);
    if (room.phase !== "playing") throw new Error("本局已经结束");
    if (this.now() >= room.deadline) {
      this.endRound(room, null, "timeout");
      throw new Error("本局时间已到");
    }
    const roomPlayer = room.players.get(sessionId);
    if (!roomPlayer) {
      if (room.spectators.has(sessionId)) {
        throw new Error("观战玩家不能提交猜测");
      }
      throw new Error("你不在该房间");
    }
    if (!roomPlayer.connected) throw new Error("连接已断开");
    if (roomPlayer.surrendered) throw new Error("你已投降本局");
    if (roomPlayer.attempts >= room.settings.maxGuesses) throw new Error("你的机会已用完");
    const guessedPlayer = this.playersById.get(playerId);
    if (!guessedPlayer) throw new Error("选手不在数据库中");
    if (roomPlayer.guessedPlayerIds.has(playerId)) throw new Error("本局已经猜过该选手");

    const secret = this.playersById.get(room.secretId);
    const comparison = comparePlayers(guessedPlayer, secret, new Date(this.now()));
    const isCorrect = guessedPlayer.id === secret.id;
    roomPlayer.attempts += 1;
    roomPlayer.guessedPlayerIds.add(playerId);
    roomPlayer.guesses.unshift({
      id: crypto.randomUUID(),
      at: this.now(),
      playerId,
      player: publicPlayer(guessedPlayer, new Date(this.now())),
      comparison,
      isCorrect
    });
    room.updatedAt = this.now();

    if (isCorrect) {
      roomPlayer.wins += 1;
      this.endRound(room, sessionId, "correct");
    } else if (
      [...room.players.values()].every(
        (player) =>
          player.surrendered ||
          player.attempts >= room.settings.maxGuesses
      )
    ) {
      this.endRound(room, null, "exhausted");
    }
    return { room, isCorrect };
  }

  surrenderRound({ code, sessionId }) {
    const room = this.getRoom(code);
    if (room.phase !== "playing") throw new Error("本局已经结束");
    if (this.now() >= room.deadline) {
      this.endRound(room, null, "timeout");
      throw new Error("本局时间已到");
    }
    const roomPlayer = room.players.get(sessionId);
    if (!roomPlayer) {
      if (room.spectators.has(sessionId)) {
        throw new Error("观战玩家不能投降");
      }
      throw new Error("你不在该房间");
    }
    if (roomPlayer.isBot) throw new Error("机器人不能主动投降");
    if (!roomPlayer.connected) throw new Error("连接已断开");
    if (roomPlayer.surrendered) throw new Error("你已投降本局");

    roomPlayer.surrendered = true;
    roomPlayer.nextBotGuessAt = null;
    room.updatedAt = this.now();

    if (
      [...room.players.values()].every(
        (player) =>
          player.surrendered ||
          player.attempts >= room.settings.maxGuesses
      )
    ) {
      this.endRound(room, null, "exhausted");
    }
    return room;
  }

  endRound(room, winnerId, reason) {
    if (room.phase !== "playing") return room;
    room.deadline = null;
    room.revealEndsAt =
      this.now() + room.settings.revealSeconds * 1000;
    const answer = this.playersById.get(room.secretId);
    room.roundResult = {
      winnerId,
      reason,
      answer: publicPlayer(answer, new Date(this.now()))
    };
    const winner = winnerId ? room.players.get(winnerId) : null;
    if (winner && winner.wins >= room.settings.winsNeeded) {
      room.phase = "series-end";
      room.seriesWinnerId = winnerId;
    } else {
      room.phase = "round-end";
    }
    room.updatedAt = this.now();
    return room;
  }

  tick() {
    const changedRooms = new Set();
    const now = this.now();
    for (const [code, room] of this.rooms.entries()) {
      this.updateHumanPresence(room, now);
      if (
        room.noHumansSince !== null &&
        now - room.noHumansSince >= EMPTY_ROOM_GRACE_MS
      ) {
        this.rooms.delete(code);
        continue;
      }
      if (
        room.revealEndsAt &&
        now >= room.revealEndsAt &&
        (room.phase === "round-end" || room.phase === "series-end")
      ) {
        room.revealEndsAt = null;
        if (room.phase === "round-end") {
          this.startRound(room);
        } else {
          room.updatedAt = now;
        }
        changedRooms.add(room);
        continue;
      }
      if (room.phase === "playing" && now >= room.deadline) {
        this.endRound(room, null, "timeout");
        changedRooms.add(room);
        continue;
      }
      if (room.phase !== "playing") continue;

      for (const bot of room.players.values()) {
        if (
          !bot.isBot ||
          bot.surrendered ||
          bot.attempts >= this.botGuessLimit(room, bot) ||
          bot.nextBotGuessAt === null ||
          now < bot.nextBotGuessAt
        ) {
          continue;
        }
        const guessedPlayer = this.chooseBotGuess(room, bot);
        if (!guessedPlayer) {
          bot.nextBotGuessAt = null;
          continue;
        }
        this.submitGuess({
          code: room.code,
          sessionId: bot.id,
          playerId: guessedPlayer.id
        });
        changedRooms.add(room);
        if (room.phase !== "playing") break;
        bot.nextBotGuessAt = this.nextBotGuessTime(room, bot);
      }
    }
    return [...changedRooms];
  }

  chooseBotGuess(room, bot) {
    const definition = BOT_DIFFICULTIES[bot.botDifficulty];
    const strategyName =
      definition?.strategy === "staged"
        ? bot.attempts < definition.randomGuesses
          ? "random"
          : "deduction"
        : definition?.strategy;
    const strategy = BOT_STRATEGIES[strategyName] || BOT_STRATEGIES.random;
    return strategy({
      players: this.getEligiblePlayers(room.settings.difficulty),
      playersById: this.playersById,
      guesses: bot.guesses,
      guessedPlayerIds: bot.guessedPlayerIds,
      random: this.random,
      now: new Date(this.now())
    });
  }

  botGuessLimit(room, bot) {
    const definition = BOT_DIFFICULTIES[bot.botDifficulty];
    if (definition?.strategy !== "staged") return room.settings.maxGuesses;
    return definition.randomGuesses + definition.deductionGuesses;
  }

  nextBotGuessTime(room, bot) {
    const definition = BOT_DIFFICULTIES[bot.botDifficulty];
    if (definition?.strategy === "staged") {
      const totalGuesses =
        definition.randomGuesses + definition.deductionGuesses;
      if (bot.attempts >= totalGuesses) return null;

      const roundDuration = room.settings.roundSeconds * 1000;
      const roundStartedAt = room.deadline - roundDuration;
      const finalWindowMs =
        definition.finalWindowMs || BOT_FINAL_WINDOW_MS;
      if (bot.attempts < definition.randomGuesses) {
        const randomPhaseDuration = roundDuration - finalWindowMs;
        const offset = Math.floor(
          (randomPhaseDuration * (bot.attempts + 1)) /
            (definition.randomGuesses + 1)
        );
        return roundStartedAt + offset;
      }

      const deductionIndex = bot.attempts - definition.randomGuesses;
      if (definition.deductionGuesses === 1) {
        return room.deadline - Math.floor(finalWindowMs / 2);
      }
      return (
        room.deadline -
        finalWindowMs +
        Math.floor(
          (finalWindowMs * deductionIndex) /
            definition.deductionGuesses
        )
      );
    }

    return (
      this.now() +
      BOT_GUESS_DELAY_MIN_MS +
      Math.floor(this.random() * BOT_GUESS_DELAY_RANGE_MS)
    );
  }

  disconnect(socketId) {
    const changedRooms = [];
    for (const room of this.rooms.values()) {
      let changed = false;
      for (const members of [room.players, room.spectators]) {
        for (const member of members.values()) {
          if (member.socketId === socketId) {
            member.connected = false;
            member.socketId = null;
            room.updatedAt = this.now();
            changed = true;
          }
        }
      }
      if (!changed) continue;
      this.assignHost(room);
      this.updateHumanPresence(room);
      changedRooms.push(room);
    }
    return changedRooms;
  }

  leaveRoom({ code, sessionId }) {
    const room = this.getRoom(code);
    const removedPlayer = room.players.delete(sessionId);
    const removedSpectator = room.spectators.delete(sessionId);
    if (!removedPlayer && !removedSpectator) {
      throw new Error("你不在该房间");
    }
    if (room.players.size === 0) {
      this.rooms.delete(room.code);
      return null;
    }
    this.assignHost(room);
    this.updateHumanPresence(room);
    room.updatedAt = this.now();
    return room;
  }

  updateHumanPresence(room, now = this.now()) {
    const hasConnectedHuman =
      [...room.players.values()].some(
        (player) => !player.isBot && player.connected
      ) ||
      [...room.spectators.values()].some((spectator) => spectator.connected);
    if (hasConnectedHuman) {
      room.noHumansSince = null;
    } else if (room.noHumansSince === null) {
      room.noHumansSince = now;
    }
    return hasConnectedHuman;
  }

  assignHost(room) {
    const host = room.players.get(room.hostSessionId);
    if (host?.connected) return;
    const humanPlayers = [...room.players.values()].filter(
      (player) => !player.isBot
    );
    const nextHost =
      humanPlayers.find((player) => player.connected) || humanPlayers[0];
    if (nextHost) room.hostSessionId = nextHost.id;
  }

  cleanup(maxAgeMs = 2 * 60 * 60 * 1000) {
    const now = this.now();
    const cutoff = now - maxAgeMs;
    const deletedCodes = [];
    for (const [code, room] of this.rooms.entries()) {
      this.updateHumanPresence(room, now);
      const abandoned =
        room.noHumansSince !== null &&
        now - room.noHumansSince >= EMPTY_ROOM_GRACE_MS;
      if (abandoned || room.updatedAt < cutoff) {
        this.rooms.delete(code);
        deletedCodes.push(code);
      }
    }
    return deletedCodes;
  }

  serialize(room, viewerSessionId) {
    const playerViewer = room.players.get(viewerSessionId);
    const spectatorViewer = room.spectators.get(viewerSessionId);
    const viewer = playerViewer || spectatorViewer;
    if (!viewer) throw new Error("你不在该房间");
    const isSpectator = Boolean(spectatorViewer);
    const revealAnswer = room.phase === "round-end" || room.phase === "series-end";
    return {
      code: room.code,
      phase: room.phase,
      isHost: !isSpectator && room.hostSessionId === viewerSessionId,
      isSpectator,
      hostId: room.hostSessionId,
      me: viewerSessionId,
      settings: room.settings,
      roundNumber: room.roundNumber,
      deadline: room.deadline,
      revealEndsAt: room.revealEndsAt,
      roundResult: revealAnswer ? room.roundResult : null,
      seriesWinnerId: room.seriesWinnerId,
      players: [...room.players.values()].map((player) => ({
        id: player.id,
        name: player.name,
        color: player.color,
        connected: player.connected,
        isBot: player.isBot,
        botDifficulty: player.botDifficulty,
        wins: player.wins,
        attempts: player.attempts,
        surrendered: player.surrendered,
        guessesRemaining: player.surrendered
          ? 0
          : room.settings.maxGuesses - player.attempts,
        guesses:
          isSpectator || player.id === viewerSessionId
            ? player.guesses
            : player.guesses.map((guess) => ({
                id: guess.id,
                at: guess.at,
                isCorrect: guess.isCorrect,
                comparison: guess.comparison
              }))
      })),
      spectators: [...room.spectators.values()].map((spectator) => ({
        id: spectator.id,
        name: spectator.name,
        connected: spectator.connected,
        joinedAt: spectator.joinedAt
      }))
    };
  }
}

export const internals = {
  calculateAge,
  cleanName,
  createPasswordRecord,
  verifyPassword,
  normalizeRoomCode,
  normalizeRoundSeconds,
  chooseSecret,
  buildAnswerDeck,
  historicalTeams,
  statusLabel,
  nationalityRegion
};
