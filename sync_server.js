// =============================================================================
//  iPhone 18 Pro Max (iOS 27) — FULL 1:1 3D Multiplayer Relay Server v2.0
//  Zero dependencies (pure Node.js http). Push to GitHub — Render auto-deploys!
// =============================================================================
'use strict';

const http = require('http');
const PORT = Number(process.env.PORT) || 3000;
const PEER_TTL_MS = 12_000;
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB for full 3D mansion/vehicle blueprints
const MAX_BLUEPRINTS_PER_ROOM = 48;
const MAX_CHAT = 30;

// rooms: Map<roomId, { peers: Map<uid, { data, lastSeen }>, blueprints: Map<bpId, { owner, ver, bp, lastSeen }>, chat: Array }>
const rooms = new Map();

function getRoom(roomId) {
  const safeId = String(roomId || 'default').slice(0, 80);
  if (!rooms.has(safeId)) {
    rooms.set(safeId, { peers: new Map(), blueprints: new Map(), chat: [] });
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
    for (const [bpId, bEntry] of room.blueprints.entries()) {
      if (!room.peers.has(bEntry.owner) || now - bEntry.lastSeen > PEER_TTL_MS * 2) {
        room.blueprints.delete(bpId);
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
    let totalBps = 0;
    for (const r of rooms.values()) {
      totalPeers += r.peers.size;
      totalBps += r.blueprints.size;
    }
    return sendJson(res, 200, {
      ok: true,
      service: 'iPhone18_iOS27_NetSync_v2',
      version: 2,
      rooms: rooms.size,
      players: totalPeers,
      blueprints: totalBps,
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

      // Store / update full 3D blueprints sent by this player
      if (payload.newBlueprints && typeof payload.newBlueprints === 'object') {
        for (const [bpId, bp] of Object.entries(payload.newBlueprints)) {
          if (!bp || typeof bp !== 'object' || !Array.isArray(bp.parts)) continue;
          const safeBpId = String(bpId).slice(0, 80);
          // Enforce room cap by evicting oldest if needed
          if (!room.blueprints.has(safeBpId) && room.blueprints.size >= MAX_BLUEPRINTS_PER_ROOM) {
            const oldestKey = room.blueprints.keys().next().value;
            if (oldestKey) room.blueprints.delete(oldestKey);
          }
          room.blueprints.set(safeBpId, {
            owner: uid,
            ver: Number(bp.ver) || 1,
            bp,
            lastSeen: now,
          });
        }
      }

      // Refresh TTL for all active states belonging to this player
      const states = Array.isArray(payload.states) ? payload.states.slice(0, 28) : [];
      const activeIds = new Set();
      for (const st of states) {
        if (!st || !st.id) continue;
        activeIds.add(String(st.id));
        const bEntry = room.blueprints.get(String(st.id));
        if (bEntry && bEntry.owner === uid) {
          bEntry.lastSeen = now;
        }
      }
      // Drop blueprints that this owner explicitly destroyed
      for (const [bpId, bEntry] of room.blueprints.entries()) {
        if (bEntry.owner === uid && !activeIds.has(bpId) && now - bEntry.lastSeen > 2500) {
          room.blueprints.delete(bpId);
        }
      }

      // Save peer snapshot (supports both v2 blueprints+states+pools AND v1 fallback fields)
      room.peers.set(uid, {
        lastSeen: now,
        data: {
          userId: uid,
          name: String(payload.name || 'Player').slice(0, 32),
          states,
          pools: Array.isArray(payload.pools) ? payload.pools.slice(0, 4) : [],
          collectors: Array.isArray(payload.collectors) ? payload.collectors.slice(0, 6) : [],
          vehicles: Array.isArray(payload.vehicles) ? payload.vehicles.slice(0, 4) : [],
          houses: Array.isArray(payload.houses) ? payload.houses.slice(0, 2) : [],
          drones: Array.isArray(payload.drones) ? payload.drones.slice(0, 6) : [],
          ts: now,
        },
      });

      // Optional chat message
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

      // Collect OTHER peers and ONLY blueprints this client is missing or outdated on
      const knownBps = (payload.knownBps && typeof payload.knownBps === 'object') ? payload.knownBps : {};
      const peers = [];
      const neededBps = {};
      let bpSent = 0;

      for (const [peerId, entry] of room.peers.entries()) {
        if (peerId !== uid && now - entry.lastSeen <= PEER_TTL_MS) {
          peers.push(entry.data);
          for (const st of entry.data.states || []) {
            const bid = String(st.id || '');
            if (!bid || neededBps[bid] || bpSent >= 6) continue;
            const bEntry = room.blueprints.get(bid);
            if (bEntry && Number(knownBps[bid]) !== bEntry.ver) {
              neededBps[bid] = bEntry.bp;
              bpSent++;
            }
          }
        }
      }

      return sendJson(res, 200, {
        ok: true,
        version: 2,
        serverTime: now,
        online: room.peers.size,
        peers,
        blueprints: neededBps,
        chat: room.chat.slice(-15),
      });
    });
    return;
  }

  return sendJson(res, 404, { ok: false, error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[iPhone18 NetSync v2.0] Listening on http://0.0.0.0:${PORT}`);
});
