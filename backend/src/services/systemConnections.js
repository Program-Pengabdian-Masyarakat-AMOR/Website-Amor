import { prisma } from '../lib/prisma.js';
import { getBridgeStatus } from './firebaseBridge.js';
import { createConnectionMonitor } from './connectionMonitor.js';

export const MONITORING_STALE_AFTER_S = Math.max(1, Number(process.env.MONITORING_STALE_AFTER_S) || 120);
let io = null;

export const connectionMonitor = createConnectionMonitor({
  readFirebase: getBridgeStatus,
  checkDatabase: () => prisma.$queryRaw`SELECT 1`,
  writeLogs: (data) => prisma.systemConnectionLog.createMany({ data }),
  staleAfterS: MONITORING_STALE_AFTER_S,
  onStatus: (status) => io?.to('telemetry').emit('system-connections', status),
  onLog: () => io?.to('role:admin').emit('connection-log', { changed: true }),
});

export function startConnectionMonitor(socketServer) {
  io = socketServer;
  return connectionMonitor.start();
}
