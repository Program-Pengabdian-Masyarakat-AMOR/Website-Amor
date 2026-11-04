import { fileURLToPath } from 'node:url';

const enabled = process.env.SMOKE_DEMO === '1';
const pauseMs = Number(process.env.SMOKE_DEMO_PAUSE_MS) || 0;
const results = [];
let scenario = 0;

// Banner hanya disuntikkan ke browser pengujian; tidak masuk build aplikasi.
function installBanner({ number, title }) {
  const mount = () => {
    if (document.getElementById('amor-smoke-demo')) return;
    const host = document.createElement('div');
    host.id = 'amor-smoke-demo';
    // Bagian bawah layar dipakai popup aplikasi, terutama pada viewport HP.
    host.style.cssText = 'position:fixed;right:16px;top:16px;z-index:2147483647;width:min(420px,calc(100vw - 32px));pointer-events:none;';
    // Closed shadow menjaga selector pengujian aplikasi tetap terisolasi dari banner.
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>
      *{box-sizing:border-box} .box{font:13px/1.5 system-ui,sans-serif;background:#1c1b19;color:#f7f4ef;border:1px solid #60594d;border-radius:14px;padding:15px 18px;box-shadow:0 8px 30px #0003}
      .tag{font-size:10px;letter-spacing:.12em;font-weight:700;color:#e8a56b}.title{font-weight:700;margin:6px 0}.step{color:#ded8cb}.footer{color:#aaa397;font-size:11px;margin-top:9px}.result{font-weight:700;margin-top:7px}
    </style><div class="box"><div class="tag">AMOR · DEMO SMOKE TEST · LOKAL</div><div class="title"></div><div class="step"></div><div class="result"></div><div class="footer">Database uji & simulator · pemeriksaan otomatis berjalan</div></div>`;
    shadow.querySelector('.title').textContent = `${number}. ${title}`;
    shadow.querySelector('.step').textContent = sessionStorage.getItem('amor.demo.step') || 'Membuka halaman untuk pemeriksaan…';
    host.updateDemo = ({ message, status }) => {
      if (message) {
        shadow.querySelector('.step').textContent = message;
        sessionStorage.setItem('amor.demo.step', message);
      }
      if (status) {
        const result = shadow.querySelector('.result');
        result.textContent = status === 'passed' ? 'LULUS — pemeriksaan skenario berhasil' : `PERLU DIPERIKSA — ${status}`;
        result.style.color = status === 'passed' ? '#a9d69d' : '#ffad9f';
      }
    };
    document.documentElement.appendChild(host);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
}

export async function startDemo(page, testInfo) {
  if (!enabled) return;
  const state = { number: ++scenario, title: testInfo.title };
  await page.addInitScript(installBanner, state);
  await page.goto('/');
  await page.locator('#amor-smoke-demo').waitFor();
  console.log(`[demo ${state.number}] ${state.title}`);
  await demoStep(page, 'Menyiapkan skenario. Seluruh pemeriksaan memakai data uji lokal.');
}

export async function demoStep(page, message) {
  if (!enabled || page.isClosed()) return;
  console.log(`  → ${message}`);
  await page.evaluate((text) => document.getElementById('amor-smoke-demo')?.updateDemo({ message: text }), message);
  // Jeda presentasi, bukan pengganti assertion/wait kondisi aplikasi.
  await page.waitForTimeout(pauseMs);
}

export async function finishDemo(page, testInfo, status) {
  if (!enabled) return;
  results.push({ title: testInfo.title, status });
  if (!page.isClosed()) {
    await page.evaluate((value) => document.getElementById('amor-smoke-demo')?.updateDemo({ status: value }), status).catch(() => {});
    await page.waitForTimeout(pauseMs);
  }
}

export async function showDemoSummary(browser) {
  if (!enabled || !results.length) return;
  const context = await browser.newContext({ viewport: null });
  try {
    const page = await context.newPage();
    await page.setContent(`<!DOCTYPE html><html lang="id"><meta charset="utf-8"><title>Hasil Demo Smoke Test AMOR</title>
      <style>body{margin:0;background:#f7f4ef;color:#1c1b19;font:15px/1.55 system-ui,sans-serif}main{max-width:1000px;margin:28px auto;padding:0 28px}h1{font-size:30px;margin:8px 0}.tag{color:#a8501a;font-size:12px;letter-spacing:.1em;font-weight:700}.summary{background:#e7ece3;border:1px solid #c9d4c4;border-radius:12px;padding:14px 20px;margin:18px 0;font-size:21px;font-weight:700}.note{color:#5c5852}ol{padding-left:24px}li{padding:6px 8px;border-bottom:1px solid #e6e0d6}strong{margin-right:10px;color:#3c6038}.failed{color:#9a3127}</style>
      <main><div class="tag">AMOR · PENGUJIAN OTOMATIS LOKAL</div><h1>Hasil pemeriksaan browser</h1><div class="summary"></div><ol></ol><p class="note">Hasil berasal dari assertion yang dijalankan. Pengujian memakai database terpisah dan simulator Firebase.</p><p class="note">Berikutnya: verifikasi ketahanan log setelah restart backend. Hasil akhir dan lokasi laporan ditampilkan di terminal.</p></main></html>`);
    await page.evaluate((rows) => {
      const passed = rows.filter((row) => row.status === 'passed').length;
      const summary = document.querySelector('.summary');
      summary.textContent = `${passed} dari ${rows.length} skenario lulus`;
      if (passed !== rows.length) summary.classList.add('failed');
      for (const row of rows) {
        const li = document.createElement('li');
        const badge = document.createElement('strong');
        badge.textContent = row.status === 'passed' ? 'LULUS' : row.status.toUpperCase();
        if (row.status !== 'passed') badge.className = 'failed';
        li.append(badge, document.createTextNode(row.title));
        document.querySelector('ol').appendChild(li);
      }
    }, results);
    await page.screenshot({ path: fileURLToPath(new URL('./test-results-demo/demo-summary.png', import.meta.url)), fullPage: true });
    // Presenter boleh menutup ringkasan lebih awal. Hal ini bukan kegagalan assertion.
    await new Promise((resolve) => {
      const done = () => { clearTimeout(timer); page.off('close', done); resolve(); };
      const timer = setTimeout(done, Number(process.env.SMOKE_DEMO_HOLD_MS) || 0);
      page.once('close', done);
      if (page.isClosed()) done();
    });
  } finally { await context.close().catch(() => {}); }
}
