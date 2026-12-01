import { Router } from 'express';
import { createReadStream, existsSync } from 'fs';
import { resolve } from 'path';
import { allow } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { getTrainingStatus, runTraining } from '../services/trainingAutomation.js';
import { assessReadiness, exportDataset } from '../services/trainingDataset.js';

const router = Router();

router.use(allow('admin'));

// GET /api/training/status → kesiapan data, konfigurasi, dan riwayat run
router.get(
  '/status',
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await getTrainingStatus());
  })
);

// GET /api/training/readiness → hanya pemeriksaan data (lebih ringan)
router.get(
  '/readiness',
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await assessReadiness());
  })
);

// POST /api/training/run → jalankan satu siklus training automation
router.post(
  '/run',
  asyncHandler(async (req, res) => {
    try {
      const result = await runTraining({ trigger: 'manual', actor: req.user?.username || null });
      res.json(result);
    } catch (e) {
      res.status(e.status === 409 ? 409 : 400).json({ message: e.message });
    }
  })
);

// POST /api/training/dataset → ekspor dataset tanpa melatih
router.post(
  '/dataset',
  asyncHandler(async (req, res) => {
    const outDir = resolve(
      process.env.TRAINING_WORK_DIR || resolve(process.cwd(), '.training'),
      `dataset-${new Date().toISOString().replace(/[:.]/g, '-')}`
    );
    const { meta } = await exportDataset(outDir);
    res.json({ dir: outDir, meta });
  })
);

const DATASET_FILES = new Set(['yield', 'quality', 'feeder', 'monthly_health']);

// GET /api/training/dataset/:jenis.csv?dir=... → unduh berkas dataset yang sudah diekspor
router.get(
  '/dataset/:jenis',
  asyncHandler(async (req, res) => {
    const jenis = String(req.params.jenis).replace(/\.csv$/, '');
    if (!DATASET_FILES.has(jenis)) return res.status(404).json({ message: 'Jenis dataset tidak dikenal.' });

    const workDir = resolve(process.env.TRAINING_WORK_DIR || resolve(process.cwd(), '.training'));
    const dir = resolve(workDir, String(req.query.dir || ''));
    // Cegah path traversal: hanya folder di dalam work dir yang boleh dibaca.
    if (!dir.startsWith(workDir)) return res.status(400).json({ message: 'Direktori dataset tidak valid.' });

    const file = resolve(dir, `${jenis}.csv`);
    if (!file.startsWith(workDir) || !existsSync(file)) {
      return res.status(404).json({ message: 'Berkas dataset tidak ditemukan. Ekspor dataset terlebih dahulu.' });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="amor-training-${jenis}.csv"`);
    createReadStream(file).pipe(res);
  })
);

export default router;
