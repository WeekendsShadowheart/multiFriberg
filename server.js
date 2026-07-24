import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import compression from "compression";
import express from "express";
import helmet from "helmet";
import { Server as SocketServer } from "socket.io";
import { GameManager } from "./src/game-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const playersPath = path.join(__dirname, "data", "players.json");
const playerDocument = JSON.parse(fs.readFileSync(playersPath, "utf8"));
const players = playerDocument.players;
const game = new GameManager(players);
const usesHttps = String(process.env.PUBLIC_ORIGIN || "").startsWith("https://");

const app = express();
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        "default-src": ["'self'"],
        "img-src": ["'self'", "data:"],
        "script-src": ["'self'"],
        "style-src": ["'self'", "'unsafe-inline'"],
        "connect-src": ["'self'", "ws:", "wss:"],
        "upgrade-insecure-requests": usesHttps ? [] : null
      }
    },
    crossOriginEmbedderPolicy: false,
    strictTransportSecurity: usesHttps ? {} : false
  })
);
app.use(compression());
app.use(express.json({ limit: "16kb" }));
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] }));

app.get("/api/health", (_request, response) => {
  response.json({
    ok: true,
    rooms: game.rooms.size,
    players: players.length,
    playablePlayers: game.players.length,
    dataUpdatedAt: playerDocument.meta.updatedAt
  });
});

app.get("/api/data-meta", (_request, response) => {
  response.json({
    ...playerDocument.meta,
    players: players.length,
    playablePlayers: game.players.length
  });
});

app.get("/api/rooms", (_request, response) => {
  response.json(game.listJoinableRooms());
});

app.get("/api/players/search", (request, response) => {
  const query = String(request.query.q || "").trim().toLocaleLowerCase().slice(0, 40);
  if (!query) return response.json([]);
  const roomCode = String(request.get("x-room-code") || "");
  const sessionId = String(request.get("x-session-id") || "");
  if (!roomCode || !sessionId) {
    return response.status(400).json({ error: "缺少房间信息" });
  }

  let searchablePlayers;
  try {
    const room = game.getRoom(roomCode);
    if (!room.players.has(sessionId)) {
      return response.status(403).json({ error: "你不在该房间" });
    }
    searchablePlayers = game.getSearchablePlayers();
  } catch (error) {
    return response.status(404).json({
      error: error instanceof Error ? error.message : "找不到该房间"
    });
  }

  const compactQuery = query.replace(/[^a-z0-9]/g, "");
  const matches = searchablePlayers
    .map((player) => {
      const handles = [player.handle, ...(player.aliases || [])].filter(Boolean);
      const normalizedHandles = handles.map((item) => item.toLocaleLowerCase());
      const starts = normalizedHandles.some((item) => item.startsWith(query));
      const compactStarts = normalizedHandles.some((item) =>
        item.replace(/[^a-z0-9]/g, "").startsWith(compactQuery)
      );
      const includes = normalizedHandles.some((item) => item.includes(query));
      const realNameIncludes = (player.realName || "").toLocaleLowerCase().includes(query);
      const score = starts ? 0 : compactStarts ? 1 : includes ? 2 : realNameIncludes ? 3 : 99;
      return { player, score };
    })
    .filter((entry) => entry.score < 99)
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(b.player.majorAppearances || 0) + Number(b.player.majorWins || 0) * 4 -
          (Number(a.player.majorAppearances || 0) + Number(a.player.majorWins || 0) * 4) ||
        a.player.handle.localeCompare(b.player.handle)
    )
    .slice(0, 8)
    .map(({ player }) => ({
      id: player.id,
      handle: player.handle,
      realName: player.realName || "",
      nationality: player.nationality,
      team: ["retired", "free_agent"].includes(player.teamStatus)
        ? null
        : player.team || null,
      teamStatus: player.teamStatus
    }));
  response.json(matches);
});

app.get("*path", (_request, response) => {
  response.sendFile(path.join(__dirname, "public", "index.html"));
});

const server = http.createServer(app);
const io = new SocketServer(server, {
  cors: {
    origin: process.env.PUBLIC_ORIGIN || undefined,
    methods: ["GET", "POST"]
  },
  transports: ["websocket", "polling"]
});

function ackError(ack, error) {
  const message = error instanceof Error ? error.message : "操作失败";
  if (typeof ack === "function") ack({ ok: false, error: message });
}

function broadcastRoom(room) {
  for (const member of [
    ...room.players.values(),
    ...room.spectators.values()
  ]) {
    if (!member.socketId) continue;
    try {
      io.to(member.socketId).emit("room:state", game.serialize(room, member.id));
    } catch {
      // The member may have left between room mutation and broadcast.
    }
  }
}

io.on("connection", (socket) => {
  socket.on("room:create", (payload = {}, ack) => {
    try {
      const room = game.createRoom({
        ...payload,
        socketId: socket.id
      });
      socket.join(room.code);
      broadcastRoom(room);
      ack?.({ ok: true, code: room.code, role: "player" });
    } catch (error) {
      ackError(ack, error);
    }
  });

  socket.on("room:join", (payload = {}, ack) => {
    try {
      const room = game.joinRoom({
        ...payload,
        socketId: socket.id
      });
      socket.join(room.code);
      broadcastRoom(room);
      ack?.({
        ok: true,
        code: room.code,
        role: room.spectators.has(payload.sessionId) ? "spectator" : "player"
      });
    } catch (error) {
      ackError(ack, error);
    }
  });

  socket.on("room:settings", (payload = {}, ack) => {
    try {
      const room = game.updateSettings(payload);
      broadcastRoom(room);
      ack?.({ ok: true });
    } catch (error) {
      ackError(ack, error);
    }
  });

  socket.on("room:bot:add", (payload = {}, ack) => {
    try {
      const room = game.addBot(payload);
      broadcastRoom(room);
      ack?.({ ok: true });
    } catch (error) {
      ackError(ack, error);
    }
  });

  socket.on("room:bot:remove", (payload = {}, ack) => {
    try {
      const room = game.removeBot(payload);
      broadcastRoom(room);
      ack?.({ ok: true });
    } catch (error) {
      ackError(ack, error);
    }
  });

  socket.on("room:start", (payload = {}, ack) => {
    try {
      const room = game.startSeries(payload);
      broadcastRoom(room);
      ack?.({ ok: true });
    } catch (error) {
      ackError(ack, error);
    }
  });

  socket.on("round:guess", (payload = {}, ack) => {
    try {
      const result = game.submitGuess(payload);
      broadcastRoom(result.room);
      ack?.({ ok: true, isCorrect: result.isCorrect });
    } catch (error) {
      const room = game.rooms.get(String(payload.code || "").toUpperCase());
      if (room) broadcastRoom(room);
      ackError(ack, error);
    }
  });

  socket.on("round:surrender", (payload = {}, ack) => {
    try {
      const room = game.surrenderRound(payload);
      broadcastRoom(room);
      ack?.({ ok: true });
    } catch (error) {
      const room = game.rooms.get(String(payload.code || "").toUpperCase());
      if (room) broadcastRoom(room);
      ackError(ack, error);
    }
  });

  socket.on("room:leave", (payload = {}, ack) => {
    try {
      const room = game.leaveRoom(payload);
      if (room) broadcastRoom(room);
      ack?.({ ok: true });
    } catch (error) {
      ackError(ack, error);
    }
  });

  socket.on("disconnect", () => {
    for (const room of game.disconnect(socket.id)) broadcastRoom(room);
  });
});

const tickTimer = setInterval(() => {
  for (const room of game.tick()) broadcastRoom(room);
}, 250);
tickTimer.unref();

const cleanupTimer = setInterval(() => game.cleanup(), 15 * 60 * 1000);
cleanupTimer.unref();

server.listen(port, () => {
  console.log(`weekends listening on http://localhost:${port}`);
  console.log(`Loaded ${game.players.length}/${players.length} playable player records`);
});

function shutdown(signal) {
  console.log(`${signal} received; closing HTTP and WebSocket connections`);
  io.close(() => {
    server.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
