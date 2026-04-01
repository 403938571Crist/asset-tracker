const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PORT = 2999;

function ensureUploadsDir() {
  const uploadsDir = path.join(__dirname, 'public', 'uploads');
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
}

function createApp(options = {}) {
  ensureUploadsDir();

  const app = express();
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.static(path.join(__dirname, 'public')));
  app.use(session({
    secret: options.sessionSecret || 'asset-tracker-2026',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 }
  }));

  app.use('/api/auth',        require('./routes/auth'));
  app.use('/api/assets',      require('./routes/assets'));
  app.use('/api/users',       require('./routes/users'));
  app.use('/api/inventories', require('./routes/inventory'));
  app.use('/api/disposals',   require('./routes/disposals'));

  app.get('/api/backup', (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: 'please_login_first' });
    if (req.session.user.role !== 'admin') return res.status(403).json({ error: 'admin_required' });
    const dbPath = process.env.ASSET_TRACKER_DB_PATH || path.join(__dirname, 'data.db');
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    res.download(dbPath, `asset-tracker-backup-${date}.db`, err => {
      if (err && !res.headersSent) res.status(500).json({ error: 'backup_failed' });
    });
  });

  app.get('/asset/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'scan.html')));
  app.get('/asset-form.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'asset-form.html')));
  app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  return app;
}

function logServerStart(port) {
  const nets = os.networkInterfaces();
  let ip = null;

  for (const ifaces of Object.values(nets)) {
    for (const n of ifaces) {
      if (n.family !== 'IPv4' || n.internal) continue;
      if (n.address.startsWith('192.168.')) { ip = n.address; break; }
      if (n.address.startsWith('10.') && !ip) ip = n.address;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(n.address) && !ip) ip = n.address;
    }
    if (ip?.startsWith('192.168.')) break;
  }

  ip = ip || 'localhost';
  console.log('\nAsset Tracker server started');
  console.log('   Local:   http://localhost:' + port);
  console.log('   LAN:     http://' + ip + ':' + port);
  console.log('   Account: admin / admin123\n');
}

function startServer(port = PORT, host = '0.0.0.0') {
  const app = createApp();
  return app.listen(port, host, () => logServerStart(port));
}

if (require.main === module) {
  startServer();
}

module.exports = { createApp, startServer };
