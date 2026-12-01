import { getDb } from '../config/firebase.js';
import { prisma } from '../lib/prisma.js';
import { hitungAlert, statusDariAlert, DEFAULT_SETPOINTS } from '../lib/thresholds.js';
import { predictQualityScore, predictYieldReference } from './aiEngine.js';
import { buildQualityHistory } from './qualityHistory.js';
import { upsertPrediction, upsertSessionHealth, refreshMonthlyHealth } from './productionAi.js';
import {
  evaluateFeederTelemetry,
  getCurrentTrends,
  getFeederAutomationStatus,
  initFeederAutomation,
  registerManualFeederOverride,
  reevaluateFeederTelemetry,
} from './feederAutomation.js';

const MAX_LOG = 30; // 30 titik rata-rata menit terakhir untuk grafik
const LIVE_PREDICTION_INTERVAL_MS = 5000;
const TEMP_EWMA_ALPHA = Math.min(0.5, Math.max(0.03, Number(process.env.AI_TEMP_EWMA_ALPHA) || 0.18));

let latest = null;
let minuteSeries = [];
let acc = { pir: 0, tun: 0, berat: 0, n: 0 };
let control = {
  pirolisis: { ...DEFAULT_SETPOINTS.pirolisis },
  tungku: { ...DEFAULT_SETPOINTS.tungku },
  blower: false,
  feeder: false,
  alarm: true,
};
let db = null;
let ioRef = null;
let onConnectionChange = () => {};
let prevStatus = null;
let monitoring = {};
let activeSession = null;
// Komposisi bahan baku yang dicatat operator dari web. Dipakai hanya bila IoT belum
// mengirimkannya; tidak ditulis ke Firebase agar kontrak perangkat tidak berubah.
let manualKomposisi = null;

// Status koneksi untuk halaman health check admin.
const bridgeState = {
  mode: 'off', // firebase | simulator | off
  connected: false,
  lastConnectedAt: null,
  lastDisconnectedAt: null,
  lastMonitoringAt: null,
  lastInputAt: null,
  lastWriteAt: null,
  lastWriteError: null,
  startedAt: new Date().toISOString(),
};

const num = (v) => (v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
// Rasio komposisi hanya diterima pada 0..1 (atau 0..100 bila firmware memakai persen).
const ratioOrNull = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n <= 1) return n;
  return n <= 100 ? n / 100 : null;
};
const firstFinite = (...values) => {
  for (const value of values) {
    if (value == null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return 0;
};

function normalizeStatus(raw) {
  const s = String(raw || '').toUpperCase();
  if (s === 'PROCESS' || s === 'RUNNING') return 'running';
  if (s === 'FINISH' || s === 'FINISHED' || s === 'DONE' || s === 'SELESAI') return 'finished';
  return 'idle';
}

function buildTelemetry() {
  return {
    timestamp: new Date().toISOString(),
    suhu_pirolisis: num(monitoring.suhu_pirolisis),
    suhu_tungku: num(monitoring.suhu_tungku),
    berat_sampah: num(monitoring.berat_sampah),
    berat_minyak: num(monitoring.berat_minyak),
    berat_sampah_total: num(monitoring.berat_sampah_total),
    status_gas: Boolean(monitoring.status_gas),
    // waste_ratio versi laporan = catatan komposisi bahan baku operator (0..1).
    // Node Firebase opsional; bila kosong, model memakai proksi sisa bahan baku.
    komposisi_bahan: ratioOrNull(monitoring.komposisi_bahan ?? monitoring.komposisi_plastik ?? monitoring.waste_ratio) ?? manualKomposisi,
    komposisi_sumber: ratioOrNull(monitoring.komposisi_bahan ?? monitoring.komposisi_plastik ?? monitoring.waste_ratio) != null
      ? 'iot'
      : (manualKomposisi != null ? 'operator' : null),
    status_sistem: normalizeStatus(monitoring.status_sistem),
    // Field baru bersifat additive; FE lama aman mengabaikannya.
    // Kontrak AI v2: referensi hasil sehat (L/kg), estimasi liter, dan skor performa 0-100.
    yield_ref_l_per_kg_live: activeSession?.livePrediction?.refLPerKg ?? null,
    expected_oil_l_live: activeSession?.livePrediction?.expectedOilL ?? null,
    quality_score_live: activeSession?.liveQuality?.score ?? null,
    session_id_live: activeSession?.sessionId ?? null,
    // Waktu mulai sesi dari server, agar timer proses di web tidak reset saat halaman di-refresh.
    session_started_at: activeSession?.startedAt ? new Date(activeSession.startedAt).toISOString() : null,
  };
}

function buildHealth(t) {
  const alerts = hitungAlert({
    suhuPirolisis: t.suhu_pirolisis,
    suhuTungku: t.suhu_tungku,
    statusGas: t.status_gas,
    statusSistem: t.status_sistem,
    setpoint: control,
  });
  return {
    id: 'live',
    session_id: activeSession?.sessionId || 'live',
    status: statusDariAlert(alerts),
    keterangan: alerts.length ? alerts.map((a) => a.pesan).join('; ') : 'Semua parameter dalam batas aman.',
    created_at: new Date().toISOString(),
  };
}


function emitTelemetry(event, payload) {
  // Hanya admin/operator yang bergabung ke room telemetry di src/index.js.
  if (ioRef) ioRef.to('telemetry').emit(event, payload);
}

function emitAdmin(event, payload) {
  if (ioRef) ioRef.to('role:admin').emit(event, payload);
}

function emitControlUpdate() {
  emitTelemetry('control-update', getControl());
}

function emitFirebaseStatus() {
  const status = getBridgeStatus();
  emitAdmin('firebase-connection', status);
  onConnectionChange(status);
}

let pushTimer = null;
function schedulePush() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    push(buildTelemetry());
  }, 250);
}

function startSession(t) {
  activeSession = {
    sessionId: `SES-${Date.now()}`,
    startedAt: Date.now(),
    sumPir: 0,
    sumTun: 0,
    sumPyroLow: 0,
    sumPyroHigh: 0,
    sumFurnaceLow: 0,
    sumFurnaceHigh: 0,
    ewmaPir: null,
    ewmaTun: null,
    sumPyroTrend: 0,
    nPyroTrend: 0,
    sumKomposisi: 0,
    nKomposisi: 0,
    n: 0,
    gasSeen: false,
    livePrediction: null,
    liveQuality: null,
    qualityHistory: null,
    lastPredictionAt: 0,
  };
  console.log('[bridge] sesi mulai:', activeSession.sessionId);
  // Riwayat untuk fitur Quality diambil sekali per sesi (hanya sesi yang selesai sebelum ini).
  const historySessionId = activeSession.sessionId;
  const historyBefore = new Date(activeSession.startedAt);
  buildQualityHistory({ before: historyBefore, excludeSessionId: historySessionId })
    .then((history) => {
      if (activeSession?.sessionId === historySessionId) activeSession.qualityHistory = history;
    })
    .catch((e) => console.error('[ai-quality] riwayat sesi gagal:', e.message));
  if (latest) latest = { ...latest, session_id_live: activeSession.sessionId, session_started_at: new Date(activeSession.startedAt).toISOString() };
  updateSessionStats(t);
}

function sessionBands(session = activeSession) {
  const n = Math.max(1, Number(session?.n) || 0);
  return {
    pirolisis: {
      bawah: session?.n ? session.sumPyroLow / n : control.pirolisis.bawah,
      atas: session?.n ? session.sumPyroHigh / n : control.pirolisis.atas,
    },
    tungku: {
      bawah: session?.n ? session.sumFurnaceLow / n : control.tungku.bawah,
      atas: session?.n ? session.sumFurnaceHigh / n : control.tungku.atas,
    },
  };
}

function filteredSessionTemperatures(session = activeSession, fallbackTelemetry = null) {
  const n = Math.max(1, Number(session?.n) || 0);
  const meanPir = session?.n ? session.sumPir / n : num(fallbackTelemetry?.suhu_pirolisis);
  const meanTun = session?.n ? session.sumTun / n : num(fallbackTelemetry?.suhu_tungku);
  const ewmaPir = Number.isFinite(Number(session?.ewmaPir)) ? Number(session.ewmaPir) : meanPir;
  const ewmaTun = Number.isFinite(Number(session?.ewmaTun)) ? Number(session.ewmaTun) : meanTun;
  // Blend mean (whole-session context) + EWMA (reject stale/transient spikes better for live prediction).
  return {
    meanPir,
    meanTun,
    filteredPir: 0.35 * meanPir + 0.65 * ewmaPir,
    filteredTun: 0.35 * meanTun + 0.65 * ewmaTun,
  };
}

function updateSessionStats(t) {
  if (!activeSession || t.status_sistem !== 'running') return;
  const pir = num(t.suhu_pirolisis);
  const tun = num(t.suhu_tungku);
  activeSession.sumPir += pir;
  activeSession.sumTun += tun;
  activeSession.sumPyroLow += num(control.pirolisis.bawah);
  activeSession.sumPyroHigh += num(control.pirolisis.atas);
  activeSession.sumFurnaceLow += num(control.tungku.bawah);
  activeSession.sumFurnaceHigh += num(control.tungku.atas);
  activeSession.ewmaPir = activeSession.ewmaPir == null ? pir : TEMP_EWMA_ALPHA * pir + (1 - TEMP_EWMA_ALPHA) * activeSession.ewmaPir;
  activeSession.ewmaTun = activeSession.ewmaTun == null ? tun : TEMP_EWMA_ALPHA * tun + (1 - TEMP_EWMA_ALPHA) * activeSession.ewmaTun;
  activeSession.n += 1;
  activeSession.gasSeen ||= t.status_gas === true;
  // Tren suhu & komposisi bahan baku dikumpulkan untuk disimpan sebagai fitur sesi.
  const trendNow = getCurrentTrends();
  if (Number.isFinite(Number(trendNow?.pyro_c_per_min))) {
    activeSession.sumPyroTrend += Number(trendNow.pyro_c_per_min);
    activeSession.nPyroTrend += 1;
  }
  if (Number.isFinite(Number(t.komposisi_bahan))) {
    activeSession.sumKomposisi += Number(t.komposisi_bahan);
    activeSession.nKomposisi += 1;
  }

  const now = Date.now();
  if (now - activeSession.lastPredictionAt < LIVE_PREDICTION_INTERVAL_MS) return;
  activeSession.lastPredictionAt = now;
  const elapsedMs = now - activeSession.startedAt;
  const temps = filteredSessionTemperatures(activeSession, t);
  const bands = sessionBands(activeSession);
  const predictionSessionId = activeSession.sessionId;
  const history = activeSession.qualityHistory;
  const trends = getCurrentTrends();
  Promise.all([
    predictYieldReference({
      inputKg: t.berat_sampah_total,
      wasteKg: t.berat_sampah,
      wasteRatio: t.komposisi_bahan,
      pyroC: temps.filteredPir,
      furnaceC: temps.filteredTun,
      pyroBand: bands.pirolisis,
      furnaceBand: bands.tungku,
      elapsedMs,
      pyroTrendCPerMin: trends.pyro_c_per_min,
    }),
    // Riwayat belum siap pada detik-detik awal sesi: skor Quality menunggu, tidak ditebak.
    history
      ? predictQualityScore({
          inputKg: t.berat_sampah_total,
          pyroC: temps.filteredPir,
          furnaceC: temps.filteredTun,
          pyroBand: bands.pirolisis,
          furnaceBand: bands.tungku,
          history,
        })
      : Promise.resolve(null),
  ])
    .then(([prediction, quality]) => {
      if (!activeSession || activeSession.sessionId !== predictionSessionId) return;
      activeSession.livePrediction = prediction;
      if (quality) activeSession.liveQuality = quality;
      latest = latest
        ? {
            ...latest,
            yield_ref_l_per_kg_live: prediction.refLPerKg,
            expected_oil_l_live: prediction.expectedOilL,
            quality_score_live: quality?.score ?? latest.quality_score_live ?? null,
            session_id_live: activeSession.sessionId,
          }
        : latest;
      emitTelemetry('yield-prediction', {
        session_id: activeSession.sessionId,
        yield_ref_l_per_kg: prediction.refLPerKg,
        expected_oil_l: prediction.expectedOilL,
        quality_score: quality?.score ?? null,
        quality_history_sessions: quality?.history_sessions ?? 0,
        engine: prediction.engine,
        setpoint: prediction.context,
        filter: 'mean+ewma',
        timestamp: new Date().toISOString(),
      });
    })
    .catch((e) => console.error('[ai-yield] prediksi live gagal:', e.message));
}

async function finalizeSession(t) {
  const session = activeSession || {
    sessionId: `SES-${Date.now()}`,
    startedAt: Date.now(),
    sumPir: num(t.suhu_pirolisis),
    sumTun: num(t.suhu_tungku),
    sumPyroLow: num(control.pirolisis.bawah),
    sumPyroHigh: num(control.pirolisis.atas),
    sumFurnaceLow: num(control.tungku.bawah),
    sumFurnaceHigh: num(control.tungku.atas),
    ewmaPir: num(t.suhu_pirolisis),
    ewmaTun: num(t.suhu_tungku),
    n: 1,
    gasSeen: t.status_gas === true,
    sumPyroTrend: 0,
    nPyroTrend: 0,
    sumKomposisi: 0,
    nKomposisi: 0,
    livePrediction: null,
    liveQuality: null,
    qualityHistory: null,
  };

  // Lepas sesi aktif sebelum operasi DB/AI yang async. Jika firmware sangat cepat
  // masuk PROCESS lagi, sesi baru tidak boleh tercampur dengan sesi FINISH lama.
  if (activeSession?.sessionId === session.sessionId) activeSession = null;

  const sampah = num(monitoring.berat_sampah_total_akhir) || num(monitoring.berat_sampah_total);
  const minyak = num(monitoring.berat_minyak_total_akhir) || num(monitoring.berat_minyak);
  const waktuMs = Math.round(num(monitoring.waktu_proses)) || Math.max(0, Date.now() - session.startedAt);
  const yieldPct = sampah > 0 ? Number(((minyak / sampah) * 100).toFixed(1)) : 0;
  const temps = filteredSessionTemperatures(session, t);
  const avgPir = temps.meanPir;
  const avgTun = temps.meanTun;
  const filteredPir = temps.filteredPir;
  const filteredTun = temps.filteredTun;
  const bands = sessionBands(session);

  // Selalu hitung ulang di akhir sesi memakai suhu terfilter + rata-rata setpoint sesi.
  // Jangan memakai snapshot live lama sebagai hasil final.
  const historyBefore = new Date(session.startedAt);
  const qualityHistory = session.qualityHistory
    || (await buildQualityHistory({ before: historyBefore, excludeSessionId: session.sessionId })
      .catch((e) => {
        console.error('[ai-quality] riwayat final gagal:', e.message);
        return null;
      }));

  const sessionKomposisi = session.nKomposisi
    ? Number((session.sumKomposisi / session.nKomposisi).toFixed(4))
    : (Number.isFinite(Number(t.komposisi_bahan)) ? Number(t.komposisi_bahan) : null);
  const sessionPyroTrend = session.nPyroTrend
    ? Number((session.sumPyroTrend / session.nPyroTrend).toFixed(3))
    : null;

  const [finalPred, finalQuality] = await Promise.all([
    predictYieldReference({
      inputKg: sampah,
      wasteKg: 0, // sesi selesai: bahan baku dianggap habis terproses
      wasteRatio: sessionKomposisi,
      pyroC: filteredPir,
      furnaceC: filteredTun,
      pyroBand: bands.pirolisis,
      furnaceBand: bands.tungku,
      elapsedMs: waktuMs,
      pyroTrendCPerMin: 0,
    }),
    qualityHistory
      ? predictQualityScore({
          inputKg: sampah,
          pyroC: filteredPir,
          furnaceC: filteredTun,
          pyroBand: bands.pirolisis,
          furnaceBand: bands.tungku,
          history: qualityHistory,
        })
      : Promise.resolve({ score: null, engine: 'no-history' }),
  ]);

  const log = await prisma.productionLog.create({
    data: {
      sessionId: session.sessionId,
      beratSampahTotal: sampah,
      beratMinyakTotal: minyak,
      yieldPercent: yieldPct,
      waktuProsesDetik: waktuMs, // legacy column name; value is milliseconds
      suhuPirolisisAvg: Number(avgPir.toFixed(2)),
      suhuTungkuAvg: Number(avgTun.toFixed(2)),
      suhuPirolisisFiltered: Number(filteredPir.toFixed(2)),
      suhuTungkuFiltered: Number(filteredTun.toFixed(2)),
      pirolisisSetpointBawah: Number(bands.pirolisis.bawah.toFixed(2)),
      pirolisisSetpointAtas: Number(bands.pirolisis.atas.toFixed(2)),
      tungkuSetpointBawah: Number(bands.tungku.bawah.toFixed(2)),
      tungkuSetpointAtas: Number(bands.tungku.atas.toFixed(2)),
      // Sumber waste_ratio & pyro_trend_norm untuk pelatihan ulang (laporan, Saran butir 1).
      komposisiBahan: sessionKomposisi,
      pyroTrendCPerMin: sessionPyroTrend,
    },
  });

  await Promise.all([
    upsertPrediction({
      sessionId: session.sessionId,
      actualYield: yieldPct,
      inputKg: sampah,
      outputKg: minyak,
      elapsedMs: waktuMs,
      pyroAvg: filteredPir,
      furnaceAvg: filteredTun,
      pyroBand: bands.pirolisis,
      furnaceBand: bands.tungku,
      yieldRefLPerKg: finalPred.refLPerKg,
      expectedOilL: finalPred.expectedOilL,
      qualityScore: finalQuality.score,
      historyBefore,
      sessionAt: log.createdAt,
    }),
    upsertSessionHealth({
      sessionId: session.sessionId,
      pyroAvg: filteredPir,
      furnaceAvg: filteredTun,
      pyroBand: bands.pirolisis,
      furnaceBand: bands.tungku,
      gasDetected: session.gasSeen,
    }),
  ]);
  await refreshMonthlyHealth(log.createdAt);

  console.log(
    '[bridge] sesi selesai dicatat:', session.sessionId,
    `yield aktual ${yieldPct}%`,
    `acuan ${finalPred.refLPerKg ?? '—'} L/kg`,
    `estimasi ${finalPred.expectedOilL ?? '—'} L`,
    `skor performa ${finalQuality.score ?? '—'}`,
    `(log #${log.id})`
  );
}

async function handleSessionState(t) {
  const now = t.status_sistem;
  const prev = prevStatus;
  prevStatus = now;

  if (now === 'running') {
    if (!activeSession) startSession(t);
    else updateSessionStats(t);
  }

  // prev=null berarti pembacaan pertama. Jika pertama kali sudah FINISH, jangan
  // catat agar restart server tidak menggandakan sesi.
  if (now === 'finished' && prev !== 'finished' && prev !== null) {
    await finalizeSession(t);
  }

  if (now === 'idle' && prev === 'running') {
    // Perangkat kembali idle tanpa FINISH: jangan buat production log palsu.
    console.warn('[bridge] sesi berubah running -> idle tanpa FINISH; state sesi dibuang.');
    activeSession = null;
  }
}

function push(t) {
  latest = t;
  acc.pir += t.suhu_pirolisis;
  acc.tun += t.suhu_tungku;
  acc.berat += t.berat_sampah;
  acc.n += 1;

  emitTelemetry('sensor-update', t);
  emitTelemetry('health-update', buildHealth(t));

  handleSessionState(t).catch((e) => console.error('[bridge] state sesi gagal:', e.message));
  evaluateFeederTelemetry(t).catch((e) => console.error('[ai-feeder] evaluasi gagal:', e.message));
}

function flushMinuteLog() {
  if (acc.n === 0) return;
  const point = {
    timestamp: new Date().toISOString(),
    suhu_pirolisis: Math.round(acc.pir / acc.n),
    suhu_tungku: Math.round(acc.tun / acc.n),
    berat_sampah: Number((acc.berat / acc.n).toFixed(1)),
  };
  minuteSeries.push(point);
  if (minuteSeries.length > MAX_LOG) minuteSeries.shift();
  acc = { pir: 0, tun: 0, berat: 0, n: 0 };
  emitTelemetry('temp-log', point);
}

function inputToControl(input) {
  const d = DEFAULT_SETPOINTS;
  return {
    pirolisis: {
      bawah: firstFinite(input?.pirolisis_bawah, input?.pirolisis?.suhu_bawah, d.pirolisis.bawah),
      atas: firstFinite(input?.pirolisis_atas, input?.pirolisis?.suhu_atas, d.pirolisis.atas),
    },
    tungku: {
      bawah: firstFinite(input?.tungku_bawah, input?.tungku?.suhu_bawah, d.tungku.bawah),
      atas: firstFinite(input?.tungku_atas, input?.tungku?.suhu_atas, d.tungku.atas),
    },
    blower: Boolean(input?.blower ?? input?.kontrol?.blower),
    feeder: Boolean(input?.feeder ?? input?.kontrol?.feeder),
    alarm: input?.alarm !== false,
  };
}

async function writeInput(patch) {
  try {
    await db.ref('input').update(patch);
    bridgeState.lastWriteAt = new Date().toISOString();
    bridgeState.lastWriteError = null;
  } catch (e) {
    bridgeState.lastWriteError = e.message;
    throw e;
  }
}

/** Ringkasan koneksi Firebase + socket untuk health check admin. */
export function getBridgeStatus() {
  const age = (iso) => (iso ? Math.round((Date.now() - new Date(iso).getTime()) / 1000) : null);
  return {
    configured: Boolean(db),
    mode: bridgeState.mode,
    connected: bridgeState.mode === 'simulator' ? true : bridgeState.connected,
    last_connected_at: bridgeState.lastConnectedAt,
    last_disconnected_at: bridgeState.lastDisconnectedAt,
    last_monitoring_at: bridgeState.lastMonitoringAt,
    last_monitoring_age_s: age(bridgeState.lastMonitoringAt),
    last_input_at: bridgeState.lastInputAt,
    last_write_at: bridgeState.lastWriteAt,
    last_write_error: bridgeState.lastWriteError,
    bridge_started_at: bridgeState.startedAt,
    socket_clients: ioRef?.engine?.clientsCount ?? 0,
    minute_points: minuteSeries.length,
    active_session: activeSession
      ? { session_id: activeSession.sessionId, started_at: new Date(activeSession.startedAt).toISOString(), samples: activeSession.n }
      : null,
  };
}

export function getLatestTelemetry() {
  return latest || buildTelemetry();
}
export function getSeries() {
  return minuteSeries.slice();
}
export function getCurrentHealth() {
  return buildHealth(getLatestTelemetry());
}
export function getControl() {
  return { ...control, komposisi_bahan: manualKomposisi, ai_feeder: getFeederAutomationStatus() };
}

/**
 * Catat komposisi bahan baku sesi berjalan (0..1) dari web.
 * Nilai null menghapus catatan. Tidak dikirim ke Firebase.
 */
export function setKomposisi(value) {
  if (value === null) {
    manualKomposisi = null;
  } else {
    const n = ratioOrNull(value);
    if (n == null) throw Object.assign(new Error('Komposisi harus 0–1 atau 0–100%.'), { status: 400 });
    manualKomposisi = Number(n.toFixed(4));
  }
  if (latest) latest = { ...latest, komposisi_bahan: manualKomposisi, komposisi_sumber: manualKomposisi == null ? null : 'operator' };
  return getControl();
}

export async function setSetpoint({ pirolisis, tungku }) {
  if (pirolisis) control.pirolisis = { ...control.pirolisis, ...pirolisis };
  if (tungku) control.tungku = { ...control.tungku, ...tungku };
  if (db) {
    await writeInput({
      pirolisis_bawah: control.pirolisis.bawah,
      pirolisis_atas: control.pirolisis.atas,
      tungku_bawah: control.tungku.bawah,
      tungku_atas: control.tungku.atas,
    });
  }
  // Setpoint baru langsung memengaruhi guard + MPC. Jika pulse AUTO sedang aktif dan
  // band baru membuat kondisi tidak aman, reevaluation akan mematikannya segera.
  if (latest) {
    await reevaluateFeederTelemetry(latest).catch((e) => console.error('[ai-feeder] reevaluasi setpoint gagal:', e.message));
  }
  emitControlUpdate();
  return getControl();
}

async function applyFeederState(value, { source = 'manual', reason = 'perintah operator', aiScore = null, telemetry = null } = {}) {
  const desired = Boolean(value);
  if (control.feeder === desired) return getControl();
  control.feeder = desired;
  if (db) await writeInput({ feeder: desired });

  const t = telemetry || getLatestTelemetry();
  try {
    const trends = getCurrentTrends();
    const totalKg = Math.max(1, num(t?.berat_sampah_total) || num(t?.berat_sampah) || 1);
    const log = await prisma.feederMovement.create({
      data: {
        action: desired ? 'on' : 'off',
        source,
        reason: String(reason || ''),
        suhuPirolisis: Number.isFinite(Number(t?.suhu_pirolisis)) ? Number(t.suhu_pirolisis) : null,
        suhuTungku: Number.isFinite(Number(t?.suhu_tungku)) ? Number(t.suhu_tungku) : null,
        beratSampah: Number.isFinite(Number(t?.berat_sampah)) ? Number(t.berat_sampah) : null,
        aiScore: Number.isFinite(Number(aiScore)) ? Number(aiScore) : null,
        // Snapshot konteks agar keputusan operator dapat dipakai sebagai label pelatihan.
        pirolisisSetpointBawah: num(control.pirolisis?.bawah) || null,
        pirolisisSetpointAtas: num(control.pirolisis?.atas) || null,
        tungkuSetpointBawah: num(control.tungku?.bawah) || null,
        tungkuSetpointAtas: num(control.tungku?.atas) || null,
        pyroTrendCPerMin: Number.isFinite(Number(trends?.pyro_c_per_min)) ? Number(trends.pyro_c_per_min) : null,
        furnaceTrendCPerMin: Number.isFinite(Number(trends?.furnace_c_per_min)) ? Number(trends.furnace_c_per_min) : null,
        wasteRatio: Number.isFinite(Number(t?.komposisi_bahan))
          ? Number(t.komposisi_bahan)
          : Number(Math.min(1, num(t?.berat_sampah) / totalKg).toFixed(4)),
        statusGas: typeof t?.status_gas === 'boolean' ? t.status_gas : null,
        statusSistem: t?.status_sistem ?? null,
      },
    });
    const dto = {
      id: log.id,
      action: log.action,
      source: log.source,
      reason: log.reason,
      suhu_pirolisis: log.suhuPirolisis,
      suhu_tungku: log.suhuTungku,
      berat_sampah: log.beratSampah,
      ai_score: log.aiScore,
      created_at: log.createdAt,
    };
    emitTelemetry('feeder-movement', dto);
    console.log(`[feeder] ${desired ? 'ON' : 'OFF'} (${source}) — ${reason}`);
  } catch (e) {
    console.error('[feeder] state berubah tetapi log DB gagal:', e.message);
  }
  emitControlUpdate();
  return getControl();
}

export async function setKontrol({ blower, feeder, alarm }) {
  if (typeof blower === 'boolean') control.blower = blower;
  if (typeof alarm === 'boolean') control.alarm = alarm;
  if (typeof feeder === 'boolean') {
    registerManualFeederOverride();
    await applyFeederState(feeder, { source: 'manual', reason: 'perintah operator dari web' });
  }
  if (db) {
    const patch = {};
    if (typeof blower === 'boolean') patch.blower = control.blower;
    if (typeof alarm === 'boolean') patch.alarm = control.alarm;
    if (Object.keys(patch).length) await writeInput(patch);
  }
  emitControlUpdate();
  return getControl();
}

export function initBridge(io, options = {}) {
  ioRef = io;
  onConnectionChange = options.onConnectionChange || (() => {});
  db = getDb();
  initFeederAutomation({ io, apply: applyFeederState, readControl: () => control });

  setInterval(flushMinuteLog, 60000);

  if (!db) {
    if (process.env.NODE_ENV === 'production') {
      const message =
        'Firebase tidak tersedia pada mode production. Simulator telemetri dinonaktifkan.';

      console.error(`[bridge] ${message}`);
      throw new Error(message);
    }

    console.warn(
      '[bridge] Firebase off — menjalankan simulator telemetri khusus development.'
    );
    bridgeState.mode = 'simulator';
    bridgeState.connected = true;
    bridgeState.lastConnectedAt = new Date().toISOString();
    startSimulator();
    return;
  }
  
  bridgeState.mode = 'firebase';
  // Node khusus RTDB: true saat klien benar-benar tersambung ke server Firebase.
  db.ref('.info/connected').on('value', (snap) => {
    const now = new Date().toISOString();
    bridgeState.connected = snap.val() === true;
    if (bridgeState.connected) bridgeState.lastConnectedAt = now;
    else bridgeState.lastDisconnectedAt = now;
    console.log(`[bridge] Firebase ${bridgeState.connected ? 'tersambung' : 'terputus'}.`);
    emitFirebaseStatus();
  });

  db.ref('input').get().then(async (snap) => {
    const raw = snap.val() || {};
    control = inputToControl(raw);
    if (raw.pirolisis || raw.tungku || raw.kontrol) {
      await writeInput({
        pirolisis_bawah: control.pirolisis.bawah,
        pirolisis_atas: control.pirolisis.atas,
        tungku_bawah: control.tungku.bawah,
        tungku_atas: control.tungku.atas,
      });
      await db.ref('input/pirolisis').remove();
      await db.ref('input/tungku').remove();
      await db.ref('input/kontrol').remove();
      console.log('[bridge] Node input dinormalkan ke key datar (sesuai firmware).');
    }
  });
  db.ref('input').on('value', (snap) => {
    control = inputToControl(snap.val());
    bridgeState.lastInputAt = new Date().toISOString();
    emitControlUpdate();
  });

  db.ref('monitoring').on('value', (snap) => {
    monitoring = snap.val() || {};
    bridgeState.lastMonitoringAt = new Date().toISOString();
    schedulePush();
  });

  console.log('[bridge] Mendengarkan Firebase RTDB (monitoring, input).');
}

function startSimulator() {
  let sampah = 6;
  let minyak = 0.2;
  let tick = 0;
  setInterval(() => {
    tick += 1;
    const pir = Math.round(388 + Math.random() * 30);
    const tun = Math.round(760 + Math.random() * 70);
    const suhuRendah = pir < control.pirolisis.bawah || tun < control.tungku.bawah;
    sampah = Math.max(0, +(sampah - Math.random() * 0.08).toFixed(2));
    minyak = +(minyak + Math.random() * 0.05).toFixed(2);
    monitoring = {
      suhu_pirolisis: pir,
      suhu_tungku: tun,
      berat_sampah: sampah,
      berat_minyak: minyak,
      berat_sampah_total: 15.2,
      berat_sampah_total_akhir: 0,
      berat_minyak_total_akhir: 0,
      waktu_proses: 0,
      status_gas: Math.random() < (suhuRendah ? 0.08 : 0.01),
      status_sistem: 'PROCESS',
    };
    // Simulator sengaja tidak FINISH otomatis agar tidak membanjiri DB saat dev.
    bridgeState.lastMonitoringAt = new Date().toISOString();
    schedulePush();
  }, 3000);
}
