'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8080);
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const SESSION_COOKIE = 'huischeck_session';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(payload));
}

function configError(response) {
  sendJson(response, 503, { error: 'SUPABASE_URL of SUPABASE_SERVICE_ROLE_KEY ontbreekt.' });
}

// Leesbare oorzaak van een fout, zonder geheime waarden.
function errorDetail(error) {
  if (!error) return '';
  const parts = [];
  if (error.message) parts.push(String(error.message));
  if (error.status) parts.push('HTTP ' + error.status);
  const body = error.body;
  if (body) {
    const text = typeof body === 'string'
      ? body
      : (body.message || body.msg || body.error_description || body.hint || body.error || JSON.stringify(body));
    if (text && String(text) !== error.message) parts.push(String(text));
  }
  if (error.cause && error.cause.message) parts.push('oorzaak: ' + error.cause.message);
  return parts.join(' — ').slice(0, 400);
}

// Tijdelijke diagnose voor de inlogpagina: alleen aanwezigheid van sleutels, nooit de waarden.
async function healthHandler(response) {
  let database = 'OK';
  if (SUPABASE_URL && SUPABASE_KEY) {
    try { await db('companies', { select: 'id', limit: '1' }); }
    catch (error) { database = errorDetail(error) || error.message || 'onbekende fout'; }
  } else {
    database = 'niet getest (sleutels ontbreken)';
  }
  sendJson(response, 200, {
    supabaseUrl: Boolean(SUPABASE_URL),
    supabaseServiceRoleKey: Boolean(SUPABASE_KEY),
    epOnlineApiKey: Boolean(process.env.EP_ONLINE_API_KEY),
    database,
    host: process.env.VERCEL ? 'Vercel' : 'andere host'
  });
}

async function db(table, params = {}) {
  const method = String(params.method || (params.values ? 'post' : params.body ? 'patch' : 'get')).toUpperCase();
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (['method', 'body', 'columns', 'values', 'select'].includes(key)) return;
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  });
  if (params.select && method === 'GET') query.set('select', String(params.select));
  const suffix = query.toString();
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: 'Bearer ' + SUPABASE_KEY,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  if (params.columns) headers['Prefer'] = 'return=representation,columns=' + String(params.columns);
  else if (method === 'POST') headers['Prefer'] = 'return=representation';
  const response = await fetch(SUPABASE_URL + '/rest/v1/' + table + (suffix ? '?' + suffix : ''), {
    method,
    headers,
    body: method === 'GET' || method === 'DELETE' ? undefined : (params.body || params.values || '{}'),
    signal: AbortSignal.timeout(12000)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { /* tekst blijft beschikbaar */ }
  if (!response.ok) throw Object.assign(new Error('Databasefout ' + response.status), { status: response.status, body: data || text });
  return data;
}

async function rpc(functionName, args) {
  const response = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + functionName, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + SUPABASE_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(12000)
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = text;
    try { detail = JSON.parse(text).message || text; } catch (_) { /* text */ }
    throw new Error('Databasefout ' + response.status + ': ' + detail);
  }
  return text ? JSON.parse(text) : null;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 100000) { reject(new Error('Verzoek te groot.')); request.destroy(); }
    });
    request.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (_) { reject(new Error('Ongeldige JSON.')); }
    });
    request.on('error', reject);
  });
}

function parseCookies(request) {
  const result = {};
  String(request.headers.cookie || '').split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index > -1) result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  });
  return result;
}

async function currentUser(request) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return null;
  const sessions = await db('sessions', { token: 'eq.' + token, expires: 'gt.' + new Date().toISOString(), select: 'user_id', limit: '1' });
  const session = sessions[0];
  if (!session) return null;
  const users = await db('users', { id: 'eq.' + session.user_id, select: 'id,company_id,username,role,active' });
  const user = users[0];
  if (!user || !user.active) return null;
  const companies = await db('companies', { id: 'eq.' + user.company_id, select: 'id,prefix,name,plan,price_per_user,active' });
  return { ...user, company: companies[0] || null };
}

function requireRole(user, roles) {
  return Boolean(user && roles.includes(user.role));
}

async function authHandler(request, response, url) {
  const action = url.pathname;
  if (!SUPABASE_URL || !SUPABASE_KEY) { configError(response); return; }

  if (action === '/api/auth/session' && request.method === 'GET') {
    const user = await currentUser(request);
    sendJson(response, 200, { user: user ? { id: user.id, username: user.username, role: user.role, company: user.company } : null });
    return;
  }

  if (action === '/api/auth/login' && request.method === 'POST') {
    const body = await readBody(request);
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[a-z0-9-]{3,40}$/.test(username) || !password) {
      sendJson(response, 400, { error: 'Vul een geldige gebruikersnaam en wachtwoord in.' });
      return;
    }
    const users = await db('users', { username: 'eq.' + username, select: 'id,company_id,username,password_hash,role,active' });
    const user = users[0];
    if (!user || !user.active) { sendJson(response, 401, { error: 'Onbekende of inactieve gebruiker.' }); return; }
    const valid = await rpc('verify_user_password', { user_id: user.id, password: password });
    if (!valid) { sendJson(response, 401, { error: 'Wachtwoord onjuist.' }); return; }
    const companies = await db('companies', { id: 'eq.' + user.company_id, select: 'id,prefix,name,plan,price_per_user,active' });
    if (!companies[0]?.active) { sendJson(response, 403, { error: 'Bedrijf is geschorst.' }); return; }
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    await db('sessions', { columns: 'token,user_id,expires', values: JSON.stringify([{ token, user_id: user.id, expires }]) });
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': SESSION_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800' + (process.env.NODE_ENV === 'production' ? '; Secure' : ''),
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(JSON.stringify({ user: { id: user.id, username: user.username, role: user.role, company: companies[0] } }));
    return;
  }

  if (action === '/api/auth/register' && request.method === 'POST') {
    const body = await readBody(request);
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const prefix = username.split('-')[0];
    if (!/^[a-z0-9]{2,12}-[a-z0-9-]{2,30}$/.test(username)) {
      sendJson(response, 400, { error: 'Gebruik formaat: bedrijfscode-naam (bijv. fdst-thomas).' });
      return;
    }
    if (password.length < 8) { sendJson(response, 400, { error: 'Kies een wachtwoord van minimaal 8 tekens.' }); return; }
    const companies = await db('companies', { prefix: 'eq.' + prefix, select: 'id,active' });
    if (!companies[0]) { sendJson(response, 404, { error: 'Bedrijfscode ' + prefix + ' is niet bekend.' }); return; }
    if (!companies[0].active) { sendJson(response, 403, { error: 'Bedrijf is geschorst.' }); return; }
    const exists = await db('users', { username: 'eq.' + username, select: 'id' });
    if (exists.length) { sendJson(response, 409, { error: 'Deze gebruikersnaam bestaat al.' }); return; }
    const created = await db('users', {
      columns: 'company_id,username,password_hash,role',
      values: JSON.stringify([{ company_id: companies[0].id, username, password_hash: 'pending', role: 'rep' }]),
      select: 'id'
    });
    await rpc('set_user_password', { user_id: created[0].id, password: password });
    sendJson(response, 201, { ok: true, username });
    return;
  }

  if (action === '/api/auth/password' && request.method === 'POST') {
    const user = await currentUser(request);
    if (!user) { sendJson(response, 401, { error: 'Log eerst in.' }); return; }
    const body = await readBody(request);
    const current = String(body.currentPassword || '');
    const next = String(body.newPassword || '');
    if (next.length < 8) { sendJson(response, 400, { error: 'Kies een wachtwoord van minimaal 8 tekens.' }); return; }
    const valid = await rpc('verify_user_password', { user_id: user.id, password: current });
    if (!valid) { sendJson(response, 401, { error: 'Huidig wachtwoord is onjuist.' }); return; }
    await rpc('set_user_password', { user_id: user.id, password: next });
    sendJson(response, 200, { ok: true });
    return;
  }

  if (action === '/api/auth/logout' && request.method === 'POST') {
    const token = parseCookies(request)[SESSION_COOKIE];
    if (token) {
      try { await db('sessions', { token: 'eq.' + token, method: 'delete' }); } catch (_) { /* negeren */ }
    }
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      'Cache-Control': 'no-store'
    });
    response.end('{"ok":true}');
    return;
  }

  sendJson(response, 404, { error: 'Onbekende authenticatieroute.' });
}

async function rulesHandler(request, response, url, user) {
  if (!requireRole(user, ['manager', 'owner'])) { sendJson(response, 403, { error: 'Alleen managers en owners.' }); return; }
  const companyId = String(url.searchParams.get('companyId') || user.company_id);
  if (!requireRole(user, ['owner'])) companyId = user.company_id;
  if (request.method === 'GET') {
    const rows = await db('municipal_rules', { company_id: 'eq.' + companyId, select: 'id,gemeentenaam,max_woz_2024,green_labels,yellow_labels', order: 'gemeentenaam.asc' });
    sendJson(response, 200, { rules: rows });
    return;
  }
  if (request.method === 'DELETE') {
    const id = String(url.searchParams.get('id') || '');
    if (!id) { sendJson(response, 400, { error: 'Geen regel opgegeven.' }); return; }
    await db('municipal_rules', { id: 'eq.' + id, company_id: 'eq.' + companyId, method: 'delete' });
    sendJson(response, 200, { ok: true });
    return;
  }
  if (request.method === 'POST') {
    const body = await readBody(request);
    const gemeentenaam = String(body.gemeentenaam || '').trim();
    const max = Number(body.max_woz_2024);
    const green = Array.isArray(body.green_labels) ? body.green_labels.filter((x) => /^[A-G]$/i.test(String(x))).map((x) => String(x).toUpperCase()) : [];
    const yellow = Array.isArray(body.yellow_labels) ? body.yellow_labels.filter((x) => /^[A-G]$/i.test(String(x))).map((x) => String(x).toUpperCase()) : [];
    if (!gemeentenaam || !Number.isFinite(max) || max < 1) { sendJson(response, 400, { error: 'Vul gemeente en maximum WOZ in.' }); return; }
    const payload = { gemeentenaam, max_woz_2024: Math.round(max), green_labels: green, yellow_labels: yellow, updated_at: new Date().toISOString() };
    if (body.id) await db('municipal_rules', { id: 'eq.' + String(body.id), company_id: 'eq.' + companyId, method: 'patch', body: JSON.stringify(payload) });
    else await db('municipal_rules', { columns: 'company_id,gemeentenaam,max_woz_2024,green_labels,yellow_labels', values: JSON.stringify([{ company_id: companyId, ...payload }]) });
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

// Bezoeklog per woonplaats: voedt de kansscore op de regionale kaart
// en de sectie "Bezochte regio's & plaatsen" in het Managerportaal.
async function visitsHandler(request, response, url, user) {
  if (request.method === 'GET') {
    const rows = await db('visits', {
      company_id: 'eq.' + user.company_id,
      select: 'woonplaats,gemeente,label,visited_at',
      order: 'visited_at.desc',
      limit: '3000'
    });
    const regions = new Map();
    rows.forEach((row) => {
      const name = String(row.woonplaats || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      const entry = regions.get(key) || { woonplaats: name, gemeente: '', visits: 0, lastVisit: '', labels: {} };
      entry.visits += 1;
      if (!entry.gemeente && row.gemeente) entry.gemeente = String(row.gemeente);
      if (!entry.lastVisit) entry.lastVisit = row.visited_at;
      const label = String(row.label || '').trim().toUpperCase();
      const group = /^A(\+{1,4})?$/.test(label) ? 'A' : /^[B-G]$/.test(label) ? label : 'unknown';
      entry.labels[group] = (entry.labels[group] || 0) + 1;
      regions.set(key, entry);
    });
    sendJson(response, 200, { regions: Array.from(regions.values()) });
    return;
  }

  if (request.method === 'POST') {
    const body = await readBody(request);
    const woonplaats = String(body.woonplaats || '').trim().slice(0, 120);
    if (!woonplaats) { sendJson(response, 400, { error: 'Geen woonplaats opgegeven.' }); return; }
    const gemeente = String(body.gemeente || '').trim().slice(0, 120);
    const postcode = String(body.postcode || '').replace(/\s+/g, '').toUpperCase().slice(0, 6);
    const rawLabel = String(body.label || '').trim().toUpperCase();
    const label = /^(?:A\+{0,4}|[B-G])$/.test(rawLabel) ? rawLabel : null;
    await db('visits', {
      columns: 'company_id,user_id,woonplaats,gemeente,postcode,label',
      values: JSON.stringify([{ company_id: user.company_id, user_id: user.id, woonplaats, gemeente, postcode, label }])
    });
    sendJson(response, 201, { ok: true });
    return;
  }

  if (request.method === 'DELETE') {
    if (!requireRole(user, ['manager', 'owner'])) { sendJson(response, 403, { error: 'Alleen managers en owners.' }); return; }
    await db('visits', { company_id: 'eq.' + user.company_id, method: 'delete' });
    sendJson(response, 200, { ok: true });
    return;
  }

  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

async function teamHandler(request, response, url, user) {
  if (!requireRole(user, ['manager', 'owner'])) { sendJson(response, 403, { error: 'Alleen managers en owners.' }); return; }
  if (request.method === 'GET') {
    const rows = await db('users', { company_id: 'eq.' + user.company_id, select: 'id,username,role,active,created_at', order: 'username.asc' });
    sendJson(response, 200, { members: rows });
    return;
  }
  if (request.method === 'PATCH') {
    const body = await readBody(request);
    const id = String(body.id || '');
    if (!id) { sendJson(response, 400, { error: 'Geen teamlid opgegeven.' }); return; }
    const targets = await db('users', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, select: 'id,role', limit: '1' });
    const target = targets[0];
    if (!target) { sendJson(response, 404, { error: 'Teamlid niet gevonden.' }); return; }
    if (target.role === 'owner') { sendJson(response, 403, { error: 'Owner-rechten kunnen niet worden gewijzigd.' }); return; }
    if (user.role !== 'owner' && body.role === 'owner') { sendJson(response, 403, { error: 'Alleen een owner kan owners aanwijzen.' }); return; }
    const patch = {};
    if (body.role !== undefined) {
      if (!['manager', 'rep'].includes(String(body.role))) { sendJson(response, 400, { error: 'Ongeldige rol.' }); return; }
      patch.role = String(body.role);
    }
    if (body.active !== undefined) patch.active = Boolean(body.active);
    if (!Object.keys(patch).length) { sendJson(response, 400, { error: 'Niets te wijzigen.' }); return; }
    await db('users', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, method: 'patch', body: JSON.stringify(patch) });
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

async function companiesHandler(request, response, user) {
  if (!requireRole(user, ['owner'])) { sendJson(response, 403, { error: 'Alleen owners.' }); return; }
  if (request.method === 'GET') {
    const companies = await db('companies', { select: 'id,prefix,name,plan,price_per_user,active,created_at', order: 'name.asc' });
    const users = await db('users', { select: 'company_id,active', limit: '1000' });
    const enriched = companies.map((company) => ({
      ...company,
      active_users: users.filter((u) => u.company_id === company.id && u.active).length
    }));
    sendJson(response, 200, { companies: enriched });
    return;
  }
  if (request.method === 'POST') {
    const body = await readBody(request);
    const prefix = String(body.prefix || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const plan = String(body.plan || 'free');
    const price = Number(body.price_per_user);
    if (!/^[a-z0-9]{2,12}$/.test(prefix) || !name || !Number.isFinite(price) || price < 0) {
      sendJson(response, 400, { error: 'Vul prefix, naam en geldige prijs in.' });
      return;
    }
    const created = await db('companies', {
      columns: 'prefix,name,plan,price_per_user,active',
      values: JSON.stringify([{ prefix, name, plan: ['free', 'partner', 'paid'].includes(plan) ? plan : 'free', price_per_user: Math.round(price * 100) / 100, active: body.active !== false }]),
      select: 'id'
    });
    sendJson(response, 201, { company: created[0] });
    return;
  }
  if (request.method === 'PATCH') {
    const body = await readBody(request);
    const id = String(body.id || '');
    if (!id) { sendJson(response, 400, { error: 'Geen bedrijf opgegeven.' }); return; }
    const patch = {};
    if (body.active !== undefined) patch.active = Boolean(body.active);
    if (body.name !== undefined) patch.name = String(body.name).trim();
    if (body.plan !== undefined) patch.plan = String(body.plan);
    if (body.price_per_user !== undefined) patch.price_per_user = Number(body.price_per_user);
    await db('companies', { id: 'eq.' + id, method: 'patch', body: JSON.stringify(patch) });
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

async function publicRules(response, url) {
  const gemeentenaam = String(url.searchParams.get('gemeentenaam') || '').trim();
  const prefix = String(url.searchParams.get('prefix') || 'fdst').trim().toLowerCase();
  if (!gemeentenaam) { sendJson(response, 400, { error: 'Geen gemeente opgegeven.' }); return; }
  const companies = await db('companies', { prefix: 'eq.' + prefix, select: 'id' });
  const rows = await db('municipal_rules', {
    company_id: 'eq.' + (companies[0]?.id || ''),
    gemeentenaam: 'eq.' + gemeentenaam,
    select: 'max_woz_2024,green_labels,yellow_labels',
    limit: '1'
  });
  sendJson(response, 200, { rule: rows[0] || null });
}

async function energyLabelProxy(request, response, url) {
  const postcode = String(url.searchParams.get('postcode') || '').replace(/\s+/g, '').toUpperCase();
  const huisnummer = String(url.searchParams.get('huisnummer') || '').trim();
  if (!/^\d{4}[A-Z]{2}$/.test(postcode) || !/^\d{1,5}$/.test(huisnummer)) {
    sendJson(response, 400, { error: 'Ongeldige postcode of huisnummer.' });
    return;
  }

  const suppliedKey = request.headers['x-ep-online-key'];
  const requestKey = Array.isArray(suppliedKey) ? suppliedKey[0] : suppliedKey;
  const key = String(requestKey || process.env.EP_ONLINE_API_KEY || '')
    .trim()
    .replace(/^Bearer\s+/i, '')
    .trim();
  if (!key) {
    sendJson(response, 503, { error: 'EP_ONLINE_API_KEY_NOT_CONFIGURED' });
    return;
  }
  if (key.length > 512) {
    sendJson(response, 400, { error: 'Ongeldige API-sleutel.' });
    return;
  }

  const target = new URL('https://public.ep-online.nl/api/v5/PandEnergielabel/Adres');
  target.searchParams.set('postcode', postcode);
  target.searchParams.set('huisnummer', huisnummer);
  try {
    const upstream = await fetch(target, {
      headers: { Authorization: key, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000)
    });
    const body = await upstream.text();
    response.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(body.slice(0, 1024 * 1024));
  } catch (_) {
    sendJson(response, 502, { error: 'EP-Online is tijdelijk niet bereikbaar.' });
  }
}

function parseWozDate(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const dutch = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dutch) return { year: Number(dutch[3]), month: Number(dutch[2]), day: Number(dutch[1]) };
  const yearOnly = text.match(/\b(?:19|20)\d{2}\b/);
  return yearOnly ? { year: Number(yearOnly[0]), month: 0, day: 0 } : null;
}

const WOZ_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
  Origin: 'https://www.wozwaardeloket.nl',
  Referer: 'https://www.wozwaardeloket.nl/'
};

// The WOZ-loket exposes exact JSON statuses we can surface in the card for debugging.
function wozError(response, status, message, message2024 = message) {
  sendJson(response, 200, {
    woz2024: null,
    wozLatest: null,
    wozLatestYear: null,
    error: { status, message, message2024 }
  });
}

async function wozProxy(response, url) {
  const nummeraanduidingId = String(url.searchParams.get('nummeraanduidingId') || '').trim();
  if (!/^\d{16}$/.test(nummeraanduidingId)) {
    wozError(response, 400, 'Ongeldig nummeraanduidingId.');
    return;
  }

  const sessionUrl = 'https://www.wozwaardeloket.nl/wozwaardeloket-api/v1/session/start';
  const objectUrl = 'https://www.wozwaardeloket.nl/wozwaardeloket-api/v1/wozobject/nummeraanduiding/' + encodeURIComponent(nummeraanduidingId);
  try {
    const session = await fetch(sessionUrl, {
      headers: WOZ_HEADERS,
      signal: AbortSignal.timeout(12000)
    });
    if (!session.ok) {
      wozError(response, session.status, 'WOZ-loket sessie kon niet worden gestart (HTTP ' + session.status + ').');
      return;
    }

    let setCookies = [];
    if (typeof session.headers.getSetCookie === 'function') setCookies = session.headers.getSetCookie();
    else {
      const combined = session.headers.get('set-cookie') || '';
      setCookies = combined ? combined.split(/,\s*(?=[^;,]+=)/) : [];
    }
    const cookies = setCookies.map((value) => value.split(';', 1)[0].trim()).filter(Boolean);
    if (!cookies.length) {
      wozError(response, session.status, 'WOZ-loket heeft geen sessiecookie teruggegeven.');
      return;
    }

    const upstream = await fetch(objectUrl, {
      headers: { ...WOZ_HEADERS, Cookie: cookies.join('; ') },
      signal: AbortSignal.timeout(12000)
    });
    if (!upstream.ok) {
      wozError(response, upstream.status, 'WOZ-waarde niet beschikbaar (HTTP ' + upstream.status + ').');
      return;
    }
    const payload = await upstream.json();
    const rawValues = Array.isArray(payload && payload.wozWaarden) ? payload.wozWaarden
      : Array.isArray(payload) ? payload : [];

    const values = rawValues.map((entry) => {
      const rawAmount = entry && entry.vastgesteldeWaarde;
      const amount = rawAmount === null || rawAmount === undefined || rawAmount === '' ? NaN : Number(rawAmount);
      const peildatum = String(entry && entry.peildatum || '').trim();
      return {
        amount: Number.isFinite(amount) && amount > 0 ? amount : null,
        peildatum,
        date: parseWozDate(peildatum)
      };
    }).filter((entry) => entry.date && entry.amount !== null);

    if (!values.length) {
      wozError(response, 404, 'Geen WOZ-waarden in het antwoord van het WOZ-loket.');
      return;
    }

    const quarter = (entry) => entry.date.year * 10000 + entry.date.month * 100 + entry.date.day;
    const sorted = values.slice().sort((a, b) => quarter(b) - quarter(a));
    const latest = sorted[0];
    const values2024 = sorted.filter((entry) => entry.date.year === 2024);
    const value2024 = values2024.find((entry) => entry.date.month === 1 && entry.date.day === 1) || values2024[0] || null;

    sendJson(response, 200, {
      woz2024: value2024 ? value2024.amount : null,
      peildatum2024: value2024 ? value2024.peildatum : null,
      wozLatest: latest.amount,
      wozLatestYear: latest.date.year,
      peildatumLatest: latest.peildatum,
      error: value2024 ? null : { status: 404, message: 'Geen WOZ-waarde met peildatum 01-01-2024.', message2024: 'Geen WOZ-waarde met peildatum 01-01-2024.' }
    });
  } catch (error) {
    wozError(response, 502, 'WOZ-loket is tijdelijk niet bereikbaar: ' + (error && error.message ? error.message : 'netwerkfout'));
  }
}

async function serveStatic(request, response, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch (_) { sendJson(response, 400, { error: 'Ongeldig pad.' }); return; }
  if (pathname === '/' || pathname === '/manager' || pathname === '/owner') pathname = '/index.html';
  const filePath = path.resolve(ROOT, '.' + pathname);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    sendJson(response, 403, { error: 'Geen toegang.' });
    return;
  }
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) { sendJson(response, 404, { error: 'Niet gevonden.' }); return; }
    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()'
    };
    headers['Cache-Control'] = ['/index.html', '/app.js', '/auth.js', '/sw.js', '/manifest.webmanifest'].includes(pathname) ? 'no-cache' : 'public, max-age=3600';
    response.writeHead(200, headers);
    if (request.method === 'HEAD') { response.end(); return; }
    fs.createReadStream(filePath).pipe(response);
  } catch (_) {
    sendJson(response, 404, { error: 'Niet gevonden.' });
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://' + (request.headers.host || 'localhost'));
  try {
    if (url.pathname === '/api/health') {
      await healthHandler(response);
      return;
    }
    if (url.pathname.startsWith('/api/auth/')) {
      await authHandler(request, response, url);
      return;
    }
    if (url.pathname === '/api/public/rules') {
      if (request.method !== 'GET') { sendJson(response, 405, { error: 'Methode niet toegestaan.' }); return; }
      await publicRules(response, url);
      return;
    }
    if (url.pathname === '/api/energielabel' || url.pathname === '/api/woz') {
      const user = await currentUser(request);
      if (!user || !user.company?.active) { sendJson(response, 401, { error: 'Log eerst in.' }); return; }
      if (request.method !== 'GET') { sendJson(response, 405, { error: 'Methode niet toegestaan.' }); return; }
      if (url.pathname === '/api/energielabel') await energyLabelProxy(request, response, url);
      else await wozProxy(response, url);
      return;
    }
    if (url.pathname === '/api/rules') {
      const user = await currentUser(request);
      if (!user) { sendJson(response, 401, { error: 'Log eerst in.' }); return; }
      await rulesHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/visits') {
      const user = await currentUser(request);
      if (!user) { sendJson(response, 401, { error: 'Log eerst in.' }); return; }
      await visitsHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/team') {
      const user = await currentUser(request);
      if (!user) { sendJson(response, 401, { error: 'Log eerst in.' }); return; }
      await teamHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/companies') {
      const user = await currentUser(request);
      if (!user) { sendJson(response, 401, { error: 'Log eerst in.' }); return; }
      await companiesHandler(request, response, user);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { error: 'Methode niet toegestaan.' });
      return;
    }
    await serveStatic(request, response, url);
  } catch (error) {
    if (!response.headersSent) sendJson(response, 500, { error: error && error.message ? error.message : 'Serverfout.', detail: errorDetail(error) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('HuisCheck luistert op poort ' + PORT);
});
