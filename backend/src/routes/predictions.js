import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { allow } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { predictionDTO } from '../lib/serializers.js';
import { aiContract, predictQualityScore, predictYieldReference } from '../services/aiEngine.js';
import { buildQualityHistory } from '../services/qualityHistory.js';
import { oilFactor, performanceScore, resolveReference } from '../services/outputReference.js';

const router = Router();

// GET /api/predictions
// Baris kontrak v2 yang belum punya referensi yield / skor performa akan dilengkapi
// dari ProductionLog. Kolom predictedYield (persen, kontrak v1) dibiarkan apa adanya.
router.get(
  '/',
  allow('admin', 'operator'),
  asyncHandler(async (req, res) => {
    const rows = await prisma.prediction.findMany({ orderBy: { id: 'desc' }, take: 20 });

    const missing = rows.filter((row) => row.yieldRefLPerKg == null || row.qualityScore == null || row.actualPerformanceScore == null);
    if (missing.length) {
      const sessionIds = [...new Set(missing.map((row) => row.sessionId))];
      const logs = await prisma.productionLog.findMany({ where: { sessionId: { in: sessionIds } } });
      const logsBySession = new Map(logs.map((log) => [log.sessionId, log]));

      // Berurutan, bukan paralel: tiap riwayat Quality memakai model yield untuk sesi lampau.
      for (const row of missing) {
        const log = logsBySession.get(row.sessionId);
        if (!log) continue;
        const pyroBand = log.pirolisisSetpointBawah != null && log.pirolisisSetpointAtas != null
          ? { bawah: log.pirolisisSetpointBawah, atas: log.pirolisisSetpointAtas }
          : undefined;
        const furnaceBand = log.tungkuSetpointBawah != null && log.tungkuSetpointAtas != null
          ? { bawah: log.tungkuSetpointBawah, atas: log.tungkuSetpointAtas }
          : undefined;
        const pyroC = log.suhuPirolisisFiltered ?? log.suhuPirolisisAvg;
        const furnaceC = log.suhuTungkuFiltered ?? log.suhuTungkuAvg;

        const ref = await predictYieldReference({
          inputKg: log.beratSampahTotal,
          wasteKg: 0,
          pyroC,
          furnaceC,
          pyroBand,
          furnaceBand,
          elapsedMs: log.waktuProsesDetik,
          pyroTrendCPerMin: 0,
        });
        const history = await buildQualityHistory({ before: log.createdAt, excludeSessionId: log.sessionId });
        const quality = await predictQualityScore({
          inputKg: log.beratSampahTotal,
          pyroC,
          furnaceC,
          pyroBand,
          furnaceBand,
          history,
        });

        if (ref.refLPerKg == null && quality.score == null) continue;
        // Skor performa terukur dibandingkan dengan acuan tersimpan (laporan: 100 x min(1, aktual/acuan)).
        // Acuan memakai urutan: tersimpan pada sesi -> audited -> acuan model.
        const resolved = await resolveReference(log, { ...row, expectedOilL: ref.expectedOilL ?? row.expectedOilL });
        const refL = resolved.liters;
        const oilKg = Number(log.beratMinyakTotal);
        const ratio = refL > 0 && Number.isFinite(oilKg) ? (oilKg * oilFactor()) / refL : null;
        const data = {
          yieldRefLPerKg: ref.refLPerKg,
          expectedOilL: ref.expectedOilL,
          qualityScore: quality.score,
          outputRatio: ratio == null ? null : Number(ratio.toFixed(4)),
          actualPerformanceScore: performanceScore(ratio),
          aiContract: aiContract(),
        };
        await prisma.prediction.update({ where: { id: row.id }, data });
        Object.assign(row, data);
      }
    }

    res.json(rows.map(predictionDTO));
  })
);

export default router;
