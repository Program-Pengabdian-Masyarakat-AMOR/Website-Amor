import { prisma } from '../lib/prisma.js';
import {
  DEFAULT_AI_BANDS,
  QUALITY_HISTORY_SCALE,
  QUALITY_HISTORY_WINDOW,
  measurementBasis,
  predictYieldReference,
} from './aiEngine.js';

// Rasio output sesi = minyak aktual ÷ volume acuan sesi itu.
//
// Urutan sumber acuan (laporan, Saran butir 2 "acuan yang dapat diaudit"):
//   1. ProductionLog.referenceOilL      — acuan yang dipakai & disimpan saat sesi ditutup
//   2. OutputReference yang berlaku     — acuan yang DITETAPKAN tim, berlaku sejak tanggal tertentu
//   3. Prediction.expectedOilL          — acuan model yang tersimpan
//   4. model yield dihitung ulang       — cadangan terakhir untuk sesi lama
//
// Satuan: lihat measurementBasis(). Model hasil latih dari data AMOR memakai basis massa
// (kg minyak per kg input), sehingga rasio bebas satuan dan tidak perlu kalibrasi densitas.

export const HISTORY_WINDOW = QUALITY_HISTORY_WINDOW;
export const HISTORY_SCALE = QUALITY_HISTORY_SCALE;
// Ambang "di bawah acuan" untuk decline streak. Laporan: 0,85 sebagai contoh awal.
export const DECLINE_RATIO_THRESHOLD = Math.min(
  1,
  Math.max(0.1, Number(process.env.AI_DECLINE_RATIO_THRESHOLD) || 0.85)
);

/** Faktor konversi kg minyak → satuan acuan model, mengikuti basis pengukuran manifest. */
export const oilFactor = () => measurementBasis().factor;

/** Dipertahankan untuk kompatibilitas pemanggil lama; nilainya mengikuti basis manifest. */
export const OIL_L_PER_KG = Math.max(0.1, Number(process.env.AI_OIL_L_PER_KG) || 1);

export const outputReferenceConstants = () => ({
  window: HISTORY_WINDOW,
  history_scale: HISTORY_SCALE,
  decline_ratio_threshold: DECLINE_RATIO_THRESHOLD,
  oil_l_per_kg: oilFactor(),
  measurement_basis: measurementBasis(),
});

export const OUTPUT_REFERENCE_CONSTANTS = outputReferenceConstants();

function bandOf(low, high, fallback) {
  const b = Number(low);
  const a = Number(high);
  return Number.isFinite(b) && Number.isFinite(a) && a > b ? { bawah: b, atas: a } : { ...fallback };
}

/**
 * Semua acuan yang ditetapkan tim, urut dari terbaru.
 * Dipakai saat memproses BANYAK sesi sekaligus agar tidak query per sesi.
 */
export async function loadAuditedReferences() {
  return prisma.outputReference.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }] });
}

/** Pilih acuan yang berlaku pada satu waktu dari daftar yang sudah dimuat. */
export function pickAuditedReference(references, when) {
  if (!references?.length) return null;
  const t = (when instanceof Date ? when : new Date(when)).getTime();
  return references.find((r) => new Date(r.effectiveFrom).getTime() <= t) || null;
}

/** Acuan yang ditetapkan tim dan berlaku pada waktu tertentu (null bila belum ada). */
export async function auditedReferenceAt(when = new Date()) {
  const row = await prisma.outputReference.findFirst({
    where: { effectiveFrom: { lte: when instanceof Date ? when : new Date(when) } },
    orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
  });
  return row || null;
}

/**
 * Volume acuan satu sesi (dalam satuan basis model) beserta asalnya.
 * `audited` berarti memakai acuan yang ditetapkan tim — inilah yang dikejar laporan.
 */
export async function resolveReference(log, stored = null, audited = undefined) {
  const inputKg = Number(log?.beratSampahTotal) || 0;

  // 1. Acuan yang sudah disimpan pada sesi.
  const savedSession = Number(log?.referenceOilL);
  if (Number.isFinite(savedSession) && savedSession > 0) {
    return { liters: savedSession, source: log.referenceSource || 'stored-session' };
  }

  // 2. Acuan yang ditetapkan tim dan berlaku saat sesi berjalan.
  const ref = audited === undefined ? await auditedReferenceAt(log?.createdAt || new Date()) : audited;
  if (ref && inputKg > 0) {
    return { liters: Number(ref.valuePerKg) * inputKg, source: 'audited' };
  }

  // 3. Acuan model yang tersimpan di baris prediksi.
  const savedL = Number(stored?.expectedOilL);
  if (Number.isFinite(savedL) && savedL > 0) return { liters: savedL, source: 'stored' };

  const savedRef = Number(stored?.yieldRefLPerKg);
  if (Number.isFinite(savedRef) && savedRef > 0 && inputKg > 0) {
    return { liters: savedRef * inputKg, source: 'stored-ref' };
  }
  if (inputKg <= 0) return { liters: null, source: null };

  // 4. Cadangan terakhir: hitung ulang model yield untuk sesi lama.
  const model = await predictYieldReference({
    inputKg,
    wasteKg: 0, // sesi sudah selesai: bahan baku dianggap habis terproses
    wasteRatio: log?.komposisiBahan,
    pyroC: log.suhuPirolisisFiltered ?? log.suhuPirolisisAvg,
    furnaceC: log.suhuTungkuFiltered ?? log.suhuTungkuAvg,
    pyroBand: bandOf(log.pirolisisSetpointBawah, log.pirolisisSetpointAtas, DEFAULT_AI_BANDS.pirolisis),
    furnaceBand: bandOf(log.tungkuSetpointBawah, log.tungkuSetpointAtas, DEFAULT_AI_BANDS.tungku),
    elapsedMs: log.waktuProsesDetik, // kolom menyimpan milidetik
    pyroTrendCPerMin: log?.pyroTrendCPerMin ?? 0,
  });
  return model.expectedOilL > 0
    ? { liters: model.expectedOilL, source: 'model' }
    : { liters: null, source: null };
}

/** Skor performa terukur sesuai laporan: 100 x min(1, aktual/acuan). */
export function performanceScore(ratio) {
  if (!Number.isFinite(ratio)) return null;
  return Number((100 * Math.min(1, Math.max(0, ratio))).toFixed(1));
}

/**
 * Ambil sesi selesai (terbaru lebih dulu) beserta rasio output terhadap acuannya.
 * `before` membatasi ke sesi yang selesai sebelum waktu itu; `excludeSessionId`
 * menjaga sesi target tidak ikut (mencegah kebocoran informasi).
 */
export async function loadSessionsWithRatio({
  before = null,
  excludeSessionId = null,
  take = HISTORY_WINDOW,
} = {}) {
  const where = {
    ...(before && { createdAt: { lt: before instanceof Date ? before : new Date(before) } }),
    ...(excludeSessionId && { sessionId: { not: excludeSessionId } }),
  };

  const [logs, total, references] = await Promise.all([
    prisma.productionLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    }),
    prisma.productionLog.count({ where }),
    loadAuditedReferences(),
  ]);
  if (logs.length === 0) return { sessions: [], total };

  const stored = await prisma.prediction.findMany({
    where: { sessionId: { in: logs.map((l) => l.sessionId) } },
    orderBy: { id: 'asc' },
  });
  const storedBy = new Map(stored.map((p) => [p.sessionId, p]));
  const factor = oilFactor();

  const sessions = [];
  for (const log of logs) {
    const { liters, source } = await resolveReference(
      log,
      storedBy.get(log.sessionId),
      pickAuditedReference(references, log.createdAt)
    );
    const oilKg = Number(log.beratMinyakTotal) || 0;
    const ratio = liters && liters > 0 ? (oilKg * factor) / liters : null;
    sessions.push({
      log,
      sessionId: log.sessionId,
      referenceL: liters == null ? null : Number(liters.toFixed(3)),
      referenceSource: source,
      ratio: ratio == null || !Number.isFinite(ratio) ? null : ratio,
      performanceScore: performanceScore(ratio),
    });
  }
  return { sessions, total };
}

/** Ringkasan statistik rasio output pada daftar sesi (terbaru lebih dulu). */
export function summarizeRatios(sessions) {
  const ratios = sessions.map((s) => s.ratio).filter((r) => r != null && Number.isFinite(r));
  if (ratios.length === 0) {
    return { count: 0, last: null, mean: null, cv: null, declineStreak: 0 };
  }
  const mean = ratios.reduce((a, r) => a + r, 0) / ratios.length;
  const variance = ratios.reduce((a, r) => a + (r - mean) ** 2, 0) / ratios.length;
  let declineStreak = 0;
  for (const r of ratios) {
    if (r < DECLINE_RATIO_THRESHOLD) declineStreak += 1;
    else break;
  }
  return {
    count: ratios.length,
    last: ratios[0],
    mean,
    cv: mean > 0 ? Math.sqrt(variance) / mean : 0,
    declineStreak,
  };
}
