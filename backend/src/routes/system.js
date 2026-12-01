import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { allow } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/error.js';
import { getBridgeStatus, getLatestTelemetry } from '../services/firebaseBridge.js';
import { getAiEngineStatus } from '../services/aiEngine.js';
import { getFeederAutomationStatus } from '../services/feederAutomation.js';
import { connectionMonitor, MONITORING_STALE_AFTER_S } from '../services/systemConnections.js';

const router = Router();
const serverStartedAt = new Date();

// Data Firebase dianggap "basi" bila node monitoring tidak berubah selama ini (detik).
const STALE_AFTER_S = MONITORING_STALE_AFTER_S;

// Operator hanya menerima ringkasan koneksi; statistik akun dan detail server tetap khusus admin.
router.get('/connections', allow('admin', 'operator'), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await connectionMonitor.refresh());
}));

router.get('/connection-logs', allow('admin'), asyncHandler(async (req, res) => {
  const { component, before } = req.query;
  if (component && !['backend', 'firebase', 'database', 'telemetry'].includes(component)) {
    return res.status(400).json({ message: 'Komponen tidak dikenal.' });
  }
  if (before && (typeof before !== 'string' || !/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)) || Number(before) > 2147483647)) {
    return res.status(400).json({ message: 'Cursor log tidak valid.' });
  }
  const rows = await prisma.systemConnectionLog.findMany({
    where: { ...(component && { component }), ...(before && { id: { lt: Number(before) } }) },
    orderBy: { id: 'desc' },
    take: 26,
  });
  const hasMore = rows.length > 25;
  const page = rows.slice(0, 25);
  res.set('Cache-Control', 'no-store');
  res.json({ rows: page.map((r) => ({ id: r.id, component: r.component, status: r.status, message: r.message, created_at: r.createdAt })),
    next_cursor: hasMore ? page.at(-1).id : null });
}));

async function databaseStatus() {
  const t0 = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    const [production, health, feeder, members, users, lastProduction] = await Promise.all([
      prisma.productionLog.count(),
      prisma.healthStatus.count(),
      prisma.feederMovement.count(),
      prisma.member.count(),
      prisma.user.count(),
      prisma.productionLog.findFirst({ orderBy: { createdAt: 'desc' }, select: { sessionId: true, createdAt: true } }),
    ]);
    return {
      ok: true,
      latency_ms: Date.now() - t0,
      counts: { production, health, feeder, members, users },
      last_production: lastProduction ? { session_id: lastProduction.sessionId, created_at: lastProduction.createdAt } : null,
    };
  } catch (e) {
    return { ok: false, latency_ms: Date.now() - t0, error: e.message };
  }
}

function aiSummary() {
  const engine = getAiEngineStatus();
  const feeder = getFeederAutomationStatus();
  return {
    runtime: engine.runtime,
    runtime_failure: engine.runtimeFailure,
    // Kontrak + status rilis model ikut dikirim agar UI dapat memperingatkan pengguna.
    contract: engine.contract,
    schema_version: engine.schema_version,
    production_ready: engine.production_ready,
    source: engine.source,
    measurement_basis: engine.measurement_basis,
    health_aggregation: engine.health_aggregation,
    models: Object.fromEntries(
      Object.entries(engine.models).map(([k, m]) => [k, {
        loaded: m.loaded,
        failure: m.failure,
        task: m.task,
        features: m.features,
        threshold: m.threshold,
      }])
    ),
    feeder_mode: feeder.mode,
    auto_locked: feeder.auto_locked,
    recommendation: feeder.recommendation,
  };
}

// GET /api/system/status → ringkasan health check sistem (admin)
router.get(
  '/status',
  allow('admin'),
  asyncHandler(async (req, res) => {
    const firebase = getBridgeStatus();
    const database = await databaseStatus();
    const ai = aiSummary();
    const stale = firebase.last_monitoring_age_s == null || firebase.last_monitoring_age_s > STALE_AFTER_S;

    // Diringkas jadi satu status: critical bila DB/Firebase mati, warning bila data basi / AI fallback.
    const issues = [];
    if (!database.ok) issues.push({ level: 'critical', text: 'Database tidak dapat diakses.' });
    if (firebase.mode === 'off') issues.push({ level: 'critical', text: 'Firebase belum dikonfigurasi.' });
    else if (!firebase.connected) issues.push({ level: 'critical', text: 'Koneksi ke Firebase terputus.' });
    if (firebase.mode !== 'off' && stale) {
      issues.push({ level: 'warning', text: `Belum ada data monitoring baru dari Firebase lebih dari ${STALE_AFTER_S} detik.` });
    }
    if (firebase.last_write_error) {
      issues.push({ level: 'warning', text: `Penulisan terakhir ke Firebase gagal: ${firebase.last_write_error}` });
    }
    // Kontrak v2 tidak punya fallback numerik: runtime mati = prediksi AI hilang.
    if (ai.runtime !== 'onnxruntime-node') {
      issues.push({ level: 'warning', text: 'ONNX Runtime tidak aktif — prediksi AI tidak tersedia.' });
    }
    const modelGagal = Object.entries(ai.models).filter(([, m]) => !m.loaded).map(([k]) => k);
    if (ai.runtime === 'onnxruntime-node' && modelGagal.length) {
      issues.push({ level: 'warning', text: `Model AI belum dimuat: ${modelGagal.join(', ')}.` });
    }
    // Status rilis model adalah informasi tetap, bukan gangguan: jangan sampai
    // menahan kondisi keseluruhan di "warning" terus-menerus.
    if (ai.production_ready === false) {
      issues.push({ level: 'info', text: 'Model AI masih benchmark sintetis (belum divalidasi pada mesin) — baca angkanya sebagai perkiraan.' });
    }
    if (ai.measurement_basis?.needs_calibration) {
      issues.push({ level: 'info', text: 'Satuan hasil minyak belum dikalibrasi (kg dianggap setara liter) — skor performa prediksi masih kasar.' });
    }
    if (ai.auto_locked === false) {
      issues.push({ level: 'warning', text: 'Mode AUTO feeder terbuka — model dapat menggerakkan aktuator.' });
    }
    const overall = issues.some((i) => i.level === 'critical')
      ? 'critical'
      : issues.some((i) => i.level === 'warning') ? 'warning' : 'normal';

    res.json({
      overall,
      issues,
      checked_at: new Date().toISOString(),
      server: {
        started_at: serverStartedAt.toISOString(),
        uptime_s: Math.round(process.uptime()),
        node: process.version,
        env: process.env.NODE_ENV || 'development',
        memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      },
      firebase: { ...firebase, stale, stale_after_s: STALE_AFTER_S },
      database,
      ai,
      telemetry: getLatestTelemetry(),
    });
  })
);

export default router;
