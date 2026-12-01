// Jalankan satu siklus training automation dari terminal atau penjadwal (cron).
// Tidak menyentuh Firebase dan tidak mengirim perintah ke mesin.
//
//   npm run training:run            # satu siklus penuh (ekspor -> gerbang -> latih -> validasi)
//   npm run training:status         # hanya laporan kesiapan data
//   npm run training:dataset        # hanya ekspor dataset untuk ditinjau
//
// Contoh cron (setiap Senin 02:00, log ke berkas):
//   0 2 * * 1 cd /var/www/amor/backend && /usr/bin/node-22 scripts/training-run.js >> /var/log/amor-training.log 2>&1
import { resolve } from 'path';
import { prisma } from '../src/lib/prisma.js';
import { getTrainingStatus, runTraining } from '../src/services/trainingAutomation.js';
import { assessReadiness, exportDataset } from '../src/services/trainingDataset.js';

const mode = (process.argv[2] || 'run').replace(/^--/, '');

function printReadiness(readiness) {
  console.log(`Kesiapan data (${readiness.checked_at}):`);
  for (const [kind, m] of Object.entries(readiness.models)) {
    const tanda = m.ready ? 'SIAP  ' : 'belum ';
    console.log(`  ${tanda} ${kind.padEnd(15)} berlabel ${String(m.labeled).padStart(5)} / minimum ${m.minimum}`
      + `  (train ${m.split.train} / val ${m.split.validation} / test ${m.split.test})`);
  }
  if (readiness.gaps.length) {
    console.log('Celah data:');
    readiness.gaps.forEach((g) => console.log(`  - ${g}`));
  }
}

async function main() {
  if (mode === 'status') {
    const status = await getTrainingStatus();
    console.log(`Training automation: ${status.enabled ? 'aktif' : 'nonaktif'}`
      + ` | promosi otomatis: ${status.auto_promote ? 'ya' : 'tidak'}`);
    console.log(`Trainer: ${status.trainer.command} (skrip ${status.trainer.script_exists ? 'ada' : 'TIDAK ADA'})`);
    printReadiness(status.readiness);
    if (status.runs.length) {
      console.log('Run terakhir:');
      status.runs.slice(0, 5).forEach((r) => console.log(
        `  #${r.id} ${r.status.padEnd(8)} ${new Date(r.started_at).toISOString()}`
        + ` ${r.promoted ? '(dipromosikan)' : ''} ${r.message ? `- ${r.message.slice(0, 120)}` : ''}`
      ));
    }
    return 0;
  }

  if (mode === 'dataset') {
    const outDir = resolve(process.env.TRAINING_WORK_DIR || '.training', `dataset-${Date.now()}`);
    const { meta } = await exportDataset(outDir);
    console.log(`Dataset diekspor ke ${outDir}`);
    for (const [kind, f] of Object.entries(meta.files)) {
      console.log(`  ${kind.padEnd(15)} ${f.rows} baris (${f.labeled} berlabel)`);
    }
    printReadiness(await assessReadiness());
    return 0;
  }

  if (mode !== 'run') {
    console.error(`Mode tidak dikenal: ${mode}. Pakai run, status, atau dataset.`);
    return 2;
  }

  const result = await runTraining({ trigger: 'cron', actor: process.env.USER || process.env.USERNAME || 'cron' });
  console.log(`[training] status: ${result.status}${result.promoted ? ' (model dipromosikan)' : ''}`);
  if (result.message) console.log(`[training] ${result.message}`);
  // 'blocked' bukan kegagalan: data memang belum cukup, jadi cron tidak perlu alarm.
  return result.status === 'failed' ? 1 : 0;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((e) => {
    console.error('[training] gagal:', e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
