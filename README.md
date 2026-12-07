# Web File Manager (real FTP/SFTP client)

A FileZilla-style FTP / FTPS / SFTP file manager that runs in the browser. The
Node.js backend (`server.js`, `lib/`, `routes/`) opens the real connections;
the frontend is in `public/`.

## Features

- Browse with a folder tree, breadcrumbs, back/forward, filter and sortable
  columns (size, permissions, owner, modified date).
- Upload files and folders (button or drag-and-drop), in resumable 8 MB chunks.
- Download single files (streamed, resumable) or any selection as a ZIP.
- Create, rename, copy, move (also by dragging onto a folder) and delete.
- Permissions editor, with recursive apply to files, folders or both.
- Transfer queue with progress, speed, cancel and retry, plus a message log.
- Quick connect and a Site Manager (passwords encrypted at rest).
- Light, dark and follow-system themes; works on phones.
- Several connections per user, automatic reconnect.

Keyboard: Ctrl+A/C/X/V, Delete, F2 (rename), Enter, Backspace (parent), Esc,
Alt+Left/Right. Right-click (or the ⋯ button) for the item menu.

## 1. Local setup / first run

```bash
cd filemanager
npm install
cp .env.example .env
```

Generate a session secret and put it in `.env`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Generate your login password hash and put it in `.env` as `ADMIN_PASSWORD_HASH`:

```bash
npm run hash-password -- "choose-a-strong-password"
```

Edit `.env`:

```
PORT=3000
SESSION_SECRET=<the random string you generated>
ADMIN_USERNAME=admin
ADMIN_PASSWORD_HASH=<the bcrypt hash you generated>
COOKIE_SECURE=false   # set to true once you're serving over HTTPS
```

Run it:

```bash
npm start
```

Visit `http://localhost:3000`, log in, open **Site Manager**, add your
FTP/SFTP server, and hit **Connect**.

## 2. Deploying to your VPS

### Install Node.js (if not already installed)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # confirm v18+
```

(Different distro? Use your package manager or nvm — any Node 18+ works.)

### Copy the app up and install

```bash
# from your local machine
scp -r filemanager you@your-vps:/opt/filemanager

# on the VPS
cd /opt/filemanager
npm install --omit=dev
cp .env.example .env
# edit .env exactly as in step 1 (new SESSION_SECRET, real ADMIN_PASSWORD_HASH)
```

### Keep it running with PM2

```bash
sudo npm install -g pm2
pm2 start server.js --name filemanager
pm2 save
pm2 startup   # follow the printed instructions so it survives reboots
```

### Put it behind HTTPS (strongly recommended)

The login cookie and any FTP/SFTP passwords typed into the login form
travel over whatever protocol you serve this on — don't run this on plain
HTTP across the open internet. Easiest path is nginx + Let's Encrypt:

```nginx
server {
    listen 80;
    server_name files.yourdomain.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
        proxy_buffering off;          # stream large downloads
        proxy_read_timeout 600s;
    }
    client_max_body_size 16M;     # uploads arrive in 8 MB chunks
}
```

```bash
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d files.yourdomain.com
```

Once HTTPS is live, set `COOKIE_SECURE=true` in `.env` and restart
(`pm2 restart filemanager`).

### Firewall

You only need the VPS's inbound port open for the web app itself (80/443,
or 3000 if you're not using a reverse proxy). The FTP/SFTP connections are
**outbound** from your VPS to whatever remote server you're managing, so no
extra inbound ports are needed on the VPS for that.

## Notes and limitations

- **Disk space:** uploads, copies and ZIP downloads are staged on the web
  server's temp disk (see `TEMP_DIR` in `.env.example`), so it needs free space
  at least equal to the largest transfer. Finished ZIPs are kept for 30 minutes.
- **Copy** goes through the web server (download, then upload), because FTP and
  SFTP have no standard server-side copy.
- **FTP permissions** use `SITE CHMOD`, which not every server supports.
- **FTPS certificates are verified.** For a self-signed certificate, tick
  "Allow untrusted certificate" on that site. Only explicit TLS is supported.
- **SFTP** uses password login. The server's host key is not verified.
- **Symbolic links** are never followed by recursive delete, ZIP or copy.
- **Sessions are in memory:** restarting Node logs everyone out.
- **One login covers the whole tool;** everyone who logs in shares the saved sites.

## Project layout

```
server.js                  Express app, security headers, sessions
routes/  auth.js           login with rate limiting
         sites.js          Site Manager
         files.js          browsing, operations, downloads, job status
         uploads.js        chunked uploads
lib/     connectionManager.js  connection pool and reconnect
         ftpAdapter.js, sftpAdapter.js, baseAdapter.js
         operations.js     recursive delete, chmod, copy, move, ZIP
         jobs.js, staging.js, paths.js, errors.js, siteConfig.js
         sitesStore.js, crypto.js, progressStream.js
public/  index.html, styles.css, theme.js, js/
```
