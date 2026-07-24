import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
const chromePath =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const artifacts = path.resolve("test-artifacts");
const playerDocument = JSON.parse(
  await fs.readFile(path.resolve("data/players.json"), "utf8")
);
const automaticGuessIds = playerDocument.players
  .filter(
    (player) =>
      player.playable !== false &&
      player.id !== "twistzz" &&
      Number(player.majorAppearances || 0) >= 2 &&
      !["retired", "benched"].includes(player.teamStatus)
  )
  .slice(0, 15)
  .map((player) => player.id);
const excludedFromEasy = playerDocument.players.find(
  (player) =>
    player.playable !== false &&
    player.handle &&
    (Number(player.majorAppearances || 0) < 2 ||
      ["retired", "benched"].includes(player.teamStatus))
);

await fs.mkdir(artifacts, { recursive: true });

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true
});
const errors = [];
const hostContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const guestContext = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1
});
const spectatorContext = await browser.newContext({
  viewport: { width: 1100, height: 900 }
});
for (const context of [hostContext, guestContext, spectatorContext]) {
  await context.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, "randomUUID", {
      configurable: true,
      value: undefined
    });
  });
}
const host = await hostContext.newPage();
const guest = await guestContext.newPage();
const spectator = await spectatorContext.newPage();

async function submitGuessBatch(page, roomCode, playerIds) {
  await page.evaluate(
    async ({ code, ids }) => {
      const client = window.io({ transports: ["websocket", "polling"] });
      await new Promise((resolve) => client.once("connect", resolve));
      const currentSessionId = localStorage.getItem("weekends:session");
      for (const playerId of ids) {
        const response = await new Promise((resolve) => {
          client.emit(
            "round:guess",
            { code, sessionId: currentSessionId, playerId },
            resolve
          );
        });
        if (!response?.ok || response.isCorrect) break;
      }
      client.disconnect();
    },
    { code: roomCode, ids: playerIds }
  );
}

for (const page of [host, guest, spectator]) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
}

try {
  await host.goto(baseUrl, { waitUntil: "networkidle" });
  assert.equal(await host.title(), "MultiFriberg");
  const initialTheme = await host.evaluate(
    () => document.documentElement.dataset.theme
  );
  await host.locator("#theme-toggle").click();
  const toggledTheme = await host.evaluate(
    () => document.documentElement.dataset.theme
  );
  assert.notEqual(toggledTheme, initialTheme);
  await host.reload({ waitUntil: "networkidle" });
  assert.equal(
    await host.evaluate(() => document.documentElement.dataset.theme),
    toggledTheme,
    "theme choice was not persisted"
  );
  if (toggledTheme !== "light") await host.locator("#theme-toggle").click();
  await host.screenshot({
    path: path.join(artifacts, "home-light-desktop.png"),
    fullPage: true
  });
  if (
    (await host.evaluate(() => document.documentElement.dataset.theme)) !==
    "dark"
  ) {
    await host.locator("#theme-toggle").click();
  }
  await host.screenshot({
    path: path.join(artifacts, "home-desktop.png"),
    fullPage: true
  });
  await host.locator("#create-form input[name='name']").fill("Alpha");
  await host.locator("#create-password-toggle").check();
  await host.locator("#create-form input[name='password']").fill("major2026");
  await host.locator("#create-form button[type='submit']").click();
  await host.locator(".room-title-line h1").waitFor();
  const roomCode = (await host.locator(".room-title-line h1").textContent()).split(" ").at(-1);
  assert.match(roomCode, /^[A-Z2-9]{6}$/);

  const botOptions = await host.locator("#bot-difficulty option").allTextContents();
  assert.deepEqual(botOptions, [
    "dank1ng_bot · 低",
    "advent_bot · 中",
    "玩机器_bot · 高"
  ]);
  await host.locator("#bot-difficulty").selectOption("玩机器_bot");
  await host.locator("#bot-form button[type='submit']").click();
  await host.locator(".roster-player.is-bot").getByText("玩机器_bot", { exact: true }).waitFor();
  await host.locator("#bot-difficulty").selectOption("玩机器_bot");
  await host.locator("#bot-form button[type='submit']").click();
  await host
    .locator(".roster-player.is-bot")
    .getByText("玩机器_bot #2", { exact: true })
    .waitFor();
  assert.equal(await host.locator(".roster-player.is-bot").count(), 2);
  await host.locator('[data-bot-id]').last().click();
  await host
    .locator(".roster-player.is-bot")
    .getByText("玩机器_bot #2", { exact: true })
    .waitFor({ state: "detached" });
  await host.locator('input[name="lobbyDifficulty"][value="easy"]').check();
  await host.getByText("简单 · 先到 2 胜", { exact: true }).waitFor();
  await host.locator("#round-seconds").fill("120");
  await host.locator("#round-duration-form button[type='submit']").click();
  await host.locator("#round-seconds").waitFor();
  assert.equal(await host.locator("#round-seconds").inputValue(), "120");
  await host.locator("#bot-difficulty").selectOption("advent_bot");
  await host.locator("#bot-difficulty").focus();

  await guest.goto(baseUrl, { waitUntil: "networkidle" });
  await guest.screenshot({
    path: path.join(artifacts, "home-mobile.png"),
    fullPage: true
  });
  await guest.locator("#join-form input[name='name']").fill("Bravo");
  await guest.locator("#join-form input[name='code']").fill(roomCode);
  await guest.locator("#join-form input[name='password']").fill("major2026");
  await guest.locator("#join-form button[type='submit']").click();
  await guest.getByText("3 / 6 已加入").waitFor();
  await host.getByText("3 / 6 已加入").waitFor();
  assert.equal((await guest.locator(".duration-value").textContent()).trim(), "120 秒");
  assert.equal(await host.locator("#bot-difficulty").inputValue(), "advent_bot");
  assert.equal(
    await host.evaluate(() => document.activeElement?.id),
    "bot-difficulty",
    "remote lobby updates interrupted the host control"
  );
  assert.equal(await guest.locator("#bot-form").count(), 0);
  assert.equal(
    await guest.locator('input[name="lobbyDifficulty"][value="easy"]').isChecked(),
    true
  );

  await host.screenshot({
    path: path.join(artifacts, "lobby-desktop.png"),
    fullPage: true
  });
  await guest.screenshot({
    path: path.join(artifacts, "lobby-mobile.png"),
    fullPage: true
  });
  await host.setViewportSize({ width: 390, height: 844 });
  await host.screenshot({
    path: path.join(artifacts, "lobby-host-mobile.png"),
    fullPage: true
  });
  const hostMobileFits = await host.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
  );
  assert.equal(hostMobileFits, true, "mobile host controls have horizontal overflow");
  await host.setViewportSize({ width: 1440, height: 1000 });

  await host.locator('[data-bot-id]').click();
  await host.getByText("2 / 6 已加入").waitFor();
  await guest.getByText("2 / 6 已加入").waitFor();

  await host.locator("#start-game").click();
  await host.locator("#player-search").waitFor();
  await guest.locator("#round-timer").waitFor();
  const initialRoundSeconds = Number(await host.locator("#timer-value").textContent());
  assert.ok(
    initialRoundSeconds <= 120 && initialRoundSeconds >= 118,
    "custom round duration was not applied"
  );

  await spectator.goto(baseUrl, { waitUntil: "networkidle" });
  const listedRoom = spectator.locator(
    `.room-list-item:has([data-room-code="${roomCode}"])`
  );
  await listedRoom.waitFor();
  await listedRoom.getByRole("button", { name: "观战" }).click();
  await spectator.locator("#directory-join-form input[name='name']").fill("Viewer");
  await spectator
    .locator("#directory-join-form input[name='password']")
    .fill("major2026");
  await spectator.locator("#directory-join-form button[type='submit']").click();
  await spectator.locator(".spectator-stage").waitFor();
  await host.getByText("Viewer", { exact: true }).waitFor();
  await guest.getByText("Viewer", { exact: true }).waitFor();
  assert.equal(await spectator.locator("#guess-form").count(), 0);
  const excludedSearchIds = await host.evaluate(
    async ({ code, playerHandle }) => {
      const response = await fetch(
        `/api/players/search?q=${encodeURIComponent(playerHandle)}`,
        {
          headers: {
            "x-room-code": code,
            "x-session-id": localStorage.getItem("weekends:session")
          }
        }
      );
      return (await response.json()).map((player) => player.id);
    },
    { code: roomCode, playerHandle: excludedFromEasy.handle }
  );
  assert.equal(
    excludedSearchIds.includes(excludedFromEasy.id),
    true,
    "easy search hid a player outside the answer difficulty"
  );
  await host.locator("#player-search").fill("twi");
  await host.getByText("Twistzz", { exact: true }).waitFor();
  await host.locator("#player-search").evaluate((input) => input.setSelectionRange(1, 1));
  await host.evaluate(() => {
    window.__playerSearchNode = document.querySelector("#player-search");
  });
  const unrestrictedGuess = await guest.evaluate(
    async ({ code, playerId }) => {
      const client = window.io({ transports: ["websocket", "polling"] });
      await new Promise((resolve) => client.once("connect", resolve));
      const response = await new Promise((resolve) => {
        client.emit(
          "round:guess",
          {
            code,
            sessionId: localStorage.getItem("weekends:session"),
            playerId
          },
          resolve
        );
      });
      client.disconnect();
      return response;
    },
    { code: roomCode, playerId: excludedFromEasy.id }
  );
  assert.equal(unrestrictedGuess.ok, true);
  await host.waitForTimeout(250);
  assert.equal(await host.locator("#player-search").inputValue(), "twi");
  assert.deepEqual(
    await host.locator("#player-search").evaluate((input) => ({
      active: document.activeElement === input,
      sameNode: window.__playerSearchNode === input,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd
    })),
    { active: true, sameNode: true, selectionStart: 1, selectionEnd: 1 },
    "remote game updates replaced or interrupted the host search"
  );
  guest.once("dialog", (dialog) => dialog.accept());
  await guest.locator("#surrender-round").click();
  await guest.getByText("你已退出本局", { exact: false }).waitFor();
  await host
    .locator(".intel-player")
    .filter({ hasText: "Bravo" })
    .getByText("已投降", { exact: true })
    .waitFor();
  assert.deepEqual(
    await host.locator("#player-search").evaluate((input) => ({
      active: document.activeElement === input,
      sameNode: window.__playerSearchNode === input,
      value: input.value,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd
    })),
    { active: true, sameNode: true, value: "twi", selectionStart: 1, selectionEnd: 1 },
    "remote surrender replaced or interrupted the host search"
  );
  assert.equal(await guest.locator("#player-search").isDisabled(), true);
  await host.getByText("Twistzz", { exact: true }).waitFor();
  await host.getByText("Twistzz", { exact: true }).click();
  await host.locator("#guess-form button[type='submit']").click();
  await host.locator(".guess-history .handle-cell").first().waitFor();
  assert.match(
    await host.locator(".guess-history tbody tr").first().textContent(),
    /加拿大/,
    "guess result did not render the Chinese nationality"
  );
  await guest.locator(".intel-guess").first().waitFor();
  await spectator
    .locator(".spectator-player")
    .filter({ hasText: "Alpha" })
    .getByText("Twistzz", { exact: true })
    .waitFor();

  if (roomCode && (await guest.locator(".round-result").count()) === 0) {
    const guestIntel = await guest.locator(".intel-list").textContent();
    assert.equal(guestIntel.includes("Twistzz"), false, "opponent saw the guessed handle");
  }

  await host.screenshot({
    path: path.join(artifacts, "game-desktop.png"),
    fullPage: true
  });
  await guest.screenshot({
    path: path.join(artifacts, "game-mobile.png"),
    fullPage: true
  });
  assert.ok(
    (await guest.locator(".guess-history table").evaluate(
      (table) => table.getBoundingClientRect().width
    )) <= 560,
    "mobile guess table did not use its compact width"
  );
  await spectator.screenshot({
    path: path.join(artifacts, "spectator-desktop.png"),
    fullPage: true
  });

  for (const page of [host, guest, spectator]) {
    const viewportFits = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
    );
    assert.equal(viewportFits, true, "page has unintended horizontal overflow");
  }

  await submitGuessBatch(host, roomCode, automaticGuessIds.slice(0, 7));
  await host.locator(".answer-overlay").waitFor({ timeout: 5_000 });
  await guest.locator(".answer-overlay").waitFor({ timeout: 5_000 });
  assert.equal(await host.locator(".answer-details > div").count(), 6);
  await host.screenshot({
    path: path.join(artifacts, "answer-reveal-desktop.png"),
    fullPage: true
  });
  await guest.screenshot({
    path: path.join(artifacts, "answer-reveal-mobile.png"),
    fullPage: true
  });
  await host.locator(".answer-overlay").waitFor({ state: "detached", timeout: 8_000 });
  await host.getByText("第 2 局", { exact: true }).waitFor();

  assert.deepEqual(errors, []);
  console.log(`E2E OK: room ${roomCode}, desktop + mobile screenshots saved`);
} finally {
  await hostContext.close();
  await guestContext.close();
  await spectatorContext.close();
  await browser.close();
}
