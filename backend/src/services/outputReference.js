import { prisma } from '../lib/prisma.js';
import {
  DEFAULT_AI_BANDS,
  QUALITY_HISTORY_SCALE,
  QUALITY_HISTORY_WINDOW,
  predictYieldReference,
} from './aiEngine.js';

// Rasio output sesi = volume minyak aktual ÷ volume acuan sesi itu.
// Laporan menyebut acuan sebagai "referensi yang TERSIMPAN" dan menyarankan
// "referensi output minyak yang dapat diaudit", jadi nilai yang dipakai adalah
// Prediction.expectedOilL milik sesi tersebut. Model yield hanya dipakai sebagai
// cadangan untuk sesi lama yang belum punya acuan tersimpan.
//
// Dipakai bersama oleh fitur riwayat Quality dan fitur Monthly Health.

// Jendela riwayat lima sesi dan skala 20 batch didefinisikan di aiEngine agar satu sumber.
export const HISTORY_WINDOW = QUALITY_HISTORY_WINDOW;
export const HISTORY_SCALE = QUALITY_HISTORY_SCALE;
// Ambang "di bawah acuan" untuk decline streak. Laporan: 0,85 sebagai contoh awal
// yang masih perlu dikonfirmasi, bukan batas diagnosis.
export const DECLINE_RATIO_THRESHOLD = Math.min(
  1,
  Math.max(0.1, Number(process.env.AI_DECLINE_RATIO_THRESHOLD) || 0.85)
);
// Database menyimpan minyak dalam kilogram, acuan model dalam liter.
// WAJIB dikalibrasi dengan pengukuran nyata; 1,0 = 1 kg dianggap 1 liter.
export const OIL_L_PER_KG = Math.max(0.1, Number(process.env.AI_OIL_L_PER_KG) || 1);

export const OUTPUT_REFERENCE_CONSTANTS = {
  window: HISTORY_WINDOW,
  history_scale: HISTORY_SCALE,
  decline_ratio_threshold: DECLINE_RATIO_THRESHOLD,
  oil_l_per_kg: OIL_L_PER_KG,
};

function bandOf(low, high, fallback) {
  const b = Number(low);
  const a = Number(high);
  return Number.isFinite(b) && Number.isFinite(a) && a > b ? { bawah: b, atas: a } : { ...fallback };
}

/** Volume acuan sesi (liter). Prioritas: acuan tersimpan, lalu hitung ulang model yield. */
async function referenceLiters(log, stored) {
  const savedL = Number(stored?.expectedOilL);
  if (Number.isFinite(savedL) && savedL > 0) return { liters: savedL, source: 'stored' };

  const savedRef = Number(stored?.yieldRefLPerKg);
  const inputKg = Number(log.beratSampahTotal) || 0;
  if (Number.isFinite(savedRef) && savedRef > 0 && inputKg > 0) {
    return { liters: savedRef * inputKg, source: 'stored-ref' };
  }
  if (inputKg <= 0) return { liters: null, source: null };

  const ref = await predictYieldReference({
    inputKg,
    wasteKg: 0, // sesi sudah selesai: bahan baku dianggap habis terproses
    pyroC: log.suhuPirolisisFiltered ?? log.suhuPirolisisAvg,
    furnaceC: log.suhuTungkuFiltered ?? log.suhuTungkuAvg,
    pyroBand: bandOf(log.pirolisisSetpointBawah, log.pirolisisSetpointAtas, DEFAULT_AI_BANDS.pirolisis),
    furnaceBand: bandOf(log.tungkuSetpointBawah, log.tungkuSetpointAtas, DEFAULT_AI_BANDS.tungku),
    elapsedMs: log.waktuProsesDetik, // kolom menyimpan milidetik
    pyroTrendCPerMin: 0, // tren per sesi tidak disimpan
  });
  return ref.expectedOilL > 0 ? { liters: ref.expectedOilL, source: 'model' } : { liters: null, source: null };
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

  const [logs, total] = await Promise.all([
    prisma.productionLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    }),
    prisma.productionLog.count({ where }),
  ]);
  if (logs.length === 0) return { sessions: [], total };

  const stored = await prisma.prediction.findMany({
    where: { sessionId: { in: logs.map((l) => l.sessionId) } },
    orderBy: { id: 'asc' },
  });
  const storedBy = new Map(stored.map((p) => [p.sessionId, p]));

  const sessions = [];
  for (const log of logs) {
    const { liters, source } = await referenceLiters(log, storedBy.get(log.sessionId));
    const oilKg = Number(log.beratMinyakTotal) || 0;
    const ratio = liters && liters > 0 ? (oilKg * OIL_L_PER_KG) / liters : null;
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
