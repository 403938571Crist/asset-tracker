const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const projectRoot = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-tracker-quantity-'));
const dbPath = path.join(tempDir, 'data.db');

process.env.ASSET_TRACKER_DB_PATH = dbPath;

const { createApp } = require(path.join(projectRoot, 'server.js'));
const db = require(path.join(projectRoot, 'db.js'));

function request(port, method, urlPath, body, cookie = '') {
  const payload = body ? JSON.stringify(body) : null;
  const headers = {};

  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }

  if (cookie) headers.Cookie = cookie;

  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers,
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: data,
      }));
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function login(port) {
  const res = await request(port, 'POST', '/api/auth/login', {
    username: 'admin',
    password: 'admin123',
  });

  assert.equal(res.status, 200);
  return (res.headers['set-cookie'] || []).map(cookie => cookie.split(';')[0]).join('; ');
}

test('asset API stores quantity on create and update', async t => {
  const server = http.createServer(createApp({ sessionSecret: 'test-secret' }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const port = server.address().port;
  const cookie = await login(port);

  const createRes = await request(port, 'POST', '/api/assets', {
    name: '单片机下载配件',
    category: 'tool',
    quantity: 36,
    status: 'in_use',
  }, cookie);

  assert.equal(createRes.status, 200);
  const created = JSON.parse(createRes.body);
  assert.ok(created.id);

  const detailRes = await request(port, 'GET', `/api/assets/${created.id}`, null, cookie);
  assert.equal(detailRes.status, 200);
  const detail = JSON.parse(detailRes.body);
  assert.equal(detail.quantity, 36);

  const updateRes = await request(port, 'PUT', `/api/assets/${created.id}`, {
    name: detail.name,
    quantity: 42,
    category: detail.category,
    sub_category: detail.sub_category,
    brand: detail.brand,
    model: detail.model,
    serial_no: detail.serial_no,
    status: detail.status,
    assigned_to: detail.assigned_to,
    location: detail.location,
    purchase_date: detail.purchase_date,
    purchase_price: detail.purchase_price,
    notes: detail.notes,
  }, cookie);

  assert.equal(updateRes.status, 200);

  const afterUpdateRes = await request(port, 'GET', `/api/assets/${created.id}`, null, cookie);
  assert.equal(afterUpdateRes.status, 200);
  assert.equal(JSON.parse(afterUpdateRes.body).quantity, 42);
});
