const router = require('express').Router();
const db = require('../db');

const login = (req, res, next) => { if (!req.session.user) return res.status(401).json({ error: '请先登录' }); next(); };

// 盘点列表
router.get('/', login, (req, res) => {
  res.json(db.prepare('SELECT * FROM inventories ORDER BY id DESC').all());
});

// 新建盘点
router.post('/', login, (req, res) => {
  const { title } = req.body;
  if (!title) return res.status(400).json({ error: '盘点名称必填' });
  const r = db.prepare("INSERT INTO inventories (title,created_by) VALUES (?,?)").run(title, req.session.user.display_name);
  const invId = r.lastInsertRowid;
  // 把所有在用/闲置资产加入本次盘点
  const assets = db.prepare("SELECT id FROM assets WHERE status != 'disposed'").all();
  const ins = db.prepare('INSERT INTO inventory_items (inventory_id,asset_id) VALUES (?,?)');
  for (const a of assets) ins.run(invId, a.id);
  res.json({ ok: true, id: invId, total: assets.length });
});

// 盘点详情（带资产信息）
router.get('/:id', login, (req, res) => {
  const inv = db.prepare('SELECT * FROM inventories WHERE id=?').get(req.params.id);
  if (!inv) return res.status(404).json({ error: '不存在' });
  const items = db.prepare(`
    SELECT ii.*, a.asset_no, a.name, a.category, a.brand, a.model, a.assigned_to, a.location, a.status as asset_status
    FROM inventory_items ii JOIN assets a ON ii.asset_id=a.id
    WHERE ii.inventory_id=? ORDER BY a.category, a.asset_no`).all(req.params.id);
  res.json({ ...inv, items });
});

// 核查单个资产（手机扫码 or 手动勾选）
router.post('/:id/check/:assetId', login, (req, res) => {
  const { note } = req.body;
  db.prepare(`UPDATE inventory_items SET checked=1, checked_by=?, checked_at=datetime('now','localtime'), note=?
    WHERE inventory_id=? AND asset_id=?`).run(req.session.user.display_name, note||'', req.params.id, req.params.assetId);
  res.json({ ok: true });
});

// 结束盘点
router.post('/:id/finish', login, (req, res) => {
  db.prepare("UPDATE inventories SET status='done', finished_at=datetime('now','localtime') WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
