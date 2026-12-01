// TEMPLATE DEPLOYMENT: sengaja terpisah dari runner lokal dan belum dijalankan.
import { test, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { settings as s } from './settings.mjs';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { io } = require('socket.io-client');
const roles = ['admin', 'operator', 'management'];
const auth = {};
const states = {};
const marker = `SMOKE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function headers(role) { return role ? { Authorization: `Bearer ${auth[role].token}` } : {}; }
function mayWrite(method, path) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return true;
  if (method === 'POST' && path === '/api/auth/login') return true;
  return s.profile === 'staging-crud' && ['POST', 'PUT', 'DELETE'].includes(method) && /^\/api\/(members|sales)(\/[1-9]\d*)?$/.test(path);
}
async function call(request, path, { role, method = 'GET', data } = {}) {
  const url = new URL(path, s.origin);
  assert.equal(url.origin, s.origin, 'Request keluar dari target yang disetujui.');
  assert.ok(mayWrite(method, url.pathname), 'Metode/endpoint mutasi tidak diizinkan profil ini.');
  return request.fetch(url.href, { method, headers: headers(role), data, maxRedirects: 0, timeout: 20000 });
}

async function guardContext(context, violations) {
  await context.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const font = request.method() === 'GET' && ['stylesheet', 'font'].includes(request.resourceType()) && !request.headers().authorization && ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'].includes(url.origin);
    if (font || url.origin === s.origin && mayWrite(request.method(), url.pathname)) return route.continue();
    // Tanpa body/query/header agar kredensial tidak ikut dicatat.
    violations.push(`${request.method()} ${url.origin}${url.pathname}`);
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/.*/, (socket) => {
    const url = new URL(socket.url());
    if (url.protocol === 'wss:' && `https://${url.host}` === s.origin) socket.connectToServer();
    else {
      violations.push(`WebSocket ${url.protocol}//${url.host}${url.pathname}`);
      socket.close({ code: 1008, reason: 'Target belum disetujui' });
    }
  });
}

async function withPage(browser, role, action, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ baseURL: s.origin, storageState: role ? states[role] : undefined, viewport, locale: 'id-ID', timezoneId: 'Asia/Jakarta', ignoreHTTPSErrors: false });
  const violations = [];
  const errors = [];
  try {
    await guardContext(context, violations);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.origin === s.origin && response.status() >= 400) errors.push(`HTTP ${response.status()} ${url.pathname}`);
    });
    await action(page);
    expect(violations, 'Request di luar origin atau mutasi terlarang').toEqual([]);
    expect(errors, 'Error JavaScript/resource/API browser').toEqual([]);
  } finally { await context.close(); }
}

test.beforeAll(async ({ request }) => {
  if (!s.authenticated) return;
  for (const role of roles) {
    const response = await call(request, '/api/auth/login', { method: 'POST', data: s.credentials[role] });
    expect(response.status(), `Login akun uji role ${role}`).toBe(200);
    const body = await response.json();
    expect(body.role).toBe(role);
    expect(typeof body.token).toBe('string');
    assert.ok(body.token.length > 20);
    auth[role] = body;
    // Hanya dalam memori; tidak membuat file storageState yang mengandung JWT.
    states[role] = { cookies: [], origins: [{ origin: s.origin, localStorage: [
      { name: 'amor.token', value: body.token }, { name: 'amor.role', value: role },
      { name: 'amor.username', value: body.username || s.credentials[role].username },
    ] }] };
  }
});

test('DEP-01 HTTPS, redirect HTTP, dan health backend', async ({ request }) => {
  const http = await request.get(s.origin.replace('https:', 'http:'), { maxRedirects: 0, timeout: 20000 });
  expect([301, 302, 307, 308]).toContain(http.status());
  const destination = new URL(http.headers().location, s.origin);
  expect(destination.origin).toBe(s.origin);
  expect(destination.protocol).toBe('https:');
  const health = await call(request, '/api/health-check');
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({ ok: true, service: 'amor-server' });
});

test('DEP-02 halaman publik, aset, login dan proteksi dashboard', async ({ browser, request }) => {
  const content = await call(request, '/api/site-content/landing-stats');
  expect(content.status()).toBe(200);
  expect(Array.isArray((await content.json()).items)).toBe(true);
  await withPage(browser, null, async (page) => {
    await page.goto(s.origin);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.goto(`${s.origin}/dashboard`);
    await expect(page).toHaveURL(`${s.origin}/404`);
    await page.goto(`${s.origin}/administrator/login`);
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
  });
});

test('DEP-03 endpoint privat menolak pengunjung dan token invalid', async ({ request }) => {
  for (const path of ['/api/system/status', '/api/system/connections', '/api/system/connection-logs', '/api/members', '/api/sales', '/api/sensor-data/latest', '/api/recap/production']) {
    expect((await call(request, path)).status(), path).toBe(401);
  }
  const invalid = await request.get(`${s.origin}/api/system/status`, { headers: { Authorization: 'Bearer invalid-smoke-token' }, maxRedirects: 0 });
  expect(invalid.status()).toBe(401);
});

if (s.authenticated) {
  const routes = {
    admin: ['/dashboard', '/dashboard/health', '/dashboard/rekap', '/dashboard/members'],
    operator: ['/dashboard', '/dashboard/monitoring', '/dashboard/kontrol'],
    management: ['/dashboard', '/dashboard/sales', '/dashboard/konten'],
  };
  for (const role of roles) {
    test(`DEP-04 ${role}: login UI, semua halaman, route role lain dan logout`, async ({ browser }) => {
      await withPage(browser, null, async (page) => {
        await page.goto(`${s.origin}/administrator/login`);
        await page.getByLabel('Username', { exact: true }).fill(s.credentials[role].username);
        await page.getByLabel('Kata sandi', { exact: true }).fill(s.credentials[role].password);
        await page.getByRole('button', { name: 'Masuk', exact: true }).click();
        await expect(page).toHaveURL(`${s.origin}/dashboard`);
        for (const path of routes[role]) {
          await page.goto(`${s.origin}${path}`);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          await page.waitForLoadState('networkidle');
          await expect(page.getByText(/Gagal memuat|Application error/)).toHaveCount(0);
          await expect(page.getByRole('region', { name: 'Status koneksi operator' })).toHaveCount(role === 'operator' ? 1 : 0);
        }
        await page.goto(`${s.origin}${role === 'admin' ? '/dashboard/sales' : '/dashboard/members'}`);
        await expect(page).toHaveURL(`${s.origin}/dashboard`);
        await page.getByRole('button', { name: 'Keluar', exact: true }).click();
        await expect(page).toHaveURL(`${s.origin}/administrator/login`);
        expect(await page.evaluate(() => localStorage.getItem('amor.token'))).toBeNull();
      });
    });
  }

  test('DEP-05 matriks akses API tiga role (GET)', async ({ request }) => {
    const matrix = [
      ['/api/system/status', ['admin']], ['/api/system/connection-logs', ['admin']],
      ['/api/system/connections', ['admin', 'operator']], ['/api/members', ['admin']],
      ['/api/sales', ['management']], ['/api/sales/summary', ['management']],
      ['/api/sensor-data/latest', ['admin', 'operator']], ['/api/control', ['admin', 'operator']],
      ['/api/production-logs', ['admin', 'operator']], ['/api/feeder-logs', ['admin', 'operator']],
      ['/api/health-status', ['admin', 'operator']], ['/api/predictions', ['admin', 'operator']],
      ['/api/ai/status', ['admin', 'operator']], ['/api/recap/production', ['admin']],
    ];
    for (const [path, allowed] of matrix) for (const role of roles) {
      expect((await call(request, path, { role })).status(), `${role} GET ${path}`).toBe(allowed.includes(role) ? 200 : 403);
    }
  });

  test('DEP-06 koneksi Firebase/database, model ONNX dan mode feeder', async ({ request }) => {
    const response = await call(request, '/api/system/status', { role: 'admin' });
    expect(response.status()).toBe(200);
    const status = await response.json();
    expect(status.server.env).toBe('production');
    expect(status.database.ok).toBe(true);
    expect(status.firebase.mode).toBe('firebase');
    expect(status.firebase.connected).toBe(true);
    expect(status.firebase.stale).toBe(s.telemetry === 'stale-expected');
    expect(status.ai.runtime).toBe('onnxruntime-node');
    for (const name of ['yield', 'feeder', 'monthlyHealth']) expect(status.ai.models[name]?.loaded, name).toBe(true);
    expect(status.ai.feeder_mode).toBe(s.feederMode);
    const logs = await call(request, '/api/system/connection-logs', { role: 'admin' });
    expect(logs.status()).toBe(200);
    expect(Array.isArray((await logs.json()).rows)).toBe(true);
  });

  test('DEP-07 WebSocket TLS dan pembatasan telemetri management', async () => {
    const sockets = [];
    const received = { admin: 0, operator: 0, management: 0 };
    try {
      await Promise.all(roles.map((role) => new Promise((resolve, reject) => {
        const socket = io(s.origin, { auth: { token: auth[role].token }, transports: ['websocket'], reconnection: false, timeout: s.socketTimeout, rejectUnauthorized: true });
        sockets.push(socket);
        socket.on('sensor-update', () => { received[role]++; });
        socket.on('connect', resolve); socket.on('connect_error', () => reject(new Error(`WebSocket ${role} gagal terhubung.`)));
      })));
      if (s.telemetry === 'fresh') {
        await expect.poll(() => received.admin, { timeout: s.socketTimeout }).toBeGreaterThan(0);
        await expect.poll(() => received.operator, { timeout: s.socketTimeout }).toBeGreaterThan(0);
      } else await new Promise((resolve) => setTimeout(resolve, 5000));
      expect(received.management).toBe(0);
    } finally { sockets.forEach((socket) => socket.disconnect()); }
  });

  for (const [type, label] of [['production', 'Sesi produksi'], ['health', 'Riwayat health'], ['feeder', 'Gerak feeder']]) {
    test(`DEP-08 CSV ${type}: API, unduhan browser, manifest DB independen`, async ({ browser, request }) => {
      const query = new URLSearchParams(s.period);
      const response = await call(request, `/api/recap/${type}?${query}`, { role: 'admin' });
      expect(response.status()).toBe(200);
      const body = await response.json();
      const reference = s.manifest.recap[type];
      assert.equal(body.total, reference.count, 'Jumlah API berbeda dari snapshot referensi.');
      assert.equal(body.rows.length, reference.count);
      assert.deepEqual(body.rows.map((row) => row.id).sort((a, b) => a - b), reference.ids.slice().sort((a, b) => a - b));
      const byId = new Map(body.rows.map((row) => [row.id, row]));
      for (const sample of reference.samples) for (const [field, value] of Object.entries(sample.fields)) assert.deepEqual(byId.get(sample.id)[field], value, `Referensi ${type} id=${sample.id} field=${field}`);
      await withPage(browser, 'admin', async (page) => {
        await page.goto(`${s.origin}/dashboard/rekap`);
        await page.getByRole('button', { name: label, exact: true }).click();
        await page.getByRole('button', { name: 'Semua', exact: true }).click();
        await page.getByLabel('Dari', { exact: true }).fill(s.period.dari);
        await page.getByLabel('Sampai', { exact: true }).fill(s.period.sampai);
        const button = page.getByRole('button', { name: `Unduh CSV (${reference.count.toLocaleString('id-ID')} baris)`, exact: true });
        await expect(button).toBeEnabled();
        const pending = page.waitForEvent('download'); await button.click();
        const download = await pending;
        expect(await download.failure()).toBeNull();
        expect(download.suggestedFilename()).toContain(`amor-rekap-${type}-${s.period.dari}_sd_${s.period.sampai}`);
        const bytes = await readFile(await download.path());
        assert.deepEqual([...bytes.subarray(0, 3)], [239, 187, 191]);
        const csv = parseCsv(bytes.toString('utf8'));
        assert.equal(csv.length, reference.count);
        assert.deepEqual(csv.map((row) => Number(row.id)).sort((a, b) => a - b), reference.ids.slice().sort((a, b) => a - b));
        const mapping = csvFields(type);
        for (const row of csv) for (const [field, getValue] of Object.entries(mapping)) assert.equal(row[field], cellValue(getValue(byId.get(Number(row.id)))));
      });
    });
  }

  test('DEP-09 navigasi operator pada layar ponsel', async ({ browser }) => {
    await withPage(browser, 'operator', async (page) => {
      await page.goto(`${s.origin}/dashboard`);
      await expect(page.getByRole('region', { name: 'Status koneksi operator' })).toBeVisible();
      await page.getByRole('button', { name: 'Buka menu' }).click();
      await page.getByRole('link', { name: 'Monitoring & Log', exact: true }).last().click();
      await expect(page).toHaveURL(`${s.origin}/dashboard/monitoring`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    }, { width: 390, height: 844 });
  });

  test('DEP-11 validasi tanggal rekap dan jenis yang tidak dikenal', async ({ request }) => {
    for (const query of ['dari=2026-02-30', 'dari=2026-06-16&sampai=2026-06-15', 'dari[]=2026-06-15']) {
      expect((await call(request, `/api/recap/production?${query}`, { role: 'admin' })).status()).toBe(400);
    }
    expect((await call(request, '/api/recap/unknown', { role: 'admin' })).status()).toBe(404);
  });
}

if (s.profile === 'staging-crud') {
  for (const type of ['members', 'sales']) test(`DEP-10 staging: CRUD API ${type} dengan cleanup catatan milik tes`, async ({ request }) => {
    const role = type === 'members' ? 'admin' : 'management';
    let id;
    const initial = type === 'members' ? { nama: marker, nim_nip: marker, kontak: 'smoke@example.test', jabatan: 'Anggota' } : { tanggal: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(new Date()), jumlah_liter: 2, harga_per_liter: 6000, pembeli: marker };
    const markerField = type === 'members' ? 'nama' : 'pembeli';
    try {
      const created = await call(request, `/api/${type}`, { role, method: 'POST', data: initial });
      expect(created.status()).toBe(201);
      id = (await created.json()).id;
      assert.ok(Number.isSafeInteger(id) && id > 0);
      const updated = await call(request, `/api/${type}/${id}`, { role, method: 'PUT', data: { [markerField]: `${marker}-UPDATED` } });
      expect(updated.status()).toBe(200);
      expect((await updated.json())[markerField]).toBe(`${marker}-UPDATED`);
    } finally {
      if (Number.isSafeInteger(id) && id > 0) {
        const listed = await call(request, `/api/${type}`, { role });
        expect(listed.status()).toBe(200);
        const record = (await listed.json()).find((row) => row.id === id);
        if (record) {
          assert.ok([marker, `${marker}-UPDATED`].includes(record[markerField]), 'Cleanup dihentikan: penanda catatan berubah.');
          expect((await call(request, `/api/${type}/${id}`, { role, method: 'DELETE' })).status()).toBe(200);
          const remaining = await call(request, `/api/${type}`, { role });
          expect((await remaining.json()).some((row) => row.id === id)).toBe(false);
        }
      }
    }
  });
}

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && char === ';') { row.push(cell); cell = ''; }
    else if (!quoted && /[\r\n]/.test(char)) { if (char === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  row.push(cell); rows.push(row); assert.equal(quoted, false);
  const head = rows.shift(); assert.equal(new Set(head).size, head.length);
  return rows.map((values) => { assert.equal(values.length, head.length); return Object.fromEntries(head.map((key, i) => [key, values[i]])); });
}
const wib = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'medium' });
function cellValue(value) {
  if (value == null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value).replace('.', ',') : '';
  const text = String(value);
  return /^[\s\uFEFF]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text) ? `'${text}` : text;
}
function csvFields(type) {
  const common = { id: (r) => r.id, waktu_utc: (r) => new Date(r.created_at).toISOString(), waktu_wib: (r) => wib.format(new Date(r.created_at)) };
  if (type === 'health') return { ...common, session_id: (r) => r.session_id, status: (r) => r.status, keterangan: (r) => r.keterangan };
  if (type === 'feeder') return { ...common, aksi: (r) => r.action, sumber: (r) => r.source, suhu_pirolisis_c: (r) => r.suhu_pirolisis, suhu_tungku_c: (r) => r.suhu_tungku, berat_sampah_kg: (r) => r.berat_sampah, ai_score: (r) => r.ai_score, alasan: (r) => r.reason };
  return { ...common, session_id: (r) => r.session_id, berat_sampah_kg: (r) => r.berat_sampah_total, berat_minyak_kg: (r) => r.berat_minyak_total, yield_persen: (r) => r.yield_percent,
    acuan_hasil_ai_l_per_kg: (r) => r.yield_ref_l_per_kg, estimasi_minyak_ai_liter: (r) => r.expected_oil_l,
    skor_performa_ai_poin: (r) => r.quality_score, skor_performa_terukur_poin: (r) => r.actual_performance_score,
    rasio_hasil_per_acuan: (r) => r.output_ratio, acuan_dipakai_liter: (r) => r.reference_oil_l,
    asal_acuan: (r) => r.reference_source, komposisi_bahan_rasio: (r) => r.komposisi_bahan,
    tren_suhu_pirolisis_c_per_menit: (r) => r.pyro_trend_c_per_min, kontrak_model_ai: (r) => r.ai_contract,
    prediksi_yield_persen_kontrak_v1: (r) => r.predicted_yield, actual_yield_prediksi_persen: (r) => r.actual_yield,
    suhu_pirolisis_avg_c: (r) => r.suhu_pirolisis_avg, suhu_tungku_avg_c: (r) => r.suhu_tungku_avg,
    suhu_pirolisis_filtered_c: (r) => r.suhu_pirolisis_filtered, suhu_tungku_filtered_c: (r) => r.suhu_tungku_filtered,
    setpoint_pirolisis_bawah_c: (r) => r.pirolisis_setpoint?.bawah, setpoint_pirolisis_atas_c: (r) => r.pirolisis_setpoint?.atas,
    setpoint_tungku_bawah_c: (r) => r.tungku_setpoint?.bawah, setpoint_tungku_atas_c: (r) => r.tungku_setpoint?.atas,
    durasi_menit: (r) => Math.round(r.waktu_proses_ms / 60000), durasi_ms: (r) => r.waktu_proses_ms, status_health: (r) => r.health_status, keterangan_health: (r) => r.health_description };
}
