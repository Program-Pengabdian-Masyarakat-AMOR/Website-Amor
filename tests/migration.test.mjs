import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, cpSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');

test('upgrade DB lama menambah tabel log dan mempertahankan data bisnis; migrasi dapat diulang', async () => {
  const scratch = join(root, '.smoke');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'migration-'));
  const schema = join(dir, 'schema.prisma');
  const migrations = join(dir, 'migrations');
  const migrationSource = join(root, 'backend/prisma/migrations');
  const newMigration = '20261104090000_system_connection_logs';
  const databaseUrl = `file:${join(dir, 'upgrade.db').replaceAll('\\', '/')}`;
  cpSync(join(root, 'backend/prisma/schema.prisma'), schema);
  mkdirSync(migrations);
  for (const name of readdirSync(migrationSource)) {
    if (name !== newMigration) cpSync(join(migrationSource, name), join(migrations, name), { recursive: true });
  }
  function migrate() {
    const result = spawnSync(process.execPath, [resolve(root, 'backend/node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', schema], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000,
      env: { ...process.env, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  }
  migrate();
  let client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const member = { nama: 'Anggota sebelum upgrade', nimNip: 'UPGRADE-1', jabatan: 'Operator', kontak: 'lokal' };
  const sale = { tanggal: '2026-10-31', jumlahLiter: 1.5, hargaPerLiter: 10000, totalHarga: 15000, pembeli: 'Data lama' };
  let existing;
  try {
    existing = { member: await client.member.create({ data: member }), sale: await client.sale.create({ data: sale }) };
    assert.equal((await client.$queryRaw`SELECT name FROM sqlite_master WHERE type='table' AND name='SystemConnectionLog'`).length, 0);
  } finally { await client.$disconnect(); }
  cpSync(join(migrationSource, newMigration), join(migrations, newMigration), { recursive: true });
  migrate();
  migrate();
  client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    assert.deepEqual(await client.member.findUnique({ where: { id: existing.member.id } }), existing.member);
    assert.deepEqual(await client.sale.findUnique({ where: { id: existing.sale.id } }), existing.sale);
    assert.equal(await client.member.count(), 1);
    assert.equal(await client.sale.count(), 1);
    assert.equal(await client.systemConnectionLog.count(), 0);
    const log = await client.systemConnectionLog.create({ data: { component: 'backend', status: 'started', message: 'Migrasi lokal' } });
    assert.ok(log.id > 0);
  } finally { await client.$disconnect(); }
});
