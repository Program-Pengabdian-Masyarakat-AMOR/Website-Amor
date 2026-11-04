import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const demo = process.argv.includes('--demo');
const reuseClient = process.argv.includes('--reuse-client');
function timing(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0 || value > max) throw new Error(`${name} harus berupa angka 0–${max} milidetik.`);
  return String(value);
}
mkdirSync(join(root, '.smoke'), { recursive: true });
const runDir = mkdtempSync(join(root, '.smoke', 'run-'));
const apiPort = await freePort();
const webPort = await freePort();
const apiUrl = `http://127.0.0.1:${apiPort}`;
const webUrl = `http://127.0.0.1:${webPort}`;
const env = {
  ...process.env, AMOR_SMOKE: '1', NODE_ENV: 'test',
  DATABASE_URL: `file:${join(runDir, 'smoke.db').replaceAll('\\', '/')}`,
  JWT_SECRET: 'amor-local-smoke-only-never-production',
  PORT: String(apiPort), CORS_ORIGIN: webUrl,
  FIREBASE_DATABASE_URL: '', FIREBASE_SERVICE_ACCOUNT: '', FIREBASE_PROJECT_ID: '', FIREBASE_CLIENT_EMAIL: '', FIREBASE_PRIVATE_KEY: '',
  AI_FEEDER_MODE: 'observe',
  // Uji build dengan konfigurasi rilis: API/socket melewati origin frontend yang sama.
  VITE_API_BASE_URL: '/api', VITE_SOCKET_URL: '', VITE_USE_MOCKS: 'false',
  SMOKE_API_URL: apiUrl, SMOKE_WEB_URL: webUrl,
  SMOKE_DEMO: demo ? '1' : '0',
  SMOKE_DEMO_SLOW_MS: timing('SMOKE_DEMO_SLOW_MS', 350, 1500),
  SMOKE_DEMO_PAUSE_MS: timing('SMOKE_DEMO_PAUSE_MS', 900, 5000),
  SMOKE_DEMO_HOLD_MS: timing('SMOKE_DEMO_HOLD_MS', 12000, 60000),
};
const children = [];

function freePort() {
  return new Promise((res, rej) => {
    const server = createServer(); server.on('error', rej);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => res(port)); });
  });
}
function command(args, cwd = root) {
  return new Promise((res, rej) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...env, ...(cwd === join(root, 'frontend') && { NODE_ENV: 'production' }) }, stdio: 'inherit', windowsHide: true });
    child.on('error', rej); child.on('exit', (code) => code === 0 ? res() : rej(new Error(`${args[0]} keluar dengan kode ${code}`)));
  });
}
function server(args, cwd, name) {
  const logPath = join(runDir, `${name}.log`);
  // Dua pipe yang otomatis menutup WriteStream yang sama dapat menyebabkan write-after-end.
  const fd = openSync(logPath, 'a');
  let child;
  try { child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', fd, fd], windowsHide: true }); }
  finally { closeSync(fd); }
  child.on('error', (err) => console.error(`[smoke] ${name}: ${err.message}`));
  child.on('exit', (code, signal) => {
    if (!child.smokeStopping) console.error(`[smoke] ${name} berhenti sebelum cleanup (kode=${code}, signal=${signal || '-'}). Log: ${logPath}`);
  });
  children.push(child); return child;
}
async function ready(url, child) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (!child.pid || child.exitCode != null || child.signalCode != null) throw new Error(`Layanan berhenti: ${url}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      await response.text();
      if (response.ok) return;
    } catch {}
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`Layanan belum siap: ${url}`);
}
async function stop(child) {
  if (!child.pid || child.exitCode != null || child.signalCode != null) return;
  child.smokeStopping = true;
  await new Promise((res) => { child.once('exit', res); child.kill(); });
}

async function json(path, options = {}) {
  const response = await fetch(`${apiUrl}/api${path}`, { ...options, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Pemeriksaan ${path} menghasilkan HTTP ${response.status}.`);
  return response.json();
}

try {
  console.log(`[smoke] Seluruh layanan di localhost. Database/log uji: ${runDir}`);
  if (demo) console.log(`[demo] Chrome akan dibuka. Skenario berjalan satu per satu; jeda aksi ${env.SMOKE_DEMO_SLOW_MS} ms. Halaman ringkasan ditampilkan ${Number(env.SMOKE_DEMO_HOLD_MS) / 1000} detik di akhir tes browser.`);
  const generatedPath = join(root, 'backend/node_modules/.prisma/client/schema.prisma');
  const normalizeSchema = (value) => value.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|\s+/g, (part) => part.startsWith('"') ? part : '');
  const schemaMatches = existsSync(generatedPath) && normalizeSchema(readFileSync(join(root, 'backend/prisma/schema.prisma'), 'utf8')) === normalizeSchema(readFileSync(generatedPath, 'utf8'));
  if (reuseClient || process.platform === 'win32' && schemaMatches) {
    // Windows mengunci engine DLL saat backend pratinjau aktif. Pakai client yang sama
    // hanya bila salinan schema hasil generate benar-benar cocok dengan source.
    // Prisma merapikan spasi saat generate. Abaikan format/komentar, pertahankan literal string.
    if (!schemaMatches) throw new Error('Schema Prisma client berbeda atau belum tersedia. Generate client terbaru setelah layanan lokal yang memakainya dihentikan.');
    console.log('[smoke] Client Prisma yang sesuai schema digunakan kembali; layanan pratinjau tetap berjalan.');
  } else await command(['node_modules/prisma/build/index.js', 'generate'], join(root, 'backend'));
  await command(['node_modules/prisma/build/index.js', 'migrate', 'deploy'], join(root, 'backend'));
  await command(['tests/seed-smoke.mjs']);
  await command(['node_modules/vite/bin/vite.js', 'build', '--mode', 'smoke'], join(root, 'frontend'));
  let backend = server(['src/index.js'], join(root, 'backend'), 'backend');
  await ready(`${apiUrl}/api/health-check`, backend);
  const frontend = server(['node_modules/vite/bin/vite.js', 'preview', '--config', '../tests/vite.preview.config.mjs', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], join(root, 'frontend'), 'frontend');
  await ready(webUrl, frontend);
  await command(['node_modules/@playwright/test/cli.js', 'test', '--config', 'tests/playwright.config.mjs']);

  // Log harus tetap ada sesudah proses backend benar-benar dihentikan dan dimulai lagi.
  console.log('[smoke] Memeriksa ketahanan log setelah restart backend…');
  const auth = await json('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'smoke_admin', password: 'SmokeLocal123!' }) });
  const headers = { Authorization: `Bearer ${auth.token}` };
  const before = await json('/system/connection-logs?component=backend', { headers });
  const persistedId = before.rows.find((r) => r.component === 'backend')?.id;
  if (!persistedId) throw new Error('Log startup backend tidak ditemukan.');
  await stop(backend);
  backend = server(['src/index.js'], join(root, 'backend'), 'backend-restart');
  await ready(`${apiUrl}/api/health-check`, backend);
  const deadline = Date.now() + 20000;
  let persisted = false;
  while (Date.now() < deadline) {
    const connections = await json('/system/connections', { headers });
    const after = await json('/system/connection-logs?component=backend', { headers });
    if (connections.database.ok && after.rows.some((r) => r.id === persistedId) && after.rows.some((r) => r.component === 'backend' && r.id > persistedId)) { persisted = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!persisted) throw new Error('Log tidak bertahan setelah restart.');
  console.log('[smoke] PASS: log koneksi bertahan setelah restart backend.');
  console.log(`[smoke] Laporan: ${join(root, 'tests', demo ? 'playwright-report-demo' : 'playwright-report', 'index.html')}`);
} catch (error) {
  console.error(`[smoke] FAIL: ${error.message}`);
  for (const name of ['backend', 'frontend', 'backend-restart']) {
    try { console.error(`[${name}]\n${readFileSync(join(runDir, `${name}.log`), 'utf8').slice(-5000)}`); } catch {}
  }
  process.exitCode = 1;
} finally {
  await Promise.all(children.map(stop));
}
