import { bandCenter, decisionThreshold, scoreFeeder } from './aiEngine.js';
import { requireValidated, validationSnapshot } from './modelValidation.js';

const VALID_MODES = new Set(['off', 'observe', 'auto']);

// Kontrak AI v2 memposisikan model feeder sebagai DECISION SUPPORT untuk operator:
// keluaran model tidak boleh menggerakkan aktuator sebelum divalidasi pada mesin nyata
// (lihat laporan BAB III, "Sistem tidak memiliki mekanisme pemberian perintah aktuator
// secara langsung" dan manifest production_ready: false).
// AUTO karena itu TERKUNCI, kecuali tim membukanya sadar lewat AI_FEEDER_ALLOW_AUTO=true.
// AUTO butuh DUA hal: izin operasional (env) dan bukti validasi lapangan + commissioning
// keselamatan yang tercatat untuk kontrak model aktif (laporan, Saran butir 4).
const autoAllowedByEnv = String(process.env.AI_FEEDER_ALLOW_AUTO || '').toLowerCase() === 'true';
const ENV_LOCK_REASON =
  'Mode AUTO belum diizinkan operasional. Setel AI_FEEDER_ALLOW_AUTO=true hanya setelah tim '
  + 'memutuskan model boleh menggerakkan aktuator.';
const VALIDATION_LOCK_REASON =
  'Validasi lapangan dan commissioning keselamatan untuk kontrak model aktif belum lengkap. '
  + 'Catat persetujuannya di Dashboard admin → Training Model → Validasi model.';

/** Alasan AUTO terkunci, atau null bila sudah boleh dibuka. */
function autoLockReason() {
  if (!autoAllowedByEnv) return ENV_LOCK_REASON;
  const snapshot = validationSnapshot();
  if (!snapshot.complete) return `${VALIDATION_LOCK_REASON} Belum disetujui: ${snapshot.missing.join(', ')}.`;
  return null;
}

// Empat tingkat rekomendasi sesuai laporan: MONITOR, REVIEW, PRIORITY_REVIEW, INHIBITED.
export const RECOMMENDATION_LEVELS = ['MONITOR', 'REVIEW', 'PRIORITY_REVIEW', 'INHIBITED'];
// Selisih probabilitas di bawah ambang yang masih layak ditinjau operator.
const reviewMargin = Math.min(0.3, Math.max(0.01, Number(process.env.AI_FEEDER_REVIEW_MARGIN) || 0.08));
// Batas umur telemetri agar rekomendasi masih dianggap memakai data terkini.
const telemetryFreshMs = Math.max(5000, Number(process.env.AI_FEEDER_TELEMETRY_FRESH_MS) || 30000);

const requestedMode = VALID_MODES.has(process.env.AI_FEEDER_MODE) ? process.env.AI_FEEDER_MODE : 'observe';
// Mode awal tidak pernah AUTO: pembukaannya harus lewat permintaan eksplisit yang tervalidasi.
let mode = requestedMode === 'auto' ? 'observe' : requestedMode;
const threshold = Number(process.env.AI_FEEDER_THRESHOLD) || decisionThreshold('feeder') || 0.41;
const evalMs = Math.max(1000, Number(process.env.AI_FEEDER_EVAL_MS) || 5000);
const pulseMs = Math.max(500, Number(process.env.AI_FEEDER_PULSE_MS) || 4000);
const cooldownMs = Math.max(1000, Number(process.env.AI_FEEDER_COOLDOWN_MS) || 20000);
const manualOverrideMs = Math.max(1000, Number(process.env.AI_FEEDER_MANUAL_OVERRIDE_MS) || 300000);

// Interlock hardware/commissioning tetap terpisah dari setpoint operator.
const minFurnaceC = Number(process.env.AI_FEEDER_MIN_FURNACE_C) || 550;
const maxFurnaceC = Number(process.env.AI_FEEDER_MAX_FURNACE_C) || 900;
const pyroHighCutoffC = Number(process.env.AI_PYRO_HIGH_CUTOFF_C) || 415;

// Envelope training sintetis. AUTO ditahan bila target berada jauh di luar data model.
const pyroCenterMinC = Number(process.env.AI_PYRO_MODEL_CENTER_MIN_C) || 350;
const pyroCenterMaxC = Number(process.env.AI_PYRO_MODEL_CENTER_MAX_C) || 440;
const furnaceCenterMinC = Number(process.env.AI_FURNACE_MODEL_CENTER_MIN_C) || 700;
const furnaceCenterMaxC = Number(process.env.AI_FURNACE_MODEL_CENTER_MAX_C) || 900;
const maxPyroBandWidthC = Number(process.env.AI_PYRO_MODEL_MAX_BAND_WIDTH_C) || 160;
const maxFurnaceBandWidthC = Number(process.env.AI_FURNACE_MODEL_MAX_BAND_WIDTH_C) || 180;

// Lightweight MPC parameters. These are conservative bootstrap coefficients and MUST
// be commissioned against real machine step-response before production AUTO use.
const mpcHorizonSec = Math.max(5, Number(process.env.AI_MPC_HORIZON_SEC) || 20);
const mpcPyroDropFullPulseC = Math.max(0, Number(process.env.AI_MPC_PYRO_DROP_C) || 3.2);
const mpcFurnaceDropFullPulseC = Math.max(0, Number(process.env.AI_MPC_FURNACE_DROP_C) || 5.0);
const mpcMinImprovement = Math.max(0, Number(process.env.AI_MPC_MIN_IMPROVEMENT) || 0.04);
const trendWindowMs = Math.max(15000, Number(process.env.AI_MPC_TREND_WINDOW_MS) || 60000);

let ioRef = null;
let applyFeeder = null;
let getControl = null;
let lastEvalAt = 0;
let lastMovementAt = 0;
let manualOverrideUntil = 0;
let pulseTimer = null;
let aiPulseActive = false;
let lastDecision = null;
let modeChangedAt = new Date().toISOString();
let evaluating = false;
let trendHistory = [];

const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));

export function initFeederAutomation({ io, apply, readControl }) {
  ioRef = io;
  applyFeeder = apply;
  getControl = readControl;
  console.log(
    `[ai-feeder] mode=${mode}, threshold=${threshold}, pulse<=${pulseMs}ms, cooldown=${cooldownMs}ms, MPC=${mpcHorizonSec}s, `
    + `auto=${autoAllowedByEnv ? 'diizinkan env' : 'TERKUNCI'}`
  );
  if (requestedMode === 'auto') {
    console.warn('[ai-feeder] AI_FEEDER_MODE=auto diturunkan ke observe; AUTO hanya boleh dibuka lewat permintaan tervalidasi.');
  }
}

export async function setFeederAutomationMode(next) {
  const clean = String(next || '').toLowerCase();
  if (!VALID_MODES.has(clean)) throw new Error('Mode feeder harus off, observe, atau auto.');
  if (clean === 'auto') {
    if (!autoAllowedByEnv) {
      const err = new Error(`AUTO terkunci. ${ENV_LOCK_REASON}`);
      err.status = 423; // Locked
      throw err;
    }
    const gate = await requireValidated();
    if (!gate.ok) {
      const err = new Error(`AUTO terkunci. ${VALIDATION_LOCK_REASON} Belum disetujui: ${gate.missing.join(', ')}.`);
      err.status = 423;
      throw err;
    }
  }
  const previousMode = mode;
  mode = clean;
  modeChangedAt = new Date().toISOString();

  // Masuk AUTO selalu dimulai dari state feeder OFF yang diketahui.
  if (mode === 'auto' && previousMode !== 'auto') {
    manualOverrideUntil = 0;
    const control = getControl?.();
    const calibrationIssue = setpointCalibrationIssue(control);
    if (calibrationIssue) {
      mode = 'observe';
      modeChangedAt = new Date().toISOString();
      throw new Error(`AUTO ditolak: ${calibrationIssue}. Gunakan OBSERVE atau ubah setpoint ke envelope model.`);
    }
    if (control?.feeder) {
      if (pulseTimer) clearTimeout(pulseTimer);
      pulseTimer = null;
      aiPulseActive = false;
      await move(false, { source: 'interlock', reason: `arming auto ${previousMode} -> auto: baseline feeder OFF` });
    }
  }

  // Keluar dari AUTO saat pulse AI aktif harus mematikan feeder secara eksplisit.
  if (mode !== 'auto' && aiPulseActive) {
    if (pulseTimer) clearTimeout(pulseTimer);
    pulseTimer = null;
    aiPulseActive = false;
    await move(false, { source: 'ai', reason: `mode feeder ${previousMode} -> ${mode}` });
  }
  const status = getFeederAutomationStatus();
  if (ioRef) ioRef.to('telemetry').emit('ai-feeder-mode', status);
  return status;
}

export function registerManualFeederOverride() {
  manualOverrideUntil = Date.now() + manualOverrideMs;
}

function setpointCalibrationIssue(control) {
  const p = control?.pirolisis;
  const f = control?.tungku;
  if (!p || !f) return 'setpoint belum tersedia';
  const pLow = Number(p.bawah); const pHigh = Number(p.atas);
  const fLow = Number(f.bawah); const fHigh = Number(f.atas);
  if (![pLow, pHigh, fLow, fHigh].every(Number.isFinite) || pHigh <= pLow || fHigh <= fLow) return 'setpoint tidak valid';
  const pCenter = (pLow + pHigh) / 2;
  const fCenter = (fLow + fHigh) / 2;
  if (pCenter < pyroCenterMinC || pCenter > pyroCenterMaxC) return `target tengah pirolisis ${pCenter.toFixed(0)}°C di luar envelope ${pyroCenterMinC}–${pyroCenterMaxC}°C`;
  if (pCenter >= pyroHighCutoffC) return `target tengah pirolisis ${pCenter.toFixed(0)}°C harus di bawah hard cutoff ${pyroHighCutoffC}°C agar AUTO dapat mengontrol feeder dengan aman`;
  if (fCenter < furnaceCenterMinC || fCenter > furnaceCenterMaxC) return `target tengah tungku ${fCenter.toFixed(0)}°C di luar envelope ${furnaceCenterMinC}–${furnaceCenterMaxC}°C`;
  if (pHigh - pLow > maxPyroBandWidthC) return `lebar pita pirolisis ${(pHigh - pLow).toFixed(0)}°C melebihi envelope ${maxPyroBandWidthC}°C`;
  if (fHigh - fLow > maxFurnaceBandWidthC) return `lebar pita tungku ${(fHigh - fLow).toFixed(0)}°C melebihi envelope ${maxFurnaceBandWidthC}°C`;
  return null;
}

function safetyInterlock(t, control) {
  if (t.status_gas === true) return 'gas terdeteksi';
  if (t.status_sistem !== 'running') return 'mesin tidak running';
  if (Number(t.suhu_pirolisis) >= pyroHighCutoffC) return `suhu pirolisis >= hard cutoff ${pyroHighCutoffC}°C`;
  if (Number(t.suhu_tungku) >= maxFurnaceC) return `suhu tungku >= ${maxFurnaceC}°C`;
  if (Number(t.suhu_tungku) < minFurnaceC) return `suhu tungku < ${minFurnaceC}°C`;

  const p = control?.pirolisis;
  const f = control?.tungku;
  if (p?.bawah != null && Number(t.suhu_pirolisis) < Number(p.bawah)) return 'suhu pirolisis di bawah setpoint bawah — thermal headroom belum cukup untuk feed';
  if (p?.atas != null && Number(t.suhu_pirolisis) > Number(p.atas)) return 'suhu pirolisis melewati setpoint atas';
  if (f?.bawah != null && Number(t.suhu_tungku) < Number(f.bawah)) return 'suhu tungku di bawah setpoint bawah — feeder ditahan';
  if (f?.atas != null && Number(t.suhu_tungku) > Number(f.atas)) return 'suhu tungku melewati setpoint atas';
  return null;
}

async function move(value, meta) {
  if (!applyFeeder) return;
  const control = getControl?.();
  if (Boolean(control?.feeder) === Boolean(value)) return;
  await applyFeeder(Boolean(value), meta);
  lastMovementAt = Date.now();
}

function emitDecision(decision) {
  const control = getControl?.();
  // Aksi/engine yang menandakan model dilarang merekomendasikan feed.
  const blocked = decision.engine === 'safety'
    || decision.engine === 'guard'
    || decision.engine === 'none'
    || decision.engine === 'unavailable'
    || decision.engine === 'error'
    || ['disabled', 'force-off', 'hold-off'].includes(decision.action);
  const checks = decision.checks || null;
  lastDecision = {
    ...decision,
    recommendation: recommendationLevel({
      probability: decision.probability,
      blocked,
      desired: decision.desired === true,
      checks,
    }),
    recommendation_blockers: (checks || []).filter((c) => c.state === 'blocking' || c.state === 'holding'),
    timestamp: new Date().toISOString(),
    mode,
    setpoint: control ? {
      pirolisis: { ...control.pirolisis, target: bandCenter(control.pirolisis) },
      tungku: { ...control.tungku, target: bandCenter(control.tungku) },
    } : null,
  };
  if (ioRef) ioRef.to('telemetry').emit('ai-feeder-decision', lastDecision);
}

/**
 * Pemeriksaan yang diperhitungkan sebelum rekomendasi diberikan, mengikuti daftar pada
 * laporan: kelengkapan & keterkinian data sensor, status operasi, alarm gas, emergency
 * stop, interlock, ketersediaan bahan baku, cooldown, dan batas suhu sesuai SOP.
 *
 * - `blocking` (data/keselamatan) → rekomendasi ditahan menjadi INHIBITED.
 * - `holding`  (cooldown / override manual) → hanya menurunkan PRIORITY_REVIEW ke REVIEW.
 * - `unknown`  → sinyalnya tidak tersedia di instalasi ini; dilaporkan apa adanya.
 */
function recommendationChecks(t, control, { safety, calibrationIssue, cooledDown, overridden }) {
  const checks = [];
  const add = (key, state, detail) => checks.push({ key, state, detail });

  // 1. Kelengkapan & keterkinian data sensor.
  const ageMs = t?.timestamp ? Date.now() - new Date(t.timestamp).getTime() : null;
  const lengkap = [t?.suhu_pirolisis, t?.suhu_tungku, t?.berat_sampah].every((v) => Number.isFinite(Number(v)));
  if (!t || !lengkap) add('data_sensor', 'blocking', 'data sensor tidak lengkap');
  else if (ageMs == null) add('data_sensor', 'unknown', 'umur data sensor tidak diketahui');
  else if (ageMs > telemetryFreshMs) add('data_sensor', 'blocking', `data sensor kedaluwarsa (${Math.round(ageMs / 1000)} s)`);
  else add('data_sensor', 'ok', `data sensor terkini (${Math.round(ageMs / 1000)} s)`);

  // 2. Status operasi.
  if (t?.status_sistem === 'running') add('status_operasi', 'ok', 'mesin running');
  else add('status_operasi', 'blocking', `mesin ${t?.status_sistem || 'tidak diketahui'}`);

  // 3. Alarm gas (termasuk keabsahan sinyalnya).
  if (t?.status_gas === true) add('alarm_gas', 'blocking', 'gas terdeteksi');
  else if (typeof t?.status_gas !== 'boolean') add('alarm_gas', 'blocking', 'sinyal gas tidak valid/tidak tersedia');
  else if (control?.alarm === false) add('alarm_gas', 'unknown', 'alarm gas dinonaktifkan operator');
  else add('alarm_gas', 'ok', 'gas aman');

  // 4. Emergency stop — belum ada sinyalnya pada instalasi AMOR saat ini.
  add('emergency_stop', 'unknown', 'sinyal emergency stop belum terpantau backend');

  // 5. Interlock keselamatan (terpisah dari model).
  if (safety) add('interlock', 'blocking', safety);
  else add('interlock', 'ok', 'interlock aman');

  // 6. Ketersediaan bahan baku.
  const sisa = Number(t?.berat_sampah);
  if (Number.isFinite(sisa) && sisa > 0) add('bahan_baku', 'ok', `sisa ${sisa} kg`);
  else add('bahan_baku', 'blocking', 'bahan baku tidak tersedia');

  // 7. Jeda antaraktivitas feeder.
  add('cooldown', cooledDown === false ? 'holding' : 'ok', cooledDown === false ? 'cooldown belum selesai' : 'cooldown selesai');
  if (overridden) add('override_manual', 'holding', 'override operator masih aktif');

  // 8. Batas suhu sesuai SOP + envelope model.
  if (calibrationIssue) add('batas_suhu_sop', 'blocking', calibrationIssue);
  else add('batas_suhu_sop', 'ok', `pirolisis < ${pyroHighCutoffC}°C, tungku ${minFurnaceC}–${maxFurnaceC}°C`);

  return checks;
}

/**
 * Tingkat rekomendasi untuk operator (bukan perintah aktuator):
 * - INHIBITED       : model tidak boleh merekomendasikan feed (interlock, gas, mesin tidak
 *                     running, setpoint di luar envelope, data/model tidak tersedia).
 * - PRIORITY_REVIEW : probabilitas lolos ambang DAN proyeksi MPC membaik → segera ditinjau.
 * - REVIEW          : lolos ambang tetapi MPC memilih hold, mendekati ambang, atau tertahan
 *                     cooldown / override manual → layak diperiksa.
 * - MONITOR         : tidak ada indikasi perlu menambah bahan baku; cukup dipantau.
 */
function recommendationLevel({ probability, blocked, desired, checks }) {
  const hasBlocking = blocked || (checks || []).some((c) => c.state === 'blocking');
  if (hasBlocking) return 'INHIBITED';
  if (probability == null) return 'INHIBITED';
  const holding = (checks || []).some((c) => c.state === 'holding');
  const passed = probability >= threshold;
  if (passed && desired && !holding) return 'PRIORITY_REVIEW';
  if (passed || probability >= threshold - reviewMargin) return 'REVIEW';
  return 'MONITOR';
}

function pushTrendSample(t) {
  // Jangan membawa tren idle/stop ke sesi produksi baru.
  if (t?.status_sistem !== 'running') {
    trendHistory = [];
    return;
  }
  const now = Date.now();
  const pyro = Number(t?.suhu_pirolisis);
  const furnace = Number(t?.suhu_tungku);
  if (!Number.isFinite(pyro) || !Number.isFinite(furnace)) return;
  trendHistory.push({ at: now, pyro, furnace });
  const cutoff = now - trendWindowMs;
  trendHistory = trendHistory.filter((x) => x.at >= cutoff).slice(-30);
}

function linearTrendPerMinute(key) {
  if (trendHistory.length < 2) return 0;
  const firstAt = trendHistory[0].at;
  const xs = trendHistory.map((x) => (x.at - firstAt) / 60000);
  const ys = trendHistory.map((x) => x[key]);
  const meanX = xs.reduce((a, x) => a + x, 0) / xs.length;
  const meanY = ys.reduce((a, y) => a + y, 0) / ys.length;
  let num = 0; let den = 0;
  for (let i = 0; i < xs.length; i += 1) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) ** 2;
  }
  if (den <= 1e-9) return 0;
  const raw = num / den;
  return key === 'pyro' ? clamp(raw, -10, 10) : clamp(raw, -20, 20);
}

function currentTrends() {
  return {
    pyro_c_per_min: Number(linearTrendPerMinute('pyro').toFixed(3)),
    furnace_c_per_min: Number(linearTrendPerMinute('furnace').toFixed(3)),
    samples: trendHistory.length,
  };
}

/** Tren suhu online (°C/menit) — dipakai juga oleh fitur pyro_trend_norm model yield. */
export function getCurrentTrends() {
  return currentTrends();
}

function mpcPlan(t, control, score, trends) {
  const p = control.pirolisis;
  const f = control.tungku;
  const pCenter = bandCenter(p);
  const fCenter = bandCenter(f);
  const pHalf = Math.max((Number(p.atas) - Number(p.bawah)) / 2, 5);
  const fHalf = Math.max((Number(f.atas) - Number(f.bawah)) / 2, 5);
  const horizonMin = mpcHorizonSec / 60;
  const pyroNow = Number(t.suhu_pirolisis) || 0;
  const furnaceNow = Number(t.suhu_tungku) || 0;
  const holdPyro = pyroNow + trends.pyro_c_per_min * horizonMin;
  const holdFurnace = furnaceNow + trends.furnace_c_per_min * horizonMin;
  const total = Math.max(1, Number(t.berat_sampah_total) || Number(t.berat_sampah) || 1);
  const wasteRatio = clamp((Number(t.berat_sampah) || 0) / total, 0, 1);
  const confidence = clamp((Number(score.probability) - threshold) / Math.max(1 - threshold, 0.01), 0, 1);

  const candidates = [0, 0.5, 1].map((factor) => {
    const pyroPred = holdPyro - mpcPyroDropFullPulseC * factor;
    const furnacePred = holdFurnace - mpcFurnaceDropFullPulseC * factor;
    const tracking = ((pyroPred - pCenter) / pHalf) ** 2 + 0.55 * ((furnacePred - fCenter) / fHalf) ** 2;
    let violation = 0;
    if (pyroPred < p.bawah) violation += ((p.bawah - pyroPred) / pHalf) ** 2 * 7;
    if (pyroPred > p.atas) violation += ((pyroPred - p.atas) / pHalf) ** 2 * 4;
    if (furnacePred < f.bawah) violation += ((f.bawah - furnacePred) / fHalf) ** 2 * 8;
    if (furnacePred > f.atas) violation += ((furnacePred - f.atas) / fHalf) ** 2 * 3;
    const throughputReward = (0.85 * wasteRatio + 0.45 * confidence) * factor;
    const effort = 0.10 * factor;
    const cost = tracking + violation + effort - throughputReward;
    return {
      factor,
      pulse_ms: Math.round(pulseMs * factor),
      predicted_pyro_c: Number(pyroPred.toFixed(2)),
      predicted_furnace_c: Number(furnacePred.toFixed(2)),
      cost: Number(cost.toFixed(5)),
    };
  });

  const hold = candidates[0];
  const positive = candidates.slice(1).sort((a, b) => a.cost - b.cost)[0];
  const modelAllowsFeed = Number(score.probability) >= threshold;
  const improved = positive.cost + mpcMinImprovement < hold.cost;
  const chosen = modelAllowsFeed && improved ? positive : hold;

  return {
    strategy: 'lightweight-mpc',
    horizon_sec: mpcHorizonSec,
    score_threshold_passed: modelAllowsFeed,
    improvement: Number((hold.cost - positive.cost).toFixed(5)),
    chosen_factor: chosen.factor,
    pulse_ms: chosen.pulse_ms,
    predicted_pyro_c: chosen.predicted_pyro_c,
    predicted_furnace_c: chosen.predicted_furnace_c,
    hold_prediction: { pyro_c: hold.predicted_pyro_c, furnace_c: hold.predicted_furnace_c },
    candidates,
    bootstrap_coefficients: {
      pyro_drop_full_pulse_c: mpcPyroDropFullPulseC,
      furnace_drop_full_pulse_c: mpcFurnaceDropFullPulseC,
      commissioned: false,
    },
  };
}

export async function evaluateFeederTelemetry(t, { force = false } = {}) {
  pushTrendSample(t);
  const now = Date.now();
  if (evaluating || (!force && now - lastEvalAt < evalMs) || !applyFeeder || !getControl) return lastDecision;
  evaluating = true;
  lastEvalAt = now;
  try {
    const control = getControl();
    const calibrationIssue = setpointCalibrationIssue(control);
    const safety = safetyInterlock(t, control);
    const trends = currentTrends();
    const overridden = Date.now() < manualOverrideUntil;
    const cooledDown = Date.now() - lastMovementAt >= cooldownMs;
    const checks = recommendationChecks(t, control, { safety, calibrationIssue, cooledDown, overridden });

    if (mode === 'off') {
      emitDecision({ probability: null, desired: false, action: 'disabled', reason: 'AI feeder mode off', engine: 'none', trends, checks });
      return lastDecision;
    }

    // OBSERVE tetap read-only. Calibration issue dilaporkan, bukan disembunyikan.
    if (mode === 'observe' && (safety || calibrationIssue)) {
      emitDecision({
        probability: 0,
        desired: false,
        action: calibrationIssue ? 'observe-out-of-envelope' : 'observe-interlock',
        reason: calibrationIssue ? `model envelope: ${calibrationIssue}` : `interlock recommendation: ${safety}`,
        engine: calibrationIssue ? 'guard' : 'safety',
        trends,
        checks,
      });
      return lastDecision;
    }

    // AUTO: calibration envelope dan hard interlock selalu mengalahkan ONNX/MPC.
    const autoGuard = calibrationIssue || safety;
    if (mode === 'auto' && autoGuard) {
      emitDecision({
        probability: 0,
        desired: false,
        action: control.feeder ? 'force-off' : 'hold-off',
        reason: calibrationIssue ? `model envelope: ${calibrationIssue}` : `interlock: ${safety}`,
        engine: calibrationIssue ? 'guard' : 'safety',
        trends,
        checks,
      });
      if (control.feeder) {
        if (pulseTimer) clearTimeout(pulseTimer);
        pulseTimer = null;
        aiPulseActive = false;
        await move(false, { source: 'interlock', reason: calibrationIssue || safety, aiScore: 0, telemetry: t });
      }
      return lastDecision;
    }

    const score = await scoreFeeder({
      pyroC: t.suhu_pirolisis,
      furnaceC: t.suhu_tungku,
      pyroBand: control.pirolisis,
      furnaceBand: control.tungku,
      wasteKg: t.berat_sampah,
      wasteRatio: t.komposisi_bahan,
      inputKg: t.berat_sampah_total,
      pyroTrendCPerMin: trends.pyro_c_per_min,
      furnaceTrendCPerMin: trends.furnace_c_per_min,
      gas: t.status_gas,
      running: t.status_sistem === 'running',
    });
    const mpc = mpcPlan(t, control, score, trends);
    const desired = mpc.pulse_ms > 0;

    if (mode !== 'auto') {
      emitDecision({
        probability: score.probability,
        desired,
        cooled_down: cooledDown,
        checks,
        action: 'observe-only',
        reason: desired ? `ONNX + MPC merekomendasikan pulse ${(mpc.pulse_ms / 1000).toFixed(1)} s` : 'ONNX + MPC merekomendasikan hold',
        engine: score.engine,
        overridden,
        trends,
        mpc,
      });
      return lastDecision;
    }

    if (overridden) {
      emitDecision({ probability: score.probability, desired, cooled_down: cooledDown, action: 'manual-override', reason: 'override operator masih aktif', engine: score.engine, overridden: true, trends, mpc, checks });
      return lastDecision;
    }

    if (desired && !control.feeder && cooledDown) {
      const plannedPulseMs = Math.max(500, Math.min(pulseMs, mpc.pulse_ms));
      await move(true, {
        source: 'ai',
        reason: `ONNX ${score.probability} + MPC pulse ${plannedPulseMs} ms; target P ${control.pirolisis.bawah}-${control.pirolisis.atas}°C`,
        aiScore: score.probability,
        telemetry: t,
      });
      aiPulseActive = true;
      if (pulseTimer) clearTimeout(pulseTimer);
      pulseTimer = setTimeout(() => {
        pulseTimer = null;
        if (!aiPulseActive) return;
        aiPulseActive = false;
        move(false, { source: 'ai', reason: `MPC pulse ${plannedPulseMs} ms selesai`, aiScore: score.probability, telemetry: t })
          .catch((e) => console.error('[ai-feeder] gagal menutup pulse:', e.message));
      }, plannedPulseMs);
      emitDecision({ probability: score.probability, desired, cooled_down: true, action: 'pulse-on', reason: `MPC pulse ${plannedPulseMs} ms`, engine: score.engine, overridden: false, trends, mpc, checks });
    } else {
      const reason = !desired ? 'MPC memilih hold' : control.feeder ? 'pulse sedang aktif' : 'cooldown belum selesai';
      emitDecision({ probability: score.probability, desired, cooled_down: cooledDown, action: 'hold', reason, engine: score.engine, overridden: false, trends, mpc, checks });
    }
    return lastDecision;
  } finally {
    evaluating = false;
  }
}

export async function reevaluateFeederTelemetry(t) {
  lastEvalAt = 0;
  return evaluateFeederTelemetry(t, { force: true });
}

export function getFeederAutomationStatus() {
  const control = getControl?.();
  const calibrationIssue = control ? setpointCalibrationIssue(control) : 'control belum siap';
  return {
    mode,
    threshold,
    // AUTO tetap tampil di UI tetapi terkunci sampai izin env + validasi lengkap.
    auto_locked: autoLockReason() !== null,
    auto_lock_reason: autoLockReason(),
    auto_allowed_by_env: autoAllowedByEnv,
    model_validation: validationSnapshot(),
    recommendation: lastDecision?.recommendation || null,
    recommendation_levels: RECOMMENDATION_LEVELS,
    recommendation_checks: lastDecision?.checks || null,
    recommendation_blockers: lastDecision?.recommendation_blockers || null,
    review_margin: reviewMargin,
    eval_ms: evalMs,
    pulse_ms_max: pulseMs,
    cooldown_ms: cooldownMs,
    manual_override_until: manualOverrideUntil ? new Date(manualOverrideUntil).toISOString() : null,
    min_furnace_c: minFurnaceC,
    max_furnace_c: maxFurnaceC,
    pyro_high_cutoff_c: pyroHighCutoffC,
    dynamic_setpoint: control ? {
      pirolisis: { ...control.pirolisis, target: bandCenter(control.pirolisis) },
      tungku: { ...control.tungku, target: bandCenter(control.tungku) },
    } : null,
    model_envelope: {
      pyro_target_center_c: [pyroCenterMinC, pyroCenterMaxC],
      furnace_target_center_c: [furnaceCenterMinC, furnaceCenterMaxC],
      max_pyro_band_width_c: maxPyroBandWidthC,
      max_furnace_band_width_c: maxFurnaceBandWidthC,
      valid: !calibrationIssue,
      issue: calibrationIssue,
    },
    mpc: {
      strategy: 'lightweight-mpc',
      horizon_sec: mpcHorizonSec,
      pyro_drop_full_pulse_c: mpcPyroDropFullPulseC,
      furnace_drop_full_pulse_c: mpcFurnaceDropFullPulseC,
      commissioned: false,
    },
    trends: currentTrends(),
    mode_changed_at: modeChangedAt,
    actuator_write_enabled: mode === 'auto',
    last_decision: lastDecision,
  };
}
