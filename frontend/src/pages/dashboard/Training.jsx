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
  const [acuan, setAcuan] = useState(null);
  const [validasi, setValidasi] = useState(null);
  const [formAcuan, setFormAcuan] = useState({ value_per_kg: '', basis: 'mass_kg_per_kg', effective_from: '', note: '' });
  const [formValidasi, setFormValidasi] = useState({ scope: 'field', validated_by: '', notes: '' });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null); // 'run' | 'dataset'
  const aktif = useRef(true);

  const muat = useCallback(async () => {
    try {
      const [res, ref, val] = await Promise.all([
        api.get('/training/status'),
        api.get('/training/output-reference'),
        api.get('/training/validation'),
      ]);
      if (!aktif.current) return;
      setStatus(res);
      setAcuan(ref);
      setValidasi(val);
      setError(null);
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

  async function simpanAcuan() {
    setBusy('acuan');
    try {
      await api.post('/training/output-reference', {
        value_per_kg: Number(String(formAcuan.value_per_kg).replace(',', '.')),
        basis: formAcuan.basis,
        effective_from: formAcuan.effective_from || undefined,
        note: formAcuan.note,
      });
      toast('Acuan output tersimpan.');
      setFormAcuan({ value_per_kg: '', basis: 'mass_kg_per_kg', effective_from: '', note: '' });
      await muat();
    } catch (e) {
      toast(e.message || 'Gagal menyimpan acuan.');
    } finally {
      setBusy(null);
    }
  }

  async function simpanValidasi(approved) {
    setBusy('validasi');
    try {
      await api.post('/training/validation', { ...formValidasi, approved, contract: status?.active_contract });
      toast(approved ? 'Persetujuan validasi dicatat.' : 'Catatan validasi dicatat.');
      setFormValidasi({ scope: 'field', validated_by: '', notes: '' });
      await muat();
    } catch (e) {
      toast(e.message || 'Gagal menyimpan catatan validasi.');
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

          {/* Acuan output yang dapat diaudit */}
          <Reveal delay={65} className="card mb-5">
            <div className="card-hd flex-wrap gap-2">
              <div>
                <h3 className="text-[16px] font-semibold">Acuan output minyak</h3>
                <div className="text-[13px] text-tinta-60">
                  Dipakai menilai performa tiap sesi. Acuan yang ditetapkan di sini mengalahkan perkiraan model.
                </div>
              </div>
              {acuan?.active ? (
                <span className="badge b-normal"><span className="pip" />Sudah ditetapkan</span>
              ) : (
                <span className="badge b-warning"><span className="pip" />Masih memakai model</span>
              )}
            </div>

            <div className="px-[22px] py-4">
              {acuan?.active ? (
                <p className="text-[13.5px] text-tinta-60 mb-4">
                  Berlaku sekarang: <b className="text-tinta tnum">{formatAngka(acuan.active.value_per_kg, { maximumFractionDigits: 4 })}</b>
                  {' '}per kg input ({acuan.active.basis === 'mass_kg_per_kg' ? 'kg minyak' : 'liter'}),
                  sejak {formatTanggal(acuan.active.effective_from)}
                  {acuan.active.created_by ? ` · dicatat ${acuan.active.created_by}` : ''}.
                </p>
              ) : (
                <p className="text-[13.5px] text-warning-teks mb-4">
                  Belum ada acuan yang ditetapkan tim, sehingga penilaian performa masih memakai perkiraan model.
                </p>
              )}

              <div className="grid grid-cols-[150px_180px_180px] gap-3 mb-3 max-[860px]:grid-cols-1">
                <label className="flex flex-col gap-[6px] text-[13px] font-semibold">
                  Nilai per kg input
                  <input
                    className="form-input tnum"
                    inputMode="decimal"
                    placeholder="mis. 0,55"
                    value={formAcuan.value_per_kg}
                    onChange={(e) => setFormAcuan({ ...formAcuan, value_per_kg: e.target.value })}
                  />
                </label>
                <label className="flex flex-col gap-[6px] text-[13px] font-semibold">
                  Satuan
                  <select className="form-select" value={formAcuan.basis} onChange={(e) => setFormAcuan({ ...formAcuan, basis: e.target.value })}>
                    <option value="mass_kg_per_kg">kg minyak per kg input</option>
                    <option value="volume_l_per_kg">liter per kg input</option>
                  </select>
                </label>
                <label className="flex flex-col gap-[6px] text-[13px] font-semibold">
                  Berlaku sejak
                  <input
                    type="date"
                    className="form-input"
                    value={formAcuan.effective_from}
                    onChange={(e) => setFormAcuan({ ...formAcuan, effective_from: e.target.value })}
                  />
                </label>
              </div>
              <label className="flex flex-col gap-[6px] text-[13px] font-semibold mb-3">
                Dasar penetapan (wajib, untuk audit)
                <textarea
                  rows={2}
                  className="form-input"
                  placeholder="mis. rata-rata 20 sesi sehat Oktober 2026, disetujui rapat tim 1 Nov"
                  value={formAcuan.note}
                  onChange={(e) => setFormAcuan({ ...formAcuan, note: e.target.value })}
                />
              </label>
              <button onClick={simpanAcuan} disabled={busy !== null} className="btn btn-primary px-4 py-[9px] text-[14px] disabled:opacity-60">
                {busy === 'acuan' ? 'Menyimpan…' : 'Tetapkan acuan'}
              </button>

              {acuan?.rows?.length > 1 && (
                <div className="mt-4 text-[12.5px] text-tinta-60">
                  Riwayat: {acuan.rows.length} acuan tercatat. Sesi memakai acuan yang berlaku pada waktunya,
                  jadi penetapan baru tidak mengubah penilaian sesi lampau.
                </div>
              )}
            </div>
          </Reveal>

          {/* Validasi lapangan & commissioning keselamatan */}
          <Reveal delay={70} className="card mb-5">
            <div className="card-hd flex-wrap gap-2">
              <div>
                <h3 className="text-[16px] font-semibold">Validasi model</h3>
                <div className="text-[13px] text-tinta-60">
                  Syarat sebelum keluaran model dipakai rutin, dan sebelum mode AUTO feeder boleh dibuka.
                </div>
              </div>
              {validasi?.snapshot?.complete ? (
                <span className="badge b-normal"><span className="pip" />Lengkap</span>
              ) : (
                <span className="badge b-warning"><span className="pip" />Belum lengkap</span>
              )}
            </div>

            <div className="px-[22px] py-4">
              <div className="flex flex-col gap-2 mb-4">
                {(validasi?.snapshot?.required_scopes || ['field', 'safety']).map((scope) => {
                  const ok = validasi?.snapshot?.approved?.includes(scope);
                  return (
                    <div key={scope} className="flex items-center justify-between gap-3 px-4 py-[11px] rounded-md border border-border bg-permukaan">
                      <span className="text-[13.5px]">
                        <b className="font-semibold">{scope === 'field' ? 'Validasi lapangan' : 'Commissioning keselamatan'}</b>
                        <br />
                        <span className="text-tinta-60 text-[12.5px]">
                          {scope === 'field'
                            ? 'Keluaran model sudah dibandingkan dengan hasil mesin nyata.'
                            : 'Interlock dan prosedur keselamatan sudah diperiksa di lapangan.'}
                        </span>
                      </span>
                      <span className={`badge ${ok ? 'b-normal' : 'b-warning'}`}>
                        <span className="pip" />
                        {ok ? 'Disetujui' : 'Belum'}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-[200px_1fr] gap-3 mb-3 max-[860px]:grid-cols-1">
                <label className="flex flex-col gap-[6px] text-[13px] font-semibold">
                  Lingkup
                  <select className="form-select" value={formValidasi.scope} onChange={(e) => setFormValidasi({ ...formValidasi, scope: e.target.value })}>
                    <option value="field">Validasi lapangan</option>
                    <option value="safety">Commissioning keselamatan</option>
                  </select>
                </label>
                <label className="flex flex-col gap-[6px] text-[13px] font-semibold">
                  Penanggung jawab
                  <input
                    className="form-input"
                    placeholder="Nama lengkap"
                    value={formValidasi.validated_by}
                    onChange={(e) => setFormValidasi({ ...formValidasi, validated_by: e.target.value })}
                  />
                </label>
              </div>
              <label className="flex flex-col gap-[6px] text-[13px] font-semibold mb-3">
                Catatan bukti validasi (wajib bila menyetujui)
                <textarea
                  rows={2}
                  className="form-input"
                  placeholder="Apa yang diuji, kapan, dan hasilnya"
                  value={formValidasi.notes}
                  onChange={(e) => setFormValidasi({ ...formValidasi, notes: e.target.value })}
                />
              </label>
              <div className="flex gap-2 flex-wrap">
                <button onClick={() => simpanValidasi(false)} disabled={busy !== null} className="btn btn-outline px-4 py-[9px] text-[14px] disabled:opacity-60">
                  Catat tanpa menyetujui
                </button>
                <button onClick={() => simpanValidasi(true)} disabled={busy !== null} className="btn btn-primary px-4 py-[9px] text-[14px] disabled:opacity-60">
                  {busy === 'validasi' ? 'Menyimpan…' : 'Setujui lingkup ini'}
                </button>
              </div>
              <p className="mt-3 text-[12px] text-tinta-40 leading-[1.5]">
                Persetujuan dicatat atas nama penanggung jawab beserta waktunya, dan terikat pada kontrak model
                yang sedang aktif. Mengganti model berarti validasinya perlu diulang.
              </p>
            </div>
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
