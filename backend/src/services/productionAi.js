import { prisma } from '../lib/prisma.js';
import { aiContract, predictQualityScore, predictYieldReference } from './aiEngine.js';
import { buildQualityHistory } from './qualityHistory.js';
import { auditedReferenceAt, oilFactor, performanceScore } from './outputReference.js';
import { hitungAlert, statusDariAlert, DEFAULT_SETPOINTS } from '../lib/thresholds.js';
import { evaluateMonthlyHealth, currentMonthKey } from './monthlyHealth.js';

function validBand(band, fallback) {
  const low = Number(band?.bawah);
  const high = Number(band?.atas);
  if (Number.isFinite(low) && Number.isFinite(high) && high > low) return { bawah: low, atas: high };
  return { ...fallback };
}

export async function upsertPrediction({
  sessionId,
  actualYield,
  inputKg,
  outputKg,
  elapsedMs,
  pyroAvg,
  furnaceAvg,
  pyroBand = DEFAULT_SETPOINTS.pirolisis,
  furnaceBand = DEFAULT_SETPOINTS.tungku,
  yieldRefLPerKg = null,
  expectedOilL = null,
  qualityScore = null,
  historyBefore = null,
  sessionAt = null,
} = {}) {
  const pBand = validBand(pyroBand, DEFAULT_SETPOINTS.pirolisis);
  const fBand = validBand(furnaceBand, DEFAULT_SETPOINTS.tungku);
  let refLPerKg = Number.isFinite(Number(yieldRefLPerKg)) ? Number(yieldRefLPerKg) : null;
  let oilL = Number.isFinite(Number(expectedOilL)) ? Number(expectedOilL) : null;
  let quality = Number.isFinite(Number(qualityScore)) ? Number(qualityScore) : null;
  let engine = 'live';

  // Referensi hasil sehat (L/kg) dihitung ulang bila belum dipasok pemanggil.
  if (refLPerKg == null) {
    const ref = await predictYieldReference({
      inputKg,
      wasteKg: 0,
      pyroC: pyroAvg,
      furnaceC: furnaceAvg,
      pyroBand: pBand,
      furnaceBand: fBand,
      elapsedMs,
      pyroTrendCPerMin: 0,
    });
    refLPerKg = ref.refLPerKg;
    oilL = ref.expectedOilL;
    engine = ref.engine;
  }

  // Skor performa memakai riwayat lima sesi yang selesai SEBELUM sesi ini.
  if (quality == null) {
    const history = await buildQualityHistory({ before: historyBefore, excludeSessionId: sessionId });
    const q = await predictQualityScore({
      inputKg,
      pyroC: pyroAvg,
      furnaceC: furnaceAvg,
      pyroBand: pBand,
      furnaceBand: fBand,
      history,
    });
    quality = q.score;
    if (engine === 'live') engine = q.engine;
  }

  // Acuan yang DITETAPKAN tim mengalahkan acuan model (laporan, Saran butir 2).
  const audited = await auditedReferenceAt(sessionAt || new Date());
  const inputKgNum = Number(inputKg) || 0;
  let referenceOilL = oilL;
  let referenceSource = oilL == null ? null : 'model';
  if (audited && inputKgNum > 0) {
    referenceOilL = Number(audited.valuePerKg) * inputKgNum;
    referenceSource = 'audited';
  }

  // Skor performa TERUKUR terhadap acuan yang dipakai (laporan: 100 x min(1, aktual/acuan)).
  const oilKg = Number(outputKg);
  const ratio = referenceOilL > 0 && Number.isFinite(oilKg) ? (oilKg * oilFactor()) / referenceOilL : null;

  const existing = await prisma.prediction.findFirst({ where: { sessionId }, orderBy: { id: 'desc' } });
  const data = {
    actualYield: Number(actualYield),
    yieldRefLPerKg: refLPerKg,
    expectedOilL: oilL,
    qualityScore: quality,
    outputRatio: ratio == null ? null : Number(ratio.toFixed(4)),
    actualPerformanceScore: performanceScore(ratio),
    aiContract: aiContract(),
  };
  // Acuan yang dipakai ikut disimpan pada sesi agar dapat diaudit ulang.
  if (referenceOilL != null) {
    await prisma.productionLog.updateMany({
      where: { sessionId },
      data: { referenceOilL: Number(referenceOilL.toFixed(3)), referenceSource },
    });
  }
  const row = existing
    ? await prisma.prediction.update({ where: { id: existing.id }, data })
    : await prisma.prediction.create({ data: { sessionId, ...data } });
  return { row, engine };
}

export async function upsertSessionHealth({
  sessionId,
  pyroAvg,
  furnaceAvg,
  pyroBand = DEFAULT_SETPOINTS.pirolisis,
  furnaceBand = DEFAULT_SETPOINTS.tungku,
  gasDetected = false,
} = {}) {
  const setpoint = {
    pirolisis: validBand(pyroBand, DEFAULT_SETPOINTS.pirolisis),
    tungku: validBand(furnaceBand, DEFAULT_SETPOINTS.tungku),
  };
  const alerts = hitungAlert({
    suhuPirolisis: Number(pyroAvg),
    suhuTungku: Number(furnaceAvg),
    statusGas: gasDetected === true,
    statusSistem: 'running',
    setpoint,
  });
  const status = statusDariAlert(alerts);
  const keterangan = alerts.length
    ? alerts.map((a) => a.pesan).join('; ')
    : `Sesi selesai dalam pita aktif: pirolisis ${setpoint.pirolisis.bawah}–${setpoint.pirolisis.atas}°C, tungku ${setpoint.tungku.bawah}–${setpoint.tungku.atas}°C.`;
  const existing = await prisma.healthStatus.findFirst({ where: { sessionId }, orderBy: { id: 'desc' } });
  return existing
    ? prisma.healthStatus.update({ where: { id: existing.id }, data: { status, keterangan } })
    : prisma.healthStatus.create({ data: { sessionId, status, keterangan } });
}

export async function refreshMonthlyHealth(date = new Date()) {
  try {
    return await evaluateMonthlyHealth(currentMonthKey(date));
  } catch (e) {
    console.error('[ai-health] refresh bulanan gagal:', e.message);
    return null;
  }
}
