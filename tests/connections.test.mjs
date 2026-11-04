import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnectionMonitor } from '../backend/src/services/connectionMonitor.js';

test('log hanya saat transisi; koneksi DB putus dan pulih disimpan berurutan', async () => {
  let healthy = true;
  let date = new Date('2026-11-04T00:00:00Z');
  let firebase = { mode: 'firebase', connected: true, last_monitoring_at: date.toISOString() };
  const saved = [];
  const snapshots = [];
  const monitor = createConnectionMonitor({
    readFirebase: () => firebase,
    checkDatabase: async () => { if (!healthy) throw new Error('unavailable'); },
    writeLogs: async (rows) => { saved.push(...rows); },
    onStatus: (value) => snapshots.push(value), now: () => date,
  });
  await monitor.refresh();
  assert.equal(saved.length, 4);
  await monitor.refresh();
  assert.equal(saved.length, 4, 'polling normal tidak membanjiri log');
  healthy = false;
  firebase = { ...firebase, connected: false };
  date = new Date('2026-11-04T00:03:00Z');
  await monitor.refresh();
  assert.equal(saved.length, 4, 'DB mati: transisi menunggu pemulihan');
  assert.equal(snapshots.at(-1).database.ok, false);
  assert.equal(snapshots.at(-1).firebase.stale, true);
  healthy = true;
  firebase = { ...firebase, connected: true, last_monitoring_at: date.toISOString() };
  await monitor.refresh();
  assert.deepEqual(saved.filter((r) => r.component === 'database').map((r) => r.status), ['connected', 'disconnected', 'connected']);
  assert.deepEqual(saved.filter((r) => r.component === 'firebase').map((r) => r.status), ['connected', 'disconnected', 'connected']);
  assert.deepEqual(saved.filter((r) => r.component === 'telemetry').map((r) => r.status), ['fresh', 'stale', 'fresh']);
  assert.equal(saved.find((r) => r.status === 'stale').createdAt.toISOString(), '2026-11-04T00:03:00.000Z');
  assert.equal(snapshots.at(-1).firebase.stale, false);
});

test('gagal menulis log dicoba ulang tanpa duplikasi dan simulator dibedakan', async () => {
  const saved = [];
  let fail = true;
  const monitor = createConnectionMonitor({
    readFirebase: () => ({ mode: 'simulator', connected: true, last_monitoring_at: null }),
    checkDatabase: async () => {},
    writeLogs: async (rows) => { if (fail) throw new Error('locked'); saved.push(...rows); },
  });
  await monitor.refresh();
  fail = false;
  await monitor.refresh();
  await monitor.refresh();
  assert.equal(saved.length, 4);
  assert.equal(saved.find((r) => r.component === 'firebase').status, 'simulator');
  assert.equal(monitor.getSnapshot().firebase.stale, true);
});

test('Firebase tanpa konfigurasi tidak ditampilkan sebagai koneksi normal', async () => {
  const saved = [];
  const monitor = createConnectionMonitor({
    readFirebase: () => ({ mode: 'off', connected: false, last_monitoring_at: null }),
    checkDatabase: async () => {}, writeLogs: async (rows) => saved.push(...rows),
  });
  await monitor.refresh();
  assert.equal(saved.find((r) => r.component === 'firebase').status, 'unconfigured');
});

test('putus/pulih Firebase yang cepat tidak hilang saat probe DB masih berjalan', async () => {
  let firebase = { mode: 'firebase', connected: true, last_monitoring_at: new Date().toISOString() };
  let release;
  let blocked = false;
  const saved = [];
  const monitor = createConnectionMonitor({ readFirebase: () => firebase,
    checkDatabase: () => blocked ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(),
    writeLogs: async (rows) => saved.push(...rows),
  });
  await monitor.refresh();
  blocked = true;
  const pending = monitor.refresh();
  await Promise.resolve();
  firebase = { ...firebase, connected: false }; monitor.observeFirebase(firebase);
  firebase = { ...firebase, connected: true }; monitor.observeFirebase(firebase);
  blocked = false; release();
  await pending; await monitor.refresh();
  assert.deepEqual(saved.filter((row) => row.component === 'firebase').map((row) => row.status), ['connected', 'disconnected', 'connected']);
});

test('event baru saat batch disimpan tetap masuk log berikutnya tanpa duplikasi', async () => {
  let firebase = { mode: 'firebase', connected: true, last_monitoring_at: new Date().toISOString() };
  let block = false; let release; let entered;
  const writing = new Promise((resolve) => { entered = resolve; });
  const saved = [];
  const monitor = createConnectionMonitor({ readFirebase: () => firebase, checkDatabase: async () => {},
    writeLogs: async (rows) => { if (block) { entered(); await new Promise((resolve) => { release = resolve; }); } saved.push(...rows); },
  });
  await monitor.refresh(); block = true;
  firebase = { ...firebase, connected: false };
  const pending = monitor.observeFirebase(firebase);
  await writing;
  firebase = { ...firebase, connected: true }; monitor.observeFirebase(firebase);
  block = false; release();
  await pending; await monitor.refresh();
  assert.deepEqual(saved.filter((row) => row.component === 'firebase').map((row) => row.status), ['connected', 'disconnected', 'connected']);
});

test('probe DB timeout memberi status putus tanpa menumpuk query dan bisa pulih', async () => {
  let release; let calls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const saved = [];
  const monitor = createConnectionMonitor({ databaseTimeoutMs: 15,
    readFirebase: () => ({ mode: 'firebase', connected: true, last_monitoring_at: new Date().toISOString() }),
    checkDatabase: () => { calls++; return gate; }, writeLogs: async (rows) => saved.push(...rows),
  });
  await monitor.refresh(); await monitor.refresh();
  assert.equal(calls, 1);
  assert.equal(monitor.getSnapshot().database.ok, false);
  release(); await Promise.resolve(); await Promise.resolve();
  await monitor.refresh();
  assert.equal(monitor.getSnapshot().database.ok, true);
  assert.deepEqual(saved.filter((row) => row.component === 'database').map((row) => row.status), ['disconnected', 'connected']);
});

test('gagal menyiarkan socket tidak mengulangi log yang sudah tersimpan', async () => {
  const saved = [];
  const monitor = createConnectionMonitor({
    readFirebase: () => ({ mode: 'simulator', connected: true, last_monitoring_at: new Date().toISOString() }),
    checkDatabase: async () => {}, writeLogs: async (rows) => saved.push(...rows),
    onStatus: () => { throw new Error('socket closed'); }, onLog: () => { throw new Error('socket closed'); },
  });
  await monitor.refresh(); await monitor.refresh();
  assert.equal(saved.length, 4);
});
