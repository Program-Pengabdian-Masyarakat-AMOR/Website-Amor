import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { filterTanggal } from '../../backend/src/lib/dateRange.js';

// Tidak mengirim request, menjalankan build, migrasi, seed, atau mengakses SSH.
const input = process.env;
const fail = (message) => { throw new Error(`[deployment-smoke] ${message}`); };
if (input.DEPLOY_SMOKE_ENABLED !== '1') fail('Belum diaktifkan. Setel DEPLOY_SMOKE_ENABLED=1 dan lengkapi konfigurasi target lebih dulu.');
let target;
try { target = new URL(input.DEPLOY_SMOKE_BASE_URL); } catch { fail('BASE_URL harus berupa URL HTTPS lengkap.'); }
if (target.protocol !== 'https:' || target.username || target.password || target.pathname !== '/' || target.search || target.hash) fail('BASE_URL harus berupa origin HTTPS tanpa path, query, atau kredensial.');
if (input.DEPLOY_SMOKE_APPROVED_ORIGIN !== target.origin) fail('Origin persetujuan harus sama persis dengan target.');
const environment = input.DEPLOY_SMOKE_ENV;
const profile = input.DEPLOY_SMOKE_PROFILE;
if (!['production', 'staging'].includes(environment)) fail('ENV wajib production atau staging.');
if (!['public', 'application', 'staging-crud'].includes(profile)) fail('PROFILE tidak valid.');
const authenticated = profile !== 'public';
if (authenticated && input.DEPLOY_SMOKE_ALLOW_DERIVED_WRITES !== '1') fail('Profil aplikasi memerlukan persetujuan perubahan data turunan oleh endpoint GET.');
if (profile === 'staging-crud' && (environment !== 'staging' || input.DEPLOY_SMOKE_ALLOW_CRUD !== '1')) fail('CRUD hanya untuk staging dengan izin eksplisit.');
if (profile === 'staging-crud' && ['amor.co.id', 'www.amor.co.id'].includes(target.hostname)) fail('Profil CRUD diblokir untuk domain produksi AMOR.');

const credentials = {};
for (const role of ['admin', 'operator', 'management']) {
  credentials[role] = { username: input[`DEPLOY_SMOKE_${role.toUpperCase()}_USER`], password: input[`DEPLOY_SMOKE_${role.toUpperCase()}_PASSWORD`] };
  if (authenticated && (!credentials[role].username || !credentials[role].password)) fail(`Kredensial ${role} belum diisi.`);
}
const telemetry = input.DEPLOY_SMOKE_TELEMETRY_EXPECTATION;
const feederMode = input.DEPLOY_SMOKE_EXPECTED_FEEDER_MODE;
const socketTimeout = Number(input.DEPLOY_SMOKE_SOCKET_TIMEOUT_MS || 20000);
if (authenticated && !['fresh', 'stale-expected'].includes(telemetry)) fail('Ekspektasi telemetri harus fresh atau stale-expected.');
if (authenticated && !['off', 'observe', 'auto'].includes(feederMode)) fail('Ekspektasi mode feeder tidak valid.');
if (!Number.isFinite(socketTimeout) || socketTimeout < 1000 || socketTimeout > 60000) fail('Timeout socket harus 1000–60000 ms.');

const period = { dari: input.DEPLOY_SMOKE_DARI, sampai: input.DEPLOY_SMOKE_SAMPAI };
let manifest = null;
if (authenticated) {
  if (!period.dari || !period.sampai) fail('Periode CSV wajib diisi.');
  filterTanggal(period);
  if (!input.DEPLOY_SMOKE_MANIFEST_PATH) fail('Manifest referensi independen wajib diisi.');
  try { manifest = JSON.parse(readFileSync(resolve(input.DEPLOY_SMOKE_MANIFEST_PATH), 'utf8')); } catch { fail('Manifest tidak dapat dibaca.'); }
  if (!manifest.reference || manifest.reference.startsWith('GANTI:') || manifest.period?.dari !== period.dari || manifest.period?.sampai !== period.sampai) fail('Referensi/periode manifest belum sesuai.');
  for (const type of ['production', 'health', 'feeder']) {
    const item = manifest.recap?.[type];
    if (!item || !Number.isSafeInteger(item.count) || item.count < 1 || !Array.isArray(item.ids) || item.ids.length !== item.count || new Set(item.ids).size !== item.count || item.ids.some((id) => !Number.isSafeInteger(id) || id < 1)) fail(`Manifest ${type}: jumlah dan seluruh ID harus lengkap, unik, dan tidak kosong.`);
    if (!Array.isArray(item.samples) || !item.samples.length || item.samples.some((sample) => !item.ids.includes(sample.id) || !sample.fields || typeof sample.fields !== 'object' || Array.isArray(sample.fields) || !Object.keys(sample.fields).length)) fail(`Manifest ${type}: minimal satu sampel field independen diperlukan.`);
    const required = { production: ['created_at', 'berat_sampah_total', 'berat_minyak_total', 'yield_percent', 'waktu_proses_ms'], health: ['created_at', 'status', 'keterangan'], feeder: ['created_at', 'action', 'source', 'reason'] }[type];
    const sampled = new Set(item.samples.flatMap((sample) => Object.keys(sample.fields)));
    if (required.some((field) => !sampled.has(field))) fail(`Manifest ${type}: sampel harus mencakup ${required.join(', ')}.`);
  }
}

export const settings = { origin: target.origin, environment, profile, authenticated, credentials, telemetry, feederMode, socketTimeout, period, manifest };
