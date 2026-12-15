/**
 * QuestBoard — Cloudflare Worker
 *
 * Camadas de segurança:
 *  1. Nada é servido sem sessão válida (exceto a tela de login).
 *  2. Login = senha + Cloudflare Turnstile (anti-robô / anti-força-bruta).
 *  3. Sessão em cookie HttpOnly + Secure + SameSite=Strict, assinado com HMAC e com validade.
 *  4. O token do Monday fica só no servidor (secret). O navegador nunca o recebe.
 *  5. A API do Worker só faz duas coisas: ler UM board fixo e marcar um item DESSE board como concluído.
 *  6. Proteção CSRF: POSTs só são aceitos vindos da própria origem.
 *  7. Cabeçalhos de segurança: CSP restrita, HSTS, sem iframe, sem cache de páginas privadas.
 */
import APP_HTML from './app.html';
import LOGIN_HTML from './login.html';
import APP_JS from './app.client.js';

const SESSION_COOKIE = '__Host-qb_session';
const SESSION_HOURS = 12;
const MONDAY_URL = 'https://api.monday.com/v2';
const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const enc = new TextEncoder();

/* ---------------- cabeçalhos ---------------- */
const BASE_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin', // 'no-referrer' faria o navegador enviar Origin: null e quebraria a proteção CSRF
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
const CSP_APP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CSP_LOGIN = "default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; connect-src https://challenges.cloudflare.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function respond(body, { status = 200, type = 'text/html; charset=utf-8', csp, headers = {} } = {}) {
  const h = new Headers({ ...BASE_HEADERS, 'Content-Type': type, ...headers });
  if (csp) h.set('Content-Security-Policy', csp);
  return new Response(body, { status, headers: h });
}
const json = (data, status = 200) => respond(JSON.stringify(data), { status, type: 'application/json; charset=utf-8' });
const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { ...BASE_HEADERS, Location: to, ...headers } });
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- criptografia ---------------- */
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uDecode = (s) => atob(s.replace(/-/g, '+').replace(/_/g, '/'));
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
/** comparação em tempo constante (compara HMACs para não vazar tamanho/conteúdo) */
async function safeEqual(a, b, secret) {
  const [x, y] = await Promise.all([hmac(secret, 'cmp:' + a), hmac(secret, 'cmp:' + b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/* ---------------- sessão ---------------- */
async function createSession(env) {
  const payload = b64u(enc.encode(JSON.stringify({ exp: Date.now() + SESSION_HOURS * 3600e3, n: b64u(crypto.getRandomValues(new Uint8Array(12))) })));
  const sig = b64u(await hmac(env.SESSION_SECRET, payload));
  return `${SESSION_COOKIE}=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`;
}
async function hasSession(req, env) {
  const m = (req.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!m) return false;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return false;
  const expected = b64u(await hmac(env.SESSION_SECRET, payload));
  if (!(await safeEqual(sig, expected, env.SESSION_SECRET))) return false;
  try { return JSON.parse(b64uDecode(payload)).exp > Date.now(); } catch { return false; }
}
const clearCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

/* ---------------- CSRF ---------------- */
function sameOrigin(req) {
  const origin = req.headers.get('Origin');
  const self = new URL(req.url).origin;
  if (origin) return origin === self;
  const site = req.headers.get('Sec-Fetch-Site');
  return site === 'same-origin';
}

/* ---------------- login ---------------- */
function loginPage(env, error = '') {
  const html = LOGIN_HTML.replace('{{SITEKEY}}', escHtml(env.TURNSTILE_SITEKEY)).replace('{{ERROR}}', error ? `<p class="err">${escHtml(error)}</p>` : '');
  return respond(html, { status: error ? 401 : 200, csp: CSP_LOGIN });
}
async function verifyTurnstile(env, token, ip) {
  if (!token) return false;
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET);
  body.append('response', token);
  if (ip) body.append('remoteip', ip);
  try {
    const r = await fetch(TURNSTILE_URL, { method: 'POST', body });
    const d = await r.json();
    return d.success === true;
  } catch { return false; }
}
async function handleLogin(req, env) {
  if (!sameOrigin(req)) return loginPage(env, 'Requisição bloqueada.');
  const form = await req.formData();
  const human = await verifyTurnstile(env, form.get('cf-turnstile-response'), req.headers.get('CF-Connecting-IP'));
  if (!human) return loginPage(env, 'Confirme que você não é um robô.');
  const ok = await safeEqual(String(form.get('password') || ''), env.APP_PASSWORD, env.SESSION_SECRET);
  if (!ok) {
    await new Promise((r) => setTimeout(r, 800)); // atrasa tentativas erradas
    return loginPage(env, 'Senha incorreta.');
  }
  return redirect('/', { 'Set-Cookie': await createSession(env) });
}

/* ---------------- Monday (somente operações permitidas) ---------------- */
async function monday(env, query, variables) {
  const r = await fetch(MONDAY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: env.MONDAY_TOKEN, 'API-Version': '2024-10' },
    body: JSON.stringify({ query, variables }),
  });
  const d = await r.json();
  if (d.errors || d.error_message) throw new Error('Falha ao consultar o Monday');
  return d.data;
}
const ITEM_FIELDS = 'id name group{id title} column_values{id text}';
async function getBoard(env) {
  const d = await monday(env, `query($id:[ID!]){boards(ids:$id){name columns{id title type} items_page(limit:500){cursor items{${ITEM_FIELDS}}}}}`, { id: [env.BOARD_ID] });
  const b = d.boards?.[0];
  if (!b) throw new Error('Board não encontrado');
  let items = b.items_page.items, cursor = b.items_page.cursor;
  while (cursor) {
    const n = await monday(env, `query($c:String!){next_items_page(limit:500,cursor:$c){cursor items{${ITEM_FIELDS}}}}`, { c: cursor });
    items = items.concat(n.next_items_page.items);
    cursor = n.next_items_page.cursor;
  }
  return { name: b.name, columns: b.columns, items };
}
async function markDone(env, itemId) {
  if (!/^\d{1,20}$/.test(String(itemId))) throw new Error('Item inválido');
  // garante que o item pertence ao board permitido
  const d = await monday(env, `query($i:[ID!]){items(ids:$i){id board{id columns{id title type}}}}`, { i: [String(itemId)] });
  const item = d.items?.[0];
  if (!item || String(item.board?.id) !== String(env.BOARD_ID)) throw new Error('Item fora do board permitido');
  const cols = item.board.columns;
  const status = cols.find((c) => /^status$/i.test(c.title) && c.type === 'status') || cols.find((c) => c.type === 'status' && /status/i.test(c.title));
  if (!status) throw new Error('Coluna Status não encontrada');
  await monday(env, `mutation($b:ID!,$i:ID!,$c:String!,$v:String!){change_simple_column_value(board_id:$b,item_id:$i,column_id:$c,value:$v){id}}`,
    { b: String(env.BOARD_ID), i: String(itemId), c: status.id, v: env.DONE_LABEL || 'Realizado' });
}

/* ---------------- roteamento ---------------- */
export default {
  async fetch(req, env) {
    for (const k of ['MONDAY_TOKEN', 'APP_PASSWORD', 'SESSION_SECRET', 'TURNSTILE_SECRET', 'TURNSTILE_SITEKEY', 'BOARD_ID']) {
      if (!env[k]) return respond(`Configuração incompleta: falta ${k}.`, { status: 500, type: 'text/plain; charset=utf-8' });
    }
    if (env.SESSION_SECRET.length < 32) return respond('SESSION_SECRET precisa ter pelo menos 32 caracteres.', { status: 500, type: 'text/plain; charset=utf-8' });

    const url = new URL(req.url);
    const { pathname } = url;
    const method = req.method;

    if (pathname === '/login') {
      if (method === 'GET') return (await hasSession(req, env)) ? redirect('/') : loginPage(env);
      if (method === 'POST') return handleLogin(req, env);
      return respond('Método não permitido', { status: 405, type: 'text/plain' });
    }

    const authed = await hasSession(req, env);

    if (pathname === '/logout' && method === 'POST') {
      if (!sameOrigin(req)) return json({ error: 'forbidden' }, 403);
      return redirect('/login', { 'Set-Cookie': clearCookie });
    }

    if (pathname.startsWith('/api/')) {
      if (!authed) return json({ error: 'unauthorized' }, 401);
      if (method !== 'POST' || !sameOrigin(req)) return json({ error: 'forbidden' }, 403);
      try {
        if (pathname === '/api/board') return json(await getBoard(env));
        if (pathname === '/api/done') {
          const { itemId } = await req.json();
          await markDone(env, itemId);
          return json({ ok: true });
        }
        return json({ error: 'not found' }, 404);
      } catch (e) {
        return json({ error: e.message || 'erro' }, 502);
      }
    }

    if (!authed) return redirect('/login');
    if (method !== 'GET') return respond('Método não permitido', { status: 405, type: 'text/plain' });
    if (pathname === '/') return respond(APP_HTML, { csp: CSP_APP });
    if (pathname === '/app.js') return respond(APP_JS, { type: 'text/javascript; charset=utf-8', csp: CSP_APP });
    return respond('Não encontrado', { status: 404, type: 'text/plain' });
  },
};
