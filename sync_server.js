// =============================================================================
//  iPhone 18 Pro Max (iOS 27) — Optional Multiplayer Relay Server (Zero Deps!)
//  Host on Render / Railway / Fly.io / Replit / VPS, or run: node sync_server.js
// =============================================================================
'use strict';

const http = require('http');
const PORT = Number(process.env.PORT) || 3000;
const PEER_TTL_MS = 10_000;
const MAX_BODY_BYTES = 128 * 1024;
const MAX_CHAT = 30;

// rooms: Map<roomId, { peers: Map<userId, { data, lastSeen }>, chat: Array<{ id, user, text, ts }> }>
const rooms = new Map();

function getRoom(roomId) {
  const safeId = String(roomId || 'default').slice(0, 80);
  if (!rooms.has(safeId)) {
    rooms.set(safeId, { peers: new Map(), chat: [] });
  }
  return rooms.get(safeId);
}

function pruneStale() {
  const now = Date.now();
  for (const [roomId, room] of rooms.entries()) {
    for (const [uid, entry] of room.peers.entries()) {
      if (now - entry.lastSeen > PEER_TTL_MS) {
        room.peers.delete(uid);
      }
    }
    if (room.peers.size === 0 && room.chat.length === 0) {
      rooms.delete(roomId);
    }
  }
}

setInterval(pruneStale, 5000).unref();

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && (urlPath === '/' || urlPath === '/health')) {
    pruneStale();
    let totalPeers = 0;
    for (const r of rooms.values()) totalPeers += r.peers.size;
    return sendJson(res, 200, {
      ok: true,
      service: 'iPhone18_iOS27_NetSync',
      rooms: rooms.size,
      players: totalPeers,
      uptimeSec: Math.floor(process.uptime()),
    });
  }

  if (req.method === 'POST' && urlPath === '/sync') {
    let raw = '';
    let aborted = false;

    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        aborted = true;
        sendJson(res, 413, { ok: false, error: 'Payload too large' });
        req.destroy();
      }
    });

    req.on('end', () => {
      if (aborted) return;
      let payload;
      try {
        payload = JSON.parse(raw || '{}');
      } catch {
        return sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
      }

      const room = getRoom(payload.room);
      const uid = String(payload.userId || '').slice(0, 40);
      if (!uid) {
        return sendJson(res, 400, { ok: false, error: 'Missing userId' });
      }

      const now = Date.now();
      room.peers.set(uid, {
        lastSeen: now,
        data: {
          userId: uid,
          name: String(payload.name || 'Player').slice(0, 32),
          collectors: Array.isArray(payload.collectors) ? payload.collectors.slice(0, 6) : [],
          vehicles: Array.isArray(payload.vehicles) ? payload.vehicles.slice(0, 4) : [],
          houses: Array.isArray(payload.houses) ? payload.houses.slice(0, 2) : [],
          drones: Array.isArray(payload.drones) ? payload.drones.slice(0, 6) : [],
          ts: now,
        },
      });

      // Optional incoming chat message
      if (payload.chatMsg && typeof payload.chatMsg === 'string') {
        const clean = payload.chatMsg.trim().slice(0, 200);
        if (clean.length > 0) {
          room.chat.push({
            id: `${now}_${uid}`,
            user: String(payload.name || 'Player').slice(0, 32),
            text: clean,
            ts: now,
          });
          if (room.chat.length > MAX_CHAT) {
            room.chat.splice(0, room.chat.length - MAX_CHAT);
          }
        }
      }

      // Return all OTHER active peers in this room
      const peers = [];
      for (const [peerId, entry] of room.peers.entries()) {
        if (peerId !== uid && now - entry.lastSeen <= PEER_TTL_MS) {
          peers.push(entry.data);
        }
      }

      return sendJson(res, 200, {
        ok: true,
        serverTime: now,
        online: room.peers.size,
        peers,
        chat: room.chat.slice(-15),
      });
    });
    return;
  }

  return sendJson(res, 404, { ok: false, error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[iPhone18 NetSync] Listening on http://0.0.0.0:${PORT}`);
});
