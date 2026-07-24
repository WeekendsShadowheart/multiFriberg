import assert from "node:assert/strict";
import test from "node:test";
import { __internals } from "../scripts/import-liquipedia.mjs";

const {
  mapTeamStatus,
  parseCoachMajorStats,
  parseMajorEvents,
  parseMajorMvpWinners,
  parseTeamHistory,
  parseTournamentRosters,
  statsForCoach,
  translateCountry
} = __internals;

test("current inactive team history overrides a stale active profile status", () => {
  const history = parseTeamHistory(`
    {{TH|2025-01-13 — 2026-06-19|PARIVISION}}
    {{TH|2026-06-19 — '''Present'''|PARIVISION|Inactive}}
  `);

  assert.equal(mapTeamStatus({ status: "Active" }, "PARIVISION", history), "benched");
  assert.equal(
    mapTeamStatus(
      { status: "Active" },
      "Other Team",
      [
        ...history,
        {
          team: "Other Team",
          from: "2026-06-20",
          to: null,
          status: null
        }
      ]
    ),
    "active"
  );
  assert.equal(
    mapTeamStatus(
      { status: "Retired" },
      "PARIVISION",
      history
    ),
    "retired"
  );
  assert.equal(
    mapTeamStatus(
      { status: "Active", roles: "coach" },
      "Team Falcons",
      []
    ),
    "coach"
  );
  assert.equal(
    mapTeamStatus(
      { status: "Active" },
      "Infinite Gaming",
      [{ team: "INFINITE", from: "2026-01-01", to: null, status: "Inactive" }]
    ),
    "benched"
  );
});

test("team history links and BC.Game aliases use canonical team names", () => {
  const history = parseTeamHistory(`
    {{TH|2025-09-26 — '''Present'''|link=CYBERSHOKE Esports|CYBERSHOKE|Inactive}}
    {{TH|2026-06-23 — '''Present'''|BC.Game}}
  `);

  assert.deepEqual(history, [
    {
      team: "CYBERSHOKE Esports",
      from: "2025-09-26",
      to: null,
      status: "Inactive"
    },
    {
      team: "BC.Game Esports",
      from: "2026-06-23",
      to: null,
      status: null
    }
  ]);
});

test("country names are normalized to Chinese", () => {
  assert.equal(translateCountry("Russia"), "俄罗斯");
  assert.equal(translateCountry("United States"), "美国");
  assert.equal(translateCountry("Turkey"), "土耳其");
  assert.throws(() => translateCountry("Not A Country"), /未配置国家中文名/);
});

test("both legacy and current tournament rosters expose coaches", () => {
  const rosters = parseTournamentRosters(`
    {{TeamCard
    |team=Team Vitality
    |p1=apEX
    |p2=ZywOo
    |c=zonic
    }}
    {{Opponent|Natus Vincere
    |players={{Persons
    |{{Person|b1t}}
    |{{Person|role=coach|B1ad3}}
    }}
    }}
  `);

  assert.deepEqual(rosters[0], {
    team: "Team Vitality",
    players: ["apEX", "ZywOo"],
    coaches: ["zonic"]
  });
  assert.deepEqual(rosters[1], {
    team: "Natus Vincere",
    players: ["b1t"],
    coaches: ["B1ad3"]
  });
});

test("coach Major wins and appearances are derived from event rosters", () => {
  const events = parseMajorEvents(`
    ! colspan="2" | {{player|ZywOo}}
    |-
    ! Tournament
    ! Place
    |- data-filter-group="major-players-filters"
    |[[Major/Test|Test Major]] {{TeamPart|vitality|2026-01-01}} || {{Placement|1}}
    |}
  `);
  const stats = parseCoachMajorStats(
    [
      {
        title: "Major/Test",
        wikitext: `
          {{TeamCard
          |team=Team Vitality
          |p1=ZywOo
          |c=zonic
          }}
        `
      }
    ],
    events
  );

  assert.equal(stats.get("zonic").majorAppearances, 1);
  assert.equal(stats.get("zonic").majorWins, 1);
});

test("latest Major winners are merged from the official MVP table", () => {
  const events = parseMajorEvents(`
    ! colspan="2" | {{player|m0NESY}}
    |- data-filter-group="major-players-filters"
    |[[Major/Latest|Latest Major]] {{TeamPart|falcons|2026-06-02}} ||
    |}
  `);
  const winners = parseMajorMvpWinners(`
    ===HLTV Major MVP Awards===
    |[[Major/Latest|Latest Major]] || {{player|m0NESY|flag=ru}} || {{TeamIcon|falcons}}
    ===Titles Won per Player===
  `);
  for (const [eventKey, winner] of winners) events.get(eventKey)?.winners.add(winner);

  const stats = parseCoachMajorStats(
    [
      {
        title: "Major/Latest",
        wikitext: `
          {{TeamCard
          |team=Team Falcons
          |p1=m0NESY
          |c=zonic
          }}
        `
      }
    ],
    events
  );

  assert.equal(stats.get("zonic").majorWins, 1);
});

test("a registered player is counted as coach during an active coaching term", () => {
  const events = parseMajorEvents(`
    ! colspan="2" | {{player|zonic}}
    |- data-filter-group="major-players-filters"
    |[[Major/Substitute|Substitute Major]] {{TeamPart|astralis|2016-07-05}} ||
    |}
  `);
  const stats = statsForCoach(
    "zonic",
    [
      {
        team: "Astralis",
        from: "2016-01-18",
        to: "2021-11-04",
        status: "Coach"
      }
    ],
    new Map(),
    events
  );

  assert.deepEqual(stats, { majorAppearances: 1, majorWins: 0 });
});
