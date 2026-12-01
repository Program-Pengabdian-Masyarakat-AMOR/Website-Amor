// MSW handlers — kontrak endpoint (lihat src/mocks/README.md).
// Bentuk request/response & nama endpoint dikunci: backend FASE 2 tinggal mengikuti.
import { http, HttpResponse } from 'msw';
import { users } from './data/users';
import { sensorLatest, sensorSeries } from './data/sensors';
import { productionLogs } from './data/production';
import { healthStatus } from './data/health';
import { predictions } from './data/predictions';
import { members as membersSeed } from './data/members';
import { oilSales as salesSeed } from './data/sales';
import { controlDefault } from './data/control';
import { hitungAlert, statusDariAlert } from '../lib/thresholds';

const BASE = '/api';

// Salinan in-memory agar mutasi (CRUD/kontrol) terlihat selama sesi berjalan.
let members = membersSeed.map((m) => ({ ...m }));
let sales = salesSeed.map((s) => ({ ...s }));
let production = productionLogs.map((p) => ({ ...p }));
let control = JSON.parse(JSON.stringify(controlDefault));
let landingStats = {
  items: [
    { value: '1.240', unit: 'kg', caption: 'Sampah plastik diolah', visible: true },
    { value: '760', unit: 'L', caption: 'Minyak dihasilkan', visible: true },
    { value: '2', unit: 'titik', caption: 'Reaktor pirolisis', visible: true },
  ],
  updated_at: null,
  updated_by: null,
};

const nextId = (arr) => (arr.length ? Math.max(...arr.map((x) => x.id)) + 1 : 1);

function healthTerkini() {
  const alerts = hitungAlert({
    suhuPirolisis: sensorLatest.suhu_pirolisis,
    suhuTungku: sensorLatest.suhu_tungku,
    statusGas: sensorLatest.status_gas,
    statusSistem: sensorLatest.status_sistem,
    setpoint: control,
  });
  return {
    id: 'live',
    session_id: 'live',
    status: statusDariAlert(alerts),
    keterangan: alerts.length ? alerts.map((a) => a.pesan).join('; ') : 'Semua parameter dalam batas aman.',
    created_at: new Date().toISOString(),
  };
}

function refreshMockAiSetpoint() {
  const p = control.pirolisis;
  const f = control.tungku;
  const pTarget = (Number(p.bawah) + Number(p.atas)) / 2;
  const fTarget = (Number(f.bawah) + Number(f.atas)) / 2;
  const valid = pTarget >= 350 && pTarget <= 440 && pTarget < 415 && fTarget >= 700 && fTarget <= 900 && (p.atas - p.bawah) <= 160 && (f.atas - f.bawah) <= 180;
  control.ai_feeder.dynamic_setpoint = {
    pirolisis: { ...p, target: pTarget },
    tungku: { ...f, target: fTarget },
  };
  control.ai_feeder.model_envelope.valid = valid;
  control.ai_feeder.model_envelope.issue = valid ? null : 'setpoint mock berada di luar envelope model';
}

function monthlyHealthMock() {
  return {
    month: '2026-06',
    status: 'normal',
    risk: 0.22,
    engine: 'mock',
    metrics: {
      sessions: 8,
      weightedYield: 38.6,
      pyroSetpointAdherence: 0.91,
      furnaceSetpointAdherence: 0.88,
      avgPyroC: 401.2,
      avgFurnaceC: 803.5,
      avgPyroTargetC: 400,
      avgFurnaceTargetC: 800,
    },
  };
}

export const handlers = [
  // POST /api/auth/login { username, password } → { token, role, username }
  http.post(`${BASE}/auth/login`, async ({ request }) => {
    const { username, password } = await request.json();
    if (!username || !password) {
      return HttpResponse.json({ message: 'Username dan kata sandi wajib diisi.' }, { status: 400 });
    }
    const found = users.find((u) => u.username === username && u.password === password);
    if (!found) {
      return HttpResponse.json({ message: 'Username atau kata sandi tidak sesuai.' }, { status: 401 });
    }
    return HttpResponse.json({ token: `mock.${btoa(username)}.${Date.now()}`, role: found.role, username });
  }),

  // GET /api/system/status (admin)
  http.get(`${BASE}/system/connections`, () => HttpResponse.json({
    checked_at: new Date().toISOString(), backend: { ok: true }, database: { ok: true, latency_ms: 3 },
    firebase: { mode: 'simulator', connected: true, stale: false, stale_after_s: 120, last_monitoring_at: new Date().toISOString() },
  })),
  http.get(`${BASE}/system/connection-logs`, ({ request }) => {
    const component = new URL(request.url).searchParams.get('component');
    const rows = [
      { id: 2, component: 'firebase', status: 'simulator', message: 'Firebase digantikan simulator lokal.', created_at: new Date().toISOString() },
      { id: 1, component: 'backend', status: 'started', message: 'Contoh riwayat koneksi (mode mock).', created_at: new Date().toISOString() },
    ].filter((row) => !component || row.component === component);
    return HttpResponse.json({ rows, next_cursor: null });
  }),

  http.get(`${BASE}/system/status`, () =>
    HttpResponse.json({
      overall: 'normal',
      issues: [],
      checked_at: new Date().toISOString(),
      server: { started_at: new Date(Date.now() - 3600e3).toISOString(), uptime_s: 3600, node: 'mock', env: 'mock', memory_mb: 90 },
      firebase: {
        configured: false, mode: 'simulator', connected: true,
        last_connected_at: null, last_disconnected_at: null,
        last_monitoring_at: new Date().toISOString(), last_monitoring_age_s: 2,
        last_input_at: null, last_write_at: null, last_write_error: null,
        socket_clients: 1, minute_points: sensorSeries.length, active_session: null, stale: false, stale_after_s: 120,
      },
      database: {
        ok: true, latency_ms: 3,
        counts: { production: production.length, health: healthStatus.length, feeder: 0, members: members.length, users: users.length },
        last_production: production[0] ? { session_id: production[0].session_id, created_at: production[0].created_at } : null,
      },
      ai: {
        runtime: 'onnxruntime-node',
        runtime_failure: null,
        contract: 'AMOR-AI-v2-breaking-quality-target-and-features',
        production_ready: false,
        models: {
          yield: { loaded: true, failure: null },
          quality: { loaded: true, failure: null },
          feeder: { loaded: true, failure: null },
          monthlyHealth: { loaded: true, failure: null },
        },
        feeder_mode: control.ai_feeder?.mode || 'off',
        auto_locked: true,
      },
      telemetry: sensorLatest,
    })
  ),

  // GET /api/training/status (admin)
  http.get(`${BASE}/training/status`, () =>
    HttpResponse.json({
      enabled: true,
      running: false,
      auto_promote: false,
      minimum_rows: { yield: 300, quality: 300, feeder: 200, monthly_health: 60 },
      trainer: { command: 'python ai/train.py', script: 'ai/train.py', script_exists: true, note: 'Skrip trainer ditemukan.' },
      model_dir: 'backend/models',
      work_dir: 'backend/.training',
      active_contract: 'AMOR-AI-v2-breaking-quality-target-and-features',
      active_models: { yield: true, quality: true, feeder: true, monthlyHealth: true },
      readiness: {
        ready: false,
        ready_models: [],
        totals: { sessions: production.length, manualFeederEvents: 0 },
        checked_at: new Date().toISOString(),
        gaps: ['Label Monthly Health belum tersedia: riwayat gangguan/perawatan mesin belum dicatat sistem.'],
        models: {
          yield: { rows: 2, labeled: 2, minimum: 300, ready: false, split: { train: 1, validation: 0, test: 1 }, features: new Array(10).fill('f'), target: 'healthy_reference_l_per_kg', label_definition: 'Minyak aktual per kg input pada sesi sehat (definisi sementara).' },
          quality: { rows: 3, labeled: 3, minimum: 300, ready: false, split: { train: 2, validation: 0, test: 1 }, features: new Array(10).fill('f'), target: 'performance_score', label_definition: 'Skor performa terukur 100 x min(1, aktual/acuan).' },
          feeder: { rows: 0, labeled: 0, minimum: 200, ready: false, split: { train: 0, validation: 0, test: 0 }, features: new Array(9).fill('f'), target: 'feeder_label', label_definition: 'Keputusan operator terverifikasi (source = manual).' },
          monthly_health: { rows: 3, labeled: 0, minimum: 60, ready: false, split: { train: 0, validation: 0, test: 0 }, features: new Array(6).fill('f'), target: 'health_label', label_definition: 'BELUM TERSEDIA: butuh riwayat gangguan mesin.' },
        },
      },
      runs: [
        { id: 1, started_at: new Date().toISOString(), finished_at: new Date().toISOString(), status: 'blocked', trigger: 'manual', actor: 'admin', rows: 5, promoted: false, contract: 'AMOR-AI-v2-breaking-quality-target-and-features', message: 'Data belum cukup untuk melatih model.', metrics: null },
      ],
    })
  ),
  http.post(`${BASE}/training/run`, () =>
    HttpResponse.json({ status: 'blocked', message: 'Data belum cukup untuk melatih model (mock).', promoted: false })
  ),
  http.get(`${BASE}/training/output-reference`, () =>
    HttpResponse.json({
      basis_options: ['mass_kg_per_kg', 'volume_l_per_kg'],
      active: null,
      rows: [],
    })
  ),
  http.post(`${BASE}/training/output-reference`, async ({ request }) => {
    const b = await request.json();
    if (!(Number(b.value_per_kg) > 0)) return HttpResponse.json({ message: 'Acuan harus lebih dari 0.' }, { status: 400 });
    if (String(b.note || '').trim().length < 10) return HttpResponse.json({ message: 'Catatan dasar penetapan wajib diisi.' }, { status: 400 });
    return HttpResponse.json({ id: 1, value_per_kg: Number(b.value_per_kg), basis: b.basis }, { status: 201 });
  }),
  http.get(`${BASE}/training/validation`, () =>
    HttpResponse.json({
      snapshot: { contract: 'AMOR-AI-v2-breaking-quality-target-and-features', approved: [], missing: ['field', 'safety'], complete: false, required_scopes: ['field', 'safety'], checked_at: new Date().toISOString() },
      rows: [],
    })
  ),
  http.post(`${BASE}/training/validation`, async ({ request }) => {
    const b = await request.json();
    if (String(b.validated_by || '').trim().length < 3) return HttpResponse.json({ message: 'Nama penanggung jawab wajib diisi.' }, { status: 400 });
    if (b.approved === true && String(b.notes || '').trim().length < 10) {
      return HttpResponse.json({ message: 'Persetujuan wajib disertai catatan bukti validasi.' }, { status: 400 });
    }
    return HttpResponse.json({ id: 1, scope: b.scope, approved: b.approved === true }, { status: 201 });
  }),

  // GET/POST/DELETE /api/faults (admin + operator)
  http.get(`${BASE}/faults`, () =>
    HttpResponse.json({
      categories: ['sensor', 'pemanas', 'feeder', 'kebocoran', 'listrik', 'lainnya'],
      severities: ['ringan', 'sedang', 'berat'],
      rows: [
        { id: 2, occurred_at: '2026-11-28T03:20:00.000Z', category: 'feeder', severity: 'sedang', downtime_minutes: 35, description: 'Feeder tersangkut plastik keras, dibersihkan manual.', session_id: null, recorded_by: 'operator_rw04', created_at: '2026-11-28T03:40:00.000Z' },
        { id: 1, occurred_at: '2026-11-20T06:10:00.000Z', category: 'sensor', severity: 'ringan', downtime_minutes: 0, description: 'Pembacaan suhu tungku sempat melompat, kabel dikencangkan.', session_id: null, recorded_by: 'operator_rw04', created_at: '2026-11-20T06:25:00.000Z' },
      ],
    })
  ),
  http.post(`${BASE}/faults`, async ({ request }) => {
    const b = await request.json();
    if (String(b.description || '').trim().length < 5) return HttpResponse.json({ message: 'Keterangan minimal 5 karakter.' }, { status: 400 });
    return HttpResponse.json({ id: 3, ...b, recorded_by: 'mock' }, { status: 201 });
  }),
  http.delete(`${BASE}/faults/:id`, ({ params }) => HttpResponse.json({ id: Number(params.id), deleted: true })),

  http.put(`${BASE}/control/komposisi`, async ({ request }) => {
    const b = await request.json();
    const nilai = b.nilai == null ? null : Number(b.nilai) / (Number(b.nilai) > 1 ? 100 : 1);
    control.komposisi_bahan = nilai;
    return HttpResponse.json({ ...control });
  }),

  http.post(`${BASE}/training/dataset`, () =>
    HttpResponse.json({ dir: 'backend/.training/dataset-mock', meta: { files: {} } })
  ),

  // GET /api/recap/:jenis?dari&sampai (admin)
  http.get(`${BASE}/recap/:jenis`, ({ params, request }) => {
    const url = new URL(request.url);
    const dari = url.searchParams.get('dari');
    const sampai = url.searchParams.get('sampai');
    const sumber = { production, health: healthStatus, feeder: [] }[params.jenis];
    if (!sumber) return HttpResponse.json({ message: 'Jenis rekap tidak dikenal.' }, { status: 404 });
    const rows = sumber.filter((r) => {
      const tgl = String(r.created_at).slice(0, 10);
      return (!dari || tgl >= dari) && (!sampai || tgl <= sampai);
    });
    return HttpResponse.json({ jenis: params.jenis, dari, sampai, total: rows.length, rows });
  }),

  // GET/PUT /api/site-content/landing-stats (GET publik, PUT management)
  http.get(`${BASE}/site-content/landing-stats`, () => HttpResponse.json(landingStats)),
  http.put(`${BASE}/site-content/landing-stats`, async ({ request }) => {
    const body = await request.json();
    landingStats = { items: body.items, updated_at: new Date().toISOString(), updated_by: 'manajemen' };
    return HttpResponse.json(landingStats);
  }),

  // GET /api/sensor-data/latest → telemetri terkini + tren
  http.get(`${BASE}/sensor-data/latest`, () =>
    HttpResponse.json({ latest: sensorLatest, series: sensorSeries })
  ),

  // GET/POST /api/production-logs
  http.get(`${BASE}/production-logs`, () => HttpResponse.json(production)),
  http.post(`${BASE}/production-logs`, async ({ request }) => {
    const body = await request.json();
    const item = { id: nextId(production), created_at: new Date().toISOString(), ...body };
    production = [item, ...production];
    return HttpResponse.json(item, { status: 201 });
  }),

  // GET /api/health-status → status terkini (terhitung) + riwayat
  http.get(`${BASE}/health-status`, () =>
    HttpResponse.json({ current: healthTerkini(), history: healthStatus, monthly: monthlyHealthMock() })
  ),

  // GET /api/predictions
  http.get(`${BASE}/predictions`, () => HttpResponse.json(predictions)),

  // --- Kontrol (Web → IoT) ---
  http.get(`${BASE}/control`, () => HttpResponse.json(control)),
  http.put(`${BASE}/control/setpoint`, async ({ request }) => {
    const body = await request.json();
    if (body.pirolisis) control.pirolisis = { ...control.pirolisis, ...body.pirolisis };
    if (body.tungku) control.tungku = { ...control.tungku, ...body.tungku };
    refreshMockAiSetpoint();
    return HttpResponse.json(control);
  }),
  http.put(`${BASE}/control/kontrol`, async ({ request }) => {
    const body = await request.json();
    if (typeof body.blower === 'boolean') control.blower = body.blower;
    if (typeof body.feeder === 'boolean') control.feeder = body.feeder;
    if (typeof body.alarm === 'boolean') control.alarm = body.alarm;
    return HttpResponse.json(control);
  }),

  http.put(`${BASE}/ai/feeder-mode`, async ({ request }) => {
    const body = await request.json();
    refreshMockAiSetpoint();
    const next = String(body.mode || '').toLowerCase();
    if (!['off', 'observe', 'auto'].includes(next)) return HttpResponse.json({ message: 'Mode tidak valid.' }, { status: 400 });
    // Kontrak v2: AUTO terkunci (model masih decision support).
    if (next === 'auto') {
      return HttpResponse.json({ message: control.ai_feeder.auto_lock_reason }, { status: 423 });
    }
    control.ai_feeder.mode = next;
    return HttpResponse.json(control.ai_feeder);
  }),

  http.get(`${BASE}/ai/status`, () => HttpResponse.json({ feeder: control.ai_feeder })),

  // --- CRUD /api/members ---
  http.get(`${BASE}/members`, () => HttpResponse.json(members)),
  http.post(`${BASE}/members`, async ({ request }) => {
    const body = await request.json();
    const item = { id: nextId(members), created_at: new Date().toISOString(), foto: '', ...body };
    members = [...members, item];
    return HttpResponse.json(item, { status: 201 });
  }),
  http.put(`${BASE}/members/:id`, async ({ params, request }) => {
    const id = Number(params.id);
    const body = await request.json();
    const idx = members.findIndex((m) => m.id === id);
    if (idx === -1) return HttpResponse.json({ message: 'Anggota tidak ditemukan.' }, { status: 404 });
    members[idx] = { ...members[idx], ...body, id };
    return HttpResponse.json(members[idx]);
  }),
  http.delete(`${BASE}/members/:id`, ({ params }) => {
    const id = Number(params.id);
    members = members.filter((m) => m.id !== id);
    return HttpResponse.json({ id });
  }),

  // --- CRUD /api/sales ---
  http.get(`${BASE}/sales`, () => HttpResponse.json(sales)),
  http.post(`${BASE}/sales`, async ({ request }) => {
    const body = await request.json();
    const total_harga = Number(body.jumlah_liter) * Number(body.harga_per_liter);
    const item = { id: nextId(sales), created_at: new Date().toISOString(), ...body, total_harga };
    sales = [item, ...sales];
    return HttpResponse.json(item, { status: 201 });
  }),
  http.put(`${BASE}/sales/:id`, async ({ params, request }) => {
    const id = Number(params.id);
    const body = await request.json();
    const idx = sales.findIndex((s) => s.id === id);
    if (idx === -1) return HttpResponse.json({ message: 'Penjualan tidak ditemukan.' }, { status: 404 });
    const merged = { ...sales[idx], ...body, id };
    merged.total_harga = Number(merged.jumlah_liter) * Number(merged.harga_per_liter);
    sales[idx] = merged;
    return HttpResponse.json(merged);
  }),
  http.delete(`${BASE}/sales/:id`, ({ params }) => {
    const id = Number(params.id);
    sales = sales.filter((s) => s.id !== id);
    return HttpResponse.json({ id });
  }),

  // GET /api/sales/summary?dari&sampai
  http.get(`${BASE}/sales/summary`, ({ request }) => {
    const url = new URL(request.url);
    const dari = url.searchParams.get('dari');
    const sampai = url.searchParams.get('sampai');
    const terfilter = sales.filter((s) => {
      if (dari && s.tanggal < dari) return false;
      if (sampai && s.tanggal > sampai) return false;
      return true;
    });
    const totalLiter = terfilter.reduce((a, s) => a + Number(s.jumlah_liter), 0);
    const totalPendapatan = terfilter.reduce((a, s) => a + Number(s.total_harga), 0);
    return HttpResponse.json({
      periode: { dari: dari || null, sampai: sampai || null },
      jumlah_transaksi: terfilter.length,
      total_liter: Number(totalLiter.toFixed(1)),
      total_pendapatan: totalPendapatan,
    });
  }),
];
