import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../services/api';
import { getSocket } from '../services/socket';
import { useToast } from '../hooks/useToast';
import Toast from './Toast';

const POLL_MS = 10000;

export default function OperatorConnections() {
  const [snapshot, setSnapshot] = useState(null);
  const [backendOk, setBackendOk] = useState(null);
  const [socketOk, setSocketOk] = useState(null);
  const [checking, setChecking] = useState(false);
  const active = useRef(false);
  const busy = useRef(false);
  const previous = useRef({});
  const { toast, toastProps } = useToast();

  const periksa = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    try {
      const result = await api.get('/system/connections', { signal: AbortSignal.timeout(8000) });
      if (active.current) { setSnapshot(result); setBackendOk(true); }
    } catch {
      if (active.current) setBackendOk(false);
    } finally {
      busy.current = false;
      if (active.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    active.current = true;
    periksa();
    const timer = setInterval(periksa, POLL_MS);
    const socket = getSocket();
    setSocketOk(socket.connected ? true : null);
    const onStatus = (value) => { setSnapshot(value); setBackendOk(true); };
    const onConnect = () => { setSocketOk(true); periksa(); };
    const onDisconnect = () => setSocketOk(false);
    socket.on('system-connections', onStatus);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onDisconnect);
    return () => {
      active.current = false;
      clearInterval(timer);
      socket.off('system-connections', onStatus);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onDisconnect);
    };
  }, [periksa]);

  const signals = useMemo(() => {
    const fb = backendOk ? snapshot?.firebase : null;
    const db = backendOk ? snapshot?.database : null;
    return [
      { key: 'backend', label: 'Backend', state: backendOk == null ? 'checking' : backendOk ? 'normal' : 'critical', text: backendOk == null ? 'Memeriksa' : backendOk ? 'Tersambung' : 'Tidak merespons' },
      { key: 'firebase', label: 'Firebase', state: !fb ? 'checking' : fb.mode === 'simulator' ? 'warning' : fb.mode === 'off' || !fb.connected ? 'critical' : 'normal', text: !fb ? 'Belum diketahui' : fb.mode === 'simulator' ? 'Simulator lokal' : fb.mode === 'off' ? 'Belum dikonfigurasi' : fb.connected ? 'Tersambung' : 'Terputus' },
      { key: 'database', label: 'Database aplikasi', state: !db ? 'checking' : db.ok ? 'normal' : 'critical', text: !db ? 'Belum diketahui' : db.ok ? 'Tersambung' : 'Terputus' },
      { key: 'telemetry', label: 'Data sensor', state: !fb ? 'checking' : fb.stale ? 'warning' : 'normal', text: !fb ? 'Belum diketahui' : fb.stale ? 'Kedaluwarsa / belum tersedia' : 'Terbaru' },
      { key: 'socket', label: 'Realtime browser', state: socketOk == null ? 'checking' : socketOk ? 'normal' : 'warning', text: socketOk == null ? 'Menghubungkan' : socketOk ? 'Tersambung' : 'Terputus' },
    ];
  }, [snapshot, backendOk, socketOk]);

  useEffect(() => {
    const changed = signals.filter((signal) => {
      if (signal.state === 'checking') return false;
      const old = previous.current[signal.key];
      previous.current[signal.key] = `${signal.state}:${signal.text}`;
      return old !== previous.current[signal.key] && (old != null || signal.state === 'critical' || signal.key === 'telemetry' && signal.state === 'warning');
    });
    if (changed.length) {
      const variant = changed.some((s) => s.state === 'critical') ? 'error' : changed.some((s) => s.state === 'warning') ? 'warning' : 'success';
      toast(changed.map((s) => `${s.label}: ${s.text.toLowerCase()}.`).join(' '), variant);
    }
  }, [signals, toast]);

  return (
    <section aria-label="Status koneksi operator" className="card mb-5 px-5 py-4">
      <div className="flex justify-between items-center gap-3 mb-3">
        <h2 className="text-[14px] font-semibold">Status koneksi</h2>
        <button type="button" onClick={periksa} disabled={checking} className="text-[12px] text-amber-teks font-semibold disabled:opacity-50">
          {checking ? 'Memeriksa koneksi…' : 'Periksa koneksi'}
        </button>
      </div>
      <ul className="flex flex-wrap gap-x-6 gap-y-3 text-[12px]" aria-live="polite">
        {signals.map((signal) => (
          <li key={signal.key}>
            <span className="text-tinta-60 block mb-1">{signal.label}</span>
            <span className={`font-semibold ${signal.state === 'critical' ? 'text-critical-teks' : signal.state === 'warning' ? 'text-warning-teks' : signal.state === 'normal' ? 'text-normal-teks' : 'text-tinta-40'}`}>
              {signal.text}
            </span>
          </li>
        ))}
      </ul>
      {snapshot?.firebase?.stale && backendOk && <p className="text-[12px] text-warning-teks mt-3">Data sensor belum diperbarui dalam {snapshot.firebase.stale_after_s} detik atau belum tersedia. Periksa perangkat sebelum mengandalkan pembacaan.</p>}
      <Toast {...toastProps} />
    </section>
  );
}
