import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '../src/net/protocol';
import { MatchHub, newToken } from './match';

const privacyHtml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'privacy.html'), 'utf8');

const port = Number(process.env.PORT || 8787);
const hub = new MatchHub({
  onChange: (room) => {
    broadcastRoom(room.code);
    if (room.started) broadcastState(room.code);
  },
});
const sockets = new Map<string, WebSocket>();
const names = new Map<string, string>();

const server = createServer((req, res) => {
  const path = req.url?.split('?')[0] ?? '/';
  if (path === '/privacy' || path === '/privacy/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(privacyHtml);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Дистрикт: сервер сетевой игры\n');
});

const wss = new WebSocketServer({ server });

wss.on('connection', (socket) => {
  let token = '';

  socket.on('message', (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw)) as ClientMessage;
    } catch {
      send(socket, { type: 'error', message: 'Некорректное сообщение.' });
      return;
    }
    try {
      handle(socket, token, msg, (next) => {
        token = next;
      });
    } catch (err) {
      send(socket, { type: 'error', message: err instanceof Error ? err.message : 'Ошибка сервера.' });
    }
  });

  socket.on('close', () => {
    if (!token) return;
    if (sockets.get(token) === socket) sockets.delete(token);
    const room = hub.disconnect(token);
    if (room) broadcastRoom(room.code);
  });
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Distrikt online server on ${port}`);
});

function handle(socket: WebSocket, token: string, msg: ClientMessage, setToken: (token: string) => void): void {
  if (msg.type === 'hello') {
    const next = msg.token && hubHasToken(msg.token) ? msg.token : newToken();
    setToken(next);
    sockets.set(next, socket);
    if (msg.name?.trim()) names.set(next, msg.name.trim());
    send(socket, { type: 'welcome', token: next });
    if (msg.token && hubHasToken(msg.token)) {
      const room = hub.reconnect(msg.token);
      send(socket, { type: 'room', room: hub.roomView(room, msg.token) });
      if (room.started) send(socket, { type: 'state', state: hub.stateView(room, msg.token) });
      broadcastRoom(room.code);
    }
    return;
  }
  if (msg.type === 'ping') {
    send(socket, { type: 'pong' });
    return;
  }
  if (!token) throw new Error('Сначала нужно подключиться.');

  if (msg.type === 'createRoom') {
    const room = hub.createRoom(token, names.get(token) ?? '', msg.config, !!msg.publicRoom);
    broadcastRoom(room.code);
    return;
  }
  if (msg.type === 'joinRoom') {
    const room = hub.joinRoom(token, names.get(token) ?? '', msg.code);
    broadcastRoom(room.code);
    return;
  }
  if (msg.type === 'quickMatch') {
    const room = hub.quickMatch(token, names.get(token) ?? '', msg.config);
    broadcastRoom(room.code);
    if (room.started) broadcastState(room.code);
    return;
  }
  if (msg.type === 'startMatch') {
    const room = hub.startMatch(token);
    broadcastRoom(room.code);
    broadcastState(room.code);
    return;
  }
  if (msg.type === 'action') {
    const room = hub.applyAction(token, msg.action);
    broadcastState(room.code);
    return;
  }
  if (msg.type === 'leave') {
    const code = safeCode(token);
    hub.leave(token);
    send(socket, { type: 'left' });
    if (code) broadcastRoom(code);
  }
}

function hubHasToken(token: string): boolean {
  try {
    hub.roomOf(token);
    return true;
  } catch {
    return false;
  }
}

function safeCode(token: string): string | null {
  try {
    return hub.roomOf(token).code;
  } catch {
    return null;
  }
}

function broadcastRoom(code: string): void {
  const room = hub.rooms.get(code);
  if (!room) return;
  for (const seat of room.seats) {
    if (!seat.token || !seat.connected) continue;
    const socket = sockets.get(seat.token);
    if (!socket) continue;
    send(socket, { type: 'room', room: hub.roomView(room, seat.token) });
    if (room.started && room.game) send(socket, { type: 'state', state: hub.stateView(room, seat.token) });
  }
}

function broadcastState(code: string): void {
  const room = hub.rooms.get(code);
  if (!room?.game) return;
  for (const seat of room.seats) {
    if (!seat.token || !seat.connected) continue;
    const socket = sockets.get(seat.token);
    if (!socket) continue;
    send(socket, { type: 'state', state: hub.stateView(room, seat.token) });
  }
}

function send(socket: WebSocket, msg: ServerMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
}

