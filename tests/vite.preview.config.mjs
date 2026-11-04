// Reverse proxy khusus pengujian localhost, menyerupai routing /api dan /socket.io Nginx.
const target = new URL(process.env.SMOKE_API_URL || 'http://invalid');
if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) {
  throw new Error('Proxy smoke test wajib menuju backend localhost.');
}
export default {
  preview: {
    proxy: {
      '/api': { target: target.origin },
      '/socket.io': { target: target.origin, ws: true },
    },
  },
};
