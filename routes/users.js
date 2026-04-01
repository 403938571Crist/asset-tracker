const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');

const login = (req, res, next) => { if (!req.session.user) return res.status(401).json({ error: '请先登录' }); next(); };
const admin = (req, res, next) => { if (req.session.user?.role !== 'admin') return res.status(403).json({ error: '需要管理员权限' }); next(); };

router.get('/', login, (req, res) => {
  res.json(db.prepare('SELECT id,username,display_name,role,created_at FROM users ORDER BY id').all());
});

router.post('/', login, admin, (req, res) => {
  const { username, password, display_name, role } = req.body;
  if (!username || !password || !display_name) return res.status(400).json({ error: '信息不完整' });
  try {
    const r = db.prepare('INSERT INTO users (username,password,display_name,role) VALUES (?,?,?,?)')
      .run(username, bcrypt.hashSync(password, 10), display_name, role || 'member');
    res.json({ ok: true, id: r.lastInsertRowid });
  } catch { res.status(400).json({ error: '用户名已存在' }); }
});

router.put('/:id', login, admin, (req, res) => {
  const { display_name, role, password } = req.body;
  if (password) {
    db.prepare('UPDATE users SET display_name=?,role=?,password=? WHERE id=?')
      .run(display_name, role, bcrypt.hashSync(password, 10), req.params.id);
  } else {
    db.prepare('UPDATE users SET display_name=?,role=? WHERE id=?').run(display_name, role, req.params.id);
  }
  res.json({ ok: true });
});

router.delete('/:id', login, admin, (req, res) => {
  if (+req.params.id === req.session.user.id)
    return res.status(400).json({ error: '不能删除自己的账号' });
  const target = db.prepare('SELECT role FROM users WHERE id=?').get(req.params.id);
  if (target?.role === 'admin') {
    const adminCount = db.prepare("SELECT COUNT(*) as n FROM users WHERE role='admin'").get().n;
    if (adminCount <= 1) return res.status(400).json({ error: '至少保留一个管理员账号' });
  }
  db.prepare('DELETE FROM users WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
