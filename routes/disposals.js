const router = require('express').Router();
const db = require('../db');

const login = (req, res, next) => { if (!req.session.user) return res.status(401).json({ error: '请先登录' }); next(); };

router.get('/', login, (req, res) => {
  const rows = db.prepare(`SELECT d.*, a.asset_no, a.name, a.category FROM disposals d JOIN assets a ON d.asset_id=a.id ORDER BY d.id DESC`).all();
  res.json(rows);
});

router.post('/', login, (req, res) => {
  const { asset_id, reason, disposal_date, handled_by, notes } = req.body;
  if (!asset_id) return res.status(400).json({ error: 'asset_id必填' });
  db.prepare("UPDATE assets SET status='disposed', updated_at=datetime('now','localtime') WHERE id=?").run(asset_id);
  const r = db.prepare('INSERT INTO disposals (asset_id,reason,disposal_date,handled_by,notes) VALUES (?,?,?,?,?)')
    .run(asset_id, reason||'', disposal_date||'', handled_by||req.session.user.display_name, notes||'');
  res.json({ ok: true, id: r.lastInsertRowid });
});

module.exports = router;
