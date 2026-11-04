import { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useApi } from '../hooks/useApi';
import { getSocket } from '../services/socket';
import DataTable from './DataTable';

const COMPONENTS = { backend: 'Backend', firebase: 'Firebase', database: 'Database aplikasi', telemetry: 'Data sensor' };
const STATUS = { started: 'Dimulai', connected: 'Tersambung', disconnected: 'Terputus', stale: 'Kedaluwarsa', fresh: 'Terbaru', simulator: 'Simulator lokal', unconfigured: 'Belum dikonfigurasi' };
const time = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Jakarta' });
const columns = [
  { key: 'time', header: 'Waktu (WIB)', render: (r) => time.format(new Date(r.created_at)) },
  { key: 'component', header: 'Komponen', render: (r) => COMPONENTS[r.component] || r.component },
  { key: 'status', header: 'Status', render: (r) => <span className={`badge ${['disconnected', 'unconfigured'].includes(r.status) ? 'b-critical' : ['stale', 'simulator'].includes(r.status) ? 'b-warning' : 'b-normal'}`}>{STATUS[r.status] || r.status}</span> },
  { key: 'message', header: 'Keterangan' },
];

export default function ConnectionLogs() {
  const [component, setComponent] = useState('');
  const [cursors, setCursors] = useState([]);
  const before = cursors.at(-1);
  const query = new URLSearchParams({ ...(component && { component }), ...(before && { before }) });
  const { data, loading, error, reload } = useApi(() => api.get(`/system/connection-logs?${query}`), [component, before]);
  useEffect(() => {
    const socket = getSocket();
    const onLog = () => { if (!before) reload(); };
    socket.on('connection-log', onLog);
    socket.on('connect', onLog);
    const timer = setInterval(onLog, 15000);
    return () => { socket.off('connection-log', onLog); socket.off('connect', onLog); clearInterval(timer); };
  }, [before, reload]);

  return (
    <section aria-label="Log koneksi sistem" className="card mb-6">
      <div className="card-hd flex-wrap gap-3">
        <div>
          <h2 className="text-[16px] font-semibold">Log koneksi sistem</h2>
          <p className="text-[12px] text-tinta-60 mt-1">Riwayat perubahan koneksi tersimpan, termasuk setelah backend dimulai ulang.</p>
        </div>
        <div className="flex flex-wrap gap-3 items-center min-w-0">
          <select aria-label="Filter komponen koneksi" className="form-input !w-auto max-w-full !py-2 text-[13px]" value={component} onChange={(e) => { setComponent(e.target.value); setCursors([]); }}>
            <option value="">Semua komponen</option>
            {Object.entries(COMPONENTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button type="button" onClick={reload} disabled={loading} className="text-[13px] text-amber-teks font-semibold disabled:opacity-50">Muat ulang log</button>
        </div>
      </div>
      <DataTable columns={columns} rows={data?.rows || []} loading={loading} error={error} emptyMessage="Belum ada log koneksi." />
      <div className="flex flex-wrap justify-between items-center p-4 gap-3 text-[13px] border-t border-border">
        <span>Halaman {cursors.length + 1} · terbaru lebih dahulu</span>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-sm btn-outline disabled:opacity-40" disabled={loading || !cursors.length} onClick={() => setCursors((c) => c.slice(0, -1))}>Lebih baru</button>
          <button type="button" className="btn btn-sm btn-outline disabled:opacity-40" disabled={loading || !!error || !data?.next_cursor} onClick={() => setCursors((c) => [...c, data.next_cursor])}>Lebih lama</button>
        </div>
      </div>
    </section>
  );
}
