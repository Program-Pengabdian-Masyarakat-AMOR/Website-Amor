import { prisma } from '../lib/prisma.js';
import { aiContract } from './aiEngine.js';

// Validasi lapangan & commissioning keselamatan (laporan, Saran butir 4):
// "Melakukan validasi lapangan dan commissioning keselamatan sebelum hasil model
// digunakan secara rutin sebagai dasar keputusan operasional."
//
// Dua lingkup wajib disetujui sebelum mode AUTO boleh dibuka:
//   field  — model sudah dibandingkan dengan hasil mesin nyata
//   safety — interlock & prosedur keselamatan sudah di-commissioning
export const VALIDATION_SCOPES = ['field', 'safety'];

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

// Cache agar status feeder (sinkron) tidak perlu menyentuh database tiap kali.
let cache = { contract: null, approved: new Set(), checkedAt: 0 };
const CACHE_MS = 30_000;

export function sanitizeValidation(body = {}) {
  const scope = String(body.scope || '').toLowerCase();
  if (!VALIDATION_SCOPES.includes(scope)) throw badRequest(`Lingkup harus salah satu dari: ${VALIDATION_SCOPES.join(', ')}.`);

  const contract = String(body.contract || aiContract() || '').trim();
  if (!contract) throw badRequest('Kontrak model tidak diketahui; tidak dapat dicatat.');

  const validatedBy = String(body.validated_by || '').trim();
  if (validatedBy.length < 3) throw badRequest('Nama penanggung jawab validasi wajib diisi.');

  const notes = String(body.notes || '').trim();
  if (body.approved === true && notes.length < 10) {
    throw badRequest('Persetujuan wajib disertai catatan bukti validasi (minimal 10 karakter).');
  }

  return {
    contract: contract.slice(0, 200),
    scope,
    approved: body.approved === true,
    validatedBy: validatedBy.slice(0, 120),
    notes: notes.slice(0, 2000) || null,
  };
}

export const validationDTO = (v) => ({
  id: v.id,
  contract: v.contract,
  scope: v.scope,
  approved: v.approved,
  validated_by: v.validatedBy,
  validated_at: v.validatedAt,
  notes: v.notes,
});

export async function listValidations({ contract = null, limit = 50 } = {}) {
  const rows = await prisma.modelValidation.findMany({
    where: contract ? { contract } : undefined,
    orderBy: { id: 'desc' },
    take: Math.min(200, Math.max(1, Number(limit) || 50)),
  });
  return rows.map(validationDTO);
}

export async function createValidation(body, actor) {
  const data = sanitizeValidation(body);
  const row = await prisma.modelValidation.create({
    data: { ...data, validatedBy: data.validatedBy || actor || 'tidak diketahui' },
  });
  cache = { contract: null, approved: new Set(), checkedAt: 0 }; // paksa segarkan
  return validationDTO(row);
}

/** Lingkup yang sudah disetujui untuk satu kontrak model (persetujuan terbaru yang menentukan). */
export async function approvedScopes(contract = aiContract()) {
  if (!contract) return new Set();
  const rows = await prisma.modelValidation.findMany({
    where: { contract },
    orderBy: { id: 'asc' },
  });
  const latest = new Map();
  for (const r of rows) latest.set(r.scope, r.approved); // baris terbaru menimpa yang lama
  return new Set([...latest.entries()].filter(([, ok]) => ok).map(([scope]) => scope));
}

/** Segarkan cache; dipanggil saat startup dan sebelum keputusan penting. */
export async function refreshValidationCache(contract = aiContract()) {
  cache = { contract, approved: await approvedScopes(contract), checkedAt: Date.now() };
  return cache;
}

/** Snapshot sinkron untuk status; otomatis menyegarkan bila sudah kedaluwarsa. */
export function validationSnapshot(contract = aiContract()) {
  const fresh = cache.contract === contract && Date.now() - cache.checkedAt < CACHE_MS;
  if (!fresh) {
    // Segarkan di latar; pemanggil sinkron tetap menerima snapshot terakhir.
    refreshValidationCache(contract).catch(() => {});
  }
  const approved = cache.contract === contract ? cache.approved : new Set();
  const missing = VALIDATION_SCOPES.filter((s) => !approved.has(s));
  return {
    contract,
    approved: [...approved],
    missing,
    complete: missing.length === 0,
    required_scopes: VALIDATION_SCOPES,
    checked_at: cache.checkedAt ? new Date(cache.checkedAt).toISOString() : null,
  };
}

/** Gerbang tegas (async) untuk keputusan yang tidak boleh salah, mis. membuka AUTO. */
export async function requireValidated(contract = aiContract()) {
  const approved = await approvedScopes(contract);
  const missing = VALIDATION_SCOPES.filter((s) => !approved.has(s));
  return { ok: missing.length === 0, missing, approved: [...approved], contract };
}
