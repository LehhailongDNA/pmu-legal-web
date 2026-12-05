// Cloudflare Worker - PMU Gemini Gateway (mien phi)
// Dat GEMINI_API_KEY trong Vars (an, khong lo tren web cong khai).
// Dat ALLOWED_GMAILS = "a@gmail.com,b@gmail.com" (rong = mo cho moi Gmail).
const MODEL_CHAIN = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash'];

async function callGemini(env, prompt) {
  let lastErr = '';
  for (const m of MODEL_CHAIN) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(env.GEMINI_API_KEY);
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }) });
    if (r.ok) {
      const j = await r.json();
      const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
      if (txt) return { text: txt, model: m };
    } else { lastErr = 'HTTP ' + r.status + ' @' + m; continue; }
  }
  throw new Error('Gemini fallback that bai: ' + lastErr);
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
      const out = await callGemini(env, String(body.prompt || ''));
      return new Response(JSON.stringify(out), { headers: { ...cors, 'Content-Type': 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
  }
};
