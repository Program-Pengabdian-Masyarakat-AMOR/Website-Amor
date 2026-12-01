// Kontrak AI v2: empat model ONNX, satuan keluaran, pembacaan tensor klasifikasi,
// rumus fitur riwayat Quality, dan kunci mode AUTO. Tidak menyentuh DB/Firebase/VPS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const MODELS_DIR = resolve(import.meta.dirname, '../backend/models');
const manifest = JSON.parse(readFileSync(resolve(MODELS_DIR, 'model_manifest.json'), 'utf8'));

const engine = await import('../backend/src/services/aiEngine.js');

test('manifest memuat empat model dengan checksum yang cocok dengan berkas terpasang', () => {
  assert.equal(manifest.schema_version, 2);
  assert.equal(manifest.contract, 'AMOR-AI-v2-breaking-quality-target-and-features');
  // Status rilis wajib tetap terbaca agar UI dapat memperingatkan pengguna.
  assert.equal(manifest.production_ready, false);

  const expected = {
    yield: 'yield_predictor.onnx',
    quality: 'quality_predictor.onnx',
    feeder: 'feeder_policy_v21.onnx',
    monthly_health: 'monthly_health.onnx',
  };
  assert.deepEqual(Object.keys(manifest.models).sort(), Object.keys(expected).sort());

  for (const [key, file] of Object.entries(expected)) {
    const sha = createHash('sha256').update(readFileSync(resolve(MODELS_DIR, file))).digest('hex');
    assert.equal(sha, manifest.models[key].onnx_sha256, `checksum ${key} berbeda`);
  }
});

test('engine memakai urutan fitur manifest dan ambang keputusan dari manifest', () => {
  const status = engine.getAiEngineStatus();
  assert.deepEqual(Object.keys(status.models).sort(), ['feeder', 'monthlyHealth', 'quality', 'yield']);
  assert.equal(status.contract, manifest.contract);
  assert.equal(status.production_ready, false);

  const pairs = [['yield', 'yield'], ['quality', 'quality'], ['feeder', 'feeder'], ['monthlyHealth', 'monthly_health']];
  for (const [kind, manifestKey] of pairs) {
    assert.deepEqual(
      status.models[kind].feature_names,
      manifest.models[manifestKey].features,
      `urutan fitur ${kind} harus sama dengan manifest`
    );
    assert.equal(status.models[kind].features, manifest.models[manifestKey].n_features);
  }

  // v2.1 memilih ambang 0,41 dari validation set; jangan kembali ke 0,62 milik v1.
  assert.equal(engine.decisionThreshold('feeder'), 0.41);
  assert.equal(engine.decisionThreshold('monthlyHealth'), 0.5);
  assert.equal(engine.decisionThreshold('yield'), null);
});

test('keempat model menghasilkan keluaran pada satuan kontraknya', async () => {
  const status = await engine.warmupAiEngine();
  assert.equal(status.runtime, 'onnxruntime-node');
  for (const kind of ['yield', 'quality', 'feeder', 'monthlyHealth']) {
    assert.equal(status.models[kind].loaded, true, `model ${kind} gagal dimuat`);
  }

  // Yield: referensi L/kg, bukan persen. Estimasi liter = L/kg x massa input.
  const y = await engine.predictYieldReference({
    inputKg: 15.2, wasteKg: 2, pyroC: 400, furnaceC: 800,
    elapsedMs: 72 * 60000, pyroTrendCPerMin: 0.5,
  });
  assert.equal(y.engine, 'onnx');
  assert.ok(y.refLPerKg > 0 && y.refLPerKg <= 2, `acuan di luar rentang: ${y.refLPerKg}`);
  assert.equal(y.expectedOilL, Number((y.refLPerKg * 15.2).toFixed(2)));
  assert.equal(y.features.length, 10);

  // Quality: skor 0-100.
  const q = await engine.predictQualityScore({
    inputKg: 15.2, pyroC: 400, furnaceC: 800,
    history: { lastOutputRatio: 0.95, rollingOutputRatio: 0.97, rollingOutputCv: 0.05, declineStreakNorm: 0.2, historyCountNorm: 0.4 },
  });
  assert.equal(q.engine, 'onnx');
  assert.ok(q.score >= 0 && q.score <= 100, `skor di luar rentang: ${q.score}`);
  assert.equal(q.features.length, 10);

  // Klasifikasi: nilai yang dibaca harus probabilitas (pecahan), bukan label 0/1.
  const f = await engine.scoreFeeder({ pyroC: 390, furnaceC: 790, wasteKg: 3, inputKg: 15, gas: false, running: true });
  assert.equal(f.engine, 'onnx');
  assert.ok(f.probability > 0 && f.probability < 1, `probabilitas feeder tampak seperti label: ${f.probability}`);
  assert.equal(f.threshold, 0.41);

  const h = await engine.scoreMonthlyHealth({
    pyroQuality: 0.9, furnaceQuality: 0.88, yieldQuality: 0.8,
    yieldCv: 0.1, criticalRate: 0.1, sessionCountNorm: 0.4,
  });
  assert.equal(h.engine, 'onnx');
  assert.ok(h.risk > 0 && h.risk < 1, `risiko tampak seperti label: ${h.risk}`);
});

test('konstanta riwayat Quality mengikuti laporan dan masukan rusak tetap aman', async () => {
  const { QUALITY_HISTORY_CONSTANTS } = await import('../backend/src/services/qualityHistory.js');
  // Laporan Tabel 2.2: jendela lima sesi selesai, skala 20 batch, dan ambang
  // decline streak 0,85 ("contoh awal yang perlu dikonfirmasi").
  assert.equal(QUALITY_HISTORY_CONSTANTS.window, 5);
  assert.equal(QUALITY_HISTORY_CONSTANTS.history_scale, 20);
  assert.equal(QUALITY_HISTORY_CONSTANTS.decline_ratio_threshold, 0.85);
  assert.equal(engine.QUALITY_HISTORY_WINDOW, 5);
  assert.equal(engine.QUALITY_HISTORY_SCALE, 20);

  // Riwayat kosong/rusak tidak boleh melempar atau membocorkan NaN ke database.
  for (const history of [null, undefined, {}, { lastOutputRatio: NaN, rollingOutputRatio: 'x', rollingOutputCv: -5, declineStreakNorm: 9, historyCountNorm: Infinity }]) {
    const q = await engine.predictQualityScore({ inputKg: 15, pyroC: 400, furnaceC: 800, history });
    assert.ok(Number.isFinite(q.score), `skor tidak finite untuk history ${JSON.stringify(history)}`);
    assert.ok(q.score >= 0 && q.score <= 100);
    assert.equal(q.features.length, 10);
    assert.ok(q.features.every(Number.isFinite), 'fitur mengandung nilai tidak finite');
  }

  // Model yang tidak dikenal tidak punya ambang dan harus gagal cepat saat diinferensi.
  assert.equal(engine.decisionThreshold('tidakAda'), null);
});

test('mode AUTO terkunci selama model belum divalidasi di mesin', async () => {
  const feeder = await import('../backend/src/services/feederAutomation.js');
  assert.deepEqual(feeder.RECOMMENDATION_LEVELS, ['MONITOR', 'REVIEW', 'PRIORITY_REVIEW', 'INHIBITED']);

  const status = feeder.getFeederAutomationStatus();
  assert.equal(status.auto_locked, true);
  // Dua tahap: izin operasional (env) lalu bukti validasi lapangan + keselamatan.
  assert.match(status.auto_lock_reason, /AI_FEEDER_ALLOW_AUTO|validasi/i);
  assert.equal(status.auto_allowed_by_env, false);
  assert.deepEqual(status.model_validation.missing, ['field', 'safety']);
  assert.equal(status.threshold, 0.41);
  assert.notEqual(status.mode, 'auto');

  await assert.rejects(() => feeder.setFeederAutomationMode('auto'), (e) => {
    assert.equal(e.status, 423);
    assert.match(e.message, /terkunci/i);
    return true;
  });
  // OFF/OBSERVE tetap boleh.
  assert.equal((await feeder.setFeederAutomationMode('off')).mode, 'off');
  assert.equal((await feeder.setFeederAutomationMode('observe')).mode, 'observe');
});
