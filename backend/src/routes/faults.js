import { Router } from 'express';
import { allow } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import {
  FAULT_CATEGORIES,
  FAULT_SEVERITIES,
  createFault,
  deleteFault,
  listFaults,
} from '../services/machineFaults.js';

const router = Router();

// Riwayat gangguan mesin dicatat operator di lapangan dan ditinjau admin
// (laporan, Saran butir 1). Management tidak terlibat.

// GET /api/faults?limit=100
router.get(
  '/',
  allow('admin', 'operator'),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      categories: FAULT_CATEGORIES,
      severities: FAULT_SEVERITIES,
      rows: await listFaults({ limit: req.query.limit }),
    });
  })
);

// POST /api/faults
router.post(
  '/',
  allow('admin', 'operator'),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createFault(req.body, req.user?.username || null));
  })
);

// DELETE /api/faults/:id — hanya admin, untuk membersihkan salah catat.
router.delete(
  '/:id',
  allow('admin'),
  asyncHandler(async (req, res) => {
    res.json(await deleteFault(req.params.id));
  })
);

export default router;
