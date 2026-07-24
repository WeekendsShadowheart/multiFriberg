import assert from "node:assert/strict";
import test from "node:test";
import {
  BOT_DIFFICULTIES,
  BOT_FINAL_WINDOW_MS,
  COACH_ANSWER_RATE,
  EMPTY_ROOM_GRACE_MS,
  GAME_DIFFICULTIES,
  GameManager,
  MAX_PLAYERS,
  MAX_ROUND_SECONDS,
  MIN_ROUND_SECONDS,
  ROUND_SECONDS,
  ROUND_REVEAL_SECONDS,
  comparePlayers,
  internals
} from "../src/game-engine.js";

const PLAYERS = [
  {
    id: "twistzz",
    handle: "Twistzz",
    birthDate: "1999-11-14",
    nationality: "Canada",
    team: "FaZe Clan",
    teamStatus: "active",
    role: "步枪手",
    majorWins: 1,
    majorAppearances: 10,
    teamHistory: [{ team: "Team Liquid" }]
  },
  {
    id: "nitr0",
    handle: "nitr0",
    birthDate: "1995-08-16",
    nationality: "United States",
    team: null,
    teamStatus: "retired",
    role: "步枪手",
    majorWins: 0,
    majorAppearances: 8,
    teamHistory: [{ team: "Team Liquid" }]
  },
  {
    id: "zywoo",
    handle: "ZywOo",
    birthDate: "2000-11-09",
    nationality: "France",
    team: "Vitality",
    teamStatus: "active",
    role: "狙击手",
    majorWins: 3,
    majorAppearances: 8,
    teamHistory: []
  }
];

test("age is calculated from birth date instead of stored age", () => {
  assert.equal(internals.calculateAge("1999-11-14", new Date("2026-07-23T00:00:00Z")), 26);
  assert.equal(internals.calculateAge("2000-01-01", new Date("2026-07-23T00:00:00Z")), 26);
});

test("team proximity compares the displayed team with the target's history", () => {
  const result = comparePlayers(PLAYERS[1], PLAYERS[0], new Date("2026-07-23T00:00:00Z"));
  assert.deepEqual(result.team, { status: "wrong", direction: null });
  assert.deepEqual(result.nationality, { status: "close", direction: null });
  assert.deepEqual(result.majorAppearances, { status: "close", direction: "up" });

  const targetFormerlyOnFaze = {
    ...PLAYERS[2],
    teamHistory: [{ team: "FaZe Clan" }, { team: "Team Liquid" }]
  };
  const close = comparePlayers(
    PLAYERS[0],
    targetFormerlyOnFaze,
    new Date("2026-07-23T00:00:00Z")
  );
  assert.deepEqual(close.team, { status: "close", direction: null });

  const unrelatedCurrentTeam = comparePlayers(
    { ...PLAYERS[0], team: "Cloud9" },
    targetFormerlyOnFaze,
    new Date("2026-07-23T00:00:00Z")
  );
  assert.deepEqual(unrelatedCurrentTeam.team, {
    status: "wrong",
    direction: null
  });
});

test("BC.Game aliases compare as one canonical team", () => {
  const result = comparePlayers(
    { ...PLAYERS[0], team: "bc.game" },
    { ...PLAYERS[2], team: "BC.Game Esports" },
    new Date("2026-07-23T00:00:00Z")
  );
  assert.deepEqual(result.team, { status: "correct", direction: null });
});

test("retired players compare by retirement status, not a stale infobox team", () => {
  const retiredGuess = {
    ...PLAYERS[1],
    team: "BC.Game Esports",
    teamStatus: "retired"
  };
  const activeTarget = {
    ...PLAYERS[2],
    teamHistory: [{ team: "BC.Game Esports" }]
  };
  assert.deepEqual(
    comparePlayers(
      retiredGuess,
      activeTarget,
      new Date("2026-07-23T00:00:00Z")
    ).team,
    { status: "wrong", direction: null }
  );
  assert.equal(
    internals.statusLabel(retiredGuess.teamStatus),
    "已退役"
  );
});

test("answer decks are varied without letting coaches exceed ten percent", () => {
  const competitors = Array.from({ length: 90 }, (_, index) => ({
    id: `player-${index}`,
    role: "步枪手",
    teamStatus: "active"
  }));
  const coaches = Array.from({ length: 20 }, (_, index) => ({
    id: `coach-${index}`,
    role: "教练",
    teamStatus: "coach"
  }));
  const deck = internals.buildAnswerDeck(
    [...competitors, ...coaches],
    () => 0.42
  );

  assert.equal(COACH_ANSWER_RATE, 0.1);
  assert.equal(deck.length, 100);
  assert.equal(new Set(deck.map((player) => player.id)).size, deck.length);
  assert.equal(deck.filter((player) => player.role === "教练").length, 10);
  for (let index = 0; index < deck.length; index += 10) {
    assert.equal(
      deck.slice(index, index + 10).filter((player) => player.role === "教练")
        .length,
      1
    );
  }
});

test("nationality proximity follows the six configured regions", () => {
  const status = (guessNationality, targetNationality) =>
    comparePlayers(
      { ...PLAYERS[0], nationality: guessNationality },
      { ...PLAYERS[1], nationality: targetNationality },
      new Date("2026-07-23T00:00:00Z")
    ).nationality.status;

  assert.equal(status("Canada", "Mexico"), "close");
  assert.equal(status("Canada", "Guatemala"), "wrong");
  assert.equal(status("Guatemala", "Brazil"), "close");
  assert.equal(status("Russia", "Kazakhstan"), "close");
  assert.equal(status("Russia", "Ukraine"), "wrong");
  assert.equal(status("Ukraine", "France"), "close");
  assert.equal(status("Turkey", "China"), "close");
  assert.equal(status("Australia", "Japan"), "close");
  assert.equal(status("Kazakhstan", "China"), "wrong");
  assert.equal(status("Algeria", "South Africa"), "close");
  assert.equal(status("Canada", "Canada"), "correct");
  assert.equal(status("加拿大", "墨西哥"), "close");
  assert.equal(status("俄罗斯", "哈萨克斯坦"), "close");
  assert.equal(status("俄罗斯", "乌克兰"), "wrong");
  assert.equal(status("乌克兰", "法国"), "close");
  assert.equal(status("土耳其", "中国"), "close");
});

test("room requires 2 players and a correct guess wins the round", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha",
    bestOf: 3
  });
  assert.throws(() => manager.startSeries({ code: room.code, sessionId: "one" }), /至少需要/);
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  const result = manager.submitGuess({
    code: room.code,
    sessionId: "one",
    playerId: "twistzz"
  });
  assert.equal(result.isCorrect, true);
  assert.equal(room.phase, "round-end");
  assert.equal(room.players.get("one").wins, 1);
});

test("rooms accept six players and reject a seventh", () => {
  const manager = new GameManager(PLAYERS);
  const room = manager.createRoom({
    sessionId: "player-1",
    socketId: "socket-1",
    name: "Player 1"
  });

  for (let index = 2; index < MAX_PLAYERS; index += 1) {
    manager.joinRoom({
      code: room.code,
      sessionId: `player-${index}`,
      socketId: `socket-${index}`,
      name: `Player ${index}`
    });
  }

  assert.equal(MAX_PLAYERS, 6);
  assert.equal(manager.listJoinableRooms()[0].maxPlayers, 6);
  manager.joinRoom({
    code: room.code,
    sessionId: "player-6",
    socketId: "socket-6",
    name: "Player 6"
  });
  assert.equal(room.players.size, 6);
  assert.equal(manager.listJoinableRooms().length, 0);
  assert.throws(
    () =>
      manager.joinRoom({
        code: room.code,
        sessionId: "player-7",
        socketId: "socket-7",
        name: "Player 7"
      }),
    /房间已满/
  );
});

test("host can customize round duration while the default remains 90 seconds", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });

  assert.equal(ROUND_SECONDS, 90);
  assert.equal(room.settings.roundSeconds, 90);
  assert.throws(
    () =>
      manager.updateSettings({
        code: room.code,
        sessionId: "two",
        roundSeconds: 120
      }),
    /仅房主/
  );
  for (const roundSeconds of [
    MIN_ROUND_SECONDS - 1,
    MAX_ROUND_SECONDS + 1,
    90.5
  ]) {
    assert.throws(
      () =>
        manager.updateSettings({
          code: room.code,
          sessionId: "one",
          roundSeconds
        }),
      /单局时长/
    );
  }

  manager.updateSettings({
    code: room.code,
    sessionId: "one",
    roundSeconds: 150
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  assert.equal(room.settings.roundSeconds, 150);
  assert.equal(room.deadline, now + 150_000);
  assert.throws(
    () =>
      manager.updateSettings({
        code: room.code,
        sessionId: "one",
        roundSeconds: 180
      }),
    /对局开始后/
  );
});

test("password rooms are listed without exposing credentials and reject wrong passwords", () => {
  const manager = new GameManager(PLAYERS);
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha",
    password: "major2026"
  });
  const listing = manager.listJoinableRooms()[0];

  assert.equal(listing.code, room.code);
  assert.equal(listing.hasPassword, true);
  assert.equal(JSON.stringify(listing).includes("major2026"), false);
  assert.equal(JSON.stringify(room.password).includes("major2026"), false);
  assert.throws(
    () =>
      manager.joinRoom({
        code: room.code,
        sessionId: "two",
        socketId: "socket-two",
        name: "Bravo",
        password: "wrong-password"
      }),
    /密码错误/
  );

  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo",
    password: "major2026"
  });
  assert.equal(room.players.has("two"), true);
});

test("late joiners become spectators and receive every player's full guesses", () => {
  const manager = new GameManager(PLAYERS, { random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  const bot = [...room.players.values()].find((player) => player.isBot);
  manager.submitGuess({
    code: room.code,
    sessionId: "one",
    playerId: "nitr0"
  });
  manager.submitGuess({
    code: room.code,
    sessionId: bot.id,
    playerId: "zywoo"
  });

  manager.joinRoom({
    code: room.code,
    sessionId: "viewer",
    socketId: "socket-viewer",
    name: "Viewer"
  });
  const spectatorState = manager.serialize(room, "viewer");
  const hostState = manager.serialize(room, "one");
  const spectatorBotGuess = spectatorState.players
    .find((player) => player.id === bot.id)
    .guesses[0];
  const hostBotGuess = hostState.players
    .find((player) => player.id === bot.id)
    .guesses[0];

  assert.equal(room.spectators.has("viewer"), true);
  assert.equal(spectatorState.isSpectator, true);
  assert.equal(spectatorState.spectators[0].name, "Viewer");
  assert.equal(spectatorBotGuess.player.handle, "ZywOo");
  assert.equal(hostBotGuess.player, undefined);
  assert.equal(manager.listJoinableRooms()[0].joinMode, "spectator");
  assert.throws(
    () =>
      manager.submitGuess({
        code: room.code,
        sessionId: "viewer",
        playerId: "twistzz"
      }),
    /观战玩家不能/
  );
});

test("host can select each game difficulty answer pool", () => {
  const difficultyPlayers = [
    {
      ...PLAYERS[0],
      id: "novice",
      handle: "Novice",
      majorWins: 0,
      majorAppearances: 0
    },
    {
      ...PLAYERS[1],
      id: "participant",
      handle: "Participant",
      majorWins: 0,
      majorAppearances: 1,
      teamStatus: "retired"
    },
    {
      ...PLAYERS[2],
      id: "active-veteran",
      handle: "ActiveVeteran",
      majorWins: 0,
      majorAppearances: 2,
      teamStatus: "active"
    },
    {
      ...PLAYERS[0],
      id: "champion",
      handle: "Champion",
      majorWins: 1,
      majorAppearances: 5,
      teamStatus: "benched"
    }
  ];
  const expectedSecrets = {
    hard: "novice",
    medium: "participant",
    easy: "active-veteran",
    baby: "champion"
  };
  const expectedEligiblePlayers = {
    hard: ["novice", "participant", "active-veteran", "champion"],
    medium: ["participant", "active-veteran", "champion"],
    easy: ["active-veteran"],
    baby: ["champion"]
  };

  assert.deepEqual(Object.keys(GAME_DIFFICULTIES), [
    "hard",
    "medium",
    "easy",
    "baby"
  ]);

  for (const [difficulty, expectedSecret] of Object.entries(expectedSecrets)) {
    const manager = new GameManager(difficultyPlayers, { random: () => 0 });
    assert.deepEqual(
      manager.getEligiblePlayers(difficulty).map((player) => player.id),
      expectedEligiblePlayers[difficulty]
    );
    const room = manager.createRoom({
      sessionId: "one",
      socketId: "socket-one",
      name: "Alpha"
    });
    manager.joinRoom({
      code: room.code,
      sessionId: "two",
      socketId: "socket-two",
      name: "Bravo"
    });
    assert.throws(
      () =>
        manager.updateSettings({
          code: room.code,
          sessionId: "two",
          difficulty
        }),
      /仅房主/
    );
    manager.updateSettings({ code: room.code, sessionId: "one", difficulty });
    manager.startSeries({ code: room.code, sessionId: "one" });
    assert.equal(room.settings.difficulty, difficulty);
    assert.equal(room.secretId, expectedSecret);
    if (difficulty !== "hard") {
      const result = manager.submitGuess({
        code: room.code,
        sessionId: "one",
        playerId: "novice"
      });
      assert.equal(result.isCorrect, false);
      assert.equal(room.players.get("one").attempts, 1);
    }
  }
});

test("all database records are searchable and guessable regardless of answer difficulty", () => {
  const incompletePlayer = {
    id: "unknown-birthday",
    handle: "UnknownBirthday",
    birthDate: null,
    nationality: "丹麦",
    team: null,
    teamStatus: "retired",
    role: "步枪手",
    majorWins: 0,
    majorAppearances: 0,
    teamHistory: [],
    playable: false
  };
  const manager = new GameManager([...PLAYERS, incompletePlayer], {
    random: () => 0
  });
  assert.equal(
    manager.getSearchablePlayers().some((player) => player.id === incompletePlayer.id),
    true
  );
  assert.equal(
    manager.getEligiblePlayers("hard").some((player) => player.id === incompletePlayer.id),
    false
  );

  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha",
    difficulty: "baby"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  const result = manager.submitGuess({
    code: room.code,
    sessionId: "one",
    playerId: incompletePlayer.id
  });
  assert.equal(result.isCorrect, false);
  assert.equal(room.players.get("one").attempts, 1);
});

test("round answer is revealed for six seconds before the next round starts", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  manager.submitGuess({
    code: room.code,
    sessionId: "one",
    playerId: room.secretId
  });

  assert.equal(room.phase, "round-end");
  assert.equal(room.revealEndsAt, now + ROUND_REVEAL_SECONDS * 1000);
  const revealedState = manager.serialize(room, "two");
  assert.equal(revealedState.roundResult.answer.handle, "Twistzz");
  assert.equal(revealedState.roundResult.answer.realName, "");
  assert.equal(revealedState.roundResult.answer.age, 26);
  assert.equal(revealedState.revealEndsAt, room.revealEndsAt);

  now += ROUND_REVEAL_SECONDS * 1000 - 1;
  assert.deepEqual(manager.tick(), []);
  assert.equal(room.phase, "round-end");

  now += 1;
  assert.deepEqual(manager.tick(), [room]);
  assert.equal(room.phase, "playing");
  assert.equal(room.roundNumber, 2);
  assert.equal(room.roundResult, null);
  assert.equal(room.revealEndsAt, null);
});

test("host can add all three bot difficulties", () => {
  const manager = new GameManager(PLAYERS);
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });

  for (const difficulty of Object.keys(BOT_DIFFICULTIES)) {
    manager.addBot({ code: room.code, sessionId: "one", difficulty });
  }

  const bots = [...room.players.values()].filter((player) => player.isBot);
  assert.deepEqual(
    bots.map((bot) => bot.name),
    ["dank1ng_bot", "advent_bot", "玩机器_bot"]
  );
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "advent_bot"
  });
  assert.equal(room.players.size, 6);
  assert.throws(
    () =>
      manager.addBot({
        code: room.code,
        sessionId: "one",
        difficulty: "dank1ng_bot"
      }),
    /房间已满/
  );
});

test("host can add repeated bot difficulties as independent instances", () => {
  const manager = new GameManager(PLAYERS);
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });

  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });

  const bots = [...room.players.values()].filter((player) => player.isBot);
  assert.deepEqual(
    bots.map((bot) => bot.name),
    ["dank1ng_bot", "dank1ng_bot #2", "dank1ng_bot #3"]
  );
  assert.equal(new Set(bots.map((bot) => bot.id)).size, 3);
  assert.equal(
    bots.every((bot) => bot.botDifficulty === "dank1ng_bot"),
    true
  );

  manager.removeBot({
    code: room.code,
    sessionId: "one",
    botId: bots[1].id
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });
  assert.deepEqual(
    new Set(
      [...room.players.values()]
        .filter((player) => player.isBot)
        .map((bot) => bot.name)
    ),
    new Set(["dank1ng_bot", "dank1ng_bot #2", "dank1ng_bot #3"])
  );
});

test("bots use the random strategy through the normal guessing flow", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });

  now += 5_000;
  const changedRooms = manager.tick();
  const bot = [...room.players.values()].find((player) => player.isBot);

  assert.deepEqual(changedRooms, [room]);
  assert.equal(bot.attempts, 1);
  assert.equal(bot.guesses.length, 1);
  assert.equal(bot.wins, 1);
  assert.equal(room.roundResult.winnerId, bot.id);
  assert.equal(room.phase, "round-end");

  const hostView = manager.serialize(room, "one");
  const botGuess = hostView.players.find((player) => player.isBot).guesses[0];
  assert.equal(botGuess.playerId, undefined);
  assert.equal(botGuess.player, undefined);
});

test("staged bots use previous random feedback to eliminate impossible players", () => {
  const smartPlayers = [
    {
      ...PLAYERS[2],
      id: "target",
      handle: "Target",
      majorWins: 3,
      majorAppearances: 8
    },
    {
      ...PLAYERS[0],
      id: "probe",
      handle: "Probe",
      majorWins: 0,
      majorAppearances: 10
    },
    {
      ...PLAYERS[2],
      id: "wins-decoy",
      handle: "WinsDecoy",
      majorWins: 1,
      majorAppearances: 8
    },
    {
      ...PLAYERS[2],
      id: "role-decoy",
      handle: "RoleDecoy",
      role: "教练",
      majorWins: 3,
      majorAppearances: 8
    }
  ];
  const now = Date.parse("2026-07-23T00:00:00Z");
  const probe = smartPlayers.find((player) => player.id === "probe");
  const target = smartPlayers.find((player) => player.id === "target");

  for (const difficulty of ["advent_bot", "玩机器_bot"]) {
    const manager = new GameManager(smartPlayers, {
      now: () => now,
      random: () => 0
    });
    const room = manager.createRoom({
      sessionId: "one",
      socketId: "socket-one",
      name: "Alpha"
    });
    manager.addBot({ code: room.code, sessionId: "one", difficulty });
    manager.startSeries({ code: room.code, sessionId: "one" });
    const bot = [...room.players.values()].find((player) => player.isBot);
    bot.guessedPlayerIds.add(probe.id);
    bot.guesses.unshift({
      playerId: probe.id,
      comparison: comparePlayers(probe, target, new Date(now))
    });
    bot.attempts = BOT_DIFFICULTIES[difficulty].randomGuesses;

    assert.equal(BOT_DIFFICULTIES[difficulty].strategy, "staged");
    assert.equal(manager.chooseBotGuess(room, bot).id, "target");
  }
});

test("staged bots finish deduction guesses inside their configured final window", () => {
  const timingPlayers = Array.from({ length: 10 }, (_, index) => ({
    ...PLAYERS[index % PLAYERS.length],
    id: `timing-${index}`,
    handle: `Timing${index}`,
    playable: true
  }));
  const startedAt = Date.parse("2026-07-23T00:00:00Z");

  const runSchedule = (difficulty, expectedOffsets) => {
    let now = startedAt;
    const manager = new GameManager(timingPlayers, {
      now: () => now,
      random: () => 0
    });
    const room = manager.createRoom({
      sessionId: "one",
      socketId: "socket-one",
      name: "Alpha"
    });
    manager.addBot({ code: room.code, sessionId: "one", difficulty });
    manager.startSeries({ code: room.code, sessionId: "one" });
    const bot = [...room.players.values()].find((player) => player.isBot);
    manager.chooseBotGuess = (_room, currentBot) =>
      timingPlayers[currentBot.attempts + 1];

    expectedOffsets.forEach((offset, index) => {
      assert.equal(bot.nextBotGuessAt, startedAt + offset);
      now = startedAt + offset - 1;
      manager.tick();
      assert.equal(bot.attempts, index);
      now += 1;
      manager.tick();
      assert.equal(bot.attempts, index + 1);
    });

    assert.equal(bot.nextBotGuessAt, null);
    now = room.deadline - 1;
    manager.tick();
    assert.equal(bot.attempts, expectedOffsets.length);
  };

  runSchedule("advent_bot", [
    10_000,
    20_000,
    30_000,
    40_000,
    50_000,
    60_000,
    70_000,
    90_000 - BOT_FINAL_WINDOW_MS / 2
  ]);
  runSchedule("玩机器_bot", [
    12_500,
    25_000,
    37_500,
    50_000,
    62_500,
    75_000,
    80_000,
    85_000
  ]);
});

test("only a human host can manage bots", () => {
  const manager = new GameManager(PLAYERS);
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  const bot = [...manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "advent_bot"
  }).players.values()].find((player) => player.isBot);
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });

  assert.throws(
    () =>
      manager.removeBot({
        code: room.code,
        sessionId: "two",
        botId: bot.id
      }),
    /仅房主/
  );

  manager.disconnect("socket-one");
  assert.equal(room.hostSessionId, "two");
  manager.removeBot({ code: room.code, sessionId: "two", botId: bot.id });
  assert.equal(room.players.has(bot.id), false);
});

test("a room with no connected humans is deleted after three minutes", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "dank1ng_bot"
  });

  manager.disconnect("socket-one");
  assert.equal(room.noHumansSince, now);

  now += EMPTY_ROOM_GRACE_MS - 1;
  manager.tick();
  assert.equal(manager.rooms.has(room.code), true);

  now += 1;
  manager.tick();
  assert.equal(manager.rooms.has(room.code), false);
});

test("reconnecting cancels deletion and cleanup removes missed abandoned rooms", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.addBot({
    code: room.code,
    sessionId: "one",
    difficulty: "advent_bot"
  });

  manager.disconnect("socket-one");
  now += EMPTY_ROOM_GRACE_MS - 1;
  manager.joinRoom({
    code: room.code,
    sessionId: "one",
    socketId: "socket-two",
    name: "Alpha"
  });
  assert.equal(room.noHumansSince, null);

  now += EMPTY_ROOM_GRACE_MS;
  manager.tick();
  assert.equal(manager.rooms.has(room.code), true);

  manager.disconnect("socket-two");
  now += 15 * 60 * 1000;
  assert.deepEqual(manager.cleanup(), [room.code]);
  assert.equal(manager.rooms.has(room.code), false);
});

test("eight misses by every player end the round as a draw", () => {
  const pool = Array.from({ length: 17 }, (_, index) => ({
    ...PLAYERS[index % PLAYERS.length],
    id: `player-${index}`,
    handle: `Player${index}`,
    playable: true
  }));
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(pool, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  for (let index = 1; index <= 8; index += 1) {
    manager.submitGuess({ code: room.code, sessionId: "one", playerId: `player-${index}` });
  }
  for (let index = 9; index <= 16; index += 1) {
    manager.submitGuess({ code: room.code, sessionId: "two", playerId: `player-${index}` });
  }
  assert.equal(room.phase, "round-end");
  assert.equal(room.roundResult.reason, "exhausted");
  assert.equal(room.roundResult.winnerId, null);
});

test("surrender only removes that player from the current round", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });

  manager.surrenderRound({ code: room.code, sessionId: "one" });
  assert.equal(room.phase, "playing");
  assert.equal(room.players.get("one").surrendered, true);
  assert.equal(room.players.get("one").wins, 0);
  assert.equal(room.players.get("two").wins, 0);
  assert.equal(
    manager.serialize(room, "one").players.find((player) => player.id === "one")
      .guessesRemaining,
    0
  );
  assert.throws(
    () =>
      manager.submitGuess({
        code: room.code,
        sessionId: "one",
        playerId: room.secretId
      }),
    /已投降/
  );

  const result = manager.submitGuess({
    code: room.code,
    sessionId: "two",
    playerId: room.secretId
  });
  assert.equal(result.isCorrect, true);
  assert.equal(room.players.get("one").wins, 0);
  assert.equal(room.players.get("two").wins, 1);

  now += ROUND_REVEAL_SECONDS * 1000;
  manager.tick();
  assert.equal(room.phase, "playing");
  assert.equal(room.players.get("one").surrendered, false);
  assert.equal(room.players.get("one").guesses.length, 0);
});

test("a round ends as a draw when every player surrenders", () => {
  const manager = new GameManager(PLAYERS, { random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });

  manager.surrenderRound({ code: room.code, sessionId: "one" });
  manager.surrenderRound({ code: room.code, sessionId: "two" });
  assert.equal(room.phase, "round-end");
  assert.equal(room.roundResult.reason, "exhausted");
  assert.equal(room.roundResult.winnerId, null);
  assert.equal(room.players.get("one").wins, 0);
  assert.equal(room.players.get("two").wins, 0);
});

test("deadline is enforced by the server", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  now += 90_001;
  assert.throws(
    () => manager.submitGuess({ code: room.code, sessionId: "one", playerId: "twistzz" }),
    /时间已到/
  );
  assert.equal(room.roundResult.reason, "timeout");
});

test("opponents never receive the guessed player identity", () => {
  const manager = new GameManager(PLAYERS, { random: () => 1 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha"
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });
  manager.submitGuess({ code: room.code, sessionId: "one", playerId: "twistzz" });
  const stateForOpponent = manager.serialize(room, "two");
  const hiddenGuess = stateForOpponent.players.find((player) => player.id === "one").guesses[0];
  assert.equal(hiddenGuess.playerId, undefined);
  assert.equal(hiddenGuess.player, undefined);
  assert.ok(hiddenGuess.comparison);
});

test("Bo5 ends when the first player reaches three wins", () => {
  let now = Date.parse("2026-07-23T00:00:00Z");
  const manager = new GameManager(PLAYERS, { now: () => now, random: () => 0 });
  const room = manager.createRoom({
    sessionId: "one",
    socketId: "socket-one",
    name: "Alpha",
    bestOf: 5
  });
  manager.joinRoom({
    code: room.code,
    sessionId: "two",
    socketId: "socket-two",
    name: "Bravo"
  });
  manager.startSeries({ code: room.code, sessionId: "one" });

  for (let round = 0; round < 3; round += 1) {
    manager.submitGuess({
      code: room.code,
      sessionId: "one",
      playerId: room.secretId
    });
    if (round < 2) {
      now += ROUND_REVEAL_SECONDS * 1000;
      manager.tick();
    }
  }

  assert.equal(room.phase, "series-end");
  assert.equal(room.seriesWinnerId, "one");
  assert.equal(room.players.get("one").wins, 3);
  assert.equal(room.revealEndsAt, now + ROUND_REVEAL_SECONDS * 1000);
  now += ROUND_REVEAL_SECONDS * 1000;
  manager.tick();
  assert.equal(room.phase, "series-end");
  assert.equal(room.roundNumber, 3);
  assert.equal(room.revealEndsAt, null);
});
