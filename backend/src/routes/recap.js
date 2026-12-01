import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { allow } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { feederMovementDTO, healthDTO, productionDTO } from '../lib/serializers.js';
import { filterTanggal } from '../lib/dateRange.js';

const router = Router();

router.use(allow('admin'));

const ORDER = [{ createdAt: 'desc' }, { id: 'desc' }];

const JENIS = {
  // Sesi produksi + prediksi yield AI + status health per sesi.
  production: async (where) => {
    const logs = await prisma.productionLog.findMany({ where, orderBy: ORDER });
    const sessionIds = logs.map((l) => l.sessionId);
    const predBy = new Map();
    const healthBy = new Map();
    // Pecah lookup relasi agar ekspor besar tidak melampaui batas parameter SQLite.
    for (let offset = 0; offset < sessionIds.length; offset += 500) {
      const ids = sessionIds.slice(offset, offset + 500);
      const [preds, healths] = await Promise.all([
        prisma.prediction.findMany({ where: { sessionId: { in: ids } }, orderBy: { id: 'asc' } }),
        prisma.healthStatus.findMany({ where: { sessionId: { in: ids } }, orderBy: { id: 'asc' } }),
      ]);
      for (const p of preds) predBy.set(p.sessionId, p);
      for (const h of healths) healthBy.set(h.sessionId, h);
    }
    return logs.map((l) => ({
      ...productionDTO(l),
      predicted_yield: predBy.get(l.sessionId)?.predictedYield ?? null,
      actual_yield: predBy.get(l.sessionId)?.actualYield ?? null,
      yield_ref_l_per_kg: predBy.get(l.sessionId)?.yieldRefLPerKg ?? null,
      expected_oil_l: predBy.get(l.sessionId)?.expectedOilL ?? null,
      quality_score: predBy.get(l.sessionId)?.qualityScore ?? null,
      actual_performance_score: predBy.get(l.sessionId)?.actualPerformanceScore ?? null,
      output_ratio: predBy.get(l.sessionId)?.outputRatio ?? null,
      ai_contract: predBy.get(l.sessionId)?.aiContract ?? null,
      health_status: healthBy.get(l.sessionId)?.status ?? null,
      health_description: healthBy.get(l.sessionId)?.keterangan ?? null,
    }));
  },
  health: async (where) =>
    (await prisma.healthStatus.findMany({ where, orderBy: ORDER })).map(healthDTO),
  feeder: async (where) =>
    (await prisma.feederMovement.findMany({ where, orderBy: ORDER })).map(feederMovementDTO),
};

// GET /api/recap/:jenis?dari=YYYY-MM-DD&sampai=YYYY-MM-DD → { jenis, dari, sampai, total, rows }
router.get(
  '/:jenis',
  asyncHandler(async (req, res) => {
    const ambil = Object.hasOwn(JENIS, req.params.jenis) && JENIS[req.params.jenis];
    if (!ambil) return res.status(404).json({ message: 'Jenis rekap tidak dikenal.' });
    const rows = await ambil(filterTanggal(req.query));
    res.json({ jenis: req.params.jenis, dari: req.query.dari || null, sampai: req.query.sampai || null, total: rows.length, rows });
  })
);

export default router;
