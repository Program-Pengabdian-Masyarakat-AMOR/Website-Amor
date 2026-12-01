// Training automation: kontrak dataset, gerbang kesiapan data, validasi artifact,
// dan gerbang promosi. Memakai database SQLite terisolasi + trainer tiruan,
// jadi tidak menyentuh DB produksi, Firebase, ONNX asli, atau VPS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const BACKEND = resolve(REPO, 'backend');
const MODELS = resolve(BACKEND, 'models');

const work = mkdtempSync(resolve(tmpdir(), 'amor-training-'));
const dbFile = resolve(work, 'train.db');

// Database uji: skema dari migrasi rilis, tanpa menyentuh dev.db.
process.env.DATABASE_URL = `file:${dbFile.replace(/\\/g, '/')}`;
process.env.TRAINING_WORK_DIR = resolve(work, 'runs');
const migrate = execFileSync(process.execPath, [
  resolve(BACKEND, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy',
  '--schema', resolve(BACKEND, 'prisma/schema.prisma'),
], { cwd: BACKEND, env: { ...process.env }, encoding: 'utf8' });
assert.match(migrate, /migrations have been successfully applied|No pending migrations/i);

const dataset = await import('../backend/src/services/trainingDataset.js');
const automation = await import('../backend/src/services/trainingAutomation.js');
const { prisma } = await import('../backend/src/lib/prisma.js');

test.after(async () => { await prisma.$disconnect(); });

test('kontrak dataset identik dengan kontrak fitur model terpasang', () => {
  const manifest = JSON.parse(readFileSync(resolve(MODELS, 'model_manifest.json'), 'utf8'));
  for (const kind of ['yield', 'quality', 'feeder', 'monthly_health']) {
    assert.deepEqual(
      dataset.FEATURES[kind],
      manifest.models[kind].features,
      `urutan fitur dataset ${kind} harus sama dengan manifest model`
    );
    assert.equal(dataset.TARGETS[kind], manifest.models[kind].target);
  }
  // Pembagian kronologis sesuai laporan.
  assert.deepEqual(dataset.SPLIT, { train: 0.7, validation: 0.15, test: 0.15 });
});

test('pembagian kronologis 70/15/15 menjaga urutan waktu', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ i }));
  const { train, validation, test: uji } = dataset.splitChronological(rows);
  assert.equal(train.length, 70);
  assert.equal(validation.length, 15);
  assert.equal(uji.length, 15);
  assert.equal(train.at(-1).i, 69);
  assert.equal(validation[0].i, 70);
  assert.equal(uji[0].i, 85);
});

test('database kosong: tidak ada yang siap dan celah data dilaporkan', async () => {
  const readiness = await dataset.assessReadiness();
  assert.equal(readiness.ready, false);
  for (const m of Object.values(readiness.models)) assert.equal(m.labeled, 0);
  assert.ok(readiness.gaps.some((g) => /Monthly Health/i.test(g)), 'celah label monthly health harus dilaporkan');
});

test('label feeder hanya dari keputusan operator yang punya snapshot setpoint', async () => {
  // Keputusan AI tidak boleh menjadi label; manual tanpa snapshot juga tidak dipakai.
  await prisma.feederMovement.createMany({
    data: [
      { action: 'on', source: 'ai', reason: 'uji ai', suhuPirolisis: 400, suhuTungku: 800 },
      { action: 'on', source: 'manual', reason: 'tanpa snapshot', suhuPirolisis: 400, suhuTungku: 800 },
      {
        action: 'on', source: 'manual', reason: 'lengkap', suhuPirolisis: 400, suhuTungku: 800,
        pirolisisSetpointBawah: 380, pirolisisSetpointAtas: 420,
        tungkuSetpointBawah: 780, tungkuSetpointAtas: 820,
        pyroTrendCPerMin: 1.2, furnaceTrendCPerMin: 2.5, wasteRatio: 0.6,
        statusGas: false, statusSistem: 'running',
      },
      {
        action: 'off', source: 'manual', reason: 'lengkap off', suhuPirolisis: 405, suhuTungku: 810,
        pirolisisSetpointBawah: 380, pirolisisSetpointAtas: 420,
        tungkuSetpointBawah: 780, tungkuSetpointAtas: 820,
        pyroTrendCPerMin: -0.5, furnaceTrendCPerMin: 1, wasteRatio: 0.2,
        statusGas: false, statusSistem: 'running',
      },
    ],
  });

  const { frames, gaps } = await dataset.buildTrainingFrames();
  assert.equal(frames.feeder.length, 2, 'hanya dua log manual bersnapshot yang boleh jadi baris latih');
  assert.deepEqual(frames.feeder.map((r) => r.target), [1, 0]);
  assert.equal(frames.feeder[0].features.length, 9);
  assert.ok(frames.feeder[0].features.every(Number.isFinite));
  assert.ok(gaps.some((g) => /tanpa snapshot setpoint/i.test(g)));
});

test('run diblokir saat data belum cukup, dataset tetap diekspor dan tercatat', async () => {
  const result = await automation.runTraining({ trigger: 'manual', actor: 'uji' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.promoted, false);
  assert.match(result.message, /belum cukup/i);

  // Dataset tetap ada untuk ditinjau manusia.
  const dir = result.run.datasetDir;
  assert.ok(dir && existsSync(resolve(dir, 'dataset_meta.json')));
  const meta = JSON.parse(readFileSync(resolve(dir, 'dataset_meta.json'), 'utf8'));
  assert.equal(meta.source, 'AMOR_PRODUCTION_DB');
  assert.deepEqual(meta.contract_features.feeder, dataset.FEATURES.feeder);
  for (const kind of ['yield', 'quality', 'feeder', 'monthly_health', 'monthly_health_calendar']) {
    assert.ok(existsSync(resolve(dir, `${kind}.csv`)), `${kind}.csv harus ikut diekspor`);
  }

  const runs = await prisma.trainingRun.findMany();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'blocked');
});

test('artifact yang melanggar kontrak fitur ditolak dan model aktif tidak diganti', async () => {
  // Turunkan ambang agar gerbang kesiapan lolos, lalu uji gerbang validasi artifact.
  const env = { ...process.env };
  process.env.TRAINING_MIN_ROWS_YIELD = '1';
  process.env.TRAINING_MIN_ROWS_QUALITY = '1';
  process.env.TRAINING_MIN_ROWS_FEEDER = '1';
  process.env.TRAINING_MIN_ROWS_HEALTH = '1';
  process.env.TRAINING_AUTO_PROMOTE = 'true';

  // Trainer tiruan: menyalin model aktif tetapi menulis urutan fitur yang salah.
  const badTrainer = resolve(work, 'bad-trainer.mjs');
  writeFileSync(badTrainer, `
import { copyFileSync, writeFileSync, readFileSync } from 'fs';
import { resolve } from 'path';
const out = process.argv[process.argv.indexOf('--out') + 1];
const cur = process.argv[process.argv.indexOf('--current') + 1];
const manifest = JSON.parse(readFileSync(resolve(cur, 'model_manifest.json'), 'utf8'));
for (const [k, f] of Object.entries({ yield: 'yield_predictor.onnx', quality: 'quality_predictor.onnx', feeder: 'feeder_policy_v21.onnx', monthly_health: 'monthly_health.onnx' })) {
  copyFileSync(resolve(cur, f), resolve(out, f));
  manifest.models[k].features = ['fitur_salah'];
  manifest.models[k].n_features = 1;
}
writeFileSync(resolve(out, 'model_manifest.json'), JSON.stringify(manifest));
`, 'utf8');

  // Dataset perlu minimal satu baris berlabel untuk tiap model agar lolos gerbang.
  await prisma.productionLog.createMany({
    data: Array.from({ length: 8 }, (_, i) => ({
      sessionId: `UJI-${i}`,
      beratSampahTotal: 15,
      beratMinyakTotal: 8,
      yieldPercent: 53.3,
      waktuProsesDetik: 4_320_000,
      suhuPirolisisAvg: 400, suhuTungkuAvg: 800,
      suhuPirolisisFiltered: 400, suhuTungkuFiltered: 800,
      pirolisisSetpointBawah: 380, pirolisisSetpointAtas: 420,
      tungkuSetpointBawah: 780, tungkuSetpointAtas: 820,
      createdAt: new Date(Date.UTC(2026, 0, i + 1)),
    })),
  });
  await prisma.healthStatus.createMany({
    data: Array.from({ length: 8 }, (_, i) => ({ sessionId: `UJI-${i}`, status: 'normal', keterangan: 'uji' })),
  });
  await prisma.prediction.createMany({
    data: Array.from({ length: 8 }, (_, i) => ({ sessionId: `UJI-${i}`, expectedOilL: 8.4, yieldRefLPerKg: 0.56 })),
  });

  process.env.TRAINING_CMD = process.execPath;
  process.env.TRAINING_ARGS = badTrainer;

  const sebelum = createHash('sha256').update(readFileSync(resolve(MODELS, 'yield_predictor.onnx'))).digest('hex');
  const result = await automation.runTraining({ trigger: 'manual', actor: 'uji' });
  const sesudah = createHash('sha256').update(readFileSync(resolve(MODELS, 'yield_predictor.onnx'))).digest('hex');

  assert.equal(result.status, 'failed');
  assert.equal(result.promoted, false);
  assert.match(result.message, /kontrak|fitur|SHA-256/i);
  assert.equal(sebelum, sesudah, 'model aktif tidak boleh berubah saat artifact ditolak');

  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
});

test('promosi ditahan saat TRAINING_AUTO_PROMOTE belum true', async () => {
  const env = { ...process.env };
  process.env.TRAINING_MIN_ROWS_YIELD = '1';
  process.env.TRAINING_MIN_ROWS_QUALITY = '1';
  process.env.TRAINING_MIN_ROWS_FEEDER = '1';
  process.env.TRAINING_MIN_ROWS_HEALTH = '1';
  delete process.env.TRAINING_AUTO_PROMOTE;

  // Trainer tiruan yang benar: salin model aktif + manifest dengan SHA-256 yang cocok.
  const goodTrainer = resolve(work, 'good-trainer.mjs');
  writeFileSync(goodTrainer, `
import { copyFileSync, writeFileSync, readFileSync } from 'fs';
import { createHash } from 'crypto';
import { resolve } from 'path';
const out = process.argv[process.argv.indexOf('--out') + 1];
const cur = process.argv[process.argv.indexOf('--current') + 1];
const manifest = JSON.parse(readFileSync(resolve(cur, 'model_manifest.json'), 'utf8'));
manifest.contract = 'AMOR-AI-v2-realdata-uji';
for (const [k, f] of Object.entries({ yield: 'yield_predictor.onnx', quality: 'quality_predictor.onnx', feeder: 'feeder_policy_v21.onnx', monthly_health: 'monthly_health.onnx' })) {
  copyFileSync(resolve(cur, f), resolve(out, f));
  manifest.models[k].onnx_sha256 = createHash('sha256').update(readFileSync(resolve(out, f))).digest('hex');
}
writeFileSync(resolve(out, 'model_manifest.json'), JSON.stringify(manifest));
`, 'utf8');

  process.env.TRAINING_CMD = process.execPath;
  process.env.TRAINING_ARGS = goodTrainer;

  const result = await automation.runTraining({ trigger: 'manual', actor: 'uji' });
  assert.equal(result.status, 'success', result.message);
  assert.equal(result.promoted, false, 'tanpa izin eksplisit, model tidak boleh dipasang otomatis');
  assert.match(result.message, /TRAINING_AUTO_PROMOTE/);
  assert.ok(result.metrics.artifacts_dir, 'lokasi artifact harus dicatat untuk ditinjau');

  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
});

test('trainer referensi ai/train.py mengikuti kontrak dan gagal jelas tanpa dependensi', () => {
  const src = readFileSync(resolve(REPO, 'ai', 'train.py'), 'utf8');
  // Split kronologis dan pemilihan ambang validation-only sesuai laporan.
  assert.match(src, /SPLIT_TRAIN, SPLIT_VAL = 0\.70, 0\.85/);
  assert.match(src, /FEEDER_MIN_POSITIVE_PRECISION = 0\.45/);
  assert.match(src, /max_depth=depth/);
  assert.match(src, /production_ready": False|"production_ready": False/);
  // Nama berkas keluaran harus sama dengan yang dibaca backend.
  for (const f of ['yield_predictor.onnx', 'quality_predictor.onnx', 'feeder_policy_v21.onnx', 'monthly_health.onnx']) {
    assert.ok(src.includes(f), `train.py harus menulis ${f}`);
  }
  // Dependensi hilang harus berhenti dengan pesan, bukan menghasilkan model tiruan.
  assert.match(src, /pip install skl2onnx onnx/);
});
