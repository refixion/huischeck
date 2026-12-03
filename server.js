'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { regions: REGION_CATALOG, maxTeams: REGION_MAX_TEAMS } = require('./regions.js');
const WORK_REGIONS = REGION_CATALOG.map((region) => region.name);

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

const SESSION_REVOKED_MESSAGE = 'Je bent uitgelogd omdat er op een ander apparaat is ingelogd met dit account.';

// Sessie plus de controle op één actief apparaat per account.
async function sessionState(request) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return { user: null, revoked: false };
  const sessions = await db('sessions', { token: 'eq.' + token, expires: 'gt.' + new Date().toISOString(), select: 'user_id', limit: '1' });
  const session = sessions[0];
  if (!session) return { user: null, revoked: false };
  const users = await db('users', { id: 'eq.' + session.user_id, select: 'id,company_id,username,role,active,code,first_name,last_name,is_owner,active_session_id' });
  const user = users[0];
  if (!user || !user.active) return { user: null, revoked: false };
  // Een nieuwere login op een ander apparaat maakt deze sessie direct ongeldig.
  if (user.active_session_id && String(user.active_session_id) !== token) {
    await db('sessions', { token: 'eq.' + token, method: 'delete' }).catch(() => {});
    return { user: null, revoked: true };
  }
  const companies = await db('companies', { id: 'eq.' + user.company_id, select: 'id,prefix,name,plan,plan_name,max_seats,monthly_price,price_per_user,active,trial_ends_at' });
  return { user: { ...user, company: companies[0] || null }, revoked: false };
}

async function currentUser(request) {
  return (await sessionState(request)).user;
}

// 401 met de juiste uitleg: verlopen sessie of ingelogd op een ander apparaat.
async function ensureUser(request, response) {
  const { user, revoked } = await sessionState(request);
  if (user) return user;
  sendJson(response, 401, revoked
    ? { error: SESSION_REVOKED_MESSAGE, code: 'SESSION_REVOKED' }
    : { error: 'Log eerst in.', code: 'NO_SESSION' });
  return null;
}

function requireRole(user, roles) {
  return Boolean(user && roles.includes(user.role));
}

// Wat de client van een gebruiker mag weten; nooit de wachtwoordhash.
function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    is_owner: Boolean(user.is_owner),
    code: String(user.code || String(user.username || '').replace(/^.*-/, '')),
    first_name: String(user.first_name || ''),
    last_name: String(user.last_name || ''),
    company: user.company || null
  };
}

async function authHandler(request, response, url) {
  const action = url.pathname;
  if (!SUPABASE_URL || !SUPABASE_KEY) { configError(response); return; }

  if (action === '/api/auth/session' && request.method === 'GET') {
    const { user, revoked } = await sessionState(request);
    sendJson(response, 200, { user: publicUser(user), revoked });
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
    const users = await db('users', { username: 'eq.' + username, select: 'id,company_id,username,password_hash,role,active,code,first_name,last_name,is_owner' });
    const user = users[0];
    if (!user || !user.active) { sendJson(response, 401, { error: 'Onbekende of inactieve gebruiker.' }); return; }
    const valid = await rpc('verify_user_password', { user_id: user.id, password: password });
    if (!valid) { sendJson(response, 401, { error: 'Wachtwoord onjuist.' }); return; }
    const companies = await db('companies', { id: 'eq.' + user.company_id, select: 'id,prefix,name,plan,plan_name,max_seats,monthly_price,price_per_user,active,trial_ends_at' });
    if (!companies[0]?.active) { sendJson(response, 403, { error: 'Bedrijf is geschorst.' }); return; }
    // Eén actief apparaat per account: nieuwe sessie-id, oude sessies vervallen.
    const sessionId = crypto.randomUUID();
    const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    await db('sessions', { user_id: 'eq.' + user.id, method: 'delete' }).catch(() => {});
    await db('users', { id: 'eq.' + user.id, method: 'patch', body: JSON.stringify({ active_session_id: sessionId }) });
    await db('sessions', { columns: 'token,user_id,expires', values: JSON.stringify([{ token: sessionId, user_id: user.id, expires }]) });
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': SESSION_COOKIE + '=' + sessionId + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800' + (process.env.NODE_ENV === 'production' ? '; Secure' : ''),
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(JSON.stringify({ user: publicUser({ ...user, company: companies[0] }) }));
    return;
  }

  // Openbare registratie is uit: accounts maakt de manager van het bedrijf aan.
  if (action === '/api/auth/register') {
    sendJson(response, 403, { error: 'Een account wordt aangemaakt door de manager van je bedrijf.' });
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

  // De owner houdt altijd toegang tot /owner en mag daar zijn eigen rol wisselen,
  // zodat testen tussen rep en manager nooit tot een lock-out leidt.
  if (action === '/api/auth/role' && request.method === 'POST') {
    const user = await currentUser(request);
    if (!user) { sendJson(response, 401, { error: 'Log eerst in.' }); return; }
    if (!user.is_owner) { sendJson(response, 403, { error: 'Alleen de owner kan zijn eigen rol wisselen.' }); return; }
    const body = await readBody(request);
    const role = String(body.role || '');
    if (!['rep', 'manager'].includes(role)) { sendJson(response, 400, { error: 'Kies Rep of Manager.' }); return; }
    await db('users', { id: 'eq.' + user.id, method: 'patch', body: JSON.stringify({ role }) });
    sendJson(response, 200, { user: publicUser({ ...user, role }) });
    return;
  }

  if (action === '/api/auth/logout' && request.method === 'POST') {
    const token = parseCookies(request)[SESSION_COOKIE];
    if (token) {
      try {
        const sessions = await db('sessions', { token: 'eq.' + token, select: 'user_id', limit: '1' });
        const session = sessions[0];
        if (session) {
          await db('users', { id: 'eq.' + session.user_id, active_session_id: 'eq.' + token, method: 'patch', body: JSON.stringify({ active_session_id: null }) }).catch(() => {});
        }
      } catch (_) { /* negeren */ }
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

// Aanvraag voor gratis testtoegang: geen direct account, de owner zet de aanvraag om.
async function trialRequestHandler(request, response) {
  if (request.method !== 'POST') { sendJson(response, 405, { error: 'Methode niet toegestaan.' }); return; }
  const body = await readBody(request);
  const companyName = String(body.company_name || '').trim().slice(0, 80);
  const contactName = String(body.contact_name || '').trim().slice(0, 80);
  const phone = String(body.phone || '').trim().slice(0, 40);
  const email = String(body.email || '').trim().slice(0, 120);
  const region = String(body.region || '').trim().slice(0, 80);
  const note = String(body.note || '').trim().slice(0, 600);
  const runners = Number(body.runners_count || body.runners || 0);
  if (companyName.length < 2 || contactName.length < 2
    || phone.replace(/[^\d]/g, '').length < 6
    || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)
    || !region || !Number.isFinite(runners) || runners < 1 || runners > 200) {
    sendJson(response, 400, {
      error: 'Vul bedrijfsnaam, contactpersoon, telefoonnummer, e-mailadres, aantal lopers en regio in.'
    });
    return;
  }
  await db('trial_requests', {
    columns: 'company_name,registration,contact_name,email,team_size,phone,region,note,runners_count',
    values: JSON.stringify([{
      company_name: companyName,
      registration: '',
      contact_name: contactName,
      email,
      team_size: String(Math.round(runners)),
      phone,
      region,
      note,
      runners_count: Math.round(runners)
    }])
  });
  sendJson(response, 201, { ok: true });
}

// Unieke bedrijfsprefix voor een testteam, afgeleid van de bedrijfsnaam.
async function uniquePrefix(base) {
  const cleaned = String(base || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
  const root = cleaned.length >= 2 ? cleaned : 'team';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const candidate = (attempt === 0 ? root : root + String(attempt + 1)).slice(0, 12);
    const exists = await db('companies', { prefix: 'eq.' + candidate, select: 'id', limit: '1' });
    if (!exists.length) return candidate;
  }
  return ('team' + Date.now().toString().slice(-5)).slice(0, 12);
}

// Zet een goedgekeurde testaanvraag om naar een tenant met één manageraccount.
async function createBetaTenant(trial, body) {
  const name = String(body.name || trial.company_name || '').trim().slice(0, 80) || 'Testteam';
  const prefix = await uniquePrefix(body.prefix || trial.company_name || name);
  const planName = PLAN_NAMES.includes(String(body.plan_name)) ? String(body.plan_name) : 'Proefperiode';
  const requestedSeats = Number(body.max_seats);
  const seats = Number.isFinite(requestedSeats) && requestedSeats > 0
    ? Math.min(999, Math.round(requestedSeats))
    : (PLAN_SEATS[planName] || Number(trial.runners_count) || 30);
  const requestedPrice = Number(body.monthly_price);
  const price = Number.isFinite(requestedPrice) && requestedPrice >= 0 ? Math.round(requestedPrice * 100) / 100 : 0;
  const requestedRegions = Array.isArray(body.regions) ? body.regions : [trial.region];
  const regions = normalizeRegions(requestedRegions);
  const takenRegions = await fullRegions(regions);
  if (takenRegions.length) {
    throw Object.assign(new Error(regionsFullError(takenRegions)), { status: 409 });
  }
  const created = await db('companies', {
    columns: 'prefix,name,plan,plan_name,max_seats,monthly_price,price_per_user,active,contact_email,trial_ends_at,regions',
    values: JSON.stringify([{
      prefix,
      name,
      plan: planName === 'Gratis - Partner' || planName === 'Proefperiode' ? 'free' : 'paid',
      plan_name: planName,
      max_seats: seats,
      monthly_price: price,
      price_per_user: 0,
      active: true,
      contact_email: String(trial.email || '').slice(0, 120),
      trial_ends_at: new Date(Date.now() + 30 * 86400000).toISOString(),
      regions
    }]),
    select: 'id,prefix,name,plan_name,max_seats,monthly_price,regions'
  });
  const company = created[0];
  const parts = String(trial.contact_name || '').trim().split(/\s+/).filter(Boolean);
  const firstName = parts.shift() || 'Manager';
  const lastName = parts.join(' ');
  const code = suggestCode(firstName, lastName) || 'manager';
  const username = prefix + '-' + code;
  const member = await db('users', {
    columns: 'company_id,username,password_hash,role,active,code,first_name,last_name',
    values: JSON.stringify([{
      company_id: company.id,
      username,
      password_hash: 'pending',
      role: 'manager',
      active: true,
      code,
      first_name: firstName,
      last_name: lastName
    }]),
    select: 'id,username,role,code,first_name,last_name'
  });
  try {
    await rpc('set_user_password', { user_id: member[0].id, password: 'huischeck' });
  } catch (error) {
    await db('companies', { id: 'eq.' + company.id, method: 'delete' }).catch(() => {});
    throw error;
  }
  return { company, member: member[0], prefix, username };
}

async function trialAdminHandler(request, response, url, user) {
  if (!user.is_owner) { sendJson(response, 403, { error: 'Alleen owners.' }); return; }
  if (request.method === 'GET') {
    const rows = await db('trial_requests', {
      select: 'id,company_name,contact_name,email,phone,region,note,runners_count,team_size,status,created_at',
      order: 'created_at.desc',
      limit: '100'
    });
    sendJson(response, 200, { requests: rows });
    return;
  }
  if (request.method === 'PATCH') {
    const body = await readBody(request);
    const id = String(body.id || '');
    if (!id) { sendJson(response, 400, { error: 'Geen aanvraag opgegeven.' }); return; }
    const rows = await db('trial_requests', { id: 'eq.' + id, select: '*', limit: '1' });
    const trial = rows[0];
    if (!trial) { sendJson(response, 404, { error: 'Aanvraag niet gevonden.' }); return; }
    if (trial.status === 'goedgekeurd') {
      sendJson(response, 409, { error: 'Deze aanvraag is al omgezet naar een bedrijf.' });
      return;
    }
    const created = await createBetaTenant(trial, body).catch((error) => {
      sendJson(response, error.status || 400, { error: error.message || 'Bedrijf aanmaken lukte niet.' });
      return null;
    });
    if (!created) return;
    await db('trial_requests', { id: 'eq.' + id, method: 'patch', body: JSON.stringify({ status: 'goedgekeurd' }) });
    sendJson(response, 201, {
      ok: true,
      company: created.company,
      member: created.member,
      prefix: created.prefix,
      username: created.username,
      initial_password: 'huischeck'
    });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

const FEEDBACK_CATEGORIES = ['kaart-gps', 'energielabel-woz', 'gemeenteregels', 'idee', 'overig'];

async function feedbackHandler(request, response, url, user) {
  if (request.method === 'POST') {
    const body = await readBody(request);
    const message = String(body.message || '').trim().slice(0, 2000);
    const category = FEEDBACK_CATEGORIES.includes(String(body.category)) ? String(body.category) : 'overig';
    if (message.length < 3) { sendJson(response, 400, { error: 'Schrijf kort op wat er beter kan.' }); return; }
    await db('feedback', {
      columns: 'company_id,tenant_prefix,username,category,message,current_address',
      values: JSON.stringify([{
        company_id: user.company_id,
        tenant_prefix: String(user.company?.prefix || ''),
        username: user.username,
        category,
        message,
        current_address: String(body.current_address || '').slice(0, 200)
      }])
    });
    sendJson(response, 201, { ok: true });
    return;
  }
  if (!user.is_owner) { sendJson(response, 403, { error: 'Alleen owners.' }); return; }
  if (request.method === 'GET') {
    const rows = await db('feedback', {
      select: 'id,tenant_prefix,username,category,message,current_address,status,created_at',
      order: 'created_at.desc',
      limit: '150'
    });
    sendJson(response, 200, { feedback: rows });
    return;
  }
  if (request.method === 'PATCH') {
    const body = await readBody(request);
    const id = String(body.id || '');
    if (!id) { sendJson(response, 400, { error: 'Geen feedback opgegeven.' }); return; }
    await db('feedback', { id: 'eq.' + id, method: 'patch', body: JSON.stringify({ status: 'behandeld' }) });
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

function normalizeCustomRules(value) {
  const allowedVariables = new Set(['woz', 'bouwjaar', 'label', 'oppervlakte', 'woningtype']);
  const allowedOperators = new Set(['lt', 'gt', 'eq', 'in']);
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).map((rule) => {
    const conditions = (Array.isArray(rule?.conditions) ? rule.conditions : []).slice(0, 8)
      .filter((condition) => allowedVariables.has(String(condition?.variable || ''))
        && allowedOperators.has(String(condition?.operator || ''))
        && String(condition?.value ?? '').trim())
      .map((condition) => ({
        variable: String(condition.variable),
        operator: String(condition.operator),
        value: String(condition.value).trim().slice(0, 160)
      }));
    return {
      id: String(rule?.id || crypto.randomUUID()).slice(0, 80),
      name: String(rule?.name || '').trim().slice(0, 80),
      enabled: rule?.enabled !== false,
      fallback_status: rule?.fallback_status === 'red' ? 'red' : 'yellow',
      conditions
    };
  }).filter((rule) => rule.name && rule.conditions.length);
}

async function rulesHandler(request, response, url, user) {
  if (!requireRole(user, ['manager', 'owner'])) { sendJson(response, 403, { error: 'Alleen managers en owners.' }); return; }
  let companyId = String(url.searchParams.get('companyId') || user.company_id);
  if (!user.is_owner && !requireRole(user, ['owner'])) companyId = user.company_id;
  if (request.method === 'GET') {
    const rows = await db('municipal_rules', {
      company_id: 'eq.' + companyId,
      select: 'id,gemeentenaam,max_woz_2024,max_woz_action,green_labels,yellow_labels,red_labels,custom_rules',
      order: 'gemeentenaam.asc'
    });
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
    const gemeentenaam = String(body.gemeentenaam || '').trim().slice(0, 120);
    const max = Number(body.max_woz_2024);
    const rawLabels = (values) => Array.isArray(values)
      ? Array.from(new Set(values.filter((x) => /^[A-G]$/i.test(String(x))).map((x) => String(x).toUpperCase())))
      : [];
    const red = rawLabels(body.red_labels);
    const yellow = rawLabels(body.yellow_labels).filter((label) => !red.includes(label));
    const green = rawLabels(body.green_labels).filter((label) => !red.includes(label) && !yellow.includes(label));
    const maxAction = body.max_woz_action === 'yellow' ? 'yellow' : 'red';
    const customRules = normalizeCustomRules(body.custom_rules);
    if (!gemeentenaam || !Number.isFinite(max) || max < 1) { sendJson(response, 400, { error: 'Vul gemeente en een geldig maximum WOZ in.' }); return; }
    const payload = {
      gemeentenaam,
      max_woz_2024: Math.round(max),
      max_woz_action: maxAction,
      green_labels: green,
      yellow_labels: yellow,
      red_labels: red,
      custom_rules: customRules,
      updated_at: new Date().toISOString()
    };
    if (body.id) {
      await db('municipal_rules', { id: 'eq.' + String(body.id), company_id: 'eq.' + companyId, method: 'patch', body: JSON.stringify(payload) });
    } else {
      await db('municipal_rules', {
        columns: 'company_id,gemeentenaam,max_woz_2024,max_woz_action,green_labels,yellow_labels,red_labels,custom_rules',
        values: JSON.stringify([{ company_id: companyId, ...payload }])
      });
    }
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

// Datum zoals de planner die bedoelt: de Nederlandse kalenderdag.
function todayInAmsterdam() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const part = (type) => (parts.find((entry) => entry.type === type) || {}).value || '';
  return part('year') + '-' + part('month') + '-' + part('day');
}

// Gebiedsgeschiedenis per woonplaats: voedt de kansscore op de regionale kaart
// en de sectie "Gebiedsgeschiedenis & planning" in het Managerportaal.
// Alleen opgeslagen dagblokken tellen mee; er wordt niets automatisch gelogd
// wanneer iemand een woning zoekt of aantikt.
async function visitsHandler(request, response, url, user) {
  if (request.method === 'GET') {
    const blocks = await db('planning_blocks', {
      company_id: 'eq.' + user.company_id,
      select: 'location_name,map_region,municipality,location_type,block_date',
      order: 'block_date.desc',
      limit: '2000'
    });
    const todayIso = todayInAmsterdam();
    const regions = new Map();
    const getRegion = (name, municipality = '') => {
      const title = String(name || '').trim();
      if (!title) return null;
      const key = title.toLowerCase();
      const entry = regions.get(key) || { woonplaats: title, gemeente: '', visits: 0, planned: 0, lastVisit: '', lastPlanned: '', labels: {} };
      if (!entry.gemeente && municipality) entry.gemeente = String(municipality);
      regions.set(key, entry);
      return entry;
    };
    blocks.forEach((block) => {
      const entry = getRegion(block.map_region || block.location_name, block.municipality);
      if (!entry) return;
      const date = String(block.block_date || '');
      if (date > todayIso) {
        entry.planned += 1;
        if (!entry.lastPlanned || date > entry.lastPlanned) entry.lastPlanned = date;
      } else {
        entry.visits += 1;
        if (!entry.lastVisit || date > entry.lastVisit) entry.lastVisit = date;
      }
    });
    sendJson(response, 200, { regions: Array.from(regions.values()) });
    return;
  }

  if (request.method === 'DELETE') {
    // Ruimt alleen de oude, automatisch gelogde bezoeken op van vóór de dagblok-planning.
    if (!requireRole(user, ['manager', 'owner'])) { sendJson(response, 403, { error: 'Alleen managers en owners.' }); return; }
    await db('visits', { company_id: 'eq.' + user.company_id, method: 'delete' });
    sendJson(response, 200, { ok: true });
    return;
  }

  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

async function planningHandler(request, response, url, user) {
  if (!requireRole(user, ['manager', 'owner'])) { sendJson(response, 403, { error: 'Alleen managers en owners.' }); return; }
  if (request.method === 'GET') {
    const cutoff = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
    const blocks = await db('planning_blocks', {
      company_id: 'eq.' + user.company_id,
      block_date: 'gte.' + cutoff,
      select: 'id,location_name,location_type,map_region,municipality,block_date,period,created_at',
      order: 'block_date.asc',
      limit: '300'
    });
    if (!blocks.length) { sendJson(response, 200, { blocks: [] }); return; }
    const blockIds = blocks.map((block) => block.id);
    const assignments = await db('planning_block_assignments', {
      block_id: 'in.(' + blockIds.join(',') + ')',
      select: 'block_id,user_id'
    });
    const userIds = Array.from(new Set(assignments.map((assignment) => assignment.user_id)));
    const members = userIds.length ? await db('users', {
      id: 'in.(' + userIds.join(',') + ')',
      company_id: 'eq.' + user.company_id,
      select: 'id,username,role,code,first_name,last_name,assigned_blocks_count,streak_days'
    }) : [];
    const memberById = new Map(members.map((member) => [member.id, member]));
    const assignedByBlock = new Map();
    assignments.forEach((assignment) => {
      const member = memberById.get(assignment.user_id);
      if (!member) return;
      const list = assignedByBlock.get(assignment.block_id) || [];
      list.push(member);
      assignedByBlock.set(assignment.block_id, list);
    });
    sendJson(response, 200, { blocks: blocks.map((block) => ({ ...block, members: assignedByBlock.get(block.id) || [] })) });
    return;
  }
  if (request.method === 'POST') {
    const body = await readBody(request);
    const locationName = String(body.location_name || '').trim().slice(0, 120);
    const locationType = String(body.location_type || 'woonplaats');
    const mapRegion = String(body.map_region || locationName).trim().slice(0, 120);
    const municipality = String(body.municipality || '').trim().slice(0, 120);
    const blockDate = String(body.block_date || '');
    const period = String(body.period || '');
    const memberIds = Array.from(new Set(Array.isArray(body.member_ids) ? body.member_ids.map((id) => String(id)) : []));
    const date = new Date(blockDate + 'T00:00:00.000Z');
    if (!locationName || !mapRegion || !['woonplaats', 'wijk', 'gemeente'].includes(locationType)
      || !/^\d{4}-\d{2}-\d{2}$/.test(blockDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== blockDate
      || !['morning', 'afternoon', 'full_day'].includes(period) || !memberIds.length || memberIds.length > 30) {
      sendJson(response, 400, { error: 'Vul een geldig gebied, datum, blok en minimaal één teamlid in.' });
      return;
    }
    const members = await db('users', {
      id: 'in.(' + memberIds.join(',') + ')',
      company_id: 'eq.' + user.company_id,
      select: 'id,role,active'
    });
    if (members.length !== memberIds.length || members.some((member) => !member.active || member.role === 'owner')) {
      sendJson(response, 400, { error: 'Kies alleen actieve reps of managers van je eigen bedrijf.' });
      return;
    }
    const created = await db('planning_blocks', {
      columns: 'company_id,created_by,location_name,location_type,map_region,municipality,block_date,period',
      values: JSON.stringify([{
        company_id: user.company_id,
        created_by: user.id,
        location_name: locationName,
        location_type: locationType,
        map_region: mapRegion,
        municipality,
        block_date: blockDate,
        period
      }]),
      select: 'id'
    });
    try {
      await db('planning_block_assignments', {
        columns: 'block_id,user_id',
        values: JSON.stringify(memberIds.map((userId) => ({ block_id: created[0].id, user_id: userId })))
      });
    } catch (error) {
      await db('planning_blocks', { id: 'eq.' + created[0].id, company_id: 'eq.' + user.company_id, method: 'delete' }).catch(() => {});
      throw error;
    }
    sendJson(response, 201, { ok: true, id: created[0].id });
    return;
  }
  if (request.method === 'DELETE') {
    const id = String(url.searchParams.get('id') || '');
    if (!id) { sendJson(response, 400, { error: 'Geen dagblok opgegeven.' }); return; }
    const rows = await db('planning_blocks', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, select: 'id', limit: '1' });
    if (!rows.length) { sendJson(response, 404, { error: 'Dagblok niet gevonden.' }); return; }
    await db('planning_blocks', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, method: 'delete' });
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

// THOPI uit Thomas Prins: drie letters van de voornaam, twee van de achternaam.
function suggestCode(firstName, lastName) {
  const clean = (value) => String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
  const first = clean(firstName);
  const last = clean(lastName);
  return (first.slice(0, 3) + last.slice(0, 2)) || first.slice(0, 6) || last.slice(0, 6);
}

// Actieve plekken binnen het pakket: elke actieve gebruiker telt mee, rep of manager.
async function activeSeats(companyId) {
  const companies = await db('companies', { id: 'eq.' + companyId, select: 'max_seats,plan_name', limit: '1' });
  const company = companies[0] || {};
  const rows = await db('users', { company_id: 'eq.' + companyId, select: 'active' });
  const max = Number(company.max_seats);
  return {
    used: rows.filter((row) => row.active).length,
    max: Number.isFinite(max) && max > 0 ? max : 999,
    plan: company.plan_name || 'Gratis - Partner'
  };
}

function seatsFullError(seats) {
  return 'Alle ' + seats.max + ' actieve plekken zijn in gebruik. Zet een vertrekkend teamlid op Inactief om een plek vrij te maken.';
}

async function teamHandler(request, response, url, user) {
  if (!requireRole(user, ['manager', 'owner'])) { sendJson(response, 403, { error: 'Alleen managers en owners.' }); return; }
  if (request.method === 'GET') {
    const rows = await db('users', {
      company_id: 'eq.' + user.company_id,
      select: 'id,username,role,active,created_at,code,first_name,last_name,is_owner,assigned_blocks_count,streak_days',
      order: 'username.asc'
    });
    const seats = await activeSeats(user.company_id);
    sendJson(response, 200, { members: rows, seats });
    return;
  }
  if (request.method === 'POST') {
    const body = await readBody(request);
    const prefix = String(user.company?.prefix || '').trim().toLowerCase();
    const firstName = String(body.first_name || '').trim().slice(0, 60);
    const lastName = String(body.last_name || '').trim().slice(0, 60);
    let code = String(body.code || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (prefix && code.startsWith(prefix + '-')) code = code.slice(prefix.length + 1);
    if (!code) code = suggestCode(firstName, lastName);
    const role = String(body.role || 'rep');
    if (!/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/.test(code) || code.length < 2 || !prefix) {
      sendJson(response, 400, { error: 'Vul een voornaam of een gebruikerscode van 2–30 letters/cijfers in.' });
      return;
    }
    if (!['rep', 'manager'].includes(role)) { sendJson(response, 400, { error: 'Kies Rep of Manager.' }); return; }
    const username = prefix + '-' + code;
    const exists = await db('users', { username: 'eq.' + username, select: 'id', limit: '1' });
    if (exists.length) { sendJson(response, 409, { error: 'Deze gebruikerscode bestaat al binnen prefix ' + prefix + '.' }); return; }
    const seats = await activeSeats(user.company_id);
    if (seats.used >= seats.max) { sendJson(response, 409, { error: seatsFullError(seats) }); return; }
    const created = await db('users', {
      columns: 'company_id,username,password_hash,role,active,code,first_name,last_name',
      values: JSON.stringify([{ company_id: user.company_id, username, password_hash: 'pending', role, active: true, code, first_name: firstName, last_name: lastName }]),
      select: 'id,username,role,code,first_name,last_name'
    });
    try {
      await rpc('set_user_password', { user_id: created[0].id, password: 'huischeck' });
    } catch (error) {
      await db('users', { id: 'eq.' + created[0].id, company_id: 'eq.' + user.company_id, method: 'delete' }).catch(() => {});
      throw error;
    }
    sendJson(response, 201, { member: created[0], initial_password: 'huischeck' });
    return;
  }
  if (request.method === 'PATCH') {
    const body = await readBody(request);
    const id = String(body.id || '');
    if (!id) { sendJson(response, 400, { error: 'Geen teamlid opgegeven.' }); return; }
    const targets = await db('users', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, select: 'id,role,active,is_owner', limit: '1' });
    const target = targets[0];
    if (!target) { sendJson(response, 404, { error: 'Teamlid niet gevonden.' }); return; }
    // Startwachtwoord terugzetten mag ook voor het owner-account.
    if (body.reset_password) {
      await rpc('set_user_password', { user_id: target.id, password: 'huischeck' });
      sendJson(response, 200, { ok: true, initial_password: 'huischeck' });
      return;
    }
    // is_owner staat los van de rol: de rol mag altijd wisselen, de owner-vlag nooit.
    if (body.active === false && target.is_owner) {
      sendJson(response, 400, { error: 'Het owner-account kan niet gedeactiveerd worden.' });
      return;
    }
    const patch = {};
    if (body.role !== undefined) {
      if (!['manager', 'rep'].includes(String(body.role))) { sendJson(response, 400, { error: 'Ongeldige rol.' }); return; }
      patch.role = String(body.role);
    }
    if (body.active !== undefined) {
      const next = Boolean(body.active);
      if (next && !target.active) {
        const seats = await activeSeats(user.company_id);
        if (seats.used >= seats.max) { sendJson(response, 409, { error: seatsFullError(seats) }); return; }
      }
      patch.active = next;
    }
    if (!Object.keys(patch).length) { sendJson(response, 400, { error: 'Niets te wijzigen.' }); return; }
    await db('users', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, method: 'patch', body: JSON.stringify(patch) });
    sendJson(response, 200, { ok: true });
    return;
  }
  if (request.method === 'DELETE') {
    const id = String(url.searchParams.get('id') || '');
    if (!id) { sendJson(response, 400, { error: 'Geen teamlid opgegeven.' }); return; }
    const targets = await db('users', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, select: 'id,active,is_owner', limit: '1' });
    const target = targets[0];
    if (!target) { sendJson(response, 404, { error: 'Teamlid niet gevonden.' }); return; }
    if (target.is_owner) { sendJson(response, 400, { error: 'Het owner-account kan niet verwijderd worden.' }); return; }
    if (target.active) { sendJson(response, 400, { error: 'Zet het teamlid eerst op Inactief om het te verwijderen.' }); return; }
    await db('sessions', { user_id: 'eq.' + id, method: 'delete' }).catch(() => {});
    await db('planning_block_assignments', { user_id: 'eq.' + id, method: 'delete' }).catch(() => {});
    await db('users', { id: 'eq.' + id, company_id: 'eq.' + user.company_id, method: 'delete' });
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 405, { error: 'Methode niet toegestaan.' });
}

const PLAN_NAMES = ['Gratis - Partner', 'Proefperiode', 'Starter 10', 'Groei 30', 'Scale 75'];
const PLAN_SEATS = { 'Starter 10': 10, 'Groei 30': 30, 'Scale 75': 75 };

function normalizeRegions(value) {
  if (!Array.isArray(value)) return [];
  const allowed = new Set(WORK_REGIONS);
  return Array.from(new Set(value
    .map((entry) => String(entry || '').trim())
    .filter((entry) => allowed.has(entry)))).slice(0, 8);
}

// Welke werkgebieden zitten al vol? Maximaal 2 actieve teams per werkgebied.
async function fullRegions(regions, excludeCompanyId) {
  if (!regions.length) return [];
  const companies = await db('companies', { select: 'id,active,regions', limit: '2000' });
  const counts = new Map();
  companies.forEach((company) => {
    if (!company.active || String(company.id) === String(excludeCompanyId || '')) return;
    (company.regions || []).forEach((region) => {
      counts.set(region, (counts.get(region) || 0) + 1);
    });
  });
  return regions.filter((region) => (counts.get(region) || 0) >= REGION_MAX_TEAMS);
}

function regionsFullError(regions) {
  return 'Dit werkgebied zit vol: ' + regions.join(', ') + '. Per werkgebied kunnen maximaal '
    + REGION_MAX_TEAMS + ' actieve teams meedoen.';
}

// MRR: alleen actieve, betalende tenants tellen mee; de partner- en proefpakketten niet.
function monthlyRecurringRevenue(companies) {
  const total = companies.reduce((sum, company) => {
    if (!company.active || company.plan_name === 'Gratis - Partner' || company.plan_name === 'Proefperiode') return sum;
    const price = Number(company.monthly_price);
    return sum + (Number.isFinite(price) && price > 0 ? price : 0);
  }, 0);
  return Math.round(total * 100) / 100;
}

async function companiesHandler(request, response, user) {
  if (!user.is_owner && !requireRole(user, ['owner'])) { sendJson(response, 403, { error: 'Alleen owners.' }); return; }
  if (request.method === 'GET') {
    const companies = await db('companies', {
      select: 'id,prefix,name,plan,plan_name,max_seats,monthly_price,price_per_user,contact_email,active,trial_ends_at,created_at,regions',
      order: 'name.asc'
    });
    const users = await db('users', { select: 'company_id,active', limit: '2000' });
    const enriched = companies.map((company) => ({
      ...company,
      active_users: users.filter((u) => u.company_id === company.id && u.active).length
    }));
    sendJson(response, 200, { companies: enriched, mrr: monthlyRecurringRevenue(enriched) });
    return;
  }
  if (request.method === 'POST') {
    const body = await readBody(request);
    const prefix = String(body.prefix || '').trim().toLowerCase();
    const name = String(body.name || '').trim().slice(0, 80);
    const planName = PLAN_NAMES.includes(String(body.plan_name)) ? String(body.plan_name) : 'Gratis - Partner';
    const seats = Number(body.max_seats);
    const price = Number(body.monthly_price);
    const regions = normalizeRegions(body.regions);
    if (!/^[a-z0-9]{2,12}$/.test(prefix) || name.length < 2
      || !Number.isFinite(seats) || seats < 1 || seats > 999
      || !Number.isFinite(price) || price < 0) {
      sendJson(response, 400, { error: 'Vul prefix, naam, pakket, plekken en een geldige prijs in.' });
      return;
    }
    // Meerdere vestigingen mogen dezelfde loginprefix delen; de prefix is geen unieke sleutel meer.
    const takenRegions = await fullRegions(regions);
    if (takenRegions.length) { sendJson(response, 409, { error: regionsFullError(takenRegions) }); return; }
    const created = await db('companies', {
      columns: 'prefix,name,plan,plan_name,max_seats,monthly_price,price_per_user,active,regions',
      values: JSON.stringify([{
        prefix, name,
        plan: planName === 'Gratis - Partner' || planName === 'Proefperiode' ? 'free' : 'paid',
        plan_name: planName,
        max_seats: Math.round(seats),
        monthly_price: Math.round(price * 100) / 100,
        price_per_user: 0,
        active: body.active !== false,
        regions
      }]),
      select: 'id'
    });
    sendJson(response, 201, { company: created[0] });
    return;
  }
  if (request.method === 'PATCH') {
    const body = await readBody(request);
    const id = String(body.id || '');
    if (!id) { sendJson(response, 400, { error: 'Geen bedrijf opgegeven.' }); return; }
    const rows = await db('companies', { id: 'eq.' + id, select: 'id,prefix,name', limit: '1' });
    const company = rows[0];
    if (!company) { sendJson(response, 404, { error: 'Bedrijf niet gevonden.' }); return; }
    const patch = {};
    if (body.active !== undefined) patch.active = Boolean(body.active);
    if (body.name !== undefined) {
      const name = String(body.name).trim().slice(0, 80);
      if (name.length < 2) { sendJson(response, 400, { error: 'Vul een bedrijfsnaam in.' }); return; }
      patch.name = name;
    }
    if (body.prefix !== undefined) {
      const prefix = String(body.prefix).trim().toLowerCase();
      if (!/^[a-z0-9]{2,12}$/.test(prefix)) { sendJson(response, 400, { error: 'Een prefix bestaat uit 2 tot 12 letters of cijfers.' }); return; }
      patch.prefix = prefix;
    }
    if (body.regions !== undefined) {
      const regions = normalizeRegions(body.regions);
      const takenRegions = await fullRegions(regions, id);
      if (takenRegions.length) { sendJson(response, 409, { error: regionsFullError(takenRegions) }); return; }
      patch.regions = regions;
    }
    if (body.plan_name !== undefined) {
      if (!PLAN_NAMES.includes(String(body.plan_name))) { sendJson(response, 400, { error: 'Onbekend pakket.' }); return; }
      patch.plan_name = String(body.plan_name);
      patch.plan = patch.plan_name === 'Gratis - Partner' || patch.plan_name === 'Proefperiode' ? 'free' : 'paid';
      if (!body.max_seats && PLAN_SEATS[patch.plan_name]) patch.max_seats = PLAN_SEATS[patch.plan_name];
    }
    if (body.max_seats !== undefined) {
      const seats = Number(body.max_seats);
      if (!Number.isFinite(seats) || seats < 1 || seats > 999) { sendJson(response, 400, { error: 'Kies 1 tot 999 actieve plekken.' }); return; }
      patch.max_seats = Math.round(seats);
    }
    if (body.monthly_price !== undefined) {
      const price = Number(body.monthly_price);
      if (!Number.isFinite(price) || price < 0) { sendJson(response, 400, { error: 'Vul een geldige maandprijs in.' }); return; }
      patch.monthly_price = Math.round(price * 100) / 100;
    }
    if (!Object.keys(patch).length) { sendJson(response, 400, { error: 'Niets te wijzigen.' }); return; }
    // Bij een nieuwe prefix verhuizen de gebruikersnamen mee (prefix-code).
    if (patch.prefix && patch.prefix !== company.prefix) {
      const members = await db('users', { company_id: 'eq.' + id, select: 'id,code,username' });
      const updates = members.map((member) => {
        const code = String(member.code || String(member.username || '').split('-').slice(1).join('-') || '').trim().toLowerCase();
        return { id: member.id, username: code ? patch.prefix + '-' + code : '' };
      }).filter((entry) => entry.username);
      for (const update of updates) {
        const clash = await db('users', { username: 'eq.' + update.username, select: 'id', limit: '1' });
        if (clash.length && String(clash[0].id) !== String(update.id)) {
          sendJson(response, 409, { error: 'De gebruikersnaam ' + update.username + ' bestaat al binnen deze prefix.' });
          return;
        }
      }
      for (const update of updates) {
        await db('users', { id: 'eq.' + update.id, method: 'patch', body: JSON.stringify({ username: update.username }) });
      }
    }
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
    select: 'max_woz_2024,max_woz_action,green_labels,yellow_labels,red_labels,custom_rules',
    limit: '1'
  });
  sendJson(response, 200, { rule: rows[0] || null });
}

const PDOK_FREE = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
const BAG_WFS = 'https://service.pdok.nl/lv/bag/wfs/v2_0';
const PREVIEW_FIELDS = 'straatnaam,huisnummer,huisletter,huisnummertoevoeging,postcode,woonplaatsnaam,gemeentenaam,centroide_ll';
const PREVIEW_RATE_WINDOW_MS = 60000;
const PREVIEW_RATE_MAX = 20;
const previewRateBuckets = new Map();

async function pdokFree(params) {
  const response = await fetch(PDOK_FREE + '?' + params.toString(), {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(9000)
  });
  if (!response.ok) throw new Error('PDOK ' + response.status);
  const data = await response.json();
  return (data && data.response && data.response.docs) || [];
}

// Eenvoudige limiet per IP: de publieke preview mag geen open proxy worden.
function previewRateLimited(ip) {
  const now = Date.now();
  const key = String(ip || 'onbekend');
  const bucket = (previewRateBuckets.get(key) || []).filter((time) => now - time < PREVIEW_RATE_WINDOW_MS);
  const limited = bucket.length >= PREVIEW_RATE_MAX;
  if (!limited) bucket.push(now);
  previewRateBuckets.set(key, bucket);
  if (previewRateBuckets.size > 2000) {
    previewRateBuckets.forEach((times, entry) => {
      if (!times.length || now - times[times.length - 1] > PREVIEW_RATE_WINDOW_MS) previewRateBuckets.delete(entry);
    });
  }
  return limited;
}

function clientIp(request) {
  const forwarded = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (forwarded) return forwarded;
  return String((request.socket && request.socket.remoteAddress) || '');
}

function parsePreviewPoint(value) {
  const match = String(value || '').match(/POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i);
  return match ? { lng: Number(match[1]), lat: Number(match[2]) } : null;
}

// Gemiddelde van de buitenring is genoeg om een pand aan een adrespunt te koppelen.
function geometryCentroid(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return null;
  const ring = geometry.type === 'MultiPolygon'
    ? (Array.isArray(geometry.coordinates[0]) ? geometry.coordinates[0][0] : null)
    : (Array.isArray(geometry.coordinates[0]) ? geometry.coordinates[0] : null);
  if (!Array.isArray(ring) || !ring.length) return null;
  let lat = 0;
  let lng = 0;
  let count = 0;
  ring.forEach((point) => {
    const pointLng = Number(point && point[0]);
    const pointLat = Number(point && point[1]);
    if (!Number.isFinite(pointLat) || !Number.isFinite(pointLng)) return;
    lat += pointLat;
    lng += pointLng;
    count += 1;
  });
  return count ? { lat: lat / count, lng: lng / count } : null;
}

// Bouwjaren uit de BAG-panden rond de straat, één verzoek voor de hele straat.
async function bagYearsNear(points) {
  if (!points.length) return [];
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  points.forEach((point) => {
    minLat = Math.min(minLat, point.lat);
    maxLat = Math.max(maxLat, point.lat);
    minLng = Math.min(minLng, point.lng);
    maxLng = Math.max(maxLng, point.lng);
  });
  const pad = 0.0009;
  const bbox = [minLat - pad, minLng - pad, maxLat + pad, maxLng + pad].join(',') + ',EPSG:4326';
  const params = new URLSearchParams({
    service: 'WFS', version: '2.0.0', request: 'GetFeature', typeName: 'bag:pand',
    outputFormat: 'application/json', srsName: 'EPSG:4326', bbox, count: '250'
  });
  try {
    const response = await fetch(BAG_WFS + '?' + params.toString(), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) return [];
    const data = await response.json();
    const features = data && Array.isArray(data.features) ? data.features : [];
    return features.map((feature) => {
      const properties = (feature && feature.properties) || {};
      const year = Number(properties.bouwjaar);
      const center = geometryCentroid(feature && feature.geometry);
      if (!center || !Number.isFinite(year) || year < 1800) return null;
      return { lat: center.lat, lng: center.lng, year };
    }).filter(Boolean);
  } catch (_) {
    return [];
  }
}

function previewDocMatches(doc, cleanPc, number) {
  const docPc = String(doc.postcode || '').replace(/\s+/g, '').toUpperCase();
  return docPc === cleanPc
    && String(doc.huisnummer || '').trim() === number
    && Boolean(doc.straatnaam || doc.openbare_ruimte);
}

// Postcode met of zonder spatie, en altijd hetzelfde adres terug.
async function findPreviewAddress(cleanPc, number, spacedPc) {
  const queries = [
    { q: spacedPc + ' ' + number, filters: [] },
    { q: cleanPc + ' ' + number, filters: [] },
    { q: number, filters: ['postcode:"' + spacedPc + '"'] }
  ];
  let reachable = false;
  for (const query of queries) {
    const params = new URLSearchParams();
    params.append('q', query.q);
    params.append('fq', 'type:adres');
    query.filters.forEach((value) => params.append('fq', value));
    params.append('fl', PREVIEW_FIELDS);
    params.append('rows', '8');
    let docs = [];
    try {
      docs = await pdokFree(params);
      reachable = true;
    } catch (_) {
      continue;
    }
    const match = docs.find((doc) => previewDocMatches(doc, cleanPc, number));
    if (match) return { doc: match, reachable };
  }
  return { doc: null, reachable };
}

async function findPreviewNeighbours(street, city, cleanPc) {
  if (!street) return [];
  const params = new URLSearchParams();
  params.append('q', [street, city].filter(Boolean).join(' '));
  params.append('fq', 'type:adres');
  params.append('fq', 'straatnaam:"' + street + '"');
  params.append('fl', PREVIEW_FIELDS);
  params.append('rows', '60');
  try {
    const docs = await pdokFree(params);
    const prefix = cleanPc.slice(0, 4);
    return docs.filter((entry) => String(entry.huisnummer || '').trim()
      && String(entry.postcode || '').replace(/\s+/g, '').toUpperCase().slice(0, 4) === prefix);
  } catch (_) {
    return [];
  }
}

async function epOnlineLabel(postcode, huisnummer) {
  const key = String(process.env.EP_ONLINE_API_KEY || '').trim();
  if (!key) return null;
  try {
    const target = new URL('https://public.ep-online.nl/api/v5/PandEnergielabel/Adres');
    target.searchParams.set('postcode', postcode);
    target.searchParams.set('huisnummer', huisnummer);
    const upstream = await fetch(target, {
      headers: { Authorization: key, Accept: 'application/json' },
      signal: AbortSignal.timeout(7000)
    });
    if (!upstream.ok) return null;
    const payload = await upstream.json();
    const record = Array.isArray(payload) ? payload[0] : payload;
    const label = String((record && (record.Energieklasse || record.energieklasse || record.label)) || '').trim().toUpperCase();
    if (!/^(?:A\+{0,4}|[B-G])$/.test(label)) return null;
    const year = Number(record && record.Bouwjaar);
    return { label, year: Number.isFinite(year) && year > 1800 ? year : null };
  } catch (_) {
    return null;
  }
}

// Openbare straatverkenning voor de landingspagina: echte adressen, bouwjaren en
// labels, maar nooit de exacte WOZ-waarde. Die is pas na activatie beschikbaar.
async function streetPreviewHandler(request, response, url) {
  if (previewRateLimited(clientIp(request))) {
    sendJson(response, 429, { error: 'Te veel aanvragen achter elkaar. Probeer het over een minuut opnieuw.' });
    return;
  }
  const cleanPc = String(url.searchParams.get('postcode') || '').replace(/\s+/g, '').toUpperCase();
  const number = String(url.searchParams.get('huisnummer') || '').replace(/[^\d]/g, '');
  if (!/^\d{4}[A-Z]{2}$/.test(cleanPc) || !number || number.length > 5) {
    sendJson(response, 400, { error: 'Vul een geldige postcode en huisnummer in.' });
    return;
  }
  const spaced = cleanPc.slice(0, 4) + ' ' + cleanPc.slice(4);

  const lookup = await findPreviewAddress(cleanPc, number, spaced);
  if (!lookup.doc) {
    sendJson(response, lookup.reachable ? 404 : 502, {
      error: lookup.reachable
        ? 'Adres niet gevonden — controleer postcode en huisnummer'
        : 'De adressendienst reageert nu niet. Probeer het zo opnieuw.'
    });
    return;
  }

  const first = lookup.doc;
  const street = String(first.straatnaam || first.openbare_ruimte || '').replace(/["\\]/g, '').trim();
  const city = String(first.woonplaatsnaam || '').trim();
  const municipality = String(first.gemeentenaam || '').trim();

  let neighbours = await findPreviewNeighbours(street, city, cleanPc);
  if (!neighbours.length) neighbours = [first];

  const ordered = neighbours.slice().sort((a, b) => Number(a.huisnummer) - Number(b.huisnummer)
    || String(a.huisletter || '').localeCompare(String(b.huisletter || '')));
  const seen = new Set();
  const houses = [];
  const addHouse = (entry) => {
    const key = String(entry.huisnummer || '').trim() + '|' + String(entry.huisletter || '').toUpperCase();
    if (!String(entry.huisnummer || '').trim() || seen.has(key) || houses.length >= 8) return;
    seen.add(key);
    const point = parsePreviewPoint(entry.centroide_ll);
    houses.push({
      number: String(entry.huisnummer).trim(),
      letter: String(entry.huisletter || ''),
      addition: String(entry.huisnummertoevoeging || ''),
      postcode: String(entry.postcode || spaced),
      city: String(entry.woonplaatsnaam || city),
      street,
      label: null,
      year: null,
      woz: null,
      lat: point ? point.lat : null,
      lng: point ? point.lng : null
    });
  };
  ordered.forEach(addHouse);
  if (!houses.some((house) => house.number === number)) {
    const point = parsePreviewPoint(first.centroide_ll);
    houses.unshift({
      number,
      letter: String(first.huisletter || ''),
      addition: String(first.huisnummertoevoeging || ''),
      postcode: String(first.postcode || spaced),
      city,
      street,
      label: null,
      year: null,
      woz: null,
      lat: point ? point.lat : null,
      lng: point ? point.lng : null
    });
    houses.splice(8);
  }

  const points = houses
    .filter((house) => Number.isFinite(house.lat) && Number.isFinite(house.lng))
    .map((house) => ({ lat: house.lat, lng: house.lng }));
  if (points.length) {
    const panden = await bagYearsNear(points);
    houses.forEach((house) => {
      if (!Number.isFinite(house.lat) || !Number.isFinite(house.lng)) return;
      let best = null;
      let bestDistance = Infinity;
      panden.forEach((pand) => {
        const distance = Math.abs(pand.lat - house.lat) + Math.abs(pand.lng - house.lng);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = pand;
        }
      });
      if (best && bestDistance <= 0.0006) house.year = best.year;
    });
  }

  await Promise.all(houses.slice(0, 6).map(async (house) => {
    const result = await epOnlineLabel(house.postcode.replace(/\s+/g, '').toUpperCase(), house.number);
    if (!result) return;
    house.label = result.label;
    if (!house.year && result.year) house.year = result.year;
  }));

  houses.forEach((house) => { house.woz = null; });

  sendJson(response, 200, {
    street: { name: street, city, municipality, postcode: spaced },
    houses,
    woz: null,
    woz_label: 'Beschikbaar na activatie'
  });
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
    if (url.pathname === '/api/public/trial-request') {
      await trialRequestHandler(request, response);
      return;
    }
    if (url.pathname === '/api/public/street-preview' || url.pathname === '/api/public/street') {
      if (request.method !== 'GET') { sendJson(response, 405, { error: 'Methode niet toegestaan.' }); return; }
      await streetPreviewHandler(request, response, url);
      return;
    }
    if (url.pathname === '/api/energielabel' || url.pathname === '/api/woz') {
      const user = await ensureUser(request, response);
      if (!user) return;
      if (!user.company?.active) { sendJson(response, 403, { error: 'Bedrijf is geschorst.' }); return; }
      if (request.method !== 'GET') { sendJson(response, 405, { error: 'Methode niet toegestaan.' }); return; }
      if (url.pathname === '/api/energielabel') await energyLabelProxy(request, response, url);
      else await wozProxy(response, url);
      return;
    }
    if (url.pathname === '/api/rules') {
      const user = await ensureUser(request, response);
      if (!user) return;
      await rulesHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/planning') {
      const user = await ensureUser(request, response);
      if (!user) return;
      await planningHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/visits') {
      const user = await ensureUser(request, response);
      if (!user) return;
      await visitsHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/team') {
      const user = await ensureUser(request, response);
      if (!user) return;
      await teamHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/companies') {
      const user = await ensureUser(request, response);
      if (!user) return;
      await companiesHandler(request, response, user);
      return;
    }
    if (url.pathname === '/api/trial-requests') {
      const user = await ensureUser(request, response);
      if (!user) return;
      await trialAdminHandler(request, response, url, user);
      return;
    }
    if (url.pathname === '/api/feedback') {
      const user = await ensureUser(request, response);
      if (!user) return;
      await feedbackHandler(request, response, url, user);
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
