import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { startDemo, demoStep, finishDemo, showDemoSummary } from '../demo-presentation.mjs';
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { io } = require('socket.io-client');
const API = process.env.SMOKE_API_URL;
const accounts = {};
const PASSWORD = 'SmokeLocal123!';

test.beforeAll(async ({ request }) => {
  for (const role of ['admin', 'operator', 'management']) {
    const response = await request.post(`${API}/api/auth/login`, { data: { username: `smoke_${role}`, password: PASSWORD } });
    expect(response.status()).toBe(200);
    accounts[role] = await response.json();
  }
});

test.beforeEach(async ({ context, page }, testInfo) => {
  // Font eksternal tidak dibutuhkan; seluruh permintaan pengujian tetap lokal.
  await context.route('**/*', async (route) => {
    const host = new URL(route.request().url()).hostname;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return route.fulfill({ status: 200, body: '' });
    return route.continue();
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.__smokeErrors = errors;
  await startDemo(page, testInfo);
});

test.afterEach(async ({ page }, testInfo) => {
  let pageError;
  try { expect(page.__smokeErrors).toEqual([]); } catch (error) { pageError = error; }
  await finishDemo(page, testInfo, pageError ? 'failed' : testInfo.status);
  if (pageError) throw pageError;
});

test.afterAll(async ({ browser }) => { await showDemoSummary(browser); });

async function login(page, role, path = '/dashboard') {
  await demoStep(page, `Membuka ${path} sebagai ${role} menggunakan sesi akun uji.`);
  await page.addInitScript(({ auth, username }) => {
    localStorage.setItem('amor.token', auth.token);
    localStorage.setItem('amor.role', auth.role);
    localStorage.setItem('amor.username', username);
  }, { auth: accounts[role], username: `smoke_${role}` });
  await page.goto(path);
}

function headers(role) { return { Authorization: `Bearer ${accounts[role].token}` }; }

test('publik, proteksi halaman privat, dan validasi login', async ({ page, request }) => {
  await demoStep(page, 'Memeriksa landing page dan proteksi halaman yang membutuhkan login.');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/404$/);
  expect((await request.get(`${API}/api/system/connections`)).status()).toBe(401);
  expect((await request.get(`${API}/api/system/connection-logs`)).status()).toBe(401);
  await page.goto('/administrator/login');
  await demoStep(page, 'Mencoba form kosong dan sandi salah; aplikasi harus menampilkan pesan validasi.');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('isi dulu');
  await page.getByLabel('Username', { exact: true }).fill('smoke_admin');
  await page.getByLabel('Kata sandi', { exact: true }).fill('Salah123!');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('tidak sesuai');
});

const routes = {
  admin: ['/dashboard', '/dashboard/health', '/dashboard/rekap', '/dashboard/training', '/dashboard/gangguan', '/dashboard/members'],
  operator: ['/dashboard', '/dashboard/monitoring', '/dashboard/kontrol', '/dashboard/gangguan'],
  management: ['/dashboard', '/dashboard/sales', '/dashboard/konten'],
};
for (const role of Object.keys(routes)) {
  test(`login, seluruh halaman, proteksi route dan logout: ${role}`, async ({ page, request }) => {
    await demoStep(page, `Login melalui form sebagai ${role}.`);
    await page.goto('/administrator/login');
    await page.getByLabel('Username', { exact: true }).fill(`smoke_${role}`);
    await page.getByLabel('Kata sandi', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    for (const path of routes[role]) {
      await demoStep(page, `Membuka halaman ${path} dan memeriksa data serta hak akses ${role}.`);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.getByText(/Gagal memuat|Application error/)).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Status koneksi operator' })).toHaveCount(role === 'operator' ? 1 : 0);
    }
    const denied = role === 'admin' ? '/dashboard/sales' : role === 'operator' ? '/dashboard/members' : '/dashboard/kontrol';
    await demoStep(page, 'Mencoba halaman role lain; akses harus ditolak, lalu logout.');
    await page.goto(denied);
    await expect(page).toHaveURL(/\/dashboard$/);
    const deniedApi = role === 'admin' ? '/sales' : role === 'operator' ? '/members' : '/control';
    expect((await request.get(`${API}/api${deniedApi}`, { headers: headers(role) })).status()).toBe(403);
    // Tata kelola model hanya admin; catatan gangguan hanya admin + operator.
    expect((await request.get(`${API}/api/training/status`, { headers: headers(role) })).status())
      .toBe(role === 'admin' ? 200 : 403);
    expect((await request.get(`${API}/api/faults`, { headers: headers(role) })).status())
      .toBe(role === 'management' ? 403 : 200);
    await page.getByRole('button', { name: 'Keluar', exact: true }).click();
    await expect(page).toHaveURL(/\/administrator\/login$/);
    expect(await page.evaluate(() => localStorage.getItem('amor.token'))).toBeNull();
  });
}

// Parser CSV test mendukung field quoted, delimiter, CRLF, kutip ganda, dan newline di dalam sel.
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && c === ';') { row.push(cell); cell = ''; }
    else if (!quoted && (c === '\r' || c === '\n')) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  row.push(cell); rows.push(row);
  assert.equal(quoted, false);
  const head = rows.shift();
  return { head, rows: rows.map((values) => { assert.equal(values.length, head.length); return Object.fromEntries(head.map((key, i) => [key, values[i]])); }) };
}
const stringNumber = (v) => v == null ? '' : String(v).replace('.', ',');
const wibFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'medium' });
const csvTypes = [ ['production', 'Sesi produksi'], ['health', 'Riwayat health'], ['feeder', 'Gerak feeder'] ];

for (const [type, label] of csvTypes) {
  test(`CSV ${type}: unduhan nyata lengkap >5.000 baris dan filter WIB`, async ({ page, request }, testInfo) => {
    await login(page, 'admin', '/dashboard/rekap');
    await demoStep(page, `Memilih rekap ${label.toLowerCase()} dan mengambil seluruh data.`);
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('button', { name: 'Semua', exact: true }).click();
    for (const filtered of [false, true]) {
      const query = filtered ? '?dari=2026-06-15&sampai=2026-06-15' : '';
      if (filtered) {
        await page.getByLabel('Dari', { exact: true }).fill('2026-06-15');
        await page.getByLabel('Sampai', { exact: true }).fill('2026-06-15');
      }
      const apiResponse = await request.get(`${API}/api/recap/${type}${query}`, { headers: headers('admin') });
      expect(apiResponse.status()).toBe(200);
      const expected = await apiResponse.json();
      expect(expected.total).toBe(filtered ? 5003 : 5005);
      expect(expected.rows).toHaveLength(expected.total);
      const button = page.getByRole('button', { name: `Unduh CSV (${expected.total.toLocaleString('id-ID')} baris)`, exact: true });
      await expect(button).toBeEnabled();
      await expect(page.locator('tbody tr')).toHaveCount(100);
      const pending = page.waitForEvent('download');
      await demoStep(page, `Mengunduh ${expected.total.toLocaleString('id-ID')} baris ${filtered ? 'sesuai filter tanggal WIB' : 'tanpa filter tanggal'}.`);
      await button.click();
      const download = await pending;
      expect(await download.failure()).toBeNull();
      expect(download.suggestedFilename()).toContain(`amor-rekap-${type}-`);
      const file = await download.path();
      const bytes = await readFile(file);
      expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const csv = parseCsv(bytes.toString('utf8'));
      expect(csv.rows).toHaveLength(expected.total);
      assert.deepEqual(csv.rows.map((r) => r.id).sort(), expected.rows.map((r) => String(r.id)).sort());
      const expectedById = new Map(expected.rows.map((row) => [String(row.id), row]));
      for (const actual of csv.rows) {
        const source = expectedById.get(actual.id);
        assert.equal(actual.waktu_utc, new Date(source.created_at).toISOString());
        assert.equal(actual.waktu_wib, wibFormatter.format(new Date(source.created_at)));
        if (type === 'production') {
          assert.equal(actual.session_id, source.session_id);
          assert.equal(actual.berat_sampah_kg, stringNumber(source.berat_sampah_total));
          assert.equal(actual.berat_minyak_kg, stringNumber(source.berat_minyak_total));
          assert.equal(actual.yield_persen, stringNumber(source.yield_percent));
          // Kontrak AI v2: acuan hasil (L/kg), estimasi liter, skor prediksi & terukur.
          assert.equal(actual.acuan_hasil_ai_l_per_kg, stringNumber(source.yield_ref_l_per_kg));
          assert.equal(actual.estimasi_minyak_ai_liter, stringNumber(source.expected_oil_l));
          assert.equal(actual.skor_performa_ai_poin, stringNumber(source.quality_score));
          assert.equal(actual.skor_performa_terukur_poin, stringNumber(source.actual_performance_score));
          assert.equal(actual.rasio_hasil_per_acuan, stringNumber(source.output_ratio));
          assert.equal(actual.acuan_dipakai_liter, stringNumber(source.reference_oil_l));
          assert.equal(actual.asal_acuan, source.reference_source || '');
          assert.equal(actual.komposisi_bahan_rasio, stringNumber(source.komposisi_bahan));
          assert.equal(actual.tren_suhu_pirolisis_c_per_menit, stringNumber(source.pyro_trend_c_per_min));
          assert.equal(actual.kontrak_model_ai, source.ai_contract || '');
          // Kolom persen kontrak v1 dipertahankan agar baris lama tidak salah tafsir.
          assert.equal(actual.prediksi_yield_persen_kontrak_v1, stringNumber(source.predicted_yield));
          assert.equal(actual.actual_yield_prediksi_persen, stringNumber(source.actual_yield));
          assert.equal(actual.suhu_pirolisis_avg_c, stringNumber(source.suhu_pirolisis_avg));
          assert.equal(actual.suhu_tungku_avg_c, stringNumber(source.suhu_tungku_avg));
          assert.equal(actual.suhu_pirolisis_filtered_c, stringNumber(source.suhu_pirolisis_filtered));
          assert.equal(actual.suhu_tungku_filtered_c, stringNumber(source.suhu_tungku_filtered));
          assert.equal(actual.setpoint_tungku_atas_c, stringNumber(source.tungku_setpoint?.atas));
          assert.equal(actual.setpoint_pirolisis_bawah_c, stringNumber(source.pirolisis_setpoint?.bawah));
          assert.equal(actual.setpoint_pirolisis_atas_c, stringNumber(source.pirolisis_setpoint?.atas));
          assert.equal(actual.setpoint_tungku_bawah_c, stringNumber(source.tungku_setpoint?.bawah));
          assert.equal(actual.durasi_menit, stringNumber(Math.round(source.waktu_proses_ms / 60000)));
          assert.equal(actual.durasi_ms, String(source.waktu_proses_ms));
          assert.equal(actual.status_health, source.health_status || '');
          assert.equal(actual.keterangan_health, source.health_description === '=1+2' ? "'=1+2" : source.health_description || '');
        } else if (type === 'health') {
          assert.equal(actual.session_id, source.session_id);
          assert.equal(actual.status, source.status);
          assert.equal(actual.keterangan, source.keterangan === '=1+2' ? "'=1+2" : source.keterangan);
        } else {
          assert.equal(actual.aksi, source.action);
          assert.equal(actual.sumber, source.source);
          assert.equal(actual.alasan, source.reason);
          assert.equal(actual.suhu_pirolisis_c, stringNumber(source.suhu_pirolisis));
          assert.equal(actual.suhu_tungku_c, stringNumber(source.suhu_tungku));
          assert.equal(actual.berat_sampah_kg, stringNumber(source.berat_sampah));
          assert.equal(actual.ai_score, stringNumber(source.ai_score));
        }
      }
      await testInfo.attach(`${type}-${filtered ? 'filter' : 'semua'}.csv`, { path: file, contentType: 'text/csv' });
      await demoStep(page, `CSV valid: ${expected.total.toLocaleString('id-ID')} baris lengkap. Semua ID, nilai, dan karakter khusus sudah dibandingkan.`);
    }
    await demoStep(page, 'Memeriksa rentang tanggal salah dan hasil kosong; tombol unduh harus nonaktif.');
    await page.getByLabel('Dari', { exact: true }).fill('2099-01-01');
    await expect(page.getByRole('button', { name: /Unduh CSV/ })).toBeDisabled();
    await page.getByLabel('Sampai', { exact: true }).fill('2099-01-02');
    await expect(page.getByText('Tidak ada data pada rentang tanggal ini.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Unduh CSV/ })).toBeDisabled();
  });
}

test('rekap menolak tanggal invalid, akses role lain, dan tidak mengunduh hasil filter lama', async ({ page, request }) => {
  for (const query of ['dari=2026-02-30', 'dari=2026-06-16&sampai=2026-06-15', 'dari[]=2026-06-15']) {
    expect((await request.get(`${API}/api/recap/production?${query}`, { headers: headers('admin') })).status()).toBe(400);
  }
  for (const role of ['operator', 'management']) {
    expect((await request.get(`${API}/api/recap/production`, { headers: headers(role) })).status()).toBe(403);
    expect((await request.get(`${API}/api/system/connection-logs`, { headers: headers(role) })).status()).toBe(403);
  }
  await login(page, 'admin', '/dashboard/rekap');
  await demoStep(page, 'Memeriksa bahwa data lama tidak dapat diunduh saat filter baru masih dimuat atau gagal.');
  await page.getByRole('button', { name: 'Semua', exact: true }).click();
  await expect(page.getByRole('button', { name: /Unduh CSV/ })).toBeEnabled();
  let release;
  const hold = new Promise((res) => { release = res; });
  await page.route('**/api/recap/health**', async (route) => { await hold; await route.fulfill({ status: 500, json: { message: 'Uji error rekap' } }); });
  await page.getByRole('button', { name: 'Riwayat health', exact: true }).click();
  await expect(page.getByRole('button', { name: /Unduh CSV/ })).toBeDisabled();
  release();
  await expect(page.getByText(/Gagal memuat data/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Unduh CSV/ })).toBeDisabled();
});

test('operator: indikator, popup putus/pulih, data kedaluwarsa, dan backend gagal', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.routeWebSocket(/socket\.io/, (ws) => ws.close());
  let snapshot = { checked_at: new Date().toISOString(), backend: { ok: true }, database: { ok: true }, firebase: { mode: 'firebase', connected: true, stale: false, stale_after_s: 120, last_monitoring_at: new Date().toISOString() } };
  let fail = false;
  await page.route('**/api/system/connections', (route) => fail ? route.abort() : route.fulfill({ json: snapshot }));
  await login(page, 'operator');
  const panel = page.getByRole('region', { name: 'Status koneksi operator' });
  const popup = panel.locator('[role="status"]');
  await expect(panel.getByText('Terbaru', { exact: true })).toBeVisible();
  await demoStep(page, 'Status awal normal. Berikutnya: simulasikan Firebase/database terputus dan data kedaluwarsa.');
  snapshot = { ...snapshot, database: { ok: false }, firebase: { ...snapshot.firebase, connected: false, stale: true } };
  await panel.getByRole('button', { name: 'Periksa koneksi', exact: true }).click();
  await expect(popup).toHaveAttribute('data-state', 'visible');
  await expect(popup).toHaveCSS('opacity', '1');
  expect(await popup.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const banner = document.getElementById('amor-smoke-demo')?.getBoundingClientRect();
    const clearOfBanner = !banner || rect.top >= banner.bottom || rect.bottom <= banner.top || rect.left >= banner.right || rect.right <= banner.left;
    return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && clearOfBanner;
  })).toBe(true);
  await expect(panel).toContainText('Kedaluwarsa / belum tersedia');
  await expect(panel.locator('li').filter({ hasText: 'Database aplikasi' })).toContainText('Terputus');
  await expect(panel.locator('[role="status"]')).toContainText('Firebase: terputus');
  await demoStep(page, 'Peringatan putus dan data kedaluwarsa berhasil muncul. Berikutnya: pulihkan koneksi.');
  await page.screenshot({ path: testInfo.outputPath('operator-koneksi-terputus.png'), fullPage: true });
  snapshot = { ...snapshot, database: { ok: true }, firebase: { ...snapshot.firebase, connected: true, stale: false } };
  await panel.getByRole('button', { name: 'Periksa koneksi', exact: true }).click();
  await expect(popup).toHaveAttribute('data-state', 'visible');
  await expect(popup).toHaveCSS('opacity', '1');
  await expect(panel.locator('[role="status"]')).toContainText('Firebase: tersambung');
  await expect(panel.getByText('Terbaru', { exact: true })).toBeVisible();
  await expect(popup).toHaveAttribute('data-state', 'hidden', { timeout: 6000 });
  await expect(popup).toHaveCSS('opacity', '0');
  await demoStep(page, 'Koneksi berhasil pulih. Berikutnya: simulasikan backend tidak merespons.');
  fail = true;
  await panel.getByRole('button', { name: 'Periksa koneksi', exact: true }).click();
  await expect(popup).toHaveAttribute('data-state', 'visible');
  await expect(popup).toContainText('Backend: tidak merespons');
  await expect(panel).toContainText('Tidak merespons');
  await expect(panel.locator('li').filter({ hasText: 'Database aplikasi' })).toContainText('Belum diketahui');
});

test('admin: log tersimpan, filter komponen, pagination, dan error state', async ({ page, request }, testInfo) => {
  await login(page, 'admin');
  const panel = page.getByRole('region', { name: 'Log koneksi sistem' });
  await demoStep(page, 'Memeriksa riwayat koneksi yang tersimpan, filter Firebase, dan pergantian halaman log.');
  await expect(panel.locator('tbody tr')).toHaveCount(25);
  await panel.getByLabel('Filter komponen koneksi').selectOption('firebase');
  await expect(panel.locator('tbody tr')).toHaveCount(25);
  await expect(panel.locator('tbody tr').first()).toContainText('Firebase');
  await panel.getByRole('button', { name: 'Lebih lama' }).click();
  await expect(panel).toContainText('Halaman 2');
  await expect(panel.locator('tbody tr').first()).toContainText('Firebase');
  await panel.getByRole('button', { name: 'Lebih baru' }).click();
  await expect(panel).toContainText('Halaman 1');
  await page.screenshot({ path: testInfo.outputPath('admin-log-koneksi.png'), fullPage: true });
  await demoStep(page, 'Filter dan pagination log berhasil. Berikutnya: periksa tampilan saat pengambilan log gagal.');
  expect((await request.get(`${API}/api/system/connection-logs?component=invalid`, { headers: headers('admin') })).status()).toBe(400);
  expect((await request.get(`${API}/api/system/connection-logs?before=-1`, { headers: headers('admin') })).status()).toBe(400);
  expect((await request.get(`${API}/api/system/connection-logs?before=2147483648`, { headers: headers('admin') })).status()).toBe(400);
  await page.route('**/api/system/connection-logs**', (route) => route.fulfill({ status: 500, json: { message: 'Uji log gagal' } }));
  await panel.getByRole('button', { name: 'Muat ulang log' }).click();
  await expect(panel).toContainText('Gagal memuat data.');
});

test('WebSocket asli: admin/operator menerima telemetri, management dibatasi', async ({ page }) => {
  await login(page, 'operator', '/dashboard/monitoring');
  await demoStep(page, 'Memeriksa koneksi WebSocket lokal: admin/operator menerima sensor, management tidak menerima telemetri.');
  const sockets = [];
  const received = { admin: 0, operator: 0, management: 0 };
  try {
    await Promise.all(Object.keys(received).map((role) => new Promise((resolve, reject) => {
      const socket = io(API, { auth: { token: accounts[role].token }, transports: ['websocket'], reconnection: false, timeout: 5000 });
      sockets.push(socket);
      socket.on('sensor-update', () => { received[role]++; });
      socket.on('connect', resolve); socket.on('connect_error', reject);
    })));
    await expect.poll(() => received.admin, { timeout: 10000 }).toBeGreaterThan(0);
    await expect.poll(() => received.operator).toBeGreaterThan(0);
    expect(received.management).toBe(0);
  } finally { sockets.forEach((socket) => socket.disconnect()); }
});

test('CRUD anggota melalui browser: tambah, ubah, hapus', async ({ page }) => {
  await login(page, 'admin', '/dashboard/members');
  await demoStep(page, 'Menambah anggota melalui form, mengubah namanya, lalu menghapus catatan uji.');
  await page.getByRole('button', { name: /Tambah anggota/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByPlaceholder('mis. Putri Anggraini').fill('Anggota Browser Smoke');
  await dialog.getByPlaceholder('mis. 2021110045').fill('UI-SMOKE');
  await dialog.getByPlaceholder('No. WhatsApp atau email').fill('browser@example.test');
  await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
  let card = page.locator('article').filter({ hasText: 'Anggota Browser Smoke' });
  await expect(card).toBeVisible();
  await demoStep(page, 'Anggota berhasil ditambahkan. Memeriksa perubahan data.');
  await card.getByRole('button', { name: 'Ubah', exact: true }).click();
  await dialog.getByPlaceholder('mis. Putri Anggraini').fill('Anggota Browser Diperbarui');
  await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
  card = page.locator('article').filter({ hasText: 'Anggota Browser Diperbarui' });
  await expect(card).toBeVisible();
  await demoStep(page, 'Perubahan tersimpan. Memeriksa dialog konfirmasi dan penghapusan.');
  await card.getByRole('button', { name: 'Hapus', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Ya, hapus' }).click();
  await expect(card).toHaveCount(0);
});

test('CRUD penjualan dan konten publik pada database uji', async ({ page, request }) => {
  await login(page, 'management', '/dashboard/sales');
  await demoStep(page, 'Mencatat penjualan melalui form dan memeriksa perhitungan serta penyimpanannya.');
  await page.getByRole('button', { name: /Catat penjualan/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type="date"]').fill(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' }));
  await dialog.getByPlaceholder('mis. 14,0').fill('2');
  await dialog.getByPlaceholder('6.000').fill('6000');
  await dialog.getByPlaceholder('Nama pembeli / pengepul').fill('Pembeli Browser Smoke');
  await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
  let row = page.locator('tbody tr').filter({ hasText: 'Pembeli Browser Smoke' });
  await expect(row).toBeVisible();
  await demoStep(page, 'Penjualan berhasil dicatat. Berikutnya: ubah pembeli dan hapus catatan uji.');
  await row.getByRole('button', { name: /ubah/i }).click();
  await dialog.getByPlaceholder('Nama pembeli / pengepul').fill('Pembeli Browser Diperbarui');
  await dialog.getByRole('button', { name: 'Simpan', exact: true }).click();
  row = page.locator('tbody tr').filter({ hasText: 'Pembeli Browser Diperbarui' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /hapus/i }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Ya, hapus' }).click();
  await expect(row).toHaveCount(0);
  await page.goto('/dashboard/konten');
  await demoStep(page, 'Mengubah statistik publik dan memastikan hasilnya tampil pada landing page.');
  await page.getByLabel('Angka', { exact: true }).first().fill('9.999');
  await page.getByLabel('Keterangan', { exact: true }).first().fill('Statistik smoke lokal');
  await page.getByRole('button', { name: 'Simpan', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Simpan', exact: true })).toBeDisabled();
  const content = await (await request.get(`${API}/api/site-content/landing-stats`)).json();
  expect(content.items[0].value).toBe('9.999');
  await page.goto('/');
  await expect(page.getByText('Statistik smoke lokal')).toBeVisible();
});

test('kontrol dan validasi operator hanya pada simulator lokal', async ({ page, request }) => {
  await login(page, 'operator', '/dashboard/kontrol');
  await demoStep(page, 'Memeriksa API setpoint, blower dan mode observe pada simulator; tidak ada perintah ke perangkat asli.');
  const options = { headers: headers('operator') };
  const status = await (await request.get(`${API}/api/system/connections`, options)).json();
  expect(status.firebase.mode).toBe('simulator');
  expect(Object.keys(status.database).sort()).toEqual(['latency_ms', 'ok']);
  const update = await request.put(`${API}/api/control/setpoint`, { ...options, data: { pirolisis: { bawah: 350, atas: 410 }, tungku: { bawah: 700, atas: 850 } } });
  expect(update.status()).toBe(200);
  expect((await request.put(`${API}/api/control/setpoint`, { ...options, data: { pirolisis: { bawah: 410, atas: 350 } } })).status()).toBe(400);
  expect((await request.put(`${API}/api/control/kontrol`, { ...options, data: { blower: true, feeder: false, alarm: true } })).status()).toBe(200);
  const control = await (await request.get(`${API}/api/control`, options)).json();
  expect(control.blower).toBe(true);
  expect((await request.put(`${API}/api/ai/feeder-mode`, { ...options, data: { mode: 'observe' } })).status()).toBe(200);
  expect((await request.put(`${API}/api/control/kontrol`, { headers: headers('management'), data: { blower: false } })).status()).toBe(403);
  if (process.env.SMOKE_DEMO === '1') {
    await page.reload();
    await demoStep(page, 'Setpoint valid tersimpan dan blower aktif pada simulator. Input salah serta role management ditolak.');
  }
});

test('menu dan indikator operator pada layar ponsel', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, 'operator');
  await demoStep(page, 'Memeriksa layout ponsel, indikator koneksi, dan navigasi menu operator.');
  await expect(page.getByRole('region', { name: 'Status koneksi operator' })).toBeVisible();
  await page.getByRole('button', { name: 'Buka menu' }).click();
  await page.getByRole('link', { name: 'Monitoring & Log', exact: true }).last().click();
  await expect(page).toHaveURL(/\/dashboard\/monitoring$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('operator-mobile.png'), fullPage: false });
});

test('filter log tidak ditimpa hasil muat ulang filter lama yang terlambat', async ({ page }) => {
  await login(page, 'admin');
  const panel = page.getByRole('region', { name: 'Log koneksi sistem' });
  await expect(panel.locator('tbody tr')).toHaveCount(25);
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/system/connection-logs**', async (route) => {
    const component = new URL(route.request().url()).searchParams.get('component');
    if (!component) await hold;
    await route.fulfill({ json: { rows: [{ id: 1, component: component || 'firebase', status: 'connected', created_at: new Date().toISOString(), message: component ? 'Filter database terbaru' : 'Hasil muat ulang lama' }], next_cursor: null } });
  });
  const oldResponse = page.waitForResponse((response) => response.url().includes('/system/connection-logs?') && !new URL(response.url()).searchParams.get('component'));
  await panel.getByRole('button', { name: 'Muat ulang log' }).click();
  await panel.getByLabel('Filter komponen koneksi').selectOption('database');
  await expect(panel).toContainText('Filter database terbaru');
  release();
  await (await oldResponse).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(panel).toContainText('Filter database terbaru');
  await expect(panel).not.toContainText('Hasil muat ulang lama');
});
