const router = require('express').Router();
const db = require('../db');
const QRCode = require('qrcode');
const ExcelJS = require('exceljs');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Always use LAN IP for QR codes so mobile devices can scan them
function getLanBase(req) {
  const reqHost = req.headers.host || '';
  const port = reqHost.split(':')[1] || '2999';

  // If already accessed via a private LAN IP, use it directly
  const reqIp = reqHost.split(':')[0];
  if (isPrivateIp(reqIp)) return `http://${reqHost}`;

  // Find best private IP from network interfaces (prefer 192.168 > 10. > 172.)
  let best = null;
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (iface.address.startsWith('192.168.')) { best = iface.address; break; }
      if (iface.address.startsWith('10.') && !best) best = iface.address;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(iface.address) && !best) best = iface.address;
    }
    if (best?.startsWith('192.168.')) break;
  }
  return best ? `http://${best}:${port}` : `http://${reqHost}`;
}
function isPrivateIp(ip) {
  return ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

const login = (req, res, next) => { if (!req.session.user) return res.status(401).json({ error: '请先登录' }); next(); };
const admin = (req, res, next) => { if (req.session.user?.role !== 'admin') return res.status(403).json({ error: '需要管理员权限' }); next(); };

function nextNo(category) {
  const prefix = {
    computer: 'PC', monitor: 'MN', storage: 'ST', tool: 'TL', recovery: 'RC'
  }[category] || 'AS';
  const row = db.prepare("SELECT asset_no FROM assets WHERE category=? ORDER BY id DESC LIMIT 1").get(category);
  if (!row) return `${prefix}-001`;
  const n = parseInt(row.asset_no.split('-')[1] || '0') + 1;
  return `${prefix}-${String(n).padStart(3, '0')}`;
}

function normalizeQuantity(value, fallback = 1) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// List
router.get('/', login, (req, res) => {
  let sql = 'SELECT * FROM assets WHERE 1=1';
  const p = [];
  if (req.query.category) { sql += ' AND category=?'; p.push(req.query.category); }
  if (req.query.status)   { sql += ' AND status=?';   p.push(req.query.status); }
  if (req.query.q) {
    sql += ' AND (name LIKE ? OR asset_no LIKE ? OR serial_no LIKE ? OR assigned_to LIKE ? OR brand LIKE ? OR model LIKE ?)';
    const kw = '%'+req.query.q+'%';
    p.push(kw,kw,kw,kw,kw,kw);
  }
  sql += ' ORDER BY id DESC';
  res.json(db.prepare(sql).all(...p));
});

// ── Image upload / delete (before /:id) ──
router.post('/image/:id', login, (req, res) => {
  const { data, ext } = req.body;
  if (!data) return res.status(400).json({ error: '无图片数据' });
  const a = db.prepare('SELECT id,image FROM assets WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: '资产不存在' });
  const safeExt = ['jpg','jpeg','png','webp'].includes((ext||'').toLowerCase()) ? ext.toLowerCase() : 'jpg';
  const filename = `asset_${req.params.id}.${safeExt}`;
  const filepath = path.join(__dirname, '..', 'public', 'uploads', filename);
  if (a.image && a.image !== `/uploads/${filename}`) {
    try { fs.unlinkSync(path.join(__dirname, '..', 'public', a.image)); } catch(e) {}
  }
  fs.writeFileSync(filepath, Buffer.from(data, 'base64'));
  db.prepare("UPDATE assets SET image=?,updated_at=datetime('now','localtime') WHERE id=?")
    .run(`/uploads/${filename}`, req.params.id);
  res.json({ ok: true, image: `/uploads/${filename}` });
});

router.delete('/image/:id', login, (req, res) => {
  const a = db.prepare('SELECT image FROM assets WHERE id=?').get(req.params.id);
  if (a?.image) {
    try { fs.unlinkSync(path.join(__dirname, '..', 'public', a.image)); } catch(e) {}
    db.prepare("UPDATE assets SET image=NULL,updated_at=datetime('now','localtime') WHERE id=?").run(req.params.id);
  }
  res.json({ ok: true });
});

// ── Batch QR label print – A4 optimised (must be before /:id) ──
router.get('/labels', login, async (req, res) => {
  const ids = req.query.ids ? req.query.ids.split(',').map(Number).filter(Boolean) : null;
  const assets = ids && ids.length
    ? db.prepare(`SELECT * FROM assets WHERE id IN (${ids.map(()=>'?').join(',')}) AND status!='disposed' ORDER BY category,id`).all(...ids)
    : db.prepare("SELECT * FROM assets WHERE status!='disposed' ORDER BY category,id").all();

  if (!assets.length) return res.send('<p style="padding:20px;font-family:sans-serif">暂无资产</p>');

  const base = getLanBase(req);
  // Generate QR at high resolution for print quality
  const labelsHtml = await Promise.all(assets.map(async a => {
    const url = `${base}/asset/${a.id}`;
    const dataUrl = await QRCode.toDataURL(url, { width: 320, margin: 1, color: { dark: '#000', light: '#fff' } });
    const snLine = a.serial_no ? `<div class="sn">${a.serial_no}</div>` : '';
    return `<div class="label"><div class="inner">
      <div class="no">${a.asset_no}</div>
      <img src="${dataUrl}" class="qr"/>
      <div class="name">${a.name}</div>
      ${snLine}
    </div></div>`;
  }));

  const pages = Math.ceil(assets.length / 35);
  res.send(`<!DOCTYPE html><html><head>
<meta charset="UTF-8"><title>资产标签 · ${assets.length}张</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,Arial,sans-serif;background:#e8e8e8}

/* ── Screen toolbar ── */
.bar{
  display:flex;align-items:center;gap:10px;
  padding:10px 16px;background:#fff;border-bottom:1px solid #ddd;
  position:sticky;top:0;z-index:10;
}
.bar button{padding:7px 18px;border-radius:6px;border:1px solid #ccc;cursor:pointer;font-size:13px;font-family:inherit}
.bar .p{background:#1a1a18;color:#fff;border-color:#1a1a18}
.bar .info{font-size:12px;color:#666;flex:1}
.bar select{padding:6px 10px;border-radius:6px;border:1px solid #ccc;font-size:12px}

/* ── A4 sheet ── */
.sheet{
  width:210mm;min-height:297mm;background:#fff;
  margin:16px auto;padding:8mm;
  box-shadow:0 2px 12px rgba(0,0,0,.15);
}

/* ── Label grid: 5 col × 7 row = 35 per page ── */
.grid{
  display:grid;
  grid-template-columns:repeat(5,1fr);
  gap:0;
}

/* ── Single label ── */
.label{
  width:100%;
  aspect-ratio:1/1;
  border:0.3mm dashed #bbb;
  display:flex;align-items:center;justify-content:center;
  page-break-inside:avoid;
}
.inner{
  display:flex;flex-direction:column;align-items:center;
  width:90%;padding:1mm 0;
}
.no{
  font-size:7.5pt;font-weight:700;letter-spacing:.04em;
  margin-bottom:0.8mm;color:#000;text-align:center;
}
.qr{width:22mm;height:22mm;display:block}
.name{
  font-size:6pt;color:#333;margin-top:0.8mm;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  width:100%;text-align:center;max-width:34mm;
}
.sn{
  font-size:5.5pt;color:#666;font-family:monospace;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  width:100%;text-align:center;max-width:34mm;margin-top:0.3mm;
}

/* ── Page break between sheets ── */
.sheet+.sheet{page-break-before:always}

/* ── Print: hide toolbar, no background ── */
@media print{
  body{background:#fff}
  .bar{display:none}
  .sheet{margin:0;padding:8mm;box-shadow:none;page-break-after:always}
  .sheet:last-child{page-break-after:auto}
}
</style>
</head><body>

<div class="bar">
  <button class="p" onclick="window.print()">🖨 打印</button>
  <span class="info">共 <strong>${assets.length}</strong> 张标签 · ${pages} 页 A4 · 每页 35 张 · 打印后沿虚线裁切</span>
  <button onclick="window.close()">关闭</button>
</div>

${Array.from({length: pages}, (_, pi) => {
  const chunk = labelsHtml.slice(pi * 35, pi * 35 + 35);
  // Pad to full grid so cut lines are consistent
  while (chunk.length < 35) chunk.push('<div class="label"></div>');
  return `<div class="sheet"><div class="grid">${chunk.join('')}</div></div>`;
}).join('')}

</body></html>`);
});

// ── Finance report (printable HTML → PDF) ──
router.get('/report', login, (req, res) => {
  const assets = db.prepare("SELECT * FROM assets WHERE status!='disposed' ORDER BY category,id").all();
  const disposed = db.prepare("SELECT * FROM assets WHERE status='disposed' ORDER BY id").all();
  const now = new Date();
  const dateStr = now.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});

  const CAT = {computer:'电脑/笔记本',monitor:'显示器/外设',storage:'硬盘/存储',tool:'开盘工具',recovery:'数据恢复设备'};
  const ST  = {in_use:'使用中',idle:'闲置',repair:'维修中',disposed:'已报废'};

  // Group by category
  const catGroups = {};
  for (const a of assets) {
    if (!catGroups[a.category]) catGroups[a.category] = [];
    catGroups[a.category].push(a);
  }

  let totalValue = 0;
  let tableHtml = '';
  let rowIdx = 0;

  for (const [cat, rows] of Object.entries(catGroups)) {
    const catValue = rows.reduce((s, r) => s + (r.purchase_price || 0), 0);
    totalValue += catValue;
    tableHtml += `<tr class="cat-head"><td colspan="8">${CAT[cat]||cat} <span class="cat-count">共 ${rows.length} 台</span><span class="cat-val">小计：¥${catValue.toLocaleString('zh-CN',{minimumFractionDigits:2})}</span></td></tr>`;
    for (const a of rows) {
      rowIdx++;
      tableHtml += `<tr class="${rowIdx%2===0?'even':''}">
        <td class="num">${rowIdx}</td>
        <td class="mono">${a.asset_no}</td>
        <td>${a.name}</td>
        <td>${a.sub_category||'—'}</td>
        <td>${[a.brand,a.model].filter(Boolean).join(' ')||'—'}</td>
        <td class="mono small">${a.serial_no||'—'}</td>
        <td>${a.purchase_date||'—'}</td>
        <td class="price">${a.purchase_price!=null?'¥'+Number(a.purchase_price).toLocaleString('zh-CN',{minimumFractionDigits:2}):'—'}</td>
      </tr>`;
    }
  }

  const inUse = assets.filter(x=>x.status==='in_use').length;
  const idle  = assets.filter(x=>x.status==='idle').length;
  const repair= assets.filter(x=>x.status==='repair').length;

  res.send(`<!DOCTYPE html><html lang="zh-CN"><head>
<meta charset="UTF-8"><title>资产台账报告 · ${dateStr}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
@page{size:A4;margin:15mm 12mm 18mm}
body{font-family:'PingFang SC','Microsoft YaHei',Arial,sans-serif;font-size:9pt;color:#111;background:#fff}

/* Screen toolbar */
.bar{display:flex;align-items:center;gap:10px;padding:10px 16px;background:#f5f5f3;border-bottom:1px solid #ddd;position:sticky;top:0;z-index:10}
.bar button{padding:7px 18px;border-radius:6px;border:1px solid #ccc;cursor:pointer;font-size:13px}
.bar .p{background:#1a1a18;color:#fff;border-color:#1a1a18}
.bar .info{font-size:12px;color:#666;flex:1}
@media print{.bar{display:none}}

.doc{max-width:190mm;margin:0 auto;padding:16px}

/* Header */
.doc-header{text-align:center;margin-bottom:14mm;padding-bottom:4mm;border-bottom:1.5pt solid #111}
.doc-title{font-size:18pt;font-weight:700;letter-spacing:.06em;margin-bottom:3mm}
.doc-sub{font-size:10pt;color:#444;margin-bottom:2mm}
.doc-meta{display:flex;justify-content:space-between;font-size:8.5pt;color:#666;margin-top:3mm}

/* Summary cards */
.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:4mm;margin-bottom:8mm}
.sc{border:0.5pt solid #ccc;border-radius:3mm;padding:3mm 4mm}
.sc-l{font-size:7.5pt;color:#666;margin-bottom:1.5mm}
.sc-n{font-size:14pt;font-weight:600}
.sc-sub{font-size:7.5pt;color:#888;margin-top:1mm}

/* Table */
.section-title{font-size:11pt;font-weight:600;margin-bottom:3mm;padding-bottom:2mm;border-bottom:0.5pt solid #ccc}
table{width:100%;border-collapse:collapse;margin-bottom:8mm;font-size:8pt}
th{background:#1a1a18;color:#fff;padding:3mm 3mm;text-align:left;font-weight:500;font-size:7.5pt;white-space:nowrap}
td{padding:2.2mm 3mm;border-bottom:0.3pt solid #e0e0e0;vertical-align:middle}
tr.even td{background:#f9f9f7}
tr.cat-head td{background:#ededea;font-weight:600;font-size:8pt;padding:2mm 3mm;border-top:0.5pt solid #ccc}
.cat-count{font-weight:400;color:#666;margin-left:6pt;font-size:7.5pt}
.cat-val{float:right;font-weight:600;color:#185FA5}
.num{color:#999;font-size:7.5pt;width:24pt;text-align:center}
.mono{font-family:monospace;font-size:7.5pt;color:#444}
.small{font-size:7pt}
.price{text-align:right;font-family:monospace;font-weight:500;white-space:nowrap}

/* Total row */
.total-row td{background:#1a1a18;color:#fff;font-weight:600;font-size:9pt;padding:3mm;border-bottom:none}
.total-row .price{color:#fff}

/* Disposed section */
.disposed-table th{background:#555}
.disposed-table tr.cat-head td{background:#eee}

/* Footer */
.doc-footer{margin-top:8mm;padding-top:4mm;border-top:0.5pt solid #ccc;display:flex;justify-content:space-between;font-size:7.5pt;color:#888}
.sig-area{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8mm;margin-top:6mm}
.sig-box{border-top:0.5pt solid #aaa;padding-top:2mm;font-size:8pt;color:#666;text-align:center}
</style>
</head><body>

<div class="bar">
  <button class="p" onclick="window.print()">🖨 打印 / 保存PDF</button>
  <span class="info">📄 资产台账报告 · ${dateStr} · 共 ${assets.length} 台在册资产</span>
  <button onclick="window.close()">关闭</button>
</div>

<div class="doc">
  <div class="doc-header">
    <div class="doc-title">固定资产台账报告</div>
    <div class="doc-sub">数据恢复团队 · 内部资产管理</div>
    <div class="doc-meta">
      <span>报告编号：ASSET-${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}</span>
      <span>报告日期：${dateStr}</span>
      <span>打印人：${res.req.session.user?.display_name||'—'}</span>
    </div>
  </div>

  <div class="summary">
    <div class="sc"><div class="sc-l">在册资产总数</div><div class="sc-n">${assets.length}</div><div class="sc-sub">不含已报废</div></div>
    <div class="sc"><div class="sc-l">资产总价值</div><div class="sc-n">¥${totalValue.toLocaleString('zh-CN',{minimumFractionDigits:2})}</div><div class="sc-sub">有价格记录的资产</div></div>
    <div class="sc"><div class="sc-l">使用中 / 闲置</div><div class="sc-n">${inUse} / ${idle}</div><div class="sc-sub">维修中 ${repair} 台</div></div>
    <div class="sc"><div class="sc-l">已报废</div><div class="sc-n">${disposed.length}</div><div class="sc-sub">已从在册中移除</div></div>
  </div>

  <div class="section-title">在册资产明细</div>
  <table>
    <thead><tr>
      <th class="num">序号</th><th>资产编号</th><th>资产名称</th>
      <th>子类</th><th>品牌/型号</th><th>序列号 SN</th>
      <th>购入日期</th><th style="text-align:right">购入价格</th>
    </tr></thead>
    <tbody>
      ${tableHtml}
      <tr class="total-row">
        <td colspan="7">合计（${assets.length} 台）</td>
        <td class="price">¥${totalValue.toLocaleString('zh-CN',{minimumFractionDigits:2})}</td>
      </tr>
    </tbody>
  </table>

  ${disposed.length ? `
  <div class="section-title">已报废资产记录</div>
  <table class="disposed-table">
    <thead><tr><th class="num">序号</th><th>资产编号</th><th>资产名称</th><th>类别</th><th>序列号 SN</th><th>购入价格</th></tr></thead>
    <tbody>
    ${disposed.map((a,i)=>`<tr class="${i%2===0?'':'even'}">
      <td class="num">${i+1}</td>
      <td class="mono">${a.asset_no}</td>
      <td>${a.name}</td>
      <td>${CAT[a.category]||a.category}</td>
      <td class="mono small">${a.serial_no||'—'}</td>
      <td class="price">${a.purchase_price!=null?'¥'+Number(a.purchase_price).toLocaleString('zh-CN',{minimumFractionDigits:2}):'—'}</td>
    </tr>`).join('')}
    </tbody>
  </table>` : ''}

  <div class="sig-area">
    <div class="sig-box">资产管理员</div>
    <div class="sig-box">财务审核</div>
    <div class="sig-box">负责人签字</div>
  </div>

  <div class="doc-footer">
    <span>本报告由资产管理系统自动生成，打印日期：${dateStr}</span>
    <span>内部文件 · 请妥善保管</span>
  </div>
</div>
</body></html>`);
});

// ── Excel import template download ──
router.get('/import/template', login, async (req, res) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('资产导入');
  ws.columns = [
    { header: '资产名称*', key: 'name', width: 26 },
    { header: '大类*', key: 'category', width: 18 },
    { header: '子类', key: 'sub_category', width: 16 },
    { header: '品牌', key: 'brand', width: 12 },
    { header: '型号', key: 'model', width: 18 },
    { header: '序列号SN', key: 'serial_no', width: 24 },
    { header: '状态', key: 'status', width: 10 },
    { header: '使用人', key: 'assigned_to', width: 10 },
    { header: '存放位置', key: 'location', width: 14 },
    { header: '购入日期', key: 'purchase_date', width: 13 },
    { header: '购入价格(¥)', key: 'purchase_price', width: 13 },
    { header: '备注', key: 'notes', width: 26 },
  ];
  ws.getRow(1).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF185FA5' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  ws.getRow(1).height = 28;
  const note = ws.addRow(['← 带*为必填', '电脑/笔记本 显示器/外设 硬盘/存储 开盘工具 数据恢复设备', '', '', '', '', '使用中 闲置 维修中（默认使用中）', '', '', 'YYYY-MM-DD', '纯数字', '']);
  note.eachCell(cell => { cell.font = { italic: true, color: { argb: 'FF999999' }, size: 9 }; });
  ws.addRow(['西数 4TB 机械硬盘', '硬盘/存储', '机械硬盘', '西数', 'WD40EZAZ', 'WD-WCC4N0123456', '使用中', '张三', '实验室A柜', '2024-01-15', 450, '']);
  ws.addRow(['三星 970 Pro 1TB', '硬盘/存储', 'NVMe', '三星', '970 Pro', 'S4EVNX0M123456', '闲置', '', '备品柜', '', 800, '']);
  ws.addRow(['MRT 六口卡', '数据恢复设备', 'MRT六口卡', 'MRT', '六口卡', 'MRT-0012', '使用中', '李四', '实验室B', '2023-06-01', 2800, '']);
  ws.addRow(['戴尔 笔记本', '电脑/笔记本', '笔记本', '戴尔', 'Latitude 5540', 'CN0ABC123', '使用中', '王五', '办公室', '2023-09-01', 6500, '']);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment;filename="asset_import_template.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

// ── Excel import ──
router.post('/import', login, async (req, res) => {
  try {
    const { data } = req.body;
    if (!data) return res.status(400).json({ error: '未收到文件数据' });
    const buf = Buffer.from(data, 'base64');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: '无法读取工作表' });

    const CAT = { '电脑/笔记本':'computer','显示器/外设':'monitor','硬盘/存储':'storage','开盘工具':'tool','数据恢复设备':'recovery' };
    const ST  = { '使用中':'in_use','闲置':'idle','维修中':'repair' };

    // Read headers from row 1 to get column positions
    const hdrs = {};
    ws.getRow(1).eachCell((cell, col) => {
      hdrs[cell.value?.toString().replace('*','').trim()] = col - 1;
    });
    const col = (row, name) => { const v = row.values[hdrs[name]+1]; return v?.toString().trim() || ''; };

    const errors = [], rows = [];
    ws.eachRow((row, rn) => {
      if (rn <= 2) return;
      const name = col(row, '资产名称');
      if (!name || name.startsWith('←')) return;
      const catZh = col(row, '大类');
      const category = CAT[catZh];
      if (!category) { errors.push(`第${rn}行「${name}」大类"${catZh}"无效，已跳过`); return; }
      const stRaw = col(row, '状态');
      rows.push({
        name, category,
        sub_category:   col(row, '子类'),
        brand:          col(row, '品牌'),
        model:          col(row, '型号'),
        serial_no:      col(row, '序列号SN'),
        status:         ST[stRaw] || 'in_use',
        assigned_to:    col(row, '使用人'),
        location:       col(row, '存放位置'),
        purchase_date:  col(row, '购入日期'),
        purchase_price: parseFloat(col(row, '购入价格(¥)')) || null,
        notes:          col(row, '备注'),
      });
    });

    if (!rows.length) return res.status(400).json({ error: '未找到有效数据行' + (errors.length ? '：' + errors[0] : '') });

    const stmt = db.prepare(`INSERT INTO assets (asset_no,name,quantity,category,sub_category,brand,model,serial_no,status,assigned_to,location,purchase_date,purchase_price,notes,created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    db.transaction(() => {
      for (const r of rows) {
        const no = nextNo(r.category);
        stmt.run(no,r.name,1,r.category,r.sub_category,r.brand,r.model,r.serial_no,r.status,r.assigned_to,r.location,r.purchase_date,r.purchase_price,r.notes,req.session.user.display_name);
      }
    })();
    res.json({ ok: true, count: rows.length, errors });
  } catch (e) {
    res.status(500).json({ error: '文件解析失败：' + e.message });
  }
});

// ── Batch delete ──
router.post('/batchdelete', login, admin, (req, res) => {
  const ids = (req.body.ids || []).map(Number).filter(Boolean);
  if (!ids.length) return res.status(400).json({ error: '未选择任何资产' });
  try {
    db.transaction(() => {
      const ph = ids.map(()=>'?').join(',');
      db.prepare(`DELETE FROM disposals WHERE asset_id IN (${ph})`).run(...ids);
      db.prepare(`DELETE FROM inventory_items WHERE asset_id IN (${ph})`).run(...ids);
      db.prepare(`DELETE FROM assets WHERE id IN (${ph})`).run(...ids);
    })();
    res.json({ ok: true, count: ids.length });
  } catch(e) {
    res.status(500).json({ error: '批量删除失败：' + e.message });
  }
});

// ── Batch pre-create placeholder assets ──
router.post('/prebatch', login, admin, (req, res) => {
  const { category, count } = req.body;
  if (!category) return res.status(400).json({ error: '请选择分类' });
  const n = Math.min(Math.max(parseInt(count) || 1, 1), 200);
  const CAT_NAME = { computer:'电脑', monitor:'显示器', storage:'存储设备', tool:'其他设备', recovery:'恢复设备' };
  const name = (CAT_NAME[category] || '设备') + '（待完善）';
  const stmt = db.prepare(`INSERT INTO assets (asset_no,name,quantity,category,sub_category,brand,model,serial_no,status,assigned_to,location,purchase_date,purchase_price,notes,created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const ids = [];
  db.transaction(() => {
    for (let i = 0; i < n; i++) {
      const no = nextNo(category);
      const r = stmt.run(no, name, 1, category, '', '', '', '', 'idle', '', '', '', null, '', req.session.user.display_name);
      ids.push(r.lastInsertRowid);
    }
  })();
  res.json({ ok: true, ids });
});

// Single
router.get('/:id', login, (req, res) => {
  const a = db.prepare('SELECT * FROM assets WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: '资产不存在' });
  res.json(a);
});

// Create
router.post('/', login, (req, res) => {
  const { name, category, sub_category, brand, model, serial_no, status, assigned_to, location, purchase_date, purchase_price, notes } = req.body;
  if (!name || !category) return res.status(400).json({ error: '名称和分类必填' });
  const no = nextNo(category);
  const quantity = normalizeQuantity(req.body.quantity, 1);
  const r = db.prepare(`INSERT INTO assets (asset_no,name,quantity,category,sub_category,brand,model,serial_no,status,assigned_to,location,purchase_date,purchase_price,notes,created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(no,name,quantity,category,sub_category||'',brand||'',model||'',serial_no||'',status||'in_use',assigned_to||'',location||'',purchase_date||'',purchase_price||null,notes||'',req.session.user.display_name);
  res.json({ ok: true, id: r.lastInsertRowid, asset_no: no });
});

// Update
router.put('/:id', login, (req, res) => {
  const { name, category, sub_category, brand, model, serial_no, status, assigned_to, location, purchase_date, purchase_price, notes } = req.body;
  const current = db.prepare('SELECT quantity FROM assets WHERE id=?').get(req.params.id);
  if (!current) return res.status(404).json({ error: '资产不存在' });
  const quantity = normalizeQuantity(req.body.quantity, normalizeQuantity(current.quantity, 1));
  db.prepare(`UPDATE assets SET name=?,quantity=?,category=?,sub_category=?,brand=?,model=?,serial_no=?,status=?,assigned_to=?,location=?,purchase_date=?,purchase_price=?,notes=?,updated_at=datetime('now','localtime') WHERE id=?`)
    .run(name,quantity,category,sub_category||'',brand||'',model||'',serial_no||'',status,assigned_to||'',location||'',purchase_date||'',purchase_price||null,notes||'',req.params.id);
  res.json({ ok: true });
});

// Delete (admin only) – cascade to disposals & inventory_items
router.delete('/:id', login, admin, (req, res) => {
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM disposals WHERE asset_id=?').run(req.params.id);
      db.prepare('DELETE FROM inventory_items WHERE asset_id=?').run(req.params.id);
      db.prepare('DELETE FROM assets WHERE id=?').run(req.params.id);
    })();
    res.json({ ok: true });
  } catch(e) {
    res.status(500).json({ error: '删除失败：' + e.message });
  }
});

// QR code for an asset (returns PNG)
router.get('/:id/qr', login, async (req, res) => {
  const a = db.prepare('SELECT asset_no,name FROM assets WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).end();
  // URL points back to this system so scanning opens the asset detail
  const base = getLanBase(req);
  const url = `${base}/asset/${req.params.id}`;
  const png = await QRCode.toBuffer(url, { width: 300, margin: 2 });
  res.set('Content-Type', 'image/png');
  res.send(png);
});

// Print QR label page (HTML)
router.get('/:id/qrlabel', login, async (req, res) => {
  const a = db.prepare('SELECT * FROM assets WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).end();
  const base = getLanBase(req);
  const url = `${base}/asset/${a.id}`;
  const dataUrl = await QRCode.toDataURL(url, { width: 200, margin: 1 });
  res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>标签 ${a.asset_no}</title>
  <style>body{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif}
  .label{border:1.5px solid #333;padding:10px 14px;width:220px;text-align:center;border-radius:6px}
  .no{font-size:13px;font-weight:bold;letter-spacing:.04em;margin-bottom:4px}
  .name{font-size:11px;color:#555;margin-bottom:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  img{width:160px;height:160px}
  .tip{font-size:9px;color:#888;margin-top:4px}
  @media print{body{min-height:auto}.label{border:1.5px solid #333}}</style>
  </head><body>
  <div class="label">
    <div class="no">${a.asset_no}</div>
    <div class="name">${a.name}</div>
    <img src="${dataUrl}"/>
    <div class="tip">扫码查看详情</div>
  </div>
  <script>window.print()</script>
  </body></html>`);
});

// Export CSV
router.get('/export/csv', login, (req, res) => {
  const rows = db.prepare('SELECT * FROM assets ORDER BY id').all();
  const catMap = { computer:'电脑/笔记本', monitor:'显示器/外设', storage:'硬盘/存储', tool:'开盘工具', recovery:'数据恢复设备' };
  const stMap  = { in_use:'使用中', idle:'闲置', repair:'维修中', disposed:'已报废' };
  const header = ['资产编号','名称','类别','子类','品牌','型号','序列号','状态','使用人','存放位置','购入日期','购入价格','备注','录入人','录入时间'];
  const lines  = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r.asset_no,
      `"${(r.name||'').replace(/"/g,'""')}"`,
      catMap[r.category]||r.category,
      r.sub_category||'',
      r.brand||'',
      `"${(r.model||'').replace(/"/g,'""')}"`,
      r.serial_no||'',
      stMap[r.status]||r.status,
      r.assigned_to||'',
      r.location||'',
      r.purchase_date||'',
      r.purchase_price||'',
      `"${(r.notes||'').replace(/"/g,'""').replace(/\n/g,' ')}"`,
      r.created_by||'',
      r.created_at||''
    ].join(','));
  }
  res.setHeader('Content-Type','text/csv;charset=utf-8');
  res.setHeader('Content-Disposition',`attachment;filename="assets_${new Date().toISOString().slice(0,10)}.csv"`);
  res.send('\uFEFF' + lines.join('\r\n'));
});

// Export Excel
router.get('/export/xlsx', login, async (req, res) => {
  const rows = db.prepare('SELECT * FROM assets ORDER BY id').all();
  const catMap = { computer:'电脑/笔记本', monitor:'显示器/外设', storage:'硬盘/存储', tool:'开盘工具', recovery:'数据恢复设备' };
  const stMap  = { in_use:'使用中', idle:'闲置', repair:'维修中', disposed:'已报废' };

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('资产台账');

  ws.columns = [
    { header:'资产编号', key:'asset_no', width:12 },
    { header:'名称', key:'name', width:24 },
    { header:'类别', key:'category', width:14 },
    { header:'子类', key:'sub_category', width:14 },
    { header:'品牌', key:'brand', width:12 },
    { header:'型号', key:'model', width:18 },
    { header:'序列号', key:'serial_no', width:20 },
    { header:'状态', key:'status', width:10 },
    { header:'使用人', key:'assigned_to', width:10 },
    { header:'存放位置', key:'location', width:12 },
    { header:'购入日期', key:'purchase_date', width:12 },
    { header:'购入价格', key:'purchase_price', width:10 },
    { header:'备注', key:'notes', width:24 },
    { header:'录入人', key:'created_by', width:10 },
    { header:'录入时间', key:'created_at', width:16 },
  ];

  // Header style
  ws.getRow(1).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type:'pattern', pattern:'solid', fgColor:{ argb:'FF185FA5' } };
    cell.alignment = { vertical:'middle', horizontal:'center' };
  });
  ws.getRow(1).height = 28;

  for (const r of rows) {
    ws.addRow({
      asset_no: r.asset_no,
      name: r.name,
      category: catMap[r.category]||r.category,
      sub_category: r.sub_category||'',
      brand: r.brand||'',
      model: r.model||'',
      serial_no: r.serial_no||'',
      status: stMap[r.status]||r.status,
      assigned_to: r.assigned_to||'',
      location: r.location||'',
      purchase_date: r.purchase_date||'',
      purchase_price: r.purchase_price||'',
      notes: r.notes||'',
      created_by: r.created_by||'',
      created_at: r.created_at||'',
    });
  }

  // Alternate row color
  ws.eachRow((row, rowNum) => {
    if (rowNum > 1) {
      row.eachCell(cell => {
        cell.fill = { type:'pattern', pattern:'solid', fgColor:{ argb: rowNum%2===0 ? 'FFF5F5F3' : 'FFFFFFFF' } };
      });
    }
  });

  res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition',`attachment;filename="assets_${new Date().toISOString().slice(0,10)}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

module.exports = router;
