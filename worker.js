// Cloudflare Worker v4.2 — PMU Gemini Gateway + Auto-Research + PDF Extractor + Commit Drop JSON to GitHub
// Bien moi truong (Settings -> Variables & Secrets tren Cloudflare Worker):
//   GEMINI_API_KEY : API key tu aistudio.google.com (an 100%)
//   GITHUB_TOKEN   : Fine-grained PAT quyen Contents: Read & Write + Actions: Write cho repo pmu-legal-web
//   GITHUB_REPO    : huynhvithuanphat-droid/pmu-legal-web (mac dinh)
//   ALLOWED_GMAILS : danh sach Gmail Ban QLDA cach nhau dau phay (de trong = mo)

const FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];

async function listAliveModels(apiKey) {
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(apiKey));
    if (!r.ok) return FALLBACK_MODELS;
    const j = await r.json();
    const models = (j.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => (m.name || '').replace(/^models\//, ''))
      .filter(n => !/embedding|vision|image|audio|tts|aqa/i.test(n));
    const score = (n) => {
      const s = n.toLowerCase();
      if (s.includes('flash-lite-latest')) return 0;
      if (s.includes('flash-lite')) return 1;
      if (s.includes('flash-latest')) return 2;
      if (s.includes('flash')) return 3;
      if (s.includes('pro')) return 4;
      return 5;
    };
    models.sort((a, b) => score(a) - score(b));
    return models.length ? models.slice(0, 8) : FALLBACK_MODELS;
  } catch { return FALLBACK_MODELS; }
}

async function callGemini(env, prompt, maxTokens = 6000, pdfBase64 = null) {
  const models = await listAliveModels(env.GEMINI_API_KEY);
  const parts = pdfBase64
    ? [{ inline_data: { mime_type: 'application/pdf', data: pdfBase64 } }, { text: prompt }]
    : [{ text: prompt }];
  let lastErr = '';
  if (!pdfBase64) {
    for (const m of models.slice(0, 3)) {
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(env.GEMINI_API_KEY);
      const r = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.15, maxOutputTokens: maxTokens } })
      });
      if (r.ok) {
        const j = await r.json();
        const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
        if (txt) return { text: txt, model: m + '+search' };
      } else { lastErr = 'HTTP ' + r.status + ' @' + m + '(search)'; }
    }
  }
  for (const m of models) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(env.GEMINI_API_KEY);
    const genCfg = pdfBase64
      ? { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' }
      : { temperature: 0.2, maxOutputTokens: maxTokens };
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: genCfg })
    });
    if (r.ok) {
      const j = await r.json();
      const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
      if (txt) return { text: txt, model: m };
    } else { lastErr = 'HTTP ' + r.status + ' @' + m; }
  }
  throw new Error('Gemini fallback that bai: ' + lastErr);
}

async function triggerGithubFetchWorkflow(env, query) {
  if (!env.GITHUB_TOKEN) return false;
  const repo = env.GITHUB_REPO || 'huynhvithuanphat-droid/pmu-legal-web';
  const url = `https://api.github.com/repos/${repo}/actions/workflows/on-demand-legal-fetch.yml/dispatches`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'pmu-legal-worker', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { query: String(query || '').slice(0, 200) } })
  });
  return r.status === 204 || r.ok;
}

async function commitDropJson(env, fileName, jsonObj) {
  if (!env.GITHUB_TOKEN) return { pushedToGithub: false };
  const repo = env.GITHUB_REPO || 'huynhvithuanphat-droid/pmu-legal-web';
  const safeName = String(fileName || 'daily-upload.json').replace(/[^a-zA-Z0-9._-]/g, '-');
  const apiUrl = `https://api.github.com/repos/${repo}/contents/docs/gemini-8h-drop/${encodeURIComponent(safeName)}`;
  const headers = { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'pmu-legal-worker', 'Content-Type': 'application/json' };
  let sha;
  const check = await fetch(apiUrl, { headers });
  if (check.ok) { sha = (await check.json()).sha; }
  const bytes = new TextEncoder().encode(JSON.stringify(jsonObj, null, 2));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  const payload = { message: `upload(worker): nap van ban tu web PMU (${safeName})`, content: btoa(bin), branch: 'main' };
  if (sha) payload.sha = sha;
  const put = await fetch(apiUrl, { method: 'PUT', headers, body: JSON.stringify(payload) });
  if (!put.ok) throw new Error('GitHub commit loi HTTP ' + put.status);
  const out = await put.json();
  return { pushedToGithub: true, url: out?.content?.html_url || '' };
}

export default {
  async fetch(request, env) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'POST') return new Response(JSON.stringify({ error: 'POST only' }), { status: 405, headers: { ...cors, 'Content-Type': 'application/json' } });
    try {
      const body = await request.json();
      const gmail = String(body.gmail || '').toLowerCase().trim();
      const allow = String(env.ALLOWED_GMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
      if (allow.length && !allow.includes(gmail)) {
        return new Response(JSON.stringify({ error: 'Gmail chua duoc cap quyen Ban QLDA.' }), { status: 403, headers: { ...cors, 'Content-Type': 'application/json' } });
      }
      if (!env.GEMINI_API_KEY) return new Response(JSON.stringify({ error: 'Thieu GEMINI_API_KEY tren Worker.' }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });

      if (body.action === 'commit_drop_json' && body.data) {
        const res = await commitDropJson(env, body.fileName, body.data);
        return new Response(JSON.stringify(res), { headers: { ...cors, 'Content-Type': 'application/json' } });
      }
      if (body.action === 'extract_pdf' && body.pdfBase64) {
        const out = await callGemini(env, String(body.prompt || ''), 8192, body.pdfBase64);
        return new Response(JSON.stringify(out), { headers: { ...cors, 'Content-Type': 'application/json' } });
      }
      if (body.action === 'auto_fetch_and_push' && body.query) {
        const q = String(body.query).trim();
        const [out, triggered] = await Promise.all([
          callGemini(env, String(body.prompt || q)),
          triggerGithubFetchWorkflow(env, q).catch(() => false)
        ]);
        return new Response(JSON.stringify({ ...out, pushedToGithub: triggered }), { headers: { ...cors, 'Content-Type': 'application/json' } });
      }
      const out = await callGemini(env, String(body.prompt || ''));
      return new Response(JSON.stringify(out), { headers: { ...cors, 'Content-Type': 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
  }
};
