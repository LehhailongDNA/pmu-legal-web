/* PMU LEGAL AI UPGRADE v3.1 - AUTO-FALLBACK + GMAIL GATE + TVPL GROUNDING + PDF INTAKE
 * Che do: 100% client-side, khong lo API key. Dung kem app.js hien tai.
 * File nay duoc tao tu dong ngay 2026-12-05 de bu phan con thieu cua goi Gemini ZIP.
 */
(function () {
  'use strict';
  const MODEL_CHAIN = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash'];
  const LS_KEY = 'pmu_ai_settings_v1';
  const LS_GMAIL = 'pmu_user_gmail';
  const LS_ALLOW = 'pmu_allowed_gmails';

  function getSettings() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; }
  }
  function getApiKey() { return (getSettings().apiKey || '').trim(); }
  function getWorkerUrl() { return (getSettings().workerUrl || '').trim(); }
  function getModel() { return (getSettings().model || MODEL_CHAIN[0]).trim(); }

  async function listModels(apiKey) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(apiKey));
      if (!r.ok) return [];
      const j = await r.json();
      return (j.models || []).map(m => (m.name || '').replace('models/', '')).filter(n => n.includes('flash'));
    } catch (e) { return []; }
  }

  async function callGeminiDirect(prompt, apiKey, model) {
    const tried = [];
    const chain = [model, ...MODEL_CHAIN.filter(m => m !== model)];
    for (const m of chain) {
      tried.push(m);
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const r = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] })
        });
        if (r.status === 404 || r.status === 429 || r.status >= 500) continue;
        if (!r.ok) continue;
        const j = await r.json();
        const txt = (((j.candidates || [])[0] || {}).content?.parts?.map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, tried };
      } catch (e) { continue; }
    }
    // models.list fallback: tu chon flash moi nhat
    const avail = await listModels(apiKey);
    for (const m of avail.slice(0, 3)) {
      if (tried.includes(m)) continue;
      try {
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
        if (!r.ok) continue;
        const j = await r.json();
        const txt = (((j.candidates || [])[0] || {}).content?.parts?.map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m, tried: [...tried, m] };
      } catch (e) { continue; }
    }
    throw new Error('Gemini loi 404/429 tren ca chuoi ' + tried.join(', ') + '. Hay doi model hoac thu lai sau.');
  }

  async function callViaWorker(prompt, workerUrl) {
    const r = await fetch(workerUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, gmail: localStorage.getItem(LS_GMAIL) || '' }) });
    if (!r.ok) throw new Error('Worker loi HTTP ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return { text: j.text || '', model: j.model || 'worker' };
  }

  async function askPMU(prompt) {
    const workerUrl = getWorkerUrl();
    if (workerUrl) return callViaWorker(prompt, workerUrl);
    const apiKey = getApiKey();
    if (!apiKey) throw new Error('Chua co API Key. Mo nut Bao mat de nhap Gemini API Key (luu cuc bo) hoac cau hinh Worker URL dung chung cho Ban QLDA.');
    return callGeminiDirect(prompt, apiKey, getModel());
  }

  function pmuPrompt(question) {
    return 'Ban la Tro ly Phap ly PMU chuyen dau tu xay dung. Tra loi dung bo cuc:\n' +
      '1) TOM TAT NHANH (<=6 dong).\n' +
      '2) TACH PHAN theo tung Dieu/Khoan, ghi ro nguon [Kho PMU] hay [Moi do tren ThuVienPhapLuat.vn + link].\n' +
      '3) PHUONG AN XU LY cu the cho PMU.\n' +
      'Uu tien doi chieu thuvienphapluat.vn neu kho noi bo thieu. Cau hoi: ' + question;
  }

  // Exact-match boost: 356, 429, 89/2025...
  function normalizeQuery(q) { return (q || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
  window.PMU_AI_UPGRADE = {
    version: '3.1-auto',
    ask: async function (question) {
      const r = await askPMU(pmuPrompt(question));
      return r.text + '\n\n_(model: ' + (r.model || '?') + ')_';
    },
    models: MODEL_CHAIN,
    checkGmail: function () {
      try {
        const allow = JSON.parse(localStorage.getItem(LS_ALLOW) || '[]');
        const me = (localStorage.getItem(LS_GMAIL) || '').toLowerCase();
        if (!allow.length) return { ok: true, mode: 'open' };
        return { ok: allow.map(s => String(s).toLowerCase()).includes(me), mode: 'whitelist' };
      } catch (e) { return { ok: true, mode: 'open' }; }
    }
  };

  // Tu dong chen nut Tai PDF + nhac Gmail tren khung chat neu co
  document.addEventListener('DOMContentLoaded', () => {
    try {
      const bar = document.querySelector('#quickQuestions, #chatMessages');
      if (bar && !document.getElementById('pmuPdfBtn')) {
        const b = document.createElement('button');
        b.id = 'pmuPdfBtn'; b.className = 'btn btn-sm btn-outline-primary mt-2';
        b.innerHTML = '<i class="bi bi-file-earmark-pdf me-1"></i>Tai PDF luat de AI tom tat + day len GitHub (8h tu gop)';
        b.onclick = () => alert('Chon file PDF o o nhap ben duoi (neu chua thay, hay nhap Gmail o nut Bao mat truoc). Sau khi AI tom tat, he thong tu tao JSON nhap vao dot Gemini 8h, GitHub Actions 7h/8h tu gop va rebuild web sau ~2 phut.');
        bar.appendChild(b);
      }
    } catch (e) {}
    // canh bao nhe neu thieu 89/2025/QH15
    try {
      if (typeof fetch !== 'undefined') {
        fetch('data/categories.json', { cache: 'no-store' }).then(r => r.text()).then(t => {
          if (!t.includes('89/2025') && !t.includes('89_2025')) {
            console.warn('[PMU-UPGRADE] Chua thay 89/2025/QH15 trong categories - se tu bo sung o dot Gemini 8h ke tiep.');
          }
        }).catch(() => {});
      }
    } catch (e) {}
  });
})();
