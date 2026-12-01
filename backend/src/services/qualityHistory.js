import { prisma } from '../lib/prisma.js';
import {
  DEFAULT_AI_BANDS,
  QUALITY_HISTORY_SCALE,
  QUALITY_HISTORY_WINDOW,
  predictYieldReference,
} from './aiEngine.js';

// Lima fitur riwayat model Quality tidak disertai rumus eksplisit pada manifest/laporan,
// jadi rumus di bawah DITURUNKAN dari keterangan laporan BAB II–III. Lihat
// AI-V2-KONTRAK.md (akar repo) untuk dasar tiap keputusan dan batasannya.
//
//   volume acuan sesi  = refLPerKg (model yield) × massa input          [laporan: "nilai referensi
//                        tersebut dapat dikalikan dengan massa input"]
//   output_ratio       = volume minyak aktual ÷ volume acuan
//   last_output_ratio  = output_ratio batch terakhir yang sudah selesai
//   rolling_*          = rata-rata / koefisien variasi output_ratio pada jendela 5 sesi
//   decline_streak     = rentetan sesi terbaru dengan output_ratio di bawah acuan (< 1)
//   history_count_norm = jumlah batch historis ÷ 20, dibatasi maksimum 1
//
// Catatan satuan: database menyimpan minyak dalam kilogram, sedangkan model memberi
// acuan dalam liter. AI_OIL_L_PER_KG menjembatani keduanya dan WAJIB dikalibrasi dengan
// pengukuran nyata; nilai bawaan 1,0 memperlakukan 1 kg minyak sebagai 1 liter.
const OIL_L_PER_KG = Math.max(0.1, Number(process.env.AI_OIL_L_PER_KG) || 1);
const DECLINE_RATIO_THRESHOLD = 1;

const EMPTY = {
  lastOutputRatio: 0,
  rollingOutputRatio: 0,
  rollingOutputCv: 0,
  declineStreakNorm: 0,
  historyCountNorm: 0,
  sessions: 0,
  ratios: [],
  engine: 'empty',
};

function bandOf(low, high, fallback) {
  const b = Number(low);
  const a = Number(high);
  return Number.isFinite(b) && Number.isFinite(a) && a > b ? { bawah: b, atas: a } : { ...fallback };
}

/** Rasio output aktual terhadap acuan model yield untuk satu sesi yang sudah selesai. */
async function outputRatio(log) {
  const inputKg = Number(log.beratSampahTotal) || 0;
  const oilKg = Number(log.beratMinyakTotal) || 0;
  if (inputKg <= 0) return null;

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

  if (ref.expectedOilL == null || ref.expectedOilL <= 0) return null;
  return (oilKg * OIL_L_PER_KG) / ref.expectedOilL;
}

/**
 * Ringkasan riwayat untuk fitur Quality.
 * `before` membatasi riwayat ke sesi yang selesai SEBELUM waktu itu, dan
 * `excludeSessionId` menjaga sesi target tidak ikut terhitung.
 */
export async function buildQualityHistory({ before = null, excludeSessionId = null } = {}) {
  const where = {
    ...(before && { createdAt: { lt: before instanceof Date ? before : new Date(before) } }),
    ...(excludeSessionId && { sessionId: { not: excludeSessionId } }),
  };

  const [logs, total] = await Promise.all([
    prisma.productionLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: QUALITY_HISTORY_WINDOW,
    }),
    prisma.productionLog.count({ where }),
  ]);

  if (logs.length === 0) return { ...EMPTY };

  // Urutan: terbaru lebih dulu, sesuai kebutuhan last_output_ratio & decline streak.
  const ratios = [];
  for (const log of logs) {
    const r = await outputRatio(log);
    if (r != null && Number.isFinite(r)) ratios.push(r);
  }
  if (ratios.length === 0) {
    return { ...EMPTY, sessions: logs.length, historyCountNorm: Math.min(1, total / QUALITY_HISTORY_SCALE), engine: 'no-reference' };
  }

  const mean = ratios.reduce((a, r) => a + r, 0) / ratios.length;
  const variance = ratios.reduce((a, r) => a + (r - mean) ** 2, 0) / ratios.length;
  const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;

  let streak = 0;
  for (const r of ratios) {
    if (r < DECLINE_RATIO_THRESHOLD) streak += 1;
    else break;
  }

  return {
    lastOutputRatio: ratios[0],
    rollingOutputRatio: mean,
    rollingOutputCv: cv,
    declineStreakNorm: Math.min(1, streak / QUALITY_HISTORY_WINDOW),
    historyCountNorm: Math.min(1, total / QUALITY_HISTORY_SCALE),
    sessions: ratios.length,
    ratios: ratios.map((r) => Number(r.toFixed(4))),
    engine: 'onnx',
  };
}

export const QUALITY_HISTORY_CONSTANTS = {
  window: QUALITY_HISTORY_WINDOW,
  history_scale: QUALITY_HISTORY_SCALE,
  decline_ratio_threshold: DECLINE_RATIO_THRESHOLD,
  oil_l_per_kg: OIL_L_PER_KG,
};
