import { useCallback, useEffect, useRef, useState } from 'react';
import Topbar from '../../components/layout/Topbar';
import DataTable from '../../components/DataTable';
import Reveal from '../../components/Reveal';
import Toast from '../../components/Toast';
import { useToast } from '../../hooks/useToast';
import { api } from '../../services/api';
import { formatAngka, formatJam, formatTanggal } from '../../lib/format';

const svg = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' };

const MODEL_LABEL = {
  yield: 'Yield · acuan L/kg',
  quality: 'Quality · skor performa',
  feeder: 'Feeder · rekomendasi',
  monthly_health: 'Monthly health · risiko',
};

const STATUS_BADGE = {
  success: 'b-normal',
  blocked: 'b-warning',
  failed: 'b-critical',
  running: 'b-warning',
};

const waktu = (iso) => (iso ? `${formatTanggal(iso)} · ${formatJam(iso)}` : '—');

// Admin: pantau kesiapan data latih dan jalankan siklus training automation.
export default function Training() {
  const { toast, toastProps } = useToast();
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null); // 'run' | 'dataset'
  const aktif = useRef(true);

  const muat = useCallback(async () => {
    try {
      const res = await api.get('/training/status');
      if (aktif.current) { setStatus(res); setError(null); }
    } catch (e) {
      if (aktif.current) setError(e);
    } finally {
      if (aktif.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aktif.current = true;
    muat();
    return () => { aktif.current = false; };
  }, [muat]);

  async function jalankan() {
    setBusy('run');
    try {
      const res = await api.post('/training/run', {});
      toast(res.status === 'success' ? 'Siklus training selesai.' : `Training berhenti: ${res.status}.`);
      await muat();
    } catch (e) {
      toast(e.message || 'Gagal menjalankan training.');
    } finally {
      setBusy(null);
    }
  }

  async function ekspor() {
    setBusy('dataset');
    try {
      const res = await api.post('/training/dataset', {});
      toast(`Dataset diekspor ke ${res.dir}`);
      await muat();
    } catch (e) {
      toast(e.message || 'Gagal mengekspor dataset.');
    } finally {
      setBusy(null);
    }
  }

  const models = status ? Object.entries(status.readiness.models) : [];
  const siap = models.filter(([, m]) => m.ready).length;

  const runColumns = [
    { key: 'waktu', header: 'Mulai', render: (r) => <span className="whitespace-nowrap">{waktu(r.started_at)}</span> },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <span className={`badge ${STATUS_BADGE[r.status] || 'b-warning'}`}>
          <span className="pip" />
          {r.status}
        </span>
      ),
    },
    { key: 'trigger', header: 'Pemicu', render: (r) => <span className="capitalize">{r.trigger}{r.actor ? ` · ${r.actor}` : ''}</span> },
    { key: 'rows', header: 'Baris', align: 'right', cellClass: 'tnum', render: (r) => formatAngka(r.rows) },
    { key: 'promoted', header: 'Dipromosikan', render: (r) => (r.promoted ? 'Ya' : 'Tidak') },
    { key: 'message', header: 'Catatan', render: (r) => <span className="text-tinta-60 text-[13px]">{r.message || '—'}</span> },
  ];

  return (
    <>
      <Topbar crumb="Admin · Training Model" title="Training Automation" />

      <Reveal className="flex gap-3 items-start bg-amber-lembut border border-[#EAC9AE] rounded-md px-4 py-[13px] mb-6">
        <svg viewBox="0 0 24 24" className="w-[19px] h-[19px] flex-none text-amber-teks mt-px" {...svg} strokeWidth="1.9">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8h.01" />
          <path d="M11 12h1v4h1" />
        </svg>
        <p className="text-[13px] leading-[1.55] text-amber-teks">
          Model yang terpasang sekarang masih dilatih dari <b>data sintetis</b>. Halaman ini menyiapkan
          penggantinya dari <b>data produksi nyata</b>: dataset diekspor dengan kontrak fitur yang sama,
          pelatihan hanya dijalankan bila datanya sudah cukup, dan model baru <b>tidak dipasang otomatis</b>
          sebelum lolos validasi serta diizinkan tim.
        </p>
      </Reveal>

      {loading ? (
        <div className="card p-10 text-center text-tinta-40">Memuat status training…</div>
      ) : error ? (
        <div className="card p-10 text-center text-critical-teks">Gagal memuat status training: {error.message}</div>
      ) : (
        <>
          {/* Ringkasan + aksi */}
          <Reveal className="card mb-5">
            <div className="card-hd flex-wrap gap-3">
              <div>
                <h3 className="text-[16px] font-semibold">Kesiapan data latih</h3>
                <div className="text-[13px] text-tinta-60">
                  {siap} dari {models.length} model siap dilatih · {formatAngka(status.readiness.totals.sessions)} sesi produksi tercatat
                </div>
              </div>
              <div className="flex gap-2 flex-wrap">
                <button onClick={ekspor} disabled={busy !== null} className="btn btn-outline px-4 py-[9px] text-[14px] disabled:opacity-60">
                  {busy === 'dataset' ? 'Mengekspor…' : 'Ekspor dataset'}
                </button>
                <button onClick={jalankan} disabled={busy !== null || status.running} className="btn btn-primary px-4 py-[9px] text-[14px] disabled:opacity-60">
                  {busy === 'run' || status.running ? 'Menjalankan…' : 'Jalankan training'}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[14px]">
                <thead>
                  <tr>
                    {['Model', 'Baris berlabel', 'Minimum', 'Train / Val / Test', 'Status'].map((h, i) => (
                      <th key={h} className={`bg-permukaan-2 border-b border-border text-[11px] tracking-[.07em] uppercase text-tinta-40 font-semibold px-5 py-[13px] ${i > 0 && i < 4 ? 'text-right' : 'text-left'}`}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {models.map(([kind, m]) => (
                    <tr key={kind} className="[&:last-child>td]:border-b-0">
                      <td className="px-5 py-[13px] border-b border-border">
                        <b className="font-semibold">{MODEL_LABEL[kind] || kind}</b>
                        <br />
                        <span className="text-tinta-40 text-[12px]">{m.features.length} fitur · target {m.target}</span>
                      </td>
                      <td className="px-5 py-[13px] border-b border-border text-right tnum">{formatAngka(m.labeled)}</td>
                      <td className="px-5 py-[13px] border-b border-border text-right tnum text-tinta-60">{formatAngka(m.minimum)}</td>
                      <td className="px-5 py-[13px] border-b border-border text-right tnum text-tinta-60">
                        {m.split.train} / {m.split.validation} / {m.split.test}
                      </td>
                      <td className="px-5 py-[13px] border-b border-border">
                        <span className={`badge ${m.ready ? 'b-normal' : 'b-warning'}`}>
                          <span className="pip" />
                          {m.ready ? 'Siap' : 'Belum cukup'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-[22px] py-4 border-t border-border">
              <div className="text-[13px] font-semibold mb-2">Definisi label yang dipakai</div>
              <ul className="flex flex-col gap-2">
                {models.map(([kind, m]) => (
                  <li key={kind} className="text-[12.5px] text-tinta-60 leading-[1.5]">
                    <b className="text-tinta">{MODEL_LABEL[kind] || kind}:</b> {m.label_definition}
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>

          {/* Celah data */}
          {status.readiness.gaps.length > 0 && (
            <Reveal delay={40} className="card mb-5">
              <div className="card-hd">
                <h3 className="text-[16px] font-semibold">Celah data yang perlu dilengkapi</h3>
              </div>
              <ul className="px-[22px] py-4 flex flex-col gap-[7px]">
                {status.readiness.gaps.map((g) => (
                  <li key={g} className="text-[13.5px] text-warning-teks flex gap-2">
                    <span aria-hidden>•</span>
                    {g}
                  </li>
                ))}
              </ul>
            </Reveal>
          )}

          {/* Konfigurasi */}
          <Reveal delay={60} className="card mb-5">
            <div className="card-hd">
              <h3 className="text-[16px] font-semibold">Konfigurasi</h3>
            </div>
            <dl className="px-[22px] py-3">
              {[
                ['Training automation', status.enabled ? 'Aktif' : 'Nonaktif (TRAINING_ENABLED=false)'],
                ['Promosi model otomatis', status.auto_promote ? 'Ya' : 'Tidak — model baru dipasang manual setelah ditinjau'],
                ['Perintah trainer', status.trainer.command],
                ['Skrip trainer', status.trainer.script_exists ? 'Ditemukan' : 'Tidak ditemukan'],
                ['Kontrak model aktif', status.active_contract || '—'],
                ['Folder model', status.model_dir],
                ['Folder kerja', status.work_dir],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 py-[9px] border-b border-border last:border-b-0 text-[13.5px]">
                  <dt className="text-tinta-60">{k}</dt>
                  <dd className="text-right font-medium text-tinta break-all min-w-0">{v}</dd>
                </div>
              ))}
            </dl>
            {!status.trainer.script_exists && (
              <p className="mx-[22px] mb-4 text-[12.5px] leading-[1.5] text-warning-teks bg-warning-bg border border-[#ECD7A6] rounded-md px-3 py-2">
                {status.trainer.note}
              </p>
            )}
          </Reveal>

          {/* Riwayat run */}
          <Reveal delay={80} className="card">
            <div className="card-hd">
              <h3 className="text-[16px] font-semibold">Riwayat training</h3>
              <span className="text-[13px] text-tinta-60">10 terakhir</span>
            </div>
            <DataTable
              columns={runColumns}
              rows={status.runs}
              emptyMessage="Belum ada siklus training yang dijalankan."
            />
          </Reveal>
        </>
      )}

      <Toast {...toastProps} />
    </>
  );
}
