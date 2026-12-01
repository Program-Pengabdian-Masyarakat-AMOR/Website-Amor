import { useMemo, useState } from 'react';
import DataTable from '../../components/DataTable';
import Modal from '../../components/Modal';
import ConfirmDialog from '../../components/ConfirmDialog';
import Reveal from '../../components/Reveal';
import Toast from '../../components/Toast';
import { useToast } from '../../hooks/useToast';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { formatAngka, formatJam, formatTanggal } from '../../lib/format';

const svg = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' };

const SEVERITY_BADGE = { ringan: 'b-normal', sedang: 'b-warning', berat: 'b-critical' };
const KOSONG = { occurred_at: '', category: 'sensor', severity: 'sedang', downtime_minutes: '', description: '' };

// Nilai untuk <input type="datetime-local"> dalam waktu lokal.
function sekarangLokal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Riwayat gangguan & perawatan mesin. Dicatat operator di lapangan, ditinjau admin.
// Jadi dasar label model Monthly Health (laporan, Saran butir 1).
export default function Gangguan() {
  const { role } = useAuth();
  const { toast, toastProps } = useToast();
  const { data, loading, error, reload } = useApi(() => api.get('/faults'), []);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(KOSONG);
  const [invalid, setInvalid] = useState({});
  const [saving, setSaving] = useState(false);
  const [hapus, setHapus] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const rows = useMemo(() => data?.rows || [], [data]);
  const kategori = data?.categories || ['sensor', 'pemanas', 'feeder', 'kebocoran', 'listrik', 'lainnya'];
  const tingkat = data?.severities || ['ringan', 'sedang', 'berat'];

  const berisiko = rows.filter((r) => r.severity !== 'ringan').length;
  const totalDowntime = rows.reduce((a, r) => a + Number(r.downtime_minutes || 0), 0);

  function buka() {
    setForm({ ...KOSONG, occurred_at: sekarangLokal() });
    setInvalid({});
    setFormOpen(true);
  }

  async function simpan() {
    const inv = {
      occurred_at: !form.occurred_at,
      description: form.description.trim().length < 5,
    };
    setInvalid(inv);
    if (Object.values(inv).some(Boolean)) return;

    setSaving(true);
    try {
      await api.post('/faults', {
        occurred_at: new Date(form.occurred_at).toISOString(),
        category: form.category,
        severity: form.severity,
        downtime_minutes: form.downtime_minutes === '' ? 0 : Number(form.downtime_minutes),
        description: form.description.trim(),
      });
      toast('Gangguan dicatat.');
      setFormOpen(false);
      await reload();
    } catch (e) {
      toast(e.message || 'Gagal menyimpan catatan gangguan.');
    } finally {
      setSaving(false);
    }
  }

  async function konfirmasiHapus() {
    if (!hapus) return;
    setDeleting(true);
    try {
      await api.delete(`/faults/${hapus.id}`);
      toast('Catatan dihapus.');
      setHapus(null);
      await reload();
    } catch (e) {
      toast(e.message || 'Gagal menghapus.');
    } finally {
      setDeleting(false);
    }
  }

  const columns = [
    {
      key: 'waktu',
      header: 'Waktu kejadian',
      render: (r) => (
        <span className="whitespace-nowrap">
          {formatTanggal(r.occurred_at)}
          <br />
          <span className="text-tinta-40 text-[12.5px]">{formatJam(r.occurred_at)} WIB</span>
        </span>
      ),
    },
    { key: 'kategori', header: 'Bagian', render: (r) => <span className="capitalize">{r.category}</span> },
    {
      key: 'tingkat',
      header: 'Tingkat',
      render: (r) => (
        <span className={`badge ${SEVERITY_BADGE[r.severity] || 'b-warning'}`}>
          <span className="pip" />
          {r.severity}
        </span>
      ),
    },
    { key: 'downtime', header: 'Berhenti (mnt)', align: 'right', cellClass: 'tnum', render: (r) => formatAngka(r.downtime_minutes) },
    { key: 'ket', header: 'Keterangan', render: (r) => <span className="text-tinta-60 text-[13px]">{r.description}</span> },
    { key: 'oleh', header: 'Dicatat oleh', render: (r) => r.recorded_by || '—' },
    ...(role === 'admin'
      ? [{
        key: 'aksi',
        header: 'Aksi',
        align: 'right',
        headClass: 'w-[70px]',
        render: (r) => (
          <button onClick={() => setHapus(r)} aria-label="Hapus" className="p-[7px] rounded-sm text-tinta-40 hover:text-critical-teks hover:bg-critical-bg transition-colors">
            <svg viewBox="0 0 24 24" className="w-[15px] h-[15px]" {...svg} strokeWidth="1.8">
              <path d="M3 6h18" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
            </svg>
          </button>
        ),
      }]
      : []),
  ];

  return (
    <>
      <div className="flex items-end justify-between gap-[18px] flex-wrap mb-6">
        <div>
          <div className="text-[13px] text-tinta-40 mb-[5px]">Beranda · Riwayat Gangguan</div>
          <h1 className="text-[28px] font-semibold max-md:text-[21px]">Riwayat Gangguan Mesin</h1>
          <div className="text-[14px] text-tinta-60 mt-[6px]">
            Catatan kerusakan dan perawatan reaktor. Jadi dasar penilaian kesehatan mesin oleh AI.
          </div>
        </div>
        <button onClick={buka} className="btn btn-primary px-[18px] py-[11px] text-[14.5px]">
          <svg viewBox="0 0 24 24" className="w-[17px] h-[17px]" {...svg} strokeWidth="2">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Catat Gangguan
        </button>
      </div>

      <Reveal className="flex gap-3 items-start bg-amber-lembut border border-[#EAC9AE] rounded-md px-4 py-[13px] mb-6">
        <svg viewBox="0 0 24 24" className="w-[19px] h-[19px] flex-none text-amber-teks mt-px" {...svg} strokeWidth="1.9">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8h.01" />
          <path d="M11 12h1v4h1" />
        </svg>
        <p className="text-[13px] leading-[1.55] text-amber-teks">
          Catat <b>setiap</b> gangguan, sekecil apa pun, beserta waktunya. Catatan inilah yang dipakai
          melatih penilaian kesehatan mesin; tanpa data ini, AI tidak bisa belajar membedakan mesin
          sehat dan mesin bermasalah.
        </p>
      </Reveal>

      <Reveal delay={40} className="grid grid-cols-3 gap-4 mb-5 max-[900px]:grid-cols-1">
        {[
          ['Total catatan', formatAngka(rows.length)],
          ['Sedang / berat', formatAngka(berisiko)],
          ['Total waktu berhenti', `${formatAngka(totalDowntime)} mnt`],
        ].map(([k, v]) => (
          <div key={k} className="card px-5 py-4">
            <div className="text-[12.5px] text-tinta-60">{k}</div>
            <div className="font-body font-bold text-[22px] tnum mt-1">{loading ? '…' : v}</div>
          </div>
        ))}
      </Reveal>

      <Reveal delay={70} className="card">
        <div className="card-hd">
          <h3 className="text-[16px] font-semibold">Catatan gangguan</h3>
          <span className="text-[13px] text-tinta-60">Terbaru lebih dulu</span>
        </div>
        <DataTable
          columns={columns}
          rows={rows}
          loading={loading}
          error={error}
          emptyMessage="Belum ada gangguan tercatat. Semoga tetap begitu — tapi tetap catat kalau terjadi."
        />
      </Reveal>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title="Catat Gangguan Mesin"
        footer={
          <>
            <button onClick={() => setFormOpen(false)} className="btn btn-ghost px-[18px] py-[11px] text-[14.5px]">Batal</button>
            <button onClick={simpan} disabled={saving} className="btn btn-primary px-[18px] py-[11px] text-[14.5px] disabled:opacity-70">
              {saving ? 'Menyimpan…' : 'Simpan'}
            </button>
          </>
        }
      >
        <form onSubmit={(e) => { e.preventDefault(); simpan(); }} noValidate className="flex flex-col gap-4">
          <Field label="Waktu kejadian" required invalid={invalid.occurred_at} errMsg="Waktu kejadian belum diisi.">
            <input
              type="datetime-local"
              className={`form-input ${invalid.occurred_at ? 'invalid' : ''}`}
              value={form.occurred_at}
              max={sekarangLokal()}
              onChange={(e) => setForm({ ...form, occurred_at: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-4 max-[480px]:grid-cols-1">
            <Field label="Bagian yang terganggu" required>
              <select className="form-select" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {kategori.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Field>
            <Field label="Tingkat" required>
              <select className="form-select" value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
                {tingkat.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Lama mesin berhenti (menit)">
            <input
              className="form-input tnum"
              inputMode="numeric"
              placeholder="0 bila tidak sampai berhenti"
              value={form.downtime_minutes}
              onChange={(e) => setForm({ ...form, downtime_minutes: e.target.value.replace(/\D/g, '') })}
            />
          </Field>
          <Field label="Keterangan" required invalid={invalid.description} errMsg="Keterangan minimal 5 karakter.">
            <textarea
              rows={3}
              className={`form-input ${invalid.description ? 'invalid' : ''}`}
              placeholder="Apa yang terjadi dan tindakan yang diambil"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </Field>
          <p className="text-[12px] text-tinta-40 leading-[1.5]">
            Tingkat <b>sedang</b> dan <b>berat</b> dihitung sebagai kejadian berisiko saat melatih model.
          </p>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(hapus)}
        onCancel={() => setHapus(null)}
        onConfirm={konfirmasiHapus}
        title="Hapus catatan gangguan?"
        loading={deleting}
      >
        Catatan <b className="text-tinta font-semibold">{hapus?.category} · {hapus?.severity}</b> pada{' '}
        {hapus ? formatTanggal(hapus.occurred_at) : ''} akan dihapus. Tindakan ini tidak bisa dibatalkan
        dan memengaruhi data latih model.
      </ConfirmDialog>

      <Toast {...toastProps} />
    </>
  );
}

function Field({ label, required, invalid, errMsg, children }) {
  return (
    <div className="flex flex-col gap-[7px]">
      <label className="text-[13px] font-semibold">
        {label} {required && <span className="text-amber-teks">*</span>}
      </label>
      {children}
      {invalid && <span className="text-[12px] text-critical-teks">{errMsg}</span>}
    </div>
  );
}
