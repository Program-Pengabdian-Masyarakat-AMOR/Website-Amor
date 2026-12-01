import { prisma } from '../lib/prisma.js';

// Riwayat gangguan/perawatan mesin (laporan, Saran butir 1).
// Dipakai dua hal: catatan operasional, dan LABEL untuk model Monthly Health.

export const FAULT_CATEGORIES = ['sensor', 'pemanas', 'feeder', 'kebocoran', 'listrik', 'lainnya'];
export const FAULT_SEVERITIES = ['ringan', 'sedang', 'berat'];

// Gangguan yang dianggap "kejadian berisiko" saat melabeli Monthly Health.
const LABEL_SEVERITIES = new Set(
  (process.env.AI_HEALTH_LABEL_SEVERITIES || 'sedang,berat').split(',').map((s) => s.trim()).filter(Boolean)
);
// Rentang hari setelah jendela riwayat yang dipakai mencari gangguan.
export const FAULT_LOOKAHEAD_DAYS = Math.max(1, Number(process.env.AI_HEALTH_FAULT_LOOKAHEAD_DAYS) || 14);

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

export function sanitizeFault(body = {}) {
  const occurredAt = body.occurred_at ? new Date(body.occurred_at) : null;
  if (!occurredAt || Number.isNaN(occurredAt.getTime())) throw badRequest('Waktu kejadian wajib diisi dan harus valid.');
  if (occurredAt.getTime() > Date.now() + 60_000) throw badRequest('Waktu kejadian tidak boleh di masa depan.');

  const category = String(body.category || '').toLowerCase();
  if (!FAULT_CATEGORIES.includes(category)) throw badRequest(`Kategori harus salah satu dari: ${FAULT_CATEGORIES.join(', ')}.`);

  const severity = String(body.severity || '').toLowerCase();
  if (!FAULT_SEVERITIES.includes(severity)) throw badRequest(`Tingkat harus salah satu dari: ${FAULT_SEVERITIES.join(', ')}.`);

  const description = String(body.description || '').trim();
  if (description.length < 5) throw badRequest('Keterangan gangguan minimal 5 karakter.');

  const downtime = Number(body.downtime_minutes);
  if (body.downtime_minutes != null && (!Number.isFinite(downtime) || downtime < 0 || downtime > 100000)) {
    throw badRequest('Lama berhenti harus angka menit yang wajar.');
  }

  return {
    occurredAt,
    category,
    severity,
    description: description.slice(0, 1000),
    downtimeMinutes: Number.isFinite(downtime) ? Math.round(downtime) : 0,
    sessionId: body.session_id ? String(body.session_id).slice(0, 64) : null,
  };
}

export const faultDTO = (f) => ({
  id: f.id,
  occurred_at: f.occurredAt,
  category: f.category,
  severity: f.severity,
  downtime_minutes: f.downtimeMinutes,
  description: f.description,
  session_id: f.sessionId,
  recorded_by: f.recordedBy,
  created_at: f.createdAt,
});

export async function listFaults({ limit = 100 } = {}) {
  const rows = await prisma.machineFault.findMany({
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    take: Math.min(500, Math.max(1, Number(limit) || 100)),
  });
  return rows.map(faultDTO);
}

export async function createFault(body, actor) {
  const data = sanitizeFault(body);
  const row = await prisma.machineFault.create({ data: { ...data, recordedBy: actor || null } });
  return faultDTO(row);
}

export async function deleteFault(id) {
  const n = Number(id);
  if (!Number.isInteger(n)) throw badRequest('ID gangguan tidak valid.');
  const { count } = await prisma.machineFault.deleteMany({ where: { id: n } });
  return { id: n, deleted: count > 0 };
}

/** Semua gangguan, dipakai pelabelan dataset (urut naik agar pencarian rentang mudah). */
export async function allFaultsForLabeling() {
  return prisma.machineFault.findMany({ orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
}

/**
 * Label Monthly Health: 1 bila ada gangguan berisiko dalam `FAULT_LOOKAHEAD_DAYS`
 * SETELAH akhir jendela riwayat. Pelabelan hanya melihat ke depan dari jendela,
 * sehingga tidak membocorkan informasi ke dalam fitur.
 */
export function faultLabel(faults, windowEnd, lookaheadDays = FAULT_LOOKAHEAD_DAYS) {
  if (!windowEnd) return null;
  const start = windowEnd instanceof Date ? windowEnd.getTime() : new Date(windowEnd).getTime();
  const end = start + lookaheadDays * 24 * 60 * 60 * 1000;
  const risky = faults.filter((f) => LABEL_SEVERITIES.has(f.severity));
  const hit = risky.some((f) => {
    const t = f.occurredAt instanceof Date ? f.occurredAt.getTime() : new Date(f.occurredAt).getTime();
    return t >= start && t <= end;
  });
  return hit ? 1 : 0;
}

/** Apakah pelabelan sudah layak: butuh gangguan tercatat agar labelnya tidak semuanya 0. */
export function labelingReady(faults) {
  const risky = faults.filter((f) => LABEL_SEVERITIES.has(f.severity));
  return {
    total: faults.length,
    risky: risky.length,
    ready: risky.length >= Math.max(1, Number(process.env.AI_HEALTH_MIN_FAULTS) || 5),
    minimum: Math.max(1, Number(process.env.AI_HEALTH_MIN_FAULTS) || 5),
    label_severities: [...LABEL_SEVERITIES],
    lookahead_days: FAULT_LOOKAHEAD_DAYS,
  };
}
