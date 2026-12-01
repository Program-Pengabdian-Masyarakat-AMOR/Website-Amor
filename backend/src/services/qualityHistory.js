import {
  DECLINE_RATIO_THRESHOLD,
  HISTORY_SCALE,
  HISTORY_WINDOW,
  loadSessionsWithRatio,
  outputReferenceConstants,
  summarizeRatios,
} from './outputReference.js';

// Lima fitur riwayat model Quality (laporan Tabel 2.2):
//   last_output_ratio    = rasio aktual ÷ acuan pada batch terakhir yang selesai
//   rolling_output_ratio = rata-rata rasio pada lima batch terdahulu
//   rolling_output_cv    = koefisien variasi rasio pada lima batch terdahulu
//   decline_streak_norm  = rentetan hasil di bawah ambang acuan (0,85) ÷ jendela
//   history_count_norm   = jumlah batch historis ÷ 20, maksimum 1
//
// Rasio memakai acuan TERSIMPAN tiap sesi (lihat services/outputReference.js),
// dan hanya batch yang selesai sebelum sesi target yang dihitung.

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

/**
 * Ringkasan riwayat untuk fitur Quality.
 * `before` membatasi riwayat ke sesi yang selesai SEBELUM waktu itu, dan
 * `excludeSessionId` menjaga sesi target tidak ikut terhitung.
 */
export async function buildQualityHistory({ before = null, excludeSessionId = null } = {}) {
  const { sessions, total } = await loadSessionsWithRatio({ before, excludeSessionId, take: HISTORY_WINDOW });
  if (sessions.length === 0) return { ...EMPTY };

  const historyCountNorm = Math.min(1, total / HISTORY_SCALE);
  const stat = summarizeRatios(sessions);
  if (stat.count === 0) {
    return { ...EMPTY, sessions: sessions.length, historyCountNorm, engine: 'no-reference' };
  }

  return {
    lastOutputRatio: stat.last,
    rollingOutputRatio: stat.mean,
    rollingOutputCv: stat.cv,
    declineStreakNorm: Math.min(1, stat.declineStreak / HISTORY_WINDOW),
    historyCountNorm,
    sessions: stat.count,
    ratios: sessions.map((s) => (s.ratio == null ? null : Number(s.ratio.toFixed(4)))),
    reference_sources: sessions.map((s) => s.referenceSource),
    decline_threshold: DECLINE_RATIO_THRESHOLD,
    engine: 'onnx',
  };
}

export const QUALITY_HISTORY_CONSTANTS = outputReferenceConstants();
export { outputReferenceConstants };
