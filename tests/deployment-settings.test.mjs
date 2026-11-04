// Hanya memvalidasi konfigurasi secara lokal. Tidak memuat suite atau mengirim HTTP/WSS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
function validate(overrides) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', "import {settings} from './tests/deployment/settings.mjs'; console.log(JSON.stringify({profile:settings.profile,authenticated:settings.authenticated}));"], {
    cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, DEPLOY_SMOKE_ENABLED: '1', DEPLOY_SMOKE_BASE_URL: 'https://example.invalid', DEPLOY_SMOKE_APPROVED_ORIGIN: 'https://example.invalid',
      DEPLOY_SMOKE_ENV: 'production', DEPLOY_SMOKE_PROFILE: 'public', DEPLOY_SMOKE_ALLOW_DERIVED_WRITES: '0', DEPLOY_SMOKE_ALLOW_CRUD: '0', ...overrides },
    timeout: 5000,
  });
}
for (const [name, overrides, message] of [
  ['belum diaktifkan', { DEPLOY_SMOKE_ENABLED: '0' }, 'Belum diaktifkan'],
  ['origin tidak disetujui', { DEPLOY_SMOKE_APPROVED_ORIGIN: 'https://wrong.invalid' }, 'Origin persetujuan'],
  ['HTTP tidak aman', { DEPLOY_SMOKE_BASE_URL: 'http://example.invalid' }, 'origin HTTPS'],
  ['CRUD bukan staging', { DEPLOY_SMOKE_PROFILE: 'staging-crud', DEPLOY_SMOKE_ALLOW_DERIVED_WRITES: '1', DEPLOY_SMOKE_ALLOW_CRUD: '1' }, 'CRUD hanya untuk staging'],
  ['CRUD domain produksi', { DEPLOY_SMOKE_BASE_URL: 'https://amor.co.id', DEPLOY_SMOKE_APPROVED_ORIGIN: 'https://amor.co.id', DEPLOY_SMOKE_ENV: 'staging', DEPLOY_SMOKE_PROFILE: 'staging-crud', DEPLOY_SMOKE_ALLOW_DERIVED_WRITES: '1', DEPLOY_SMOKE_ALLOW_CRUD: '1' }, 'diblokir untuk domain produksi'],
  ['GET turunan belum disetujui', { DEPLOY_SMOKE_PROFILE: 'application' }, 'persetujuan perubahan data turunan'],
]) {
  test(`guard deployment menolak ${name} sebelum suite dimuat`, () => {
    const result = validate(overrides);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(message));
  });
}
test('profil publik tervalidasi tanpa akun/manifest dan tanpa request', () => {
  const result = validate({});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { profile: 'public', authenticated: false });
});
