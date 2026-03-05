# SquadXP Sync Server — DevOps Setup Guide

## What This Is
A tiny Node.js server (zero npm dependencies) that gives the SquadXP platform
real-time shared state across all team devices. When one user saves data,
everyone else sees it within 2–5 seconds.

---

## Requirements
- Node.js 16+ on your server
- A port (default: 3047) accessible from the internet, OR behind Nginx/Apache reverse proxy
- Optional but recommended: PM2 for process management

---

## Step 1 — Upload files
Copy the `squadxp-server/` folder to your server, e.g.:
```
/var/www/squadxp-server/
├── server.js
└── package.json
```
No `npm install` needed — zero external dependencies.

---

## Step 2 — Set environment variables
Create a `.env` file OR export these before starting:

```bash
export PORT=3047
export SQUADXP_SECRET=YourStrongSecretHere_ChangeThis
export ALLOWED_ORIGINS=https://your-squadxp-netlify-url.netlify.app
```

`SQUADXP_SECRET` — pick any strong string (e.g. a UUID). This is what the
HTML file uses to authenticate all reads/writes. Keep it private.

`ALLOWED_ORIGINS` — set to your Netlify URL (or `*` to allow all origins).

---

## Step 3 — Start with PM2 (recommended)
```bash
npm install -g pm2

# Start
pm2 start server.js --name squadxp-sync \
  --env PORT=3047 \
  --env SQUADXP_SECRET=YourStrongSecretHere \
  --env ALLOWED_ORIGINS=https://your-netlify-url.netlify.app

# Auto-start on server reboot
pm2 save
pm2 startup

# Check logs
pm2 logs squadxp-sync
```

Or without PM2:
```bash
SQUADXP_SECRET=YourSecret node server.js
```

---

## Step 4 — Nginx reverse proxy (if using Nginx)
Add this to your site config:

```nginx
location /squadxp-sync/ {
    proxy_pass         http://localhost:3047/;
    proxy_http_version 1.1;
    proxy_set_header   Upgrade $http_upgrade;
    proxy_set_header   Connection keep-alive;
    proxy_set_header   Host $host;
    proxy_cache_bypass $http_upgrade;

    # Critical for Server-Sent Events (live push)
    proxy_buffering    off;
    proxy_read_timeout 86400s;
    proxy_send_timeout 86400s;
    chunked_transfer_encoding on;
}
```

After this, your server URL will be:
`https://yourdomain.com/squadxp-sync`

---

## Step 5 — Update the HTML file
Open `squadxp-platform.html` in a text editor. Find this line near the top of the `<script>` block:

```js
const SYNC_SERVER_URL = 'https://YOUR-SERVER-URL-HERE/squadxp-sync';
const SYNC_SECRET     = 'YOUR-SECRET-HERE';
```

Replace with your actual values:
```js
const SYNC_SERVER_URL = 'https://yourdomain.com/squadxp-sync';
const SYNC_SECRET     = 'YourStrongSecretHere';
```

Then re-deploy the HTML to Netlify (just drag-drop the file again).

---

## Step 6 — Verify it works
```bash
# Health check
curl https://yourdomain.com/squadxp-sync/health

# Expected response:
# {"ok":true,"clients":0,"version":1234567890}
```

---

## Data Storage
State is saved to `squadxp-data.json` in the same folder as `server.js`.
Back this file up periodically — it's the entire platform database.

To back up:
```bash
cp /var/www/squadxp-server/squadxp-data.json /backups/squadxp-$(date +%Y%m%d).json
```

---

## API Endpoints (for reference)
| Method | Path       | Auth | Description                         |
|--------|-----------|------|-------------------------------------|
| GET    | /health   | No   | Health check                        |
| GET    | /version  | No   | Returns current state version (number) |
| GET    | /events   | No   | SSE stream — pushes version on change |
| GET    | /state    | Yes  | Returns full state JSON             |
| POST   | /state    | Yes  | Saves full state JSON               |
| POST   | /reset    | Yes  | Wipes all data                      |

Auth = `X-SquadXP-Secret: YourSecret` header.

---

## Troubleshooting
**CORS errors in browser console** — set `ALLOWED_ORIGINS` to your exact Netlify URL.

**SSE not working through Nginx** — make sure `proxy_buffering off` is set (see Step 4).

**Data not persisting after server restart** — check write permissions on the server folder:
```bash
chmod 755 /var/www/squadxp-server/
```

**Port already in use** — change `PORT` env var to something else (e.g. 3048).
