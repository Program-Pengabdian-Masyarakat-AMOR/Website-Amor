import { createRequire } from 'node:module';
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const prisma = new PrismaClient();

if (process.env.AMOR_SMOKE !== '1' || !process.env.DATABASE_URL?.includes('/.smoke/')) throw new Error('Seed ini hanya untuk database smoke test terisolasi.');

try {
  for (const role of ['admin', 'operator', 'management']) {
    await prisma.user.create({ data: { username: `smoke_${role}`, role, passwordHash: await bcrypt.hash('SmokeLocal123!', 10) } });
  }
  const times = [
    ...Array(5001).fill('2026-06-15T12:00:00.000Z'),
    '2026-06-14T16:59:59.999Z', '2026-06-14T17:00:00.000Z',
    '2026-06-15T16:59:59.999Z', '2026-06-15T17:00:00.000Z',
  ];
  for (let start = 0; start < times.length; start += 250) {
    const batch = times.slice(start, start + 250).map((value, i) => ({ sessionId: `SMOKE-${start + i}`, createdAt: new Date(value) }));
    await prisma.productionLog.createMany({ data: batch.map((row) => ({ ...row,
      beratSampahTotal: 15.23456, beratMinyakTotal: 6.12345, yieldPercent: 40.19, waktuProsesDetik: 1234567,
      suhuPirolisisAvg: 390.2, suhuTungkuAvg: 790.3, suhuPirolisisFiltered: 391.123, suhuTungkuFiltered: 791.456,
      pirolisisSetpointBawah: 350, pirolisisSetpointAtas: 410, tungkuSetpointBawah: 700, tungkuSetpointAtas: 850,
    })) });
    await prisma.healthStatus.createMany({ data: batch.map((row, i) => ({ ...row, status: 'normal', keterangan: start === 0 && i === 0 ? '=1+2' : 'Suhu 400°C; "aman"\nBaris kedua — café' })) });
    await prisma.feederMovement.createMany({ data: batch.map(({ createdAt }) => ({ createdAt, action: 'off', source: 'manual', reason: 'Uji; "feeder"\nTidak ke perangkat', suhuPirolisis: 390.123, suhuTungku: 790.456, beratSampah: 1.23456, aiScore: 0.654321 })) });
  }
  await prisma.prediction.create({ data: { sessionId: 'SMOKE-0', predictedYield: 41.23456, actualYield: 40.19 } });
  await prisma.member.create({ data: { nama: 'Anggota Smoke', nimNip: 'SMOKE-1', jabatan: 'Operator', kontak: 'smoke@example.test' } });
  await prisma.sale.create({ data: { tanggal: '2026-06-15', jumlahLiter: 10, hargaPerLiter: 6000, totalHarga: 60000, pembeli: 'Pembeli Smoke' } });
  await prisma.systemConnectionLog.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ component: 'firebase', status: i % 2 ? 'connected' : 'disconnected', message: `Riwayat smoke ${i}` })) });
  console.log('[smoke] Fixture siap: 5.005 produksi, health, dan feeder; akun khusus pengujian.');
} finally {
  await prisma.$disconnect();
}
