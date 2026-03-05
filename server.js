/**
 * SquadXP Sync Server
 * -------------------
 * Lightweight Node.js backend for real-time data sync across all team devices.
 * Uses in-memory store + file persistence. No database needed.
 *
 * SETUP (DevOps):
 *   1. Copy this folder to your server
 *   2. npm install
 *   3. pm2 start server.js --name squadxp   (or: node server.js)
 *   4. Nginx reverse proxy: proxy_pass http://localhost:3047
 *   5. Set SQUADXP_SECRET env var to a strong password
 *
 * The HTML file needs one line changed — see README.md
 */

const http    = require('http');
const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');

// ── Config ────────────────────────────────────────────────
const PORT       = process.env.PORT    || 3047;
const SECRET     = process.env.SQUADXP_SECRET || 'squadxp-change-me-in-production';
const DATA_FILE  = path.join(__dirname, 'squadxp-data.json');
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*').split(',');

// ── In-memory state ───────────────────────────────────────
let appState     = loadFromDisk();
let stateVersion = Date.now();          // bumped on every write
let clients      = [];                  // SSE connections

// ── Disk persistence ──────────────────────────────────────
function loadFromDisk() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      console.log('[SquadXP] Loaded state from disk.');
      return JSON.parse(raw);
    }
  } catch (e) {
    console.warn('[SquadXP] Could not load data file:', e.message);
  }
  return {};   // empty state — platform will init defaults
}

function saveToDisk(state) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(state), 'utf8');
  } catch (e) {
    console.warn('[SquadXP] Disk write failed:', e.message);
  }
}

// ── CORS headers ──────────────────────────────────────────
function corsHeaders(req) {
  const origin = req.headers.origin || '*';
  const allowed = ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin)
    ? origin : '';
  return {
    'Access-Control-Allow-Origin':  allowed || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-SquadXP-Secret',
    'Access-Control-Max-Age':       '86400',
  };
}

// ── Auth check ────────────────────────────────────────────
function isAuthed(req) {
  return req.headers['x-squadxp-secret'] === SECRET;
}

// ── SSE: push state version to all connected clients ──────
function broadcastVersion() {
  const msg = `data: ${stateVersion}\n\n`;
  clients = clients.filter(res => {
    try { res.write(msg); return true; }
    catch (_) { return false; }
  });
}

// ── Request body parser ───────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end',  () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

// ── Route handler ─────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const cors = corsHeaders(req);

  // Pre-flight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  const url = req.url.split('?')[0];

  // ── GET /state — return full state ──────────────────────
  if (req.method === 'GET' && url === '/state') {
    if (!isAuthed(req)) { res.writeHead(401, cors); res.end('Unauthorized'); return; }
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ version: stateVersion, state: appState }));
    return;
  }

  // ── POST /state — save full state ───────────────────────
  if (req.method === 'POST' && url === '/state') {
    if (!isAuthed(req)) { res.writeHead(401, cors); res.end('Unauthorized'); return; }
    try {
      const body = await readBody(req);
      const incoming = JSON.parse(body);

      // Reject if payload is too large (> 5 MB)
      if (body.length > 5 * 1024 * 1024) {
        res.writeHead(413, cors); res.end('Payload too large'); return;
      }

      appState     = incoming;
      stateVersion = Date.now();
      saveToDisk(appState);
      broadcastVersion();           // push live update to all SSE clients

      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version: stateVersion }));
    } catch (e) {
      res.writeHead(400, cors); res.end('Bad JSON');
    }
    return;
  }

  // ── GET /version — lightweight poll (no auth needed) ────
  // Returns just the version timestamp so clients know if state changed
  if (req.method === 'GET' && url === '/version') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ version: stateVersion }));
    return;
  }

  // ── GET /events — Server-Sent Events for instant push ───
  // No auth — version only, no data exposed
  if (req.method === 'GET' && url === '/events') {
    res.writeHead(200, {
      ...cors,
      'Content-Type':  'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection':    'keep-alive',
      'X-Accel-Buffering': 'no',   // nginx: disable buffering for SSE
    });
    res.write(`data: ${stateVersion}\n\n`);   // send current version immediately
    clients.push(res);
    req.on('close', () => { clients = clients.filter(c => c !== res); });
    return;
  }

  // ── POST /reset — wipe state (Super Admin only) ─────────
  if (req.method === 'POST' && url === '/reset') {
    if (!isAuthed(req)) { res.writeHead(401, cors); res.end('Unauthorized'); return; }
    appState     = {};
    stateVersion = Date.now();
    saveToDisk(appState);
    broadcastVersion();
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, reset: true }));
    return;
  }

  // ── GET /health ──────────────────────────────────────────
  if (url === '/health') {
    res.writeHead(200, cors);
    res.end(JSON.stringify({ ok: true, clients: clients.length, version: stateVersion }));
    return;
  }

  res.writeHead(404, cors);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`[SquadXP] Sync server running on port ${PORT}`);
  console.log(`[SquadXP] Data file: ${DATA_FILE}`);
  console.log(`[SquadXP] Secret set: ${SECRET !== 'squadxp-change-me-in-production'}`);
});

// Graceful shutdown
process.on('SIGTERM', () => { saveToDisk(appState); process.exit(0); });
process.on('SIGINT',  () => { saveToDisk(appState); process.exit(0); });
