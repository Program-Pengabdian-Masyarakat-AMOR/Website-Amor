// Pemeriksaan berjalan di server, termasuk ketika tidak ada browser yang terbuka.
// Dependensi diinjeksi agar transisi putus/pulih dapat diuji tanpa Firebase asli.
export function createConnectionMonitor({
  readFirebase, checkDatabase, writeLogs, onStatus = () => {}, onLog = () => {},
  now = () => new Date(), intervalMs = 10000, staleAfterS = 120, databaseTimeoutMs = 5000,
}) {
  const previous = new Map();
  const pending = [];
  let snapshot = null;
  let running = null;
  let timer = null;
  let probe = null;
  let refreshAgain = false;

  function record(component, status, message, createdAt) {
    if (previous.get(component) === status) return;
    previous.set(component, status);
    pending.push({ component, status, message, createdAt });
    limitPending();
  }

  function limitPending() {
    // Hindari pertumbuhan memori tak terbatas selama database mati lama.
    if (pending.length > 1000) {
      pending.splice(0, pending.length - 1000);
      console.warn('[connections] Buffer log penuh; catatan tertua dilepas.');
    }
  }

  function recordFirebase(firebase, date) {
    const status = firebase.mode === 'simulator' ? 'simulator' :
      firebase.mode === 'off' ? 'unconfigured' : firebase.connected ? 'connected' : 'disconnected';
    const messages = {
      simulator: 'Firebase digantikan simulator lokal.', unconfigured: 'Firebase belum dikonfigurasi.',
      connected: 'Koneksi Firebase tersambung.', disconnected: 'Koneksi Firebase terputus.',
    };
    record('firebase', status, messages[status], date);
  }

  async function databaseProbe() {
    // Jangan menumpuk query baru jika probe sebelumnya masih macet di driver DB.
    if (!probe) {
      const current = Promise.resolve().then(checkDatabase);
      probe = current;
      const clear = () => { if (probe === current) probe = null; };
      current.then(clear, clear);
    }
    let timeout;
    try {
      await Promise.race([probe, new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Database probe timeout.')), databaseTimeoutMs);
      })]);
    } finally { clearTimeout(timeout); }
  }

  async function inspect() {
    const started = Date.now();
    let database;
    try {
      await databaseProbe();
      database = { ok: true, latency_ms: Date.now() - started };
    } catch {
      database = { ok: false, latency_ms: Date.now() - started };
    }
    const checkedAt = now();
    const firebase = readFirebase();
    const lastMonitoring = new Date(firebase.last_monitoring_at ?? NaN).getTime();
    const stale = !Number.isFinite(lastMonitoring) || (checkedAt.getTime() - lastMonitoring) / 1000 > staleAfterS;
    snapshot = {
      checked_at: checkedAt.toISOString(),
      backend: { ok: true },
      database,
      firebase: {
        mode: firebase.mode,
        connected: firebase.connected,
        stale,
        stale_after_s: staleAfterS,
        last_monitoring_at: firebase.last_monitoring_at,
      },
    };
    record('backend', 'started', 'Backend dimulai; pemantauan koneksi aktif.', checkedAt);
    record('database', database.ok ? 'connected' : 'disconnected',
      database.ok ? 'Koneksi database aplikasi tersambung.' : 'Koneksi database aplikasi terputus.', checkedAt);
    recordFirebase(firebase, checkedAt);
    record('telemetry', stale ? 'stale' : 'fresh', stale ?
      `Data monitoring belum diperbarui dalam ${staleAfterS} detik atau belum tersedia.` :
      'Data monitoring kembali diperbarui.', checkedAt);
    try { onStatus(snapshot); } catch { console.warn('[connections] Status belum dapat disiarkan.'); }

    // Saat DB pulih, simpan pula transisi yang terjadi ketika DB tidak bisa ditulis.
    if (database.ok && pending.length) {
      // Batch dipisahkan agar event baru saat await tidak ikut terhapus ketika batch selesai.
      const batch = pending.splice(0);
      let saved = false;
      try {
        await writeLogs(batch);
        saved = true;
      } catch {
        pending.unshift(...batch);
        limitPending();
        console.error('[connections] Log belum dapat disimpan; akan dicoba kembali.');
      }
      if (saved) {
        try { onLog(); } catch { console.warn('[connections] Notifikasi log belum dapat disiarkan.'); }
      }
    }
    return snapshot;
  }

  function refresh() {
    if (running) {
      refreshAgain = true;
      return running;
    }
    running = inspect().finally(() => {
      running = null;
      if (refreshAgain) {
        refreshAgain = false;
        queueMicrotask(() => refresh().catch(() => console.error('[connections] Pemeriksaan susulan gagal.')));
      }
    });
    return running;
  }

  return {
    refresh,
    observeFirebase(firebase) {
      // Rekam event segera, termasuk putus/pulih yang terjadi di tengah flush/probe.
      recordFirebase(firebase, now());
      return refresh();
    },
    getSnapshot: () => snapshot,
    async start() {
      if (!timer) {
        timer = setInterval(() => { refresh().catch(() => console.error('[connections] Pemeriksaan berkala gagal.')); }, intervalMs);
        timer.unref?.();
      }
      return refresh();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}
