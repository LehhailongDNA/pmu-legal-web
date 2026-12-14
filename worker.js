// Cloudflare Worker v4.0 — PMU Gemini Gateway + Auto-Research Missing Doc -> Auto-Push GitHub (mien phi)
// Bien moi truong (Settings -> Variables & Secrets tren Cloudflare Worker):
//   GEMINI_API_KEY : API key tu aistudio.google.com (an 100%)
//   GITHUB_TOKEN   : Fine-grained PAT quyen Contents: Read & Write + Actions: Write cho repo pmu-legal-web (tuy chon, de tu day van ban thieu len GitHub trong ~30s)
//   GITHUB_REPO    : huynhvithuanphat-droid/pmu-legal-web (mac dinh)
//   ALLOWED_GMAILS : danh sach Gmail Ban QLDA cach nhau dau phay (de trong = mo)

const MODEL_CHAIN = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3-flash-preview'];

async function callGemini(env, prompt, maxTokens = 8192) {
  let lastErr = '';
  for (const m of MODEL_CHAIN) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(env.GEMINI_API_KEY);
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.15, maxOutputTokens: maxTokens }
      })
    });
    if (r.ok) {
      const j = await r.json();
      const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
      if (txt) return { text: txt, model: m };
    } else {
      lastErr = 'HTTP ' + r.status + ' @' + m;
    }
  }
  throw new Error('Gemini fallback that bai: ' + lastErr);
}

function slug(s) {
  return String(s || 'doc').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'doc';
}

function extractJson(text) {
  const clean = String(text || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try { return JSON.parse(clean); } catch {}
  const a = clean.indexOf('{');
  const b = clean.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(clean.slice(a, b + 1));
  return null;
}

async function triggerGithubFetchWorkflow(env, query) {
  if (!env.GITHUB_TOKEN) return false;
  const repo = env.GITHUB_REPO || 'huynhvithuanphat-droid/pmu-legal-web';
  const url = `https://api.github.com/repos/${repo}/actions/workflows/on-demand-legal-fetch.yml/dispatches`;
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'pmu-legal-worker',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ ref: 'main', inputs: { query: String(query || '').slice(0, 200) } })
  });
  return r.status === 204 || r.ok;
}

async function commitDropJsonToGithub(env, query, jsonObj) {
  if (!env.GITHUB_TOKEN || !jsonObj || !Array.isArray(jsonObj.items) || !jsonObj.items.length) return false;
  const repo = env.GITHUB_REPO || 'huynhvithuanphat-droid/pmu-legal-web';
  const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  const fileName = `auto-${today}-${slug(query)}.json`;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/docs/gemini-8h-drop/${encodeURIComponent(fileName)}`;
  const headers = {
    Authorization: 'Bearer ' + env.GITHUB_TOKEN,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'pmu-legal-worker',
    'Content-Type': 'application/json'
  };
  let sha;
  const check = await fetch(apiUrl, { headers });
  if (check.ok) { const info = await check.json(); sha = info.sha; }
  const bytes = new TextEncoder().encode(JSON.stringify(jsonObj, null, 2));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const content = btoa(bin);
  const payload = { message: `auto(ai-chat): bo sung van ban thieu "${query}"`, content, branch: 'main' };
  if (sha) payload.sha = sha;
  const put = await fetch(apiUrl, { method: 'PUT', headers, body: JSON.stringify(payload) });
  return put.ok;
}

export default {
  async fetch(request, env, ctx) {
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

      // Che do tu dong tra cuu van ban thieu + day nguoc len GitHub trong ~15-30s
      if (body.action === 'auto_fetch_and_push' && body.query) {
        const q = String(body.query).trim();
        const out = await callGemini(env, String(body.prompt || q));
        let pushed = false;
        if (env.GITHUB_TOKEN) {
          // Kich hoat ngay workflow nghien cuu & ghi file JSON chuan tren GitHub Actions (chay ngam, khong lam cham nguoi dung)
          const triggered = await triggerGithubFetchWorkflow(env, q);
          pushed = triggered;
          if (!triggered && ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil((async () => {
              const today = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
              const jsonPrompt = `Từ câu hỏi "${q}", hãy trả DUY NHẤT 1 JSON chuẩn PMU (không giải thích) cho văn bản pháp luật Việt Nam tương ứng (nếu xác thực được nguồn chính thống, không bịa số hiệu): {"date":"${today}","items":[{"so_hieu":"","ten":"","loai":"Luật|Nghị định|Thông tư|Quyết định|VBHN|QCVN|TCVN","categoryId":"luat|nghi-dinh|thong-tu|quyet-dinh|tcvn-thiet-ke|cap-nhat-moi","ngay_ban_hanh":"YYYY-MM-DD","ngay_hieu_luc":"YYYY-MM-DD","co_quan":"","linh_vuc":"xay-dung","tom_tat":"","diem_moi":[""],"anh_huong_pmu":"","van_ban_lien_quan":[],"link_tham_khao":"","muc_do":"moi","articles":[{"number":"1","title":"Điều 1. ...","body":"..."},{"number":"So sánh","title":"So sánh & Chi tiết điều khoản thay đổi so với văn bản cũ","body":"..."}]}]}`;
              const r2 = await callGemini(env, jsonPrompt, 8192);
              const j2 = extractJson(r2.text);
              if (j2) await commitDropJsonToGithub(env, q, j2);
            })());
            pushed = true;
          }
        }
        return new Response(JSON.stringify({ ...out, pushedToGithub: pushed }), { headers: { ...cors, 'Content-Type': 'application/json' } });
      }

      const out = await callGemini(env, String(body.prompt || ''));
      return new Response(JSON.stringify(out), { headers: { ...cors, 'Content-Type': 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
  }
};
