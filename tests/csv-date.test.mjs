import test from 'node:test';
import assert from 'node:assert/strict';
import { toCsv } from '../frontend/src/lib/csv.js';
import { filterTanggal } from '../backend/src/lib/dateRange.js';

test('CSV menjaga karakter, pemisah, kutip, baris baru, null dan presisi angka', () => {
  const values = ['Suhu 400°C; "aman"\nBaris kedua', 12.34567, null, false, -2, '=1+2', ' @SUM(A1)', '\tformula'];
  const result = toCsv(values.map((_, i) => ({ header: `c${i}`, value: (r) => r[i] })), [values]);
  assert.equal(result, 'c0;c1;c2;c3;c4;c5;c6;c7\r\n"Suhu 400°C; ""aman""\nBaris kedua";12,34567;;tidak;-2;\'=1+2;\' @SUM(A1);\'\tformula');
});

test('tanggal rekap memakai batas WIB inklusif dan menolak kalender/rentang invalid', () => {
  const { createdAt } = filterTanggal({ dari: '2026-06-15', sampai: '2026-06-15' });
  assert.equal(createdAt.gte.toISOString(), '2026-06-14T17:00:00.000Z');
  assert.equal(createdAt.lte.toISOString(), '2026-06-15T16:59:59.999Z');
  assert.deepEqual(filterTanggal({}), {});
  for (const query of [
    { dari: '2026-02-30' }, { sampai: '2026-13-01' }, { dari: 'abc' },
    { dari: ['2026-06-15'] }, { dari: '2026-06-16', sampai: '2026-06-15' },
  ]) assert.throws(() => filterTanggal(query), { status: 400 });
});
