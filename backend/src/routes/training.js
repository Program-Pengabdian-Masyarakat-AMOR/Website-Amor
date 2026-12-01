import { Router } from 'express';
import { createReadStream, existsSync } from 'fs';
import { resolve } from 'path';
import { allow } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { prisma } from '../lib/prisma.js';
import { getTrainingStatus, runTraining } from '../services/trainingAutomation.js';
import { assessReadiness, exportDataset } from '../services/trainingDataset.js';
import { auditedReferenceAt } from '../services/outputReference.js';
import { createValidation, listValidations, validationSnapshot } from '../services/modelValidation.js';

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

// --- Acuan output yang dapat diaudit (laporan, Saran butir 2) ---
const BASIS = ['mass_kg_per_kg', 'volume_l_per_kg'];

router.get(
  '/output-reference',
  asyncHandler(async (req, res) => {
    const [rows, active] = await Promise.all([
      prisma.outputReference.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }], take: 50 }),
      auditedReferenceAt(new Date()),
    ]);
    res.set('Cache-Control', 'no-store');
    res.json({
      basis_options: BASIS,
      active: active
        ? { id: active.id, value_per_kg: active.valuePerKg, basis: active.basis, effective_from: active.effectiveFrom, note: active.note, created_by: active.createdBy }
        : null,
      rows: rows.map((r) => ({
        id: r.id,
        value_per_kg: r.valuePerKg,
        basis: r.basis,
        effective_from: r.effectiveFrom,
        note: r.note,
        created_by: r.createdBy,
        created_at: r.createdAt,
      })),
    });
  })
);

router.post(
  '/output-reference',
  asyncHandler(async (req, res) => {
    const value = Number(req.body?.value_per_kg);
    const basis = String(req.body?.basis || '').toLowerCase();
    const effectiveFrom = req.body?.effective_from ? new Date(req.body.effective_from) : new Date();
    const note = String(req.body?.note || '').trim();

    if (!Number.isFinite(value) || value <= 0 || value > 10) {
      return res.status(400).json({ message: 'Acuan harus angka lebih dari 0 dan wajar (maksimum 10 per kg).' });
    }
    if (!BASIS.includes(basis)) {
      return res.status(400).json({ message: `Basis harus salah satu dari: ${BASIS.join(', ')}.` });
    }
    if (Number.isNaN(effectiveFrom.getTime())) {
      return res.status(400).json({ message: 'Tanggal berlaku tidak valid.' });
    }
    if (note.length < 10) {
      return res.status(400).json({ message: 'Catatan dasar penetapan acuan wajib diisi (minimal 10 karakter).' });
    }

    const row = await prisma.outputReference.create({
      data: {
        valuePerKg: value,
        basis,
        effectiveFrom,
        note: note.slice(0, 1000),
        createdBy: req.user?.username || null,
      },
    });
    res.status(201).json({ id: row.id, value_per_kg: row.valuePerKg, basis: row.basis, effective_from: row.effectiveFrom });
  })
);

// --- Validasi lapangan & commissioning keselamatan (laporan, Saran butir 4) ---
router.get(
  '/validation',
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ snapshot: validationSnapshot(), rows: await listValidations({ contract: req.query.contract || null }) });
  })
);

router.post(
  '/validation',
  asyncHandler(async (req, res) => {
    try {
      res.status(201).json(await createValidation(req.body, req.user?.username || null));
    } catch (e) {
      res.status(e.status === 400 ? 400 : 500).json({ message: e.message });
    }
  })
);

const DATASET_FILES = new Set(['yield', 'quality', 'feeder', 'monthly_health', 'monthly_health_calendar']);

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
