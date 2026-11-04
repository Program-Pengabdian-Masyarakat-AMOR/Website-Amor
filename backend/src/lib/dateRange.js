const DATE = /^\d{4}-\d{2}-\d{2}$/;
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

// Rentang tanggal inklusif dalam WIB; validasi kalender, bukan hanya bentuk teks.
export function filterTanggal({ dari, sampai }) {
  for (const value of [dari, sampai]) {
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || !DATE.test(value)) throw badRequest('Format tanggal harus YYYY-MM-DD.');
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw badRequest('Tanggal tidak valid.');
  }
  if (dari && sampai && dari > sampai) throw badRequest('Tanggal “dari” tidak boleh setelah tanggal “sampai”.');
  const createdAt = {};
  if (dari) createdAt.gte = new Date(`${dari}T00:00:00+07:00`);
  if (sampai) createdAt.lte = new Date(`${sampai}T23:59:59.999+07:00`);
  return Object.keys(createdAt).length ? { createdAt } : {};
}
