import { mkdir, writeFile } from 'fs/promises';
import { resolve } from 'path';
import { prisma } from '../lib/prisma.js';
import {
  DEFAULT_AI_BANDS,
  QUALITY_HISTORY_SCALE,
  QUALITY_HISTORY_WINDOW,
  bandCenter,
  bandQuality,
  measurementBasis,
} from './aiEngine.js';
import {
  DECLINE_RATIO_THRESHOLD,
  loadAuditedReferences,
  oilFactor,
  performanceScore,
  pickAuditedReference,
  resolveReference,
} from './outputReference.js';
import { allFaultsForLabeling, faultLabel, labelingReady } from './machineFaults.js';

// Pembangun dataset pelatihan dari data produksi NYATA.
//
// Prinsip:
// 1. Urutan dan nama fitur persis sama dengan kontrak inferensi (model_manifest.json),
//    sehingga model hasil latih langsung kompatibel dengan backend.
// 2. Pembagian kronologis 70/15/15 seperti laporan; lima sesi pertama dipakai sebagai
//    pemanasan riwayat dan tidak dijadikan sampel.
// 3. Label yang belum bisa diaudit TIDAK ditebak — barisnya ditandai tidak lengkap
//    dan dilaporkan sebagai celah data, bukan diisi angka buatan.

const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));
const finite = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

export const SPLIT = { train: 0.7, validation: 0.15, test: 0.15 };

// Ambang minimum sebelum pelatihan layak dijalankan (benchmark laporan memakai 2.395 sampel).
// Dibaca per pemanggilan agar dapat disetel lewat environment tanpa restart.
export function minRows() {
  const pick = (env, bawaan, lantai) => Math.max(lantai, Number(process.env[env]) || bawaan);
  return {
    yield: pick('TRAINING_MIN_ROWS_YIELD', 300, 1),
    quality: pick('TRAINING_MIN_ROWS_QUALITY', 300, 1),
    feeder: pick('TRAINING_MIN_ROWS_FEEDER', 200, 1),
    monthly_health: pick('TRAINING_MIN_ROWS_HEALTH', 60, 1),
    monthly_health_calendar: pick('TRAINING_MIN_ROWS_HEALTH_CALENDAR', 24, 1),
  };
}

// Model Monthly Health punya dua varian agregasi; keduanya memakai enam fitur yang sama.
export const HEALTH_AGGREGATIONS = ['session_window', 'calendar_month'];

export const FEATURES = {
  yield: ['input_mass_norm', 'pyro_temp_norm', 'furnace_temp_norm', 'pyro_setpoint_quality', 'furnace_setpoint_quality', 'pyro_target_center_norm', 'furnace_target_center_norm', 'progress', 'waste_ratio', 'pyro_trend_norm'],
  quality: ['input_mass_norm', 'pyro_temp_norm', 'furnace_temp_norm', 'pyro_setpoint_quality', 'furnace_setpoint_quality', 'last_output_ratio', 'rolling_output_ratio', 'rolling_output_cv', 'decline_streak_norm', 'history_count_norm'],
  feeder: ['pyro_error_band_norm', 'pyro_headroom_low_norm', 'furnace_error_band_norm', 'furnace_headroom_low_norm', 'waste_ratio', 'pyro_trend_norm', 'furnace_trend_norm', 'gas_flag', 'running_flag'],
  monthly_health: ['pyro_quality', 'furnace_quality', 'yield_quality', 'yield_cv', 'critical_rate', 'session_count_norm'],
  // Varian agregasi bulan kalender memakai enam fitur yang sama (laporan, Saran butir 3).
  monthly_health_calendar: ['pyro_quality', 'furnace_quality', 'yield_quality', 'yield_cv', 'critical_rate', 'session_count_norm'],
};

export const TARGETS = {
  yield: 'healthy_reference_l_per_kg',
  quality: 'performance_score',
  feeder: 'feeder_label',
  monthly_health: 'health_label',
  monthly_health_calendar: 'health_label',
};

// Definisi label untuk data nyata; ditulis ke metadata dataset agar dapat diaudit.
export function labelDefinitions() {
  const basis = oilFactor();
  return {
    yield: 'Minyak aktual per kg massa input pada sesi SEHAT saja (health normal, tanpa gas, suhu di dalam pita). '
      + 'Memakai basis massa (kg minyak per kg input) sehingga tidak bergantung pada kalibrasi densitas.',
    quality: `Skor performa terukur 100 x min(1, minyak aktual / acuan yang dipakai sesi). Faktor satuan aktif: ${basis}.`,
    feeder: 'Keputusan operator terverifikasi dari log feeder (source = manual): ON = 1, OFF = 0. Baris AI/interlock tidak dipakai sebagai label.',
    monthly_health: 'Ada gangguan mesin berisiko dalam rentang hari setelah jendela riwayat (1) atau tidak (0), '
      + 'dari riwayat gangguan yang dicatat operator/admin.',
    monthly_health_calendar: 'Sama seperti monthly_health, tetapi fiturnya diagregasi per BULAN KALENDER '
      + 'penuh — varian yang diminta laporan untuk menggantikan pendekatan jendela lima sesi.',
  };
}

// Dipertahankan agar pemanggil lama tetap jalan.
export const LABEL_DEFINITIONS = labelDefinitions();

function bandOf(low, high, fallback) {
  const b = Number(low);
  const a = Number(high);
  return Number.isFinite(b) && Number.isFinite(a) && a > b ? { bawah: b, atas: a } : { ...fallback };
}

const tempOf = (log, kind) => (kind === 'pyro'
  ? log.suhuPirolisisFiltered ?? log.suhuPirolisisAvg
  : log.suhuTungkuFiltered ?? log.suhuTungkuAvg);

/** Lima fitur kondisi proses, identik dengan processFeatures() di aiEngine. */
function processFeatures(log, pBand, fBand) {
  const pyro = finite(tempOf(log, 'pyro'));
  const furnace = finite(tempOf(log, 'furnace'));
  return [
    clamp(finite(log.beratSampahTotal) / 20, 0, 2),
    clamp((pyro - 300) / 200, -0.5, 1.5),
    clamp((furnace - 500) / 500, -0.5, 1.5),
    bandQuality(pyro, pBand, DEFAULT_AI_BANDS.pirolisis),
    bandQuality(furnace, fBand, DEFAULT_AI_BANDS.tungku),
  ];
}

/** Sesi dianggap "sehat" bila health normal, tidak ada gas, dan suhu di dalam pita aktifnya. */
function isHealthySession(log, health, pBand, fBand) {
  if (health?.status !== 'normal') return false;
  if (/gas/i.test(health?.keterangan || '')) return false;
  const pyro = finite(tempOf(log, 'pyro'));
  const furnace = finite(tempOf(log, 'furnace'));
  return pyro >= pBand.bawah && pyro <= pBand.atas && furnace >= fBand.bawah && furnace <= fBand.atas;
}

/**
 * Bangun seluruh dataset dari database.
 * Mengembalikan baris per model + ringkasan kesiapan, tanpa menulis berkas.
 */
export async function buildTrainingFrames() {
  const [logs, healthRows, predictions, movements, faults, references] = await Promise.all([
    prisma.productionLog.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    prisma.healthStatus.findMany(),
    prisma.prediction.findMany({ orderBy: { id: 'asc' } }),
    prisma.feederMovement.findMany({ where: { source: 'manual' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    allFaultsForLabeling(),
    loadAuditedReferences(),
  ]);

  const healthBy = new Map(healthRows.map((h) => [h.sessionId, h]));
  const predBy = new Map(predictions.map((p) => [p.sessionId, p]));
  const factor = oilFactor();
  const faultStatus = labelingReady(faults);

  // --- rasio output per sesi; acuan mengikuti urutan audited -> tersimpan -> model.
  const ratioCache = new Map();
  const refCache = new Map();
  for (const log of logs) {
    const { liters, source } = await resolveReference(
      log,
      predBy.get(log.sessionId),
      pickAuditedReference(references, log.createdAt)
    );
    const oilKg = finite(log.beratMinyakTotal);
    refCache.set(log.sessionId, { liters, source });
    ratioCache.set(log.sessionId, liters && liters > 0 ? (oilKg * factor) / liters : null);
  }
  const ratioOf = (log) => ratioCache.get(log.sessionId) ?? null;

  const yieldRows = [];
  const qualityRows = [];
  const healthFeatureRows = [];
  const gaps = [];

  logs.forEach((log, i) => {
    const pBand = bandOf(log.pirolisisSetpointBawah, log.pirolisisSetpointAtas, DEFAULT_AI_BANDS.pirolisis);
    const fBand = bandOf(log.tungkuSetpointBawah, log.tungkuSetpointAtas, DEFAULT_AI_BANDS.tungku);
    const base = processFeatures(log, pBand, fBand);
    const inputKg = finite(log.beratSampahTotal);
    const oilKg = finite(log.beratMinyakTotal);
    const health = healthBy.get(log.sessionId);

    // --- Yield: label hanya dari sesi sehat (lihat LABEL_DEFINITIONS.yield).
    const sehat = isHealthySession(log, health, pBand, fBand);
    if (inputKg > 0 && sehat) {
      yieldRows.push({
        session_id: log.sessionId,
        created_at: log.createdAt.toISOString(),
        features: [
          ...base,
          clamp((bandCenter(pBand) - 400) / 100, -1.5, 1.5),
          clamp((bandCenter(fBand) - 800) / 200, -1.5, 1.5),
          clamp(finite(log.waktuProsesDetik) / 60000 / 90, 0.05, 1.5),
          // waste_ratio & pyro_trend_norm kini dari catatan sesi bila tersedia.
          clamp(finite(log.komposisiBahan), 0, 1),
          clamp(finite(log.pyroTrendCPerMin) / 5, -2, 2),
        ],
        // Basis massa: kg minyak per kg input, sama dengan yang diukur timbangan.
        target: Number((oilKg / inputKg).toFixed(6)),
      });
    }

    // --- Quality: butuh jendela lima sesi sebelumnya (pemanasan riwayat).
    if (i >= QUALITY_HISTORY_WINDOW) {
      const window = logs.slice(Math.max(0, i - QUALITY_HISTORY_WINDOW), i).reverse(); // terbaru dulu
      const ratios = window.map(ratioOf).filter((r) => r != null && Number.isFinite(r));
      const targetRatio = ratioOf(log);
      if (ratios.length && targetRatio != null) {
        const mean = ratios.reduce((a, r) => a + r, 0) / ratios.length;
        const variance = ratios.reduce((a, r) => a + (r - mean) ** 2, 0) / ratios.length;
        let streak = 0;
        for (const r of ratios) { if (r < DECLINE_RATIO_THRESHOLD) streak += 1; else break; }
        qualityRows.push({
          session_id: log.sessionId,
          created_at: log.createdAt.toISOString(),
          features: [
            ...base,
            clamp(ratios[0], 0, 1.5),
            clamp(mean, 0, 1.5),
            clamp(mean > 0 ? Math.sqrt(variance) / mean : 0, 0, 1),
            clamp(streak / QUALITY_HISTORY_WINDOW, 0, 1),
            clamp(i / QUALITY_HISTORY_SCALE, 0, 1),
          ],
          target: performanceScore(targetRatio),
        });
      }

      // --- Monthly health (jendela sesi): label dari riwayat gangguan mesin.
      const hw = logs.slice(Math.max(0, i - QUALITY_HISTORY_WINDOW), i);
      const hwRatios = hw.map(ratioOf).filter((r) => r != null && Number.isFinite(r));
      if (hw.length) {
        let wp = 0; let wf = 0; let wt = 0; let crit = 0;
        for (const h of hw) {
          const hp = bandOf(h.pirolisisSetpointBawah, h.pirolisisSetpointAtas, DEFAULT_AI_BANDS.pirolisis);
          const hf = bandOf(h.tungkuSetpointBawah, h.tungkuSetpointAtas, DEFAULT_AI_BANDS.tungku);
          const w = Math.max(1, finite(h.beratSampahTotal));
          wp += bandQuality(finite(tempOf(h, 'pyro')), hp, DEFAULT_AI_BANDS.pirolisis) * w;
          wf += bandQuality(finite(tempOf(h, 'furnace')), hf, DEFAULT_AI_BANDS.tungku) * w;
          wt += w;
          if (healthBy.get(h.sessionId)?.status === 'critical') crit += 1;
        }
        const hMean = hwRatios.length ? hwRatios.reduce((a, r) => a + r, 0) / hwRatios.length : 0;
        const hVar = hwRatios.length ? hwRatios.reduce((a, r) => a + (r - hMean) ** 2, 0) / hwRatios.length : 0;
        healthFeatureRows.push({
          session_id: log.sessionId,
          created_at: log.createdAt.toISOString(),
          features: [
            clamp(wt ? wp / wt : 0, 0, 1),
            clamp(wt ? wf / wt : 0, 0, 1),
            clamp(hMean, 0, 1.2),
            clamp(hMean > 0 ? Math.sqrt(hVar) / hMean : 0, 0, 1),
            clamp(hw.length ? crit / hw.length : 0, 0, 1),
            clamp(hw.length / QUALITY_HISTORY_WINDOW, 0, 1),
          ],
          // Label hanya melihat KE DEPAN dari akhir jendela, jadi tidak membocorkan fitur.
          target: faultStatus.ready ? faultLabel(faults, hw.at(-1).createdAt) : null,
        });
      }
    }
  });

  // --- Feeder: label keputusan operator terverifikasi.
  const feederRows = [];
  let feederIncomplete = 0;
  for (const m of movements) {
    const pBand = bandOf(m.pirolisisSetpointBawah, m.pirolisisSetpointAtas, null);
    const fBand = bandOf(m.tungkuSetpointBawah, m.tungkuSetpointAtas, null);
    // Tanpa snapshot setpoint, sembilan fitur tidak dapat direkonstruksi dengan benar.
    if (!pBand || !fBand || m.pirolisisSetpointBawah == null || m.tungkuSetpointBawah == null) {
      feederIncomplete += 1;
      continue;
    }
    const pyro = finite(m.suhuPirolisis);
    const furnace = finite(m.suhuTungku);
    const pHalf = Math.max((pBand.atas - pBand.bawah) / 2, 5);
    const fHalf = Math.max((fBand.atas - fBand.bawah) / 2, 5);
    feederRows.push({
      session_id: `FEEDER-${m.id}`,
      created_at: m.createdAt.toISOString(),
      features: [
        clamp((bandCenter(pBand) - pyro) / pHalf, -2.5, 2.5),
        clamp((pyro - pBand.bawah) / pHalf, -2.5, 3),
        clamp((bandCenter(fBand) - furnace) / fHalf, -2.5, 2.5),
        clamp((furnace - fBand.bawah) / fHalf, -2.5, 3),
        clamp(finite(m.wasteRatio), 0, 1),
        clamp(finite(m.pyroTrendCPerMin) / 5, -2, 2),
        clamp(finite(m.furnaceTrendCPerMin) / 10, -2, 2),
        m.statusGas === true ? 1 : 0,
        m.statusSistem === 'running' ? 1 : 0,
      ],
      target: m.action === 'on' ? 1 : 0,
    });
  }

  // --- Monthly health (bulan kalender): laporan Saran butir 3.
  const monthlyRows = [];
  const byMonth = new Map();
  for (const log of logs) {
    const key = `${log.createdAt.getUTCFullYear()}-${String(log.createdAt.getUTCMonth() + 1).padStart(2, '0')}`;
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(log);
  }
  for (const [month, monthLogs] of [...byMonth.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    let wp = 0; let wf = 0; let wt = 0; let crit = 0;
    const ratios = [];
    for (const log of monthLogs) {
      const mp = bandOf(log.pirolisisSetpointBawah, log.pirolisisSetpointAtas, DEFAULT_AI_BANDS.pirolisis);
      const mf = bandOf(log.tungkuSetpointBawah, log.tungkuSetpointAtas, DEFAULT_AI_BANDS.tungku);
      const w = Math.max(1, finite(log.beratSampahTotal));
      wp += bandQuality(finite(tempOf(log, 'pyro')), mp, DEFAULT_AI_BANDS.pirolisis) * w;
      wf += bandQuality(finite(tempOf(log, 'furnace')), mf, DEFAULT_AI_BANDS.tungku) * w;
      wt += w;
      if (healthBy.get(log.sessionId)?.status === 'critical') crit += 1;
      const r = ratioOf(log);
      if (r != null && Number.isFinite(r)) ratios.push(r);
    }
    const mean = ratios.length ? ratios.reduce((a, r) => a + r, 0) / ratios.length : 0;
    const variance = ratios.length ? ratios.reduce((a, r) => a + (r - mean) ** 2, 0) / ratios.length : 0;
    const monthEnd = monthLogs.at(-1).createdAt;
    monthlyRows.push({
      session_id: `MONTH-${month}`,
      created_at: monthEnd.toISOString(),
      features: [
        clamp(wt ? wp / wt : 0, 0, 1),
        clamp(wt ? wf / wt : 0, 0, 1),
        clamp(mean, 0, 1.2),
        clamp(mean > 0 ? Math.sqrt(variance) / mean : 0, 0, 1),
        clamp(monthLogs.length ? crit / monthLogs.length : 0, 0, 1),
        clamp(monthLogs.length / 20, 0, 1),
      ],
      target: faultStatus.ready ? faultLabel(faults, monthEnd) : null,
    });
  }

  if (!faultStatus.ready) {
    gaps.push(`Riwayat gangguan mesin belum cukup untuk melabeli Monthly Health (${faultStatus.risky}/${faultStatus.minimum} kejadian ${faultStatus.label_severities.join('/')}).`);
  }
  const tanpaKomposisi = logs.filter((l) => l.komposisiBahan == null).length;
  if (tanpaKomposisi) {
    gaps.push(`${tanpaKomposisi} sesi tanpa catatan komposisi bahan baku; waste_ratio sesi tersebut dianggap 0.`);
  }
  const auditedCount = [...refCache.values()].filter((r) => r.source === 'audited').length;
  if (logs.length && auditedCount === 0) {
    gaps.push('Belum ada acuan output yang ditetapkan tim; rasio output memakai acuan model.');
  }

  if (feederIncomplete) {
    gaps.push(`${feederIncomplete} log feeder manual tanpa snapshot setpoint (data sebelum pembaruan) tidak dapat dipakai sebagai label.`);
  }
  if (!yieldRows.length) gaps.push('Belum ada sesi berstatus sehat untuk label Yield.');
  if (!qualityRows.length) gaps.push('Belum ada sesi dengan acuan + riwayat lima sesi untuk label Quality.');

  const frames = {
    yield: yieldRows,
    quality: qualityRows,
    feeder: feederRows,
    monthly_health: healthFeatureRows,
    monthly_health_calendar: monthlyRows,
  };
  return {
    frames,
    gaps,
    totals: {
      sessions: logs.length,
      manualFeederEvents: movements.length,
      faults: faultStatus.total,
      riskyFaults: faultStatus.risky,
      auditedReferenceSessions: auditedCount,
      sessionsWithoutComposition: tanpaKomposisi,
    },
    faultStatus,
  };
}

/** Pembagian kronologis 70/15/15 seperti laporan. */
export function splitChronological(rows) {
  const n = rows.length;
  const cutTrain = Math.floor(SPLIT.train * n);
  const cutVal = Math.floor((SPLIT.train + SPLIT.validation) * n);
  return { train: rows.slice(0, cutTrain), validation: rows.slice(cutTrain, cutVal), test: rows.slice(cutVal) };
}

function toCsv(featureNames, targetName, rows) {
  const head = ['session_id', 'created_at', ...featureNames, targetName].join(',');
  const body = rows.map((r) => [
    r.session_id,
    r.created_at,
    ...r.features.map((v) => (Number.isFinite(v) ? v : '')),
    r.target == null ? '' : r.target,
  ].join(','));
  return [head, ...body].join('\n');
}

/** Kesiapan pelatihan per model, tanpa menulis berkas apa pun. */
export async function assessReadiness() {
  const { frames, gaps, totals } = await buildTrainingFrames();
  const minimum = minRows();
  const definitions = labelDefinitions();
  const models = Object.fromEntries(Object.entries(frames).map(([k, rows]) => {
    const labeled = rows.filter((r) => r.target != null).length;
    const split = splitChronological(rows.filter((r) => r.target != null));
    return [k, {
      rows: rows.length,
      labeled,
      minimum: minimum[k],
      ready: labeled >= minimum[k],
      split: { train: split.train.length, validation: split.validation.length, test: split.test.length },
      label_definition: definitions[k],
      features: FEATURES[k],
      target: TARGETS[k],
    }];
  }));
  return {
    ready: Object.values(models).some((m) => m.ready),
    ready_models: Object.entries(models).filter(([, m]) => m.ready).map(([k]) => k),
    models,
    gaps,
    totals,
    split: SPLIT,
    checked_at: new Date().toISOString(),
  };
}

/** Tulis dataset + metadata ke direktori keluaran. */
export async function exportDataset(outDir) {
  const { frames, gaps, totals } = await buildTrainingFrames();
  await mkdir(outDir, { recursive: true });

  const files = {};
  for (const [kind, rows] of Object.entries(frames)) {
    const file = resolve(outDir, `${kind}.csv`);
    await writeFile(file, toCsv(FEATURES[kind], TARGETS[kind], rows), 'utf8');
    files[kind] = { file, rows: rows.length, labeled: rows.filter((r) => r.target != null).length };
  }

  const readiness = await assessReadiness();
  const meta = {
    generated_at: new Date().toISOString(),
    source: 'AMOR_PRODUCTION_DB',
    contract_features: FEATURES,
    targets: TARGETS,
    label_definitions: labelDefinitions(),
    split: SPLIT,
    history_warmup_sessions: QUALITY_HISTORY_WINDOW,
    constants: {
      oil_factor: oilFactor(),
      decline_ratio_threshold: DECLINE_RATIO_THRESHOLD,
      measurement_basis: measurementBasis(),
    },
    files,
    totals,
    gaps,
    readiness: readiness.models,
  };
  await writeFile(resolve(outDir, 'dataset_meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return { outDir, meta, readiness };
}
