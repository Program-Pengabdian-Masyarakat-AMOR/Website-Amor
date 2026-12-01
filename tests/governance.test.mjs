// Tata kelola produksi: acuan output yang dapat diaudit, riwayat gangguan mesin sebagai
// label Monthly Health, basis pengukuran, dan gerbang validasi sebelum AUTO dibuka.
// Memakai database SQLite sementara — tidak menyentuh dev.db, Firebase, atau VPS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const BACKEND = resolve(REPO, 'backend');

const work = mkdtempSync(resolve(tmpdir(), 'amor-governance-'));
process.env.DATABASE_URL = `file:${resolve(work, 'gov.db').replace(/\\/g, '/')}`;
process.env.TRAINING_WORK_DIR = resolve(work, 'runs');
// Ambang kecil agar pelabelan gangguan aktif dengan sedikit data uji.
process.env.AI_HEALTH_MIN_FAULTS = '2';

const migrate = execFileSync(process.execPath, [
  resolve(BACKEND, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy',
  '--schema', resolve(BACKEND, 'prisma/schema.prisma'),
], { cwd: BACKEND, env: { ...process.env }, encoding: 'utf8' });
assert.match(migrate, /migrations have been successfully applied|No pending migrations/i);

const { prisma } = await import('../backend/src/lib/prisma.js');
const engine = await import('../backend/src/services/aiEngine.js');
const faults = await import('../backend/src/services/machineFaults.js');
const validation = await import('../backend/src/services/modelValidation.js');
const outputRef = await import('../backend/src/services/outputReference.js');
const dataset = await import('../backend/src/services/trainingDataset.js');

test.after(async () => { await prisma.$disconnect(); });

test('basis pengukuran dibaca dari manifest, bukan ditebak', () => {
  const basis = engine.measurementBasis();
  // Model benchmark sintetis memberi L/kg sehingga masih butuh kalibrasi densitas.
  assert.equal(basis.basis, 'volume_l_per_kg');
  assert.equal(basis.needs_calibration, true);
  assert.equal(basis.factor, 1, 'tanpa kalibrasi, faktor 1 dipakai dan dilaporkan apa adanya');
  assert.match(basis.note, /belum diset|AI_OIL_L_PER_KG/);
  // Basis massa (model hasil latih dari data AMOR) tidak perlu kalibrasi.
  assert.equal(outputRef.oilFactor(), basis.factor);
});

test('catatan gangguan divalidasi sebelum tersimpan', async () => {
  for (const body of [
    {},
    { occurred_at: '2026-08-10T04:00:00.000Z', category: 'tidakada', severity: 'sedang', description: 'cukup panjang' },
    { occurred_at: '2026-08-10T04:00:00.000Z', category: 'feeder', severity: 'parah', description: 'cukup panjang' },
    { occurred_at: '2026-08-10T04:00:00.000Z', category: 'feeder', severity: 'sedang', description: 'abc' },
    { occurred_at: '2099-01-01T00:00:00.000Z', category: 'feeder', severity: 'sedang', description: 'masa depan' },
  ]) {
    assert.throws(() => faults.sanitizeFault(body), { status: 400 }, `harus ditolak: ${JSON.stringify(body)}`);
  }

  const ok = await faults.createFault({
    occurred_at: '2026-08-10T04:00:00.000Z',
    category: 'feeder',
    severity: 'sedang',
    downtime_minutes: 30,
    description: 'Feeder tersangkut plastik keras',
  }, 'operator_uji');
  assert.equal(ok.category, 'feeder');
  assert.equal(ok.recorded_by, 'operator_uji');
});

test('label Monthly Health hanya melihat ke depan dari jendela riwayat', async () => {
  await faults.createFault({
    occurred_at: '2026-08-20T04:00:00.000Z', category: 'pemanas', severity: 'berat',
    downtime_minutes: 180, description: 'Elemen pemanas tungku mati total',
  }, 'operator_uji');
  // Gangguan ringan tidak dihitung sebagai kejadian berisiko.
  await faults.createFault({
    occurred_at: '2026-08-21T04:00:00.000Z', category: 'sensor', severity: 'ringan',
    downtime_minutes: 0, description: 'Pembacaan suhu melompat sesaat',
  }, 'operator_uji');

  const all = await faults.allFaultsForLabeling();
  const status = faults.labelingReady(all);
  assert.equal(status.risky, 2, 'hanya sedang/berat yang dihitung');
  assert.equal(status.ready, true);

  // Jendela berakhir sebelum gangguan berat -> label 1 (gangguan menyusul).
  assert.equal(faults.faultLabel(all, new Date('2026-08-15T00:00:00Z')), 1);
  // Jendela berakhir jauh setelah semua gangguan -> label 0.
  assert.equal(faults.faultLabel(all, new Date('2026-10-01T00:00:00Z')), 0);
  // Gangguan ringan saja dalam rentang -> tetap 0.
  assert.equal(faults.faultLabel(all.filter((f) => f.severity === 'ringan'), new Date('2026-08-20T00:00:00Z')), 0);
});

test('acuan yang ditetapkan tim mengalahkan acuan model dan berlaku per waktu', async () => {
  const log = {
    sessionId: 'GOV-1',
    beratSampahTotal: 15,
    beratMinyakTotal: 9,
    createdAt: new Date('2026-09-10T00:00:00Z'),
    suhuPirolisisAvg: 400,
    suhuTungkuAvg: 800,
    waktuProsesDetik: 4_320_000,
  };

  // Belum ada acuan tim -> jatuh ke acuan model yang tersimpan.
  const sebelum = await outputRef.resolveReference(log, { expectedOilL: 8.4 });
  assert.equal(sebelum.source, 'stored');

  await prisma.outputReference.create({
    data: {
      valuePerKg: 0.6,
      basis: 'mass_kg_per_kg',
      effectiveFrom: new Date('2026-09-01T00:00:00Z'),
      note: 'Rata-rata sesi sehat Agustus 2026, disetujui rapat tim',
      createdBy: 'admin_uji',
    },
  });

  const sesudah = await outputRef.resolveReference(log, { expectedOilL: 8.4 });
  assert.equal(sesudah.source, 'audited');
  assert.equal(sesudah.liters, 9, '0,6 per kg x 15 kg = 9');
  // Skor terukur memakai acuan tim: 9 kg / 9 = 1,0 -> 100 poin.
  assert.equal(outputRef.performanceScore(9 / sesudah.liters), 100);

  // Sesi SEBELUM tanggal berlaku tidak terpengaruh penetapan baru.
  const lama = { ...log, sessionId: 'GOV-0', createdAt: new Date('2026-07-01T00:00:00Z') };
  assert.equal((await outputRef.resolveReference(lama, { expectedOilL: 8.4 })).source, 'stored');

  // Acuan yang sudah tersimpan pada sesi tidak pernah ditimpa (dapat diaudit ulang).
  const terkunci = { ...log, referenceOilL: 7.5, referenceSource: 'audited' };
  const hasil = await outputRef.resolveReference(terkunci, { expectedOilL: 8.4 });
  assert.equal(hasil.liters, 7.5);
  assert.equal(hasil.source, 'audited');
});

test('AUTO hanya boleh dibuka setelah validasi lapangan dan keselamatan disetujui', async () => {
  const kontrak = engine.aiContract();
  assert.ok(kontrak, 'kontrak model aktif harus terbaca');

  let gate = await validation.requireValidated(kontrak);
  assert.equal(gate.ok, false);
  assert.deepEqual(gate.missing, ['field', 'safety']);

  // Persetujuan wajib disertai bukti.
  assert.throws(
    () => validation.sanitizeValidation({ scope: 'field', validated_by: 'Budi', approved: true, notes: 'ok' }),
    { status: 400 }
  );
  assert.throws(() => validation.sanitizeValidation({ scope: 'lainnya', validated_by: 'Budi' }), { status: 400 });
  assert.throws(() => validation.sanitizeValidation({ scope: 'field', validated_by: 'B' }), { status: 400 });

  await validation.createValidation({
    scope: 'field', contract: kontrak, validated_by: 'Penanggung Jawab Uji', approved: true,
    notes: 'Uji lapangan tiga sesi, hasil dibandingkan dengan pengukuran manual',
  }, 'admin_uji');
  gate = await validation.requireValidated(kontrak);
  assert.equal(gate.ok, false, 'satu lingkup saja belum cukup');
  assert.deepEqual(gate.missing, ['safety']);

  await validation.createValidation({
    scope: 'safety', contract: kontrak, validated_by: 'Penanggung Jawab Uji', approved: true,
    notes: 'Interlock gas dan cutoff suhu diperiksa di lapangan, berfungsi',
  }, 'admin_uji');
  gate = await validation.requireValidated(kontrak);
  assert.equal(gate.ok, true);
  assert.deepEqual(gate.missing, []);

  // Pencabutan persetujuan menutup gerbang lagi (baris terbaru yang menentukan).
  await validation.createValidation({
    scope: 'safety', contract: kontrak, validated_by: 'Penanggung Jawab Uji', approved: false,
    notes: 'Ditarik: interlock gas perlu diperiksa ulang setelah penggantian sensor',
  }, 'admin_uji');
  gate = await validation.requireValidated(kontrak);
  assert.equal(gate.ok, false);
  assert.deepEqual(gate.missing, ['safety']);

  // Validasi terikat kontrak: model lain belum tervalidasi.
  const lain = await validation.requireValidated('AMOR-AI-v2-realdata-lain');
  assert.equal(lain.ok, false);
});

test('AUTO tetap ditolak lewat API meski validasi lengkap bila env belum mengizinkan', async () => {
  const feeder = await import('../backend/src/services/feederAutomation.js');
  await assert.rejects(() => feeder.setFeederAutomationMode('auto'), (e) => {
    assert.equal(e.status, 423);
    // Tanpa AI_FEEDER_ALLOW_AUTO, alasan yang muncul adalah izin operasional.
    assert.match(e.message, /AI_FEEDER_ALLOW_AUTO|belum diizinkan/i);
    return true;
  });
  const status = feeder.getFeederAutomationStatus();
  assert.equal(status.auto_locked, true);
  assert.equal(status.auto_allowed_by_env, false);
  assert.ok(status.model_validation, 'status harus memuat ringkasan validasi');
});

test('dataset melaporkan celah yang tepat dan memakai label gangguan', async () => {
  // Delapan sesi berurutan: cukup untuk jendela riwayat lima sesi.
  await prisma.productionLog.createMany({
    data: Array.from({ length: 8 }, (_, i) => ({
      sessionId: `GOV-S${i}`,
      beratSampahTotal: 15,
      beratMinyakTotal: 8.5,
      yieldPercent: 56.7,
      waktuProsesDetik: 4_320_000,
      suhuPirolisisAvg: 400, suhuTungkuAvg: 800,
      suhuPirolisisFiltered: 400, suhuTungkuFiltered: 800,
      pirolisisSetpointBawah: 380, pirolisisSetpointAtas: 420,
      tungkuSetpointBawah: 780, tungkuSetpointAtas: 820,
      komposisiBahan: 0.85,
      pyroTrendCPerMin: 0.4,
      createdAt: new Date(Date.UTC(2026, 8, i + 1)),
    })),
  });
  await prisma.healthStatus.createMany({
    data: Array.from({ length: 8 }, (_, i) => ({ sessionId: `GOV-S${i}`, status: 'normal', keterangan: 'uji' })),
  });

  const { frames, gaps, totals } = await dataset.buildTrainingFrames();

  // Acuan tim sudah ditetapkan, jadi tidak boleh lagi ada celah soal acuan.
  assert.ok(!gaps.some((g) => /acuan output yang ditetapkan/i.test(g)), gaps.join(' | '));
  // Komposisi sudah tercatat pada semua sesi uji.
  assert.equal(totals.sessionsWithoutComposition, 0);
  assert.ok(totals.auditedReferenceSessions > 0, 'sesi harus memakai acuan tim');

  // Label Monthly Health kini terisi (0/1), bukan null.
  assert.ok(frames.monthly_health.length > 0);
  assert.ok(frames.monthly_health.every((r) => r.target === 0 || r.target === 1));
  // Varian bulan kalender ikut diekspor (laporan, Saran butir 3).
  assert.ok(frames.monthly_health_calendar.length > 0);
  assert.deepEqual(
    dataset.FEATURES.monthly_health_calendar,
    dataset.FEATURES.monthly_health,
    'varian kalender memakai enam fitur yang sama'
  );

  // Fitur Yield memakai komposisi & tren nyata, bukan 0.
  const yieldRow = frames.yield.at(-1);
  assert.ok(yieldRow, 'sesi sehat harus menghasilkan baris Yield');
  assert.equal(yieldRow.features.length, 10);
  assert.ok(yieldRow.features[8] > 0, 'waste_ratio harus dari catatan komposisi');
  assert.ok(yieldRow.features[9] !== 0, 'pyro_trend_norm harus dari tren sesi');
  // Target yield memakai basis massa: 8,5 kg / 15 kg.
  assert.equal(yieldRow.target, Number((8.5 / 15).toFixed(6)));
});
