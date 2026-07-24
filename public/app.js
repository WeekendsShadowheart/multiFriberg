const socket = window.io({
  transports: ["websocket", "polling"]
});

const app = document.querySelector("#app");
const connectionStatus = document.querySelector("#connection-status");
const toastRegion = document.querySelector("#toast-region");
const themeToggle = document.querySelector("#theme-toggle");

const SESSION_KEY = "weekends:session";
const NAME_KEY = "weekends:name";
const ROOM_KEY = "weekends:room";
const THEME_KEY = "multifriberg:theme";

function createSessionId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10).join("")
  ].join("-");
}

const sessionId = localStorage.getItem(SESSION_KEY) || createSessionId();
localStorage.setItem(SESSION_KEY, sessionId);

let roomState = null;
let selectedPlayer = null;
let suggestions = [];
let highlightedSuggestion = 0;
let draftGuess = "";
let searchSequence = 0;
let timerFrame = null;
let dataMeta = null;
let availableRooms = [];
let directoryRoomCode = null;

const preferredTheme =
  localStorage.getItem(THEME_KEY) ||
  (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
setTheme(preferredTheme);

const fieldOrder = [
  ["team", "队伍"],
  ["nationality", "国籍"],
  ["age", "年龄"],
  ["role", "位置"],
  ["majorWins", "Major 冠军"],
  ["majorAppearances", "Major 参赛"]
];

const statusLabels = {
  active: "现役",
  benched: "已下放",
  retired: "已退役",
  coach: "自由教练",
  free_agent: "自由选手"
};

const reasonLabels = {
  correct: "命中答案",
  timeout: "时间耗尽，本局平局",
  exhausted: "所有玩家已投降或用尽机会，本局平局"
};

const botDifficultyLabels = {
  dank1ng_bot: "低",
  advent_bot: "中",
  "玩机器_bot": "高"
};

const gameDifficultyLabels = {
  hard: { label: "高难", detail: "完整选手库" },
  medium: { label: "中难", detail: "参赛 ≥ 1" },
  easy: { label: "简单", detail: "≥2 · 无退役/下放" },
  baby: { label: "宝宝", detail: "冠军 ≥ 1" }
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function emitAck(event, payload) {
  return new Promise((resolve, reject) => {
    socket.emit(event, payload, (response) => {
      if (response?.ok) resolve(response);
      else reject(new Error(response?.error || "操作失败"));
    });
  });
}

function toast(message, tone = "error") {
  const element = document.createElement("div");
  element.className = `toast toast-${tone}`;
  element.textContent = message;
  toastRegion.append(element);
  setTimeout(() => element.remove(), 3200);
}

function getMe() {
  return roomState?.players.find((player) => player.id === roomState.me);
}

function setTheme(theme) {
  const normalizedTheme = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = normalizedTheme;
  localStorage.setItem(THEME_KEY, normalizedTheme);
  if (themeToggle) {
    const nextTheme = normalizedTheme === "dark" ? "亮色" : "暗色";
    themeToggle.textContent = normalizedTheme === "dark" ? "☀" : "◐";
    themeToggle.title = `切换为${nextTheme}`;
    themeToggle.setAttribute("aria-label", `切换为${nextTheme}`);
  }
}

function toggleTheme() {
  setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
}

function setConnection(connected) {
  connectionStatus.classList.toggle("is-online", connected);
  connectionStatus.innerHTML = `
    <span class="connection-dot"></span>
    <span>${connected ? "实时连接" : "连接中断"}</span>
  `;
}

function rememberRoom(code, name) {
  localStorage.setItem(ROOM_KEY, code);
  localStorage.setItem(NAME_KEY, name);
}

function clearRememberedRoom() {
  localStorage.removeItem(ROOM_KEY);
}

function captureInteractionState() {
  const activeElement = document.activeElement;
  const active =
    activeElement && app.contains(activeElement)
      ? {
          id: activeElement.id || null,
          name: activeElement.getAttribute("name"),
          value: activeElement.value,
          selectionStart:
            typeof activeElement.selectionStart === "number"
              ? activeElement.selectionStart
              : null,
          selectionEnd:
            typeof activeElement.selectionEnd === "number"
              ? activeElement.selectionEnd
              : null
        }
      : null;
  return {
    active,
    botDifficulty: document.querySelector("#bot-difficulty")?.value || null,
    scrollX: window.scrollX,
    scrollY: window.scrollY
  };
}

function restoreInteractionState(interaction) {
  if (!interaction) return;
  const botDifficulty = document.querySelector("#bot-difficulty");
  if (
    botDifficulty &&
    interaction.botDifficulty &&
    [...botDifficulty.options].some(
      (option) => option.value === interaction.botDifficulty
    )
  ) {
    botDifficulty.value = interaction.botDifficulty;
  }

  let activeElement = null;
  if (interaction.active?.id) {
    activeElement = document.getElementById(interaction.active.id);
  } else if (interaction.active?.name) {
    activeElement = [...document.getElementsByName(interaction.active.name)].find(
      (element) => element.value === interaction.active.value
    );
  }
  if (activeElement && !activeElement.disabled) {
    activeElement.focus({ preventScroll: true });
    if (
      interaction.active.selectionStart !== null &&
      typeof activeElement.setSelectionRange === "function"
    ) {
      activeElement.setSelectionRange(
        interaction.active.selectionStart,
        interaction.active.selectionEnd
      );
    }
  }
  window.scrollTo(interaction.scrollX, interaction.scrollY);
}

function render({ preserveInteraction = true } = {}) {
  const interaction = preserveInteraction ? captureInteractionState() : null;
  cancelAnimationFrame(timerFrame);
  app.innerHTML = roomState ? renderRoom(roomState) : renderEntry();
  bindEvents();
  updateTimer();
  restoreInteractionState(interaction);
}

function isRemoteGuessUpdate(previousState, nextState) {
  if (
    !previousState ||
    previousState.phase !== "playing" ||
    nextState.phase !== "playing" ||
    previousState.roundNumber !== nextState.roundNumber ||
    previousState.me !== nextState.me ||
    previousState.isSpectator ||
    nextState.isSpectator
  ) {
    return false;
  }

  const previousMe = previousState.players.find(
    (player) => player.id === previousState.me
  );
  const nextMe = nextState.players.find((player) => player.id === nextState.me);
  if (
    !previousMe ||
    !nextMe ||
    previousMe.attempts !== nextMe.attempts ||
    previousMe.surrendered !== nextMe.surrendered
  ) {
    return false;
  }

  if (
    previousState.players.length !== nextState.players.length ||
    previousState.spectators.length !== nextState.spectators.length
  ) {
    return false;
  }

  const previousPlayers = new Map(
    previousState.players.map((player) => [player.id, player])
  );
  const stablePlayers = nextState.players.every((player) => {
    const previous = previousPlayers.get(player.id);
    return (
      previous &&
      previous.name === player.name &&
      previous.connected === player.connected &&
      previous.wins === player.wins &&
      previous.isBot === player.isBot &&
      previous.botDifficulty === player.botDifficulty
    );
  });
  const previousSpectators = new Map(
    previousState.spectators.map((spectator) => [
      spectator.id,
      spectator.connected
    ])
  );
  const stableSpectators = nextState.spectators.every(
    (spectator) =>
      previousSpectators.get(spectator.id) === spectator.connected
  );
  const remoteActivityChanged = nextState.players.some((player) => {
    if (player.id === nextState.me) return false;
    const previous = previousPlayers.get(player.id);
    return (
      previous?.attempts !== player.attempts ||
      previous?.surrendered !== player.surrendered
    );
  });

  return stablePlayers && stableSpectators && remoteActivityChanged;
}

function patchRemoteGuessUpdate(state) {
  const intelList = app.querySelector(".intel-list");
  const search = app.querySelector("#player-search");
  if (!intelList || !search) return false;
  intelList.innerHTML = state.players
    .map((player) => renderIntelPlayer(player, state))
    .join("");
  return true;
}

function renderEntry() {
  const savedName = escapeHtml(localStorage.getItem(NAME_KEY) || "");
  return `
    <section class="entry">
      <div class="entry-heading">
        <p class="eyebrow">实时职业选手竞猜</p>
        <h1>CS 选手对决</h1>
        <p class="entry-copy">
          <b>读懂履历，抢先锁定答案。</b>2–6 人同房竞技，房主自定义单局时长，每人 8 次机会。
        </p>
        <div class="rule-strip" aria-label="游戏规则">
          <span><b>90</b> 秒默认</span>
          <span><b>8</b> 次猜测</span>
          <span><b>2–6</b> 人</span>
          <span><b>Bo3 / 5 / 7</b></span>
        </div>
      </div>

      <div class="entry-actions">
        <div class="action-panel">
          <div>
            <p class="panel-kicker">新建对局</p>
            <h2>创建房间</h2>
          </div>
          <form id="create-form" class="stack-form">
            <label>
              <span>你的昵称</span>
              <input
                name="name"
                value="${savedName}"
                maxlength="18"
                autocomplete="nickname"
                placeholder="输入昵称"
                required
              >
            </label>
            <fieldset>
              <legend>系列赛</legend>
              <div class="segmented">
                <label><input type="radio" name="bestOf" value="3" checked><span>Bo3</span></label>
                <label><input type="radio" name="bestOf" value="5"><span>Bo5</span></label>
                <label><input type="radio" name="bestOf" value="7"><span>Bo7</span></label>
              </div>
            </fieldset>
            <label class="password-toggle">
              <input id="create-password-toggle" name="requiresPassword" type="checkbox">
              <span class="toggle-control" aria-hidden="true"></span>
              <b>需要密码</b>
            </label>
            <label id="create-password-field" hidden>
              <span>房间密码</span>
              <input
                name="password"
                type="password"
                minlength="4"
                maxlength="32"
                autocomplete="new-password"
                placeholder="4–32 个字符"
                disabled
              >
            </label>
            <button class="button button-primary" type="submit">创建房间</button>
          </form>
        </div>

        <div class="action-panel action-panel-alt">
          <div>
            <p class="panel-kicker">已有房间码</p>
            <h2>加入对局</h2>
          </div>
          <form id="join-form" class="stack-form">
            <label>
              <span>你的昵称</span>
              <input
                name="name"
                value="${savedName}"
                maxlength="18"
                autocomplete="nickname"
                placeholder="输入昵称"
                required
              >
            </label>
            <label>
              <span>6 位房间码</span>
              <input
                class="room-input"
                name="code"
                maxlength="6"
                autocomplete="off"
                placeholder="ABC234"
                required
              >
            </label>
            <label>
              <span>房间密码（如有）</span>
              <input
                name="password"
                type="password"
                maxlength="32"
                autocomplete="current-password"
                placeholder="无密码可留空"
              >
            </label>
            <button class="button button-secondary" type="submit">加入房间</button>
          </form>
        </div>
      </div>

      ${renderRoomDirectory()}

      <footer class="source-note">
        <span>选手资料：</span>
        <a href="https://liquipedia.net/counterstrike/Main_Page" target="_blank" rel="noreferrer">
          Liquipedia Counter-Strike Wiki
        </a>
        <span>· CC BY-SA 3.0 · 出生日期动态计算年龄</span>
        ${dataMeta ? `<span>· ${dataMeta.playablePlayers} 位可玩选手</span>` : ""}
      </footer>
    </section>
  `;
}

function renderRoomDirectory() {
  const selectedRoom = availableRooms.find(
    (room) => room.code === directoryRoomCode
  );
  return `
    <section class="room-directory" id="room-directory">
      <div class="directory-heading">
        <div>
          <p class="panel-kicker">在线房间</p>
          <h2>可加入的房间</h2>
        </div>
        <button
          class="icon-command directory-refresh"
          id="refresh-rooms"
          type="button"
          title="刷新房间"
          aria-label="刷新房间"
        >↻</button>
      </div>
      <div class="room-list">
        ${
          availableRooms.length
            ? availableRooms.map((room) => renderRoomListItem(room)).join("")
            : `<div class="room-list-empty">暂无可加入的房间</div>`
        }
      </div>
      ${selectedRoom ? renderDirectoryJoinForm(selectedRoom) : ""}
    </section>
  `;
}

function renderRoomListItem(room) {
  const difficulty =
    gameDifficultyLabels[room.difficulty] || gameDifficultyLabels.hard;
  const modeLabel = room.joinMode === "spectator" ? "观战" : "加入";
  return `
    <article class="room-list-item">
      <div class="room-list-code">
        <b>${escapeHtml(room.code)}</b>
        <span>${room.hasPassword ? "需密码" : "公开"}</span>
      </div>
      <div class="room-list-meta">
        <b>${escapeHtml(room.hostName)}</b>
        <span>
          BO${room.bestOf} · ${difficulty.label} ·
          ${room.players}/${room.maxPlayers} 玩家 · ${room.spectators} 观战
        </span>
      </div>
      <button
        class="button ${room.joinMode === "spectator" ? "button-quiet" : "button-secondary"} room-list-join"
        type="button"
        data-room-code="${escapeHtml(room.code)}"
      >${modeLabel}</button>
    </article>
  `;
}

function renderDirectoryJoinForm(room) {
  const savedName = escapeHtml(localStorage.getItem(NAME_KEY) || "");
  return `
    <form class="directory-join-form" id="directory-join-form">
      <input name="code" type="hidden" value="${escapeHtml(room.code)}">
      <label>
        <span>你的昵称</span>
        <input
          name="name"
          value="${savedName}"
          maxlength="18"
          autocomplete="nickname"
          placeholder="输入昵称"
          required
        >
      </label>
      ${
        room.hasPassword
          ? `
            <label>
              <span>房间密码</span>
              <input
                name="password"
                type="password"
                maxlength="32"
                autocomplete="current-password"
                placeholder="输入房间密码"
                required
              >
            </label>
          `
          : ""
      }
      <button class="button button-primary" type="submit">
        ${room.joinMode === "spectator" ? "进入观战" : "进入房间"}
      </button>
      <button class="button button-quiet" id="cancel-directory-join" type="button">
        取消
      </button>
    </form>
  `;
}

function renderRoom(state) {
  const me = getMe();
  return `
    <section class="room-view">
      <div class="room-toolbar">
        <div>
          <p class="eyebrow">${phaseLabel(state.phase)}</p>
          <div class="room-title-line">
            <h1>房间 ${escapeHtml(state.code)}</h1>
            <button class="icon-command" id="copy-code" type="button" title="复制房间码" aria-label="复制房间码">
              复制
            </button>
          </div>
        </div>
        <button class="button button-quiet" id="leave-room" type="button">退出房间</button>
      </div>

      ${renderScoreboard(state)}
      ${renderSpectatorList(state)}
      ${
        state.phase === "lobby"
          ? renderLobby(state)
          : state.isSpectator
            ? renderSpectatorGame(state)
            : renderGame(state, me)
      }
    </section>
  `;
}

function renderSpectatorList(state) {
  return `
    <section class="spectator-list" aria-label="观战玩家列表">
      <div>
        <span class="section-label">观战玩家列表</span>
        <b>${state.spectators.length}</b>
      </div>
      <div class="spectator-names">
        ${
          state.spectators.length
            ? state.spectators
                .map(
                  (spectator) => `
                    <span class="${spectator.connected ? "" : "is-offline"}">
                      <i></i>${escapeHtml(spectator.name)}
                      ${spectator.id === state.me ? "<em>你</em>" : ""}
                    </span>
                  `
                )
                .join("")
            : `<span class="spectator-empty">暂无观战玩家</span>`
        }
      </div>
    </section>
  `;
}

function phaseLabel(phase) {
  return {
    lobby: "等待区",
    playing: "回合进行中",
    "round-end": "答案揭晓",
    "series-end": "系列赛结束"
  }[phase];
}

function renderScoreboard(state) {
  const difficulty = gameDifficultyLabels[state.settings.difficulty] || gameDifficultyLabels.hard;
  return `
    <div class="scoreboard" aria-label="系列赛比分">
      <div class="series-label">
        <span>BO${state.settings.bestOf}</span>
        <b>${difficulty.label} · 先到 ${state.settings.winsNeeded} 胜</b>
      </div>
      <div
        class="score-players"
        style="--score-player-count:${Math.max(1, state.players.length)}"
      >
        ${state.players
          .map(
            (player) => `
              <div class="score-player ${player.id === state.me ? "is-me" : ""}">
                <span class="player-swatch" style="--player-color:${player.color}"></span>
                <span class="score-name">${escapeHtml(player.name)}</span>
                <b>${player.wins}</b>
              </div>
            `
          )
          .join("")}
      </div>
    </div>
  `;
}

function renderLobby(state) {
  return `
    <div class="lobby-layout">
      <section class="lobby-settings">
        <p class="section-label">对局设置</p>
        <div class="setting-row">
          <div>
            <h2>系列赛长度</h2>
            <p>平局不计胜场，直到有人拿到目标胜场。</p>
          </div>
          <div class="segmented compact" id="lobby-best-of">
            ${[3, 5, 7]
              .map(
                (bestOf) => `
                  <label class="${state.isHost ? "" : "is-disabled"}">
                    <input
                      type="radio"
                      name="lobbyBestOf"
                      value="${bestOf}"
                      ${state.settings.bestOf === bestOf ? "checked" : ""}
                      ${state.isHost ? "" : "disabled"}
                    >
                    <span>Bo${bestOf}</span>
                  </label>
                `
              )
              .join("")}
          </div>
        </div>
        <div class="setting-row">
          <div>
            <h2>游戏难度</h2>
          </div>
          <div class="segmented compact difficulty-segmented" id="lobby-difficulty">
            ${Object.entries(gameDifficultyLabels)
              .map(
                ([difficulty, definition]) => `
                  <label class="${state.isHost ? "" : "is-disabled"}">
                    <input
                      type="radio"
                      name="lobbyDifficulty"
                      value="${difficulty}"
                      ${state.settings.difficulty === difficulty ? "checked" : ""}
                      ${state.isHost ? "" : "disabled"}
                    >
                    <span>
                      <b>${definition.label}</b>
                      <small>${definition.detail}</small>
                    </span>
                  </label>
                `
              )
              .join("")}
          </div>
        </div>
        <div class="setting-row">
          <div>
            <h2>单局时长</h2>
            <p>可设为 15–600 秒；未修改时默认 90 秒。</p>
          </div>
          ${
            state.isHost
              ? `
                <form class="duration-control" id="round-duration-form">
                  <label for="round-seconds">秒数</label>
                  <input
                    id="round-seconds"
                    name="roundSeconds"
                    type="number"
                    min="15"
                    max="600"
                    step="1"
                    value="${state.settings.roundSeconds}"
                    required
                  >
                  <button class="button button-secondary" type="submit">应用</button>
                </form>
              `
              : `<b class="duration-value">${state.settings.roundSeconds} 秒</b>`
          }
        </div>
        <div class="fixed-rules">
          <div><span>每人机会</span><b>8 次</b></div>
          <div><span>房间人数</span><b>2–6 人</b></div>
        </div>
        ${state.isHost ? renderBotControls(state) : ""}
        ${
          state.isHost
            ? `
              <button
                class="button button-primary start-button"
                id="start-game"
                type="button"
                ${state.players.filter((player) => player.connected).length < 2 ? "disabled" : ""}
              >
                开始系列赛
              </button>
            `
            : `<div class="waiting-line"><span></span>等待房主开始</div>`
        }
      </section>

      <aside class="roster">
        <div class="section-heading">
          <div>
            <p class="section-label">玩家</p>
            <h2>${state.players.length} / 6 已加入</h2>
          </div>
          <span class="room-code-chip">${escapeHtml(state.code)}</span>
        </div>
        <div class="roster-list">
          ${state.players.map((player) => renderRosterPlayer(player, state)).join("")}
          ${Array.from({ length: 6 - state.players.length }, () => `
            <div class="roster-player empty">
              <span class="empty-avatar"></span>
              <div><b>空位</b><small>等待玩家加入</small></div>
            </div>
          `).join("")}
        </div>
      </aside>
    </div>
  `;
}

function renderBotControls(state) {
  const available = Object.entries(botDifficultyLabels);
  const disabled = state.players.length >= 6;
  return `
    <form class="bot-controls" id="bot-form">
      <div>
        <p class="section-label">机器人</p>
        <h2>添加机器人</h2>
      </div>
      <div class="bot-action">
        <label>
          <span>难度</span>
          <select name="difficulty" id="bot-difficulty" ${disabled ? "disabled" : ""}>
            ${available
              .map(
                ([difficulty, level]) => `
                  <option value="${escapeHtml(difficulty)}">${escapeHtml(
                    difficulty
                  )} · ${level}</option>
                `
              )
              .join("")}
          </select>
        </label>
        <button class="button button-secondary" type="submit" ${disabled ? "disabled" : ""}>
          添加机器人
        </button>
      </div>
    </form>
  `;
}

function renderRosterPlayer(player, state) {
  const initials = escapeHtml(player.name.slice(0, 2).toUpperCase());
  const roleLabel = player.isBot
    ? `机器人 · ${botDifficultyLabels[player.botDifficulty]}难度`
    : player.id === state.hostId
      ? "房主"
      : "玩家";
  return `
    <div class="roster-player ${player.isBot ? "is-bot" : ""}">
      <span class="player-avatar" style="--player-color:${player.color}">${initials}</span>
      <div>
        <b>${escapeHtml(player.name)} ${player.id === state.me ? "<em>你</em>" : ""}</b>
        <small>${player.connected ? roleLabel : `${roleLabel} · 已离线`}</small>
      </div>
      ${
        state.isHost && player.isBot
          ? `
            <button
              class="remove-bot"
              type="button"
              data-bot-id="${escapeHtml(player.id)}"
              title="移除 ${escapeHtml(player.name)}"
              aria-label="移除 ${escapeHtml(player.name)}"
            >×</button>
          `
          : `<span class="online-dot ${player.connected ? "" : "offline"}"></span>`
      }
    </div>
  `;
}

function renderGame(state, me) {
  return `
    ${state.roundResult && state.revealEndsAt ? renderAnswerOverlay(state) : ""}
    ${state.phase === "series-end" && !state.revealEndsAt ? renderSeriesResult(state) : ""}
    <div class="game-layout">
      <section class="guess-stage">
        <div class="round-head">
          <div>
            <p class="section-label">第 ${state.roundNumber} 局</p>
            <h2>${state.phase === "playing" ? "锁定神秘选手" : "本局猜测记录"}</h2>
          </div>
          ${renderTimer(state)}
        </div>
        ${renderGuessControl(state, me)}
        ${renderGuessTable(me)}
      </section>
      <aside class="intel-rail">
        <div class="intel-heading">
          <div>
            <p class="section-label">实时战报</p>
            <h2>对手进度</h2>
          </div>
          <span>隐藏选手名</span>
        </div>
        <div class="intel-list">
          ${state.players.map((player) => renderIntelPlayer(player, state)).join("")}
        </div>
        <div class="legend">
          <span><i class="legend-correct"></i>完全匹配</span>
          <span><i class="legend-close"></i>接近</span>
          <span><i class="legend-wrong"></i>不匹配</span>
        </div>
      </aside>
    </div>
  `;
}

function renderSpectatorGame(state) {
  return `
    ${state.roundResult && state.revealEndsAt ? renderAnswerOverlay(state) : ""}
    ${state.phase === "series-end" && !state.revealEndsAt ? renderSeriesResult(state) : ""}
    <section class="spectator-stage">
      <div class="round-head">
        <div>
          <p class="section-label">观战视角 · 第 ${state.roundNumber} 局</p>
          <h2>${state.phase === "playing" ? "实时猜测记录" : "本局猜测记录"}</h2>
        </div>
        ${renderTimer(state, null)}
      </div>
      <div class="spectator-player-list">
        ${state.players
          .map(
            (player) => `
              <section class="spectator-player">
                <div class="spectator-player-head">
                  <div>
                    <span class="player-swatch" style="--player-color:${player.color}"></span>
                    <h3>${escapeHtml(player.name)}</h3>
                    ${player.isBot ? `<em>机器人</em>` : ""}
                  </div>
                  <span>${player.surrendered ? "已投降" : `${player.attempts} / ${state.settings.maxGuesses}`}</span>
                </div>
                ${renderGuessTable(player, "尚未提交猜测")}
              </section>
            `
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderTimer(state, me = getMe()) {
  const stopped = state.phase !== "playing";
  return `
    <div class="round-status">
      ${
        me
          ? `
            <div class="attempt-counter">
              <span>${me.surrendered ? "本局状态" : "剩余机会"}</span>
              ${
                me.surrendered
                  ? "<b class=\"is-surrendered\">已投降</b>"
                  : `<b>${me.guessesRemaining}<small> / ${state.settings.maxGuesses}</small></b>`
              }
            </div>
          `
          : ""
      }
      <div
        class="timer ${stopped ? "is-stopped" : ""}"
        id="round-timer"
        style="--timer-progress:${stopped ? 0 : 1}"
      >
        <div><b id="timer-value">${stopped ? "00" : state.settings.roundSeconds}</b><span>SEC</span></div>
      </div>
    </div>
  `;
}

function renderGuessControl(state, me) {
  const surrendered = Boolean(me.surrendered);
  const disabled =
    state.phase !== "playing" || surrendered || me.guessesRemaining <= 0;
  return `
    <div class="round-actions">
      <form class="guess-control" id="guess-form">
        <div class="search-wrap">
          <label for="player-search">输入职业选手 ID</label>
          <input
            id="player-search"
            name="player"
            value="${escapeHtml(draftGuess)}"
            autocomplete="off"
            placeholder="${surrendered ? "你已投降本局" : disabled ? "本局不可继续猜测" : "例如：输入 t 查找 Twistzz"}"
            aria-autocomplete="list"
            aria-controls="suggestions"
            ${disabled ? "disabled" : ""}
          >
          <div class="suggestions ${suggestions.length && !disabled ? "is-open" : ""}" id="suggestions" role="listbox">
            ${suggestions.map((player, index) => renderSuggestion(player, index)).join("")}
          </div>
        </div>
        <button class="button button-primary guess-button" type="submit" ${disabled ? "disabled" : ""}>
          提交猜测
        </button>
      </form>
      <button
        class="button button-danger surrender-button"
        id="surrender-round"
        type="button"
        ${state.phase !== "playing" || surrendered ? "disabled" : ""}
      >
        ${surrendered ? "已投降" : "投降本局"}
      </button>
    </div>
    ${
      surrendered && state.phase === "playing"
        ? `<p class="input-note">你已退出本局，其他玩家仍可继续猜测；下一局会自动恢复。</p>`
        : me.guessesRemaining <= 0 && state.phase === "playing"
          ? `<p class="input-note">机会已用完，等待本局结束。</p>`
          : ""
    }
  `;
}

function renderSuggestion(player, index) {
  const status = statusLabels[player.teamStatus] || player.teamStatus;
  return `
    <button
      class="suggestion ${index === highlightedSuggestion ? "is-highlighted" : ""}"
      type="button"
      role="option"
      data-player-id="${escapeHtml(player.id)}"
      aria-selected="${index === highlightedSuggestion}"
    >
      <span class="suggestion-monogram">${escapeHtml(player.handle.slice(0, 2).toUpperCase())}</span>
      <span>
        <b>${escapeHtml(player.handle)}</b>
        <small>${escapeHtml(player.realName || player.nationality)}</small>
      </span>
      <em>${escapeHtml(formatPlayerTeam(player))}</em>
    </button>
  `;
}

function renderGuessTable(me, emptyLabel = "你的猜测会显示在这里") {
  return `
    <div class="guess-history">
      <table>
        <thead>
          <tr>
            <th>选手</th>
            ${fieldOrder.map(([, label]) => `<th>${label}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${
            me.guesses.length
              ? me.guesses.map((guess) => renderGuessRow(guess)).join("")
              : `
                <tr class="empty-row">
                  <td colspan="7">${escapeHtml(emptyLabel)}</td>
                </tr>
              `
          }
        </tbody>
      </table>
    </div>
  `;
}

function renderGuessRow(guess) {
  return `
    <tr class="${guess.isCorrect ? "is-answer" : ""}">
      <td class="handle-cell">
        <b>${escapeHtml(guess.player.handle)}</b>
        <small>${escapeHtml(guess.player.realName)}</small>
      </td>
      ${fieldOrder
        .map(([field]) => renderComparisonCell(field, guess.player[field], guess.comparison[field], guess.player))
        .join("")}
    </tr>
  `;
}

function renderComparisonCell(field, value, comparison, player) {
  const arrow =
    comparison.direction === "up"
      ? '<span class="direction" title="答案更大">↑<small>答案更大</small></span>'
      : comparison.direction === "down"
        ? '<span class="direction" title="答案更小">↓<small>答案更小</small></span>'
        : "";
  let displayValue = value;
  if (field === "team") {
    displayValue = formatPlayerTeam(player);
  } else if (displayValue === null || displayValue === undefined || displayValue === "") {
    displayValue = "未知";
  }
  return `
    <td class="compare-cell status-${comparison.status}">
      <span>${escapeHtml(displayValue)}</span>${arrow}
    </td>
  `;
}

function formatPlayerTeam(player) {
  const status = statusLabels[player.teamStatus] || player.teamStatus || "无队伍";
  if (player.teamStatus === "retired") return status;
  if (!player.team) return status;
  if (player.teamStatus === "active") return player.team;
  const suffix = player.teamStatus === "coach" ? "教练" : status;
  return `${player.team} · ${suffix}`;
}

function renderIntelPlayer(player, state) {
  const isMe = player.id === state.me;
  return `
    <div class="intel-player">
      <div class="intel-player-head">
        <div>
          <span class="player-swatch" style="--player-color:${player.color}"></span>
          <b>${escapeHtml(player.name)}${isMe ? " · 你" : ""}</b>
        </div>
        <span class="${player.surrendered ? "is-surrendered" : ""}">
          ${player.surrendered ? "已投降" : `${player.attempts} / ${state.settings.maxGuesses}`}
        </span>
      </div>
      <div class="intel-guesses">
        ${
          player.guesses.length
            ? player.guesses
                .slice(0, 8)
                .map((guess) => renderIntelGuess(guess, isMe))
                .join("")
            : `<div class="intel-empty">${player.surrendered ? "本局已投降" : "尚未提交猜测"}</div>`
        }
      </div>
    </div>
  `;
}

function renderIntelGuess(guess, isMe) {
  const label = guess.isCorrect ? "命中" : "未命中";
  return `
    <div class="intel-guess">
      <span>${isMe && guess.player ? escapeHtml(guess.player.handle) : label}</span>
      <div class="result-dots" aria-label="${label}">
        ${fieldOrder
          .map(
            ([field]) => `
              <i
                class="dot-${guess.comparison[field].status}"
                title="${fieldOrder.find(([key]) => key === field)[1]}"
              >${
                guess.comparison[field].direction === "up"
                  ? "↑"
                  : guess.comparison[field].direction === "down"
                    ? "↓"
                    : ""
              }</i>
            `
          )
          .join("")}
      </div>
    </div>
  `;
}

function formatAnswerTeam(answer) {
  return formatPlayerTeam(answer);
}

function renderAnswerOverlay(state) {
  const result = state.roundResult;
  const winner = result.winnerId
    ? state.players.find((player) => player.id === result.winnerId)
    : null;
  const seriesWinner = state.seriesWinnerId
    ? state.players.find((player) => player.id === state.seriesWinnerId)
    : null;
  const answer = result.answer;
  const remaining = Math.max(0, Math.ceil((state.revealEndsAt - Date.now()) / 1000));
  return `
    <div class="answer-overlay" role="dialog" aria-modal="true" aria-labelledby="answer-title">
      <section class="answer-dialog">
        <div class="answer-reveal-head">
          <div>
            <p class="section-label">${escapeHtml(reasonLabels[result.reason])}</p>
            <h2>
              ${seriesWinner
                ? `${escapeHtml(seriesWinner.name)} 赢下系列赛`
                : winner
                  ? `${escapeHtml(winner.name)} 赢下本局`
                  : "本局平局"}
            </h2>
          </div>
          <div class="reveal-next">
            <b id="reveal-countdown">${remaining}</b>
            <span>${seriesWinner ? "秒后显示赛果" : "秒后自动下一局"}</span>
          </div>
        </div>
        <div class="answer-identity">
          <span>本局答案</span>
          <h1 id="answer-title">${escapeHtml(answer.handle)}</h1>
          <p>${escapeHtml(answer.realName || "未公开真实姓名")}</p>
        </div>
        <div class="answer-details">
          <div><span>队伍</span><b>${escapeHtml(formatAnswerTeam(answer))}</b></div>
          <div><span>国籍</span><b>${escapeHtml(answer.nationality)}</b></div>
          <div><span>年龄</span><b>${answer.age == null ? "未知" : `${answer.age} 岁`}</b></div>
          <div><span>位置</span><b>${escapeHtml(answer.role)}</b></div>
          <div><span>Major 冠军</span><b>${answer.majorWins} 次</b></div>
          <div><span>Major 参赛</span><b>${answer.majorAppearances} 次</b></div>
        </div>
      </section>
    </div>
  `;
}

function renderSeriesResult(state) {
  const winner = state.players.find((player) => player.id === state.seriesWinnerId);
  return `
    <section class="round-result series-result">
      <div>
        <p class="section-label">系列赛结束</p>
        <h2>${escapeHtml(winner?.name || "胜者")} 获胜</h2>
      </div>
      ${
        state.isHost
          ? `
            <button class="button button-secondary" id="rematch" type="button">
              重新开始
            </button>
          `
          : `<div class="waiting-line"><span></span>等待房主重新开始</div>`
      }
    </section>
  `;
}

function bindEvents() {
  document.querySelector("#create-form")?.addEventListener("submit", createRoom);
  document.querySelector("#join-form")?.addEventListener("submit", joinRoom);
  document
    .querySelector("#create-password-toggle")
    ?.addEventListener("change", toggleCreatePassword);
  document
    .querySelector("#directory-join-form")
    ?.addEventListener("submit", joinDirectoryRoom);
  document.querySelector("#refresh-rooms")?.addEventListener("click", () => {
    refreshRoomDirectory(true);
  });
  document.querySelector("#cancel-directory-join")?.addEventListener("click", () => {
    directoryRoomCode = null;
    render();
  });
  document.querySelectorAll("[data-room-code]").forEach((button) => {
    button.addEventListener("click", () => openDirectoryRoom(button.dataset.roomCode));
  });
  document.querySelector("#copy-code")?.addEventListener("click", copyRoomCode);
  document.querySelector("#leave-room")?.addEventListener("click", leaveRoom);
  document.querySelector("#start-game")?.addEventListener("click", startGame);
  document.querySelector("#rematch")?.addEventListener("click", startGame);
  document.querySelector("#guess-form")?.addEventListener("submit", submitGuess);
  document.querySelector("#surrender-round")?.addEventListener("click", surrenderRound);
  document.querySelector("#bot-form")?.addEventListener("submit", addBot);
  document
    .querySelector("#round-duration-form")
    ?.addEventListener("submit", updateRoundSeconds);
  document.querySelectorAll("[data-bot-id]").forEach((button) => {
    button.addEventListener("click", () => removeBot(button.dataset.botId));
  });
  document.querySelectorAll("input[name='lobbyBestOf']").forEach((input) => {
    input.addEventListener("change", updateBestOf);
  });
  document.querySelectorAll("input[name='lobbyDifficulty']").forEach((input) => {
    input.addEventListener("change", updateDifficulty);
  });
  const search = document.querySelector("#player-search");
  search?.addEventListener("input", searchPlayers);
  search?.addEventListener("keydown", navigateSuggestions);
  document.querySelectorAll("[data-player-id]").forEach((button) => {
    button.addEventListener("click", () => chooseSuggestion(button.dataset.playerId));
  });
}

function toggleCreatePassword(event) {
  const enabled = event.currentTarget.checked;
  const field = document.querySelector("#create-password-field");
  const input = field?.querySelector("input");
  if (!field || !input) return;
  field.hidden = !enabled;
  input.disabled = !enabled;
  input.required = enabled;
  if (enabled) input.focus();
  else input.value = "";
}

async function createRoom(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const name = form.get("name").trim();
  try {
    const response = await emitAck("room:create", {
      sessionId,
      name,
      bestOf: Number(form.get("bestOf")),
      password: form.get("requiresPassword") ? String(form.get("password") || "") : ""
    });
    rememberRoom(response.code, name);
  } catch (error) {
    toast(error.message);
  }
}

async function joinRoom(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  await joinRoomWithDetails({
    name: form.get("name"),
    code: form.get("code"),
    password: form.get("password")
  });
}

async function joinDirectoryRoom(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  await joinRoomWithDetails({
    name: form.get("name"),
    code: form.get("code"),
    password: form.get("password")
  });
}

async function joinRoomWithDetails({ name, code, password = "" }) {
  const cleanPlayerName = String(name || "").trim();
  const cleanCode = String(code || "")
    .toUpperCase()
    .replace(/[^A-Z2-9]/g, "");
  try {
    const response = await emitAck("room:join", {
      code: cleanCode,
      sessionId,
      name: cleanPlayerName,
      password: String(password || "")
    });
    rememberRoom(response.code, cleanPlayerName);
    directoryRoomCode = null;
  } catch (error) {
    toast(error.message);
  }
}

async function openDirectoryRoom(code) {
  const room = availableRooms.find((entry) => entry.code === code);
  if (!room) return;
  const savedName = localStorage.getItem(NAME_KEY) || "";
  if (savedName && !room.hasPassword) {
    await joinRoomWithDetails({ code, name: savedName });
    return;
  }
  directoryRoomCode = code;
  render();
  const input = document.querySelector(
    room.hasPassword
      ? "#directory-join-form input[name='password']"
      : "#directory-join-form input[name='name']"
  );
  input?.focus();
}

async function refreshRoomDirectory(forceRender = false) {
  try {
    const response = await fetch("/api/rooms");
    if (!response.ok) throw new Error("房间列表加载失败");
    const rooms = await response.json();
    const changed =
      JSON.stringify(rooms) !== JSON.stringify(availableRooms);
    availableRooms = rooms;
    if (
      !roomState &&
      changed &&
      (forceRender ||
        (!directoryRoomCode &&
          !document.activeElement?.closest("form")))
    ) {
      render();
    }
  } catch {
    if (forceRender) toast("房间列表刷新失败");
  }
}

async function copyRoomCode() {
  try {
    await navigator.clipboard.writeText(roomState.code);
    toast(`房间码 ${roomState.code} 已复制`, "success");
  } catch {
    toast(`房间码：${roomState.code}`, "success");
  }
}

async function leaveRoom() {
  try {
    await emitAck("room:leave", { code: roomState.code, sessionId });
  } catch {
    // Local navigation should still succeed if the room already expired.
  }
  clearRememberedRoom();
  roomState = null;
  selectedPlayer = null;
  suggestions = [];
  draftGuess = "";
  directoryRoomCode = null;
  render();
  refreshRoomDirectory();
}

async function updateBestOf(event) {
  try {
    await emitAck("room:settings", {
      code: roomState.code,
      sessionId,
      bestOf: Number(event.currentTarget.value)
    });
  } catch (error) {
    toast(error.message);
  }
}

async function updateDifficulty(event) {
  try {
    await emitAck("room:settings", {
      code: roomState.code,
      sessionId,
      difficulty: event.currentTarget.value
    });
  } catch (error) {
    toast(error.message);
  }
}

async function updateRoundSeconds(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    await emitAck("room:settings", {
      code: roomState.code,
      sessionId,
      roundSeconds: Number(form.get("roundSeconds"))
    });
    toast("单局时长已更新", "success");
  } catch (error) {
    toast(error.message);
    render();
  }
}

async function addBot(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    await emitAck("room:bot:add", {
      code: roomState.code,
      sessionId,
      difficulty: form.get("difficulty")
    });
  } catch (error) {
    toast(error.message);
  }
}

async function removeBot(botId) {
  try {
    await emitAck("room:bot:remove", {
      code: roomState.code,
      sessionId,
      botId
    });
  } catch (error) {
    toast(error.message);
  }
}

async function startGame() {
  try {
    await emitAck("room:start", { code: roomState.code, sessionId });
  } catch (error) {
    toast(error.message);
  }
}

async function searchPlayers(event) {
  draftGuess = event.currentTarget.value;
  selectedPlayer = null;
  const query = draftGuess.trim();
  if (!query) {
    suggestions = [];
    highlightedSuggestion = 0;
    render();
    document.querySelector("#player-search")?.focus();
    return;
  }
  const sequence = ++searchSequence;
  try {
    const response = await fetch(`/api/players/search?q=${encodeURIComponent(query)}`, {
      headers: {
        "x-room-code": roomState.code,
        "x-session-id": sessionId
      }
    });
    if (!response.ok) throw new Error("搜索失败");
    const results = await response.json();
    if (sequence !== searchSequence) return;
    suggestions = results;
    highlightedSuggestion = 0;
    render();
    const input = document.querySelector("#player-search");
    input?.focus();
    input?.setSelectionRange(draftGuess.length, draftGuess.length);
  } catch {
    suggestions = [];
  }
}

function navigateSuggestions(event) {
  if (!suggestions.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    highlightedSuggestion = (highlightedSuggestion + 1) % suggestions.length;
    render();
    document.querySelector("#player-search")?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    highlightedSuggestion =
      (highlightedSuggestion - 1 + suggestions.length) % suggestions.length;
    render();
    document.querySelector("#player-search")?.focus();
  } else if (event.key === "Enter") {
    event.preventDefault();
    chooseSuggestion(suggestions[highlightedSuggestion].id);
  } else if (event.key === "Escape") {
    suggestions = [];
    render();
  }
}

function chooseSuggestion(playerId) {
  selectedPlayer = suggestions.find((player) => player.id === playerId);
  if (!selectedPlayer) return;
  draftGuess = selectedPlayer.handle;
  suggestions = [];
  render();
  document.querySelector("#player-search")?.focus();
}

async function submitGuess(event) {
  event.preventDefault();
  let player = selectedPlayer;
  if (!player) {
    const exact = suggestions.find(
      (item) => item.handle.toLocaleLowerCase() === draftGuess.trim().toLocaleLowerCase()
    );
    player = exact || (suggestions.length === 1 ? suggestions[0] : null);
  }
  if (!player) {
    toast("请先从提示列表中选择一名选手");
    return;
  }
  try {
    await emitAck("round:guess", {
      code: roomState.code,
      sessionId,
      playerId: player.id
    });
    draftGuess = "";
    selectedPlayer = null;
    suggestions = [];
    render();
  } catch (error) {
    toast(error.message);
  }
}

async function surrenderRound() {
  if (!window.confirm("确认投降本局？你将无法继续猜测，但其他玩家可以继续。")) {
    return;
  }
  try {
    await emitAck("round:surrender", {
      code: roomState.code,
      sessionId
    });
    draftGuess = "";
    selectedPlayer = null;
    suggestions = [];
  } catch (error) {
    toast(error.message);
  }
}

function updateTimer() {
  const revealCountdown = document.querySelector("#reveal-countdown");
  if (revealCountdown && roomState?.revealEndsAt) {
    const remaining = Math.max(
      0,
      Math.ceil((roomState.revealEndsAt - Date.now()) / 1000)
    );
    revealCountdown.textContent = String(remaining);
    timerFrame = requestAnimationFrame(updateTimer);
    return;
  }
  const timer = document.querySelector("#round-timer");
  if (!timer || roomState?.phase !== "playing") return;
  const remainingMs = Math.max(0, roomState.deadline - Date.now());
  const remaining = Math.ceil(remainingMs / 1000);
  const progress = remainingMs / (roomState.settings.roundSeconds * 1000);
  timer.style.setProperty("--timer-progress", String(progress));
  timer.classList.toggle("is-critical", remaining <= 15);
  const value = document.querySelector("#timer-value");
  if (value) value.textContent = String(remaining).padStart(2, "0");
  timerFrame = requestAnimationFrame(updateTimer);
}

socket.on("connect", async () => {
  setConnection(true);
  const code = localStorage.getItem(ROOM_KEY);
  const name = localStorage.getItem(NAME_KEY);
  if (code && name) {
    try {
      await emitAck("room:join", { code, name, sessionId });
    } catch {
      clearRememberedRoom();
      render();
    }
  }
});

socket.on("disconnect", () => setConnection(false));

socket.on("room:state", (state) => {
  const previousState = roomState;
  const previousRoundNumber = roomState?.roundNumber;
  const roundChanged =
    previousRoundNumber !== undefined && state.roundNumber !== previousRoundNumber;
  const canPatchRemoteGuess = isRemoteGuessUpdate(previousState, state);
  roomState = state;
  if (roundChanged) {
    selectedPlayer = null;
    suggestions = [];
    highlightedSuggestion = 0;
    draftGuess = "";
  }
  const me =
    state.players.find((player) => player.id === state.me) ||
    state.spectators.find((spectator) => spectator.id === state.me);
  rememberRoom(state.code, me?.name || "");
  directoryRoomCode = null;
  if (!canPatchRemoteGuess || !patchRemoteGuessUpdate(state)) {
    render({ preserveInteraction: !roundChanged });
  }
});

themeToggle?.addEventListener("click", toggleTheme);

fetch("/api/data-meta")
  .then((response) => response.json())
  .then((meta) => {
    dataMeta = meta;
    if (!roomState) render();
  })
  .catch(() => {});

refreshRoomDirectory();
setInterval(() => refreshRoomDirectory(), 5_000);

render();
