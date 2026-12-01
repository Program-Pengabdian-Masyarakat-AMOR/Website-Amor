import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { cp, mkdir, readFile, readdir } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { prisma } from '../lib/prisma.js';
import { AI_MODEL_KINDS, aiContract, getAiEngineStatus, reloadAiModels } from './aiEngine.js';
import { FEATURES, assessReadiness, exportDataset, minRows } from './trainingDataset.js';

// Training automation: mengotomatiskan SEMUA yang bisa diotomatiskan dengan jujur —
// ekspor dataset dari data nyata, gerbang kesiapan data, pemanggilan trainer,
// validasi artifact terhadap kontrak fitur, dan promosi model dengan backup.
//
// Yang TIDAK dilakukan di sini: melatih model itu sendiri. Pelatihan dijalankan oleh
// skrip Python (bawaan: ai/train.py) agar algoritma, split, dan metrik tetap satu
// sumber dengan pemilik model. Bila skrip/dependensinya tidak ada, run berakhir
// 'failed' dengan instruksi — tidak ada model tiruan yang dibuat.

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const repoRoot = resolve(backendRoot, '..');

const MODEL_FILES = {
  yield: 'yield_predictor.onnx',
  quality: 'quality_predictor.onnx',
  feeder: 'feeder_policy_v21.onnx',
  monthly_health: 'monthly_health.onnx',
};
// Kunci manifest memakai snake_case, sedangkan engine memakai camelCase untuk monthlyHealth.
const ENGINE_KIND = { yield: 'yield', quality: 'quality', feeder: 'feeder', monthly_health: 'monthlyHealth' };

const config = () => ({
  modelDir: process.env.AI_MODEL_DIR ? resolve(process.env.AI_MODEL_DIR) : resolve(backendRoot, 'models'),
  workDir: resolve(process.env.TRAINING_WORK_DIR || resolve(backendRoot, '.training')),
  trainerCmd: process.env.TRAINING_CMD || 'python',
  trainerArgs: process.env.TRAINING_ARGS || resolve(repoRoot, 'ai', 'train.py'),
  timeoutMs: Math.max(60000, Number(process.env.TRAINING_TIMEOUT_MS) || 30 * 60 * 1000),
  autoPromote: String(process.env.TRAINING_AUTO_PROMOTE || '').toLowerCase() === 'true',
  enabled: String(process.env.TRAINING_ENABLED || 'true').toLowerCase() !== 'false',
});

let running = false;

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

async function trainerAvailability() {
  const c = config();
  const script = c.trainerArgs.split(/\s+/)[0];
  const scriptExists = existsSync(script);
  return {
    command: `${c.trainerCmd} ${c.trainerArgs}`,
    script,
    script_exists: scriptExists,
    note: scriptExists
      ? 'Skrip trainer ditemukan. Dependensi Python (scikit-learn, skl2onnx, onnx) diperiksa saat run dijalankan.'
      : 'Skrip trainer tidak ditemukan. Setel TRAINING_CMD/TRAINING_ARGS atau sediakan ai/train.py.',
  };
}

/** Jalankan trainer eksternal; keluaran ditangkap untuk disimpan di riwayat run. */
function runTrainer({ cmd, args, cwd, timeoutMs }) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      done({ code: -1, out, err: `${err}\n[timeout] trainer dihentikan setelah ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => { clearTimeout(timer); done({ code: -1, out, err: `${err}\n${e.message}` }); });
    child.on('close', (code) => { clearTimeout(timer); done({ code, out, err }); });
  });
}

/**
 * Validasi artifact hasil latih SEBELUM dipromosikan:
 * berkas lengkap, manifest terbaca, urutan fitur sesuai kontrak backend, SHA-256 cocok.
 */
async function validateArtifacts(dir) {
  const problems = [];
  const manifestPath = resolve(dir, 'model_manifest.json');
  if (!existsSync(manifestPath)) return { ok: false, problems: ['model_manifest.json tidak ada pada keluaran trainer.'] };

  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (e) {
    return { ok: false, problems: [`model_manifest.json tidak dapat dibaca: ${e.message}`] };
  }

  for (const [key, file] of Object.entries(MODEL_FILES)) {
    const path = resolve(dir, file);
    if (!existsSync(path)) { problems.push(`Berkas model ${file} tidak ada.`); continue; }

    const meta = manifest.models?.[key];
    if (!meta) { problems.push(`Manifest tidak memuat entri model "${key}".`); continue; }

    const expected = FEATURES[key];
    if (JSON.stringify(meta.features) !== JSON.stringify(expected)) {
      problems.push(`Urutan fitur ${key} tidak sesuai kontrak backend.`);
    }
    if (Number(meta.n_features) !== expected.length) {
      problems.push(`Jumlah fitur ${key} seharusnya ${expected.length}, manifest menyebut ${meta.n_features}.`);
    }
    if (meta.onnx_sha256) {
      const sha = createHash('sha256').update(await readFile(path)).digest('hex');
      if (sha !== meta.onnx_sha256) problems.push(`SHA-256 ${file} tidak cocok dengan manifest.`);
    } else {
      problems.push(`Manifest tidak mencantumkan SHA-256 untuk ${file}.`);
    }
  }
  return { ok: problems.length === 0, problems, manifest };
}

/** Salin model aktif ke folder backup, lalu pasang artifact baru. */
async function promote(dir, modelDir) {
  const backupDir = resolve(modelDir, '..', 'models-backup', stamp());
  await mkdir(backupDir, { recursive: true });
  for (const name of await readdir(modelDir)) {
    await cp(resolve(modelDir, name), resolve(backupDir, name), { recursive: true });
  }
  for (const file of [...Object.values(MODEL_FILES), 'model_manifest.json']) {
    const src = resolve(dir, file);
    if (existsSync(src)) await cp(src, resolve(modelDir, file));
  }
  const engine = await reloadAiModels();
  const loaded = AI_MODEL_KINDS.filter((k) => engine.models[k]?.loaded);
  if (loaded.length !== AI_MODEL_KINDS.length) {
    // Gagal dimuat → kembalikan model lama agar layanan tetap memakai artifact yang sahih.
    for (const name of await readdir(backupDir)) {
      await cp(resolve(backupDir, name), resolve(modelDir, name), { recursive: true });
    }
    await reloadAiModels();
    throw new Error(`Model baru gagal dimuat (${loaded.length}/${AI_MODEL_KINDS.length}); model lama dipulihkan dari ${backupDir}.`);
  }
  return { backupDir, engine };
}

export async function getTrainingStatus() {
  const c = config();
  const [readiness, runs, trainer] = await Promise.all([
    assessReadiness(),
    prisma.trainingRun.findMany({ orderBy: { id: 'desc' }, take: 10 }),
    trainerAvailability(),
  ]);
  const engine = getAiEngineStatus();
  return {
    enabled: c.enabled,
    running,
    auto_promote: c.autoPromote,
    minimum_rows: minRows(),
    trainer,
    model_dir: c.modelDir,
    work_dir: c.workDir,
    active_contract: aiContract(),
    active_models: Object.fromEntries(AI_MODEL_KINDS.map((k) => [k, engine.models[k]?.loaded === true])),
    readiness,
    runs: runs.map((r) => ({
      id: r.id,
      started_at: r.startedAt,
      finished_at: r.finishedAt,
      status: r.status,
      trigger: r.trigger,
      actor: r.actor,
      rows: r.rows,
      promoted: r.promoted,
      contract: r.contract,
      message: r.message,
      metrics: r.metrics ? safeJson(r.metrics) : null,
    })),
  };
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/**
 * Satu siklus training automation.
 * Status akhir: 'blocked' (data belum cukup), 'failed' (trainer/validasi gagal),
 * atau 'success'. Promosi hanya terjadi bila TRAINING_AUTO_PROMOTE=true.
 */
export async function runTraining({ trigger = 'manual', actor = null } = {}) {
  const c = config();
  if (!c.enabled) {
    const err = new Error('Training automation dimatikan (TRAINING_ENABLED=false).');
    err.status = 409;
    throw err;
  }
  if (running) {
    const err = new Error('Masih ada proses training yang berjalan.');
    err.status = 409;
    throw err;
  }
  running = true;

  const run = await prisma.trainingRun.create({
    data: { status: 'running', trigger, actor, contract: aiContract() },
  });

  const finish = async (status, { message, metrics, rows = 0, datasetDir = null, promoted = false }) => {
    running = false;
    const row = await prisma.trainingRun.update({
      where: { id: run.id },
      data: {
        status,
        message: message ? String(message).slice(0, 4000) : null,
        metrics: metrics ? JSON.stringify(metrics).slice(0, 20000) : null,
        rows,
        datasetDir,
        promoted,
        finishedAt: new Date(),
      },
    });
    return { run: row, status, message, metrics, promoted };
  };

  try {
    // 1. Ekspor dataset dari data produksi nyata.
    const datasetDir = resolve(c.workDir, `dataset-${stamp()}`);
    const { meta, readiness } = await exportDataset(datasetDir);
    const totalRows = Object.values(meta.files).reduce((a, f) => a + f.labeled, 0);

    // 2. Gerbang kesiapan data — pelatihan tidak dipaksa pada data yang belum cukup.
    if (!readiness.ready) {
      const kurang = Object.entries(readiness.models)
        .map(([k, m]) => `${k} ${m.labeled}/${m.minimum}`)
        .join(', ');
      return await finish('blocked', {
        message: `Data belum cukup untuk melatih model (${kurang}). Dataset tetap diekspor untuk ditinjau.`,
        metrics: { readiness: readiness.models, gaps: meta.gaps },
        rows: totalRows,
        datasetDir,
      });
    }

    // 3. Jalankan trainer eksternal.
    const outDir = resolve(c.workDir, `artifacts-${stamp()}`);
    await mkdir(outDir, { recursive: true });
    const args = [...c.trainerArgs.split(/\s+/), '--dataset', datasetDir, '--out', outDir, '--current', c.modelDir];
    const result = await runTrainer({ cmd: c.trainerCmd, args, cwd: repoRoot, timeoutMs: c.timeoutMs });
    if (result.code !== 0) {
      return await finish('failed', {
        message: `Trainer gagal (exit ${result.code}). ${(result.err || result.out || '').trim().slice(-1200)}`,
        metrics: { readiness: readiness.models, trainer_stdout: result.out.slice(-4000) },
        rows: totalRows,
        datasetDir,
      });
    }

    // 4. Validasi artifact terhadap kontrak backend.
    const validation = await validateArtifacts(outDir);
    if (!validation.ok) {
      return await finish('failed', {
        message: `Artifact hasil latih ditolak: ${validation.problems.join(' ')}`,
        metrics: { readiness: readiness.models, problems: validation.problems },
        rows: totalRows,
        datasetDir,
      });
    }

    const metrics = {
      readiness: readiness.models,
      gaps: meta.gaps,
      artifacts_dir: outDir,
      new_contract: validation.manifest.contract || null,
      model_metrics: Object.fromEntries(
        Object.keys(MODEL_FILES).map((k) => [k, validation.manifest.models?.[k]?.benchmark_metrics?.test ?? null])
      ),
    };

    // 5. Promosi hanya bila diizinkan secara sadar.
    if (!c.autoPromote) {
      return await finish('success', {
        message: `Pelatihan selesai dan artifact lolos validasi. Promosi ditahan karena TRAINING_AUTO_PROMOTE belum true. Artifact: ${outDir}`,
        metrics,
        rows: totalRows,
        datasetDir,
      });
    }

    const { backupDir } = await promote(outDir, c.modelDir);
    return await finish('success', {
      message: `Model baru dipromosikan. Model lama dibackup di ${backupDir}.`,
      metrics: { ...metrics, backup_dir: backupDir },
      rows: totalRows,
      datasetDir,
      promoted: true,
    });
  } catch (e) {
    return await finish('failed', { message: e.message });
  } finally {
    running = false;
  }
}

export { MODEL_FILES, ENGINE_KIND };
