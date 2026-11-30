'use strict';

(() => {
  const state = { user: null, rules: [], members: [], companies: [], visits: [] };
  const $ = (id) => document.getElementById(id);
  const authScreen = $('auth-screen');
  const appMain = $('app-main');
  const managerPage = $('manager-page');
  const ownerPage = $('owner-page');
  const authForm = $('auth-form');
  const authError = $('auth-error');

  function showError(element, message) {
    element.textContent = message || '';
    element.hidden = !message;
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        ...options
      });
    } catch (networkError) {
      throw new Error('Netwerkfout bij ' + path + ': ' + (networkError.message || 'geen verbinding'));
    }
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { error: text.slice(0, 300) }; }
    if (!response.ok) {
      const reason = data.error || ('Verzoek mislukt (HTTP ' + response.status + ').');
      throw new Error(data.detail ? reason + ' | ' + data.detail : reason + ' [' + path + ', HTTP ' + response.status + ']');
    }
    return data;
  }

  // Tijdelijk: toont welke sleutels de server ziet en of de database antwoordt.
  async function showDiagnostics() {
    const box = $('auth-debug');
    if (!box) return;
    box.hidden = false;
    box.textContent = 'Diagnose laden…';
    try {
      const response = await fetch('/api/health', { cache: 'no-store' });
      const data = await response.json();
      const flag = (value) => (value ? 'Geladen' : 'ONTBREEKT');
      box.textContent = [
        'SUPABASE_URL: ' + flag(data.supabaseUrl),
        'SUPABASE_SERVICE_ROLE_KEY: ' + flag(data.supabaseServiceRoleKey),
        'EP_ONLINE_API_KEY: ' + flag(data.epOnlineApiKey),
        'Database: ' + data.database,
        'Host: ' + data.host
      ].join('\n');
    } catch (error) {
      box.textContent = 'Diagnose mislukt: ' + (error.message || 'onbekende fout');
    }
  }

  function hidePortals() {
    managerPage.hidden = true;
    ownerPage.hidden = true;
  }

  function updatePills(active) {
    [['map', 'pill-map'], ['manager', 'pill-manager'], ['owner', 'pill-owner']].forEach(([view, id]) => {
      $(id).classList.toggle('active', view === active);
    });
  }

  function showApp(user) {
    state.user = user;
    authScreen.hidden = true;
    appMain.hidden = false;
    hidePortals();
    $('user-name').textContent = user.username;
    $('user-badge').title = user.company?.name || '';
    $('user-avatar').textContent = user.username.replace(/^.*-/, '').charAt(0).toUpperCase() || 'H';
    $('pill-manager').hidden = !['manager', 'owner'].includes(user.role);
    $('pill-owner').hidden = user.role !== 'owner';
    updatePills('map');
    window.dispatchEvent(new CustomEvent('huischeck:session', { detail: { user } }));
  }

  function showAuth() {
    state.user = null;
    appMain.hidden = true;
    hidePortals();
    authScreen.hidden = false;
    showDiagnostics();
    window.dispatchEvent(new CustomEvent('huischeck:session', { detail: { user: null } }));
  }

  async function refreshSession() {
    try {
      const data = await api('/api/auth/session');
      if (data.user) showApp(data.user);
      else showAuth();
      return data.user;
    } catch (error) {
      showAuth();
      // Bij een serverfout op de startpagina ook de diagnose tonen.
      showError(authError, 'Sessie controleren mislukt: ' + (error.message || 'onbekende fout'));
      showDiagnostics();
      return null;
    }
  }

  let registering = false;
  $('auth-switch').addEventListener('click', () => {
    registering = !registering;
    $('auth-title').textContent = registering ? 'Account aanmaken' : 'Inloggen';
    $('auth-intro').textContent = registering
      ? 'Kies een gebruikersnaam met je bedrijfscode, bijvoorbeeld fdst-naam.'
      : 'Log in met je bedrijfscode, bijvoorbeeld fdst-thopi.';
    $('auth-submit').textContent = registering ? 'Registreren' : 'Inloggen';
    $('auth-switch').textContent = registering ? 'Al een account? Inloggen' : 'Nog geen account? Registreren';
    $('auth-password').autocomplete = registering ? 'new-password' : 'current-password';
    showError(authError, '');
  });

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const username = $('auth-username').value.trim().toLowerCase();
    const password = $('auth-password').value;
    showError(authError, '');
    try {
      if (registering) {
        await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) });
        registering = false;
        $('auth-switch').click();
        showError(authError, 'Account aangemaakt. Log nu in.');
        return;
      }
      const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      $('auth-password').value = '';
      showApp(data.user);
    } catch (error) {
      // Foutmelding blijft staan: geen herlaad, geen terugsprong naar het begin.
      showError(authError, 'Inloggen mislukt: ' + (error.message || 'onbekende fout'));
      showDiagnostics();
    }
  });


  $('user-badge').addEventListener('click', () => { $('user-menu').hidden = !$('user-menu').hidden; });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.user-menu-wrap')) $('user-menu').hidden = true;
  });

  $('nav-logout').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) { /* negeren */ }
    showAuth();
  });

  const passwordDialog = $('password-dialog');
  function closePassword() {
    if (typeof passwordDialog.close === 'function' && passwordDialog.open) passwordDialog.close();
    else passwordDialog.removeAttribute('open');
  }
  $('menu-password').addEventListener('click', () => {
    $('user-menu').hidden = true;
    $('password-form').reset();
    showError($('password-error'), '');
    if (typeof passwordDialog.showModal === 'function') passwordDialog.showModal();
    else passwordDialog.setAttribute('open', '');
  });
  $('close-password').addEventListener('click', closePassword);
  $('cancel-password').addEventListener('click', closePassword);
  $('password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    showError($('password-error'), '');
    try {
      await api('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: $('current-password').value, newPassword: $('new-password').value })
      });
      $('password-form').reset();
      closePassword();
      window.HuisCheckAuth?.state && (window.HuisCheckAuth.state.user = state.user);
      showToast('Wachtwoord gewijzigd.');
    } catch (error) {
      showError($('password-error'), error.message);
    }
  });

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    window.setTimeout(() => toast.classList.remove('show'), 2500);
  }

  const PRESETS = {
    label: { max_woz_2024: 477000, green_labels: ['D', 'E', 'F', 'G'], yellow_labels: ['A', 'B', 'C'] },
    all: { max_woz_2024: 477000, green_labels: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], yellow_labels: [] }
  };

  async function addRule(values, name) {
    showError($('preset-name-error'), '');
    if (!name) { showError($('preset-name-error'), 'Kies eerst een gemeente uit de lijst.'); return; }
    await api('/api/rules', { method: 'POST', body: JSON.stringify({ gemeentenaam: name, ...values }) });
    $('municipality-search').value = '';
    await loadRules();
  }

  function applyPreset(kind) {
    const name = $('municipality-search').value.trim();
    addRule(PRESETS[kind], name).catch((error) => showError($('rules-error'), error.message));
  }

  $('preset-label').addEventListener('click', () => applyPreset('label'));
  $('preset-all').addEventListener('click', () => applyPreset('all'));

  let municipalityTimer = null;
  $('municipality-search').addEventListener('input', () => {
    window.clearTimeout(municipalityTimer);
    const query = $('municipality-search').value.trim();
    if (query.length < 2) { $('municipality-suggestions').replaceChildren(); return; }
    municipalityTimer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, fq: 'type:gemeente', fl: 'weergavenaam,woonplaatsnaam', rows: '6' });
        const response = await fetch('https://api.pdok.nl/bzk/locatieserver/search/v3_1/free?' + params.toString(), { headers: { Accept: 'application/json' } });
        const data = await response.json();
        const docs = data?.response?.docs || [];
        const box = $('municipality-suggestions');
        box.replaceChildren();
        const seen = new Set();
        docs.forEach((doc) => {
          const name = String(doc.woonplaatsnaam || doc.weergavenaam || '').replace(/\s*gemeente\s*/i, '').trim();
          if (!name || seen.has(name.toLowerCase())) return;
          seen.add(name.toLowerCase());
          const option = document.createElement('button');
          option.type = 'button';
          option.className = 'suggestion';
          option.textContent = name;
          option.addEventListener('click', () => {
            $('municipality-search').value = name;
            box.replaceChildren();
          });
          box.appendChild(option);
        });
        box.classList.toggle('open', box.childElementCount > 0);
      } catch (_) { /* suggesties optioneel */ }
    }, 250);
  });

  function labelChecker(container, prefix, selected) {
    const wrap = document.createElement('div');
    wrap.className = 'label-picker';
    ['A', 'B', 'C', 'D', 'E', 'F', 'G'].forEach((label) => {
      const item = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = label;
      input.checked = selected.includes(label);
      input.dataset.group = prefix;
      item.append(input, document.createTextNode(label));
      wrap.appendChild(item);
    });
    container.appendChild(wrap);
  }

  function labelsFromRow(row, group) {
    return Array.from(row.querySelectorAll(`input[data-group="${group}"]:checked`)).map((input) => input.value);
  }

  async function loadRules() {
    const data = await api('/api/rules');
    state.rules = data.rules;
    const tbody = $('rules-rows');
    tbody.replaceChildren();
    state.rules.forEach((rule) => {
      const row = document.createElement('tr');
      row.dataset.id = rule.id;
      const name = document.createElement('td');
      const nameInput = document.createElement('input');
      nameInput.value = rule.gemeentenaam;
      nameInput.className = 'rule-name';
      name.appendChild(nameInput);
      const max = document.createElement('td');
      const maxInput = document.createElement('input');
      maxInput.type = 'number';
      maxInput.min = '1';
      maxInput.value = String(rule.max_woz_2024 ?? 477000);
      maxInput.className = 'rule-max';
      max.appendChild(maxInput);
      const green = document.createElement('td');
      labelChecker(green, 'green', rule.green_labels || []);
      const yellow = document.createElement('td');
      labelChecker(yellow, 'yellow', rule.yellow_labels || []);
      const actions = document.createElement('td');
      const duplicate = document.createElement('button');
      duplicate.type = 'button';
      duplicate.className = 'portal-button';
      duplicate.textContent = 'Dupliceer regel';
      duplicate.addEventListener('click', () => {
        $('municipality-search').value = rule.gemeentenaam;
        showError($('preset-name-error'), 'Pas de gemeentenaam aan en kies een preset of sla op.');
        $('municipality-search').focus();
      });
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'portal-button primary';
      save.textContent = 'Opslaan';
      save.addEventListener('click', async () => {
        try {
          await api('/api/rules', {
            method: 'POST',
            body: JSON.stringify({
              id: rule.id,
              gemeentenaam: nameInput.value.trim(),
              max_woz_2024: Number(maxInput.value),
              green_labels: labelsFromRow(row, 'green'),
              yellow_labels: labelsFromRow(row, 'yellow')
            })
          });
          await loadRules();
        } catch (error) { showError($('rules-error'), error.message); }
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'portal-button';
      remove.textContent = 'Verwijderen';
      remove.addEventListener('click', async () => {
        try { await api('/api/rules?id=' + encodeURIComponent(rule.id), { method: 'DELETE' }); await loadRules(); }
        catch (error) { showError($('rules-error'), error.message); }
      });
      actions.append(duplicate, save, remove);
      row.append(name, max, green, yellow, actions);
      tbody.appendChild(row);
    });
  }

  async function loadTeam() {
    const data = await api('/api/team');
    state.members = data.members;
    const container = $('team-rows');
    container.replaceChildren();
    state.members.forEach((member) => {
      const row = document.createElement('div');
      row.className = 'member-row';
      const label = document.createElement('strong');
      label.textContent = member.username;
      row.appendChild(label);
      if (member.role === 'owner') {
        const lock = document.createElement('span');
        lock.className = 'owner-lock';
        lock.textContent = 'Owner — niet wijzigbaar';
        row.appendChild(lock);
      } else {
        const select = document.createElement('select');
        [['rep', 'Verkoper'], ['manager', 'Manager']].forEach(([value, title]) => {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = title;
          option.selected = member.role === value;
          select.appendChild(option);
        });
        select.addEventListener('change', async () => {
          try { await api('/api/team', { method: 'PATCH', body: JSON.stringify({ id: member.id, role: select.value }) }); showToast('Rol bijgewerkt.'); }
          catch (error) { showError($('team-error'), error.message); }
        });
        row.appendChild(select);
      }
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'portal-button';
      toggle.textContent = member.active ? 'Deactiveren' : 'Activeren';
      toggle.disabled = member.role === 'owner';
      toggle.addEventListener('click', async () => {
        try { await api('/api/team', { method: 'PATCH', body: JSON.stringify({ id: member.id, active: !member.active }) }); await loadTeam(); }
        catch (error) { showError($('team-error'), error.message); }
      });
      row.appendChild(toggle);
      container.appendChild(row);
    });
  }

  function relativeVisit(value) {
    const time = Date.parse(String(value || ''));
    if (!Number.isFinite(time)) return '—';
    const days = Math.floor((Date.now() - time) / 86400000);
    if (days <= 0) return 'vandaag';
    if (days === 1) return 'gisteren';
    if (days < 31) return days + ' dagen geleden';
    if (days < 365) return Math.round(days / 30) + ' maanden geleden';
    return new Date(time).toLocaleDateString('nl-NL');
  }

  async function loadVisits() {
    const data = await api('/api/visits');
    state.visits = data.regions || [];
    const tbody = $('visit-rows');
    tbody.replaceChildren();
    if (!state.visits.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 5;
      cell.textContent = 'Nog geen bezoeken gelogd.';
      row.appendChild(cell);
      tbody.appendChild(row);
      return;
    }
    state.visits.slice(0, 60).forEach((entry) => {
      const row = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = entry.woonplaats;
      const municipality = document.createElement('td');
      municipality.textContent = entry.gemeente || '—';
      const visits = document.createElement('td');
      visits.textContent = String(entry.visits);
      const last = document.createElement('td');
      last.textContent = relativeVisit(entry.lastVisit);
      const actions = document.createElement('td');
      const show = document.createElement('button');
      show.type = 'button';
      show.className = 'portal-button';
      show.textContent = 'Toon op kaart';
      show.addEventListener('click', () => {
        backToMap();
        window.dispatchEvent(new CustomEvent('huischeck:focus-region', { detail: { name: entry.woonplaats } }));
      });
      actions.appendChild(show);
      row.append(name, municipality, visits, last, actions);
      tbody.appendChild(row);
    });
  }

  async function loadCompanies() {
    const data = await api('/api/companies');
    state.companies = data.companies;
    const total = data.companies.reduce((sum, company) => sum + company.active_users, 0);
    $('owner-summary').textContent = `${data.companies.length} bedrijven · ${total} actieve gebruikers`;
    const container = $('company-rows');
    container.replaceChildren();
    state.companies.forEach((company) => {
      const row = document.createElement('div');
      row.className = 'company-row';
      const info = document.createElement('div');
      info.className = 'company-info';
      const title = document.createElement('strong');
      title.textContent = company.name;
      const detail = document.createElement('span');
      const isFree = company.plan === 'free';
      detail.textContent = `${company.prefix} · ${isFree ? 'Gratis - Partner' : '€ 3,99 / gebruiker / maand'} · ${company.active_users} actieve reps`;
      info.append(title, detail);
      row.appendChild(info);
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'portal-button';
      toggle.textContent = company.active ? 'Schorsen' : 'Activeren';
      toggle.addEventListener('click', async () => {
        try { await api('/api/companies', { method: 'PATCH', body: JSON.stringify({ id: company.id, active: !company.active }) }); await loadCompanies(); }
        catch (error) { showError($('owner-error'), error.message); }
      });
      row.appendChild(toggle);
      container.appendChild(row);
    });
  }

  function openManager() {
    if (!['manager', 'owner'].includes(state.user?.role)) return;
    hidePortals();
    managerPage.hidden = false;
    appMain.hidden = true;
    updatePills('manager');
    $('manager-company').textContent = state.user.company?.name || '';
    showError($('rules-error'), '');
    loadRules().catch((error) => showError($('rules-error'), error.message));
    loadTeam().catch((error) => showError($('team-error'), error.message));
    loadVisits().catch((error) => showError($('visits-error'), error.message));
  }

  function openOwner() {
    if (state.user?.role !== 'owner') return;
    hidePortals();
    ownerPage.hidden = false;
    appMain.hidden = true;
    updatePills('owner');
    showError($('owner-error'), '');
    loadCompanies().catch((error) => showError($('owner-error'), error.message));
  }

  function backToMap() {
    hidePortals();
    appMain.hidden = false;
    updatePills('map');
    window.dispatchEvent(new Event('resize'));
  }

  $('pill-map').addEventListener('click', backToMap);
  $('pill-manager').addEventListener('click', openManager);
  $('pill-owner').addEventListener('click', openOwner);
  $('manager-back').addEventListener('click', backToMap);
  $('owner-back').addEventListener('click', backToMap);

  $('add-rule').addEventListener('click', async () => {
    try {
      await api('/api/rules', {
        method: 'POST',
        body: JSON.stringify({ gemeentenaam: 'Nieuwe gemeente', max_woz_2024: 477000, green_labels: [], yellow_labels: [] })
      });
      await loadRules();
    } catch (error) { showError($('rules-error'), error.message); }
  });

  $('visit-refresh').addEventListener('click', () => {
    showError($('visits-error'), '');
    loadVisits().catch((error) => showError($('visits-error'), error.message));
  });

  $('visit-clear').addEventListener('click', async () => {
    if (!window.confirm('Het hele bezoeklogboek van dit bedrijf wissen?')) return;
    try {
      await api('/api/visits', { method: 'DELETE' });
      await loadVisits();
      showToast('Logboek gewist.');
    } catch (error) {
      showError($('visits-error'), error.message);
    }
  });

  $('company-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api('/api/companies', {
        method: 'POST',
        body: JSON.stringify({
          prefix: $('new-prefix').value.trim().toLowerCase(),
          name: $('new-name').value.trim(),
          plan: $('new-plan').value,
          price_per_user: Number($('new-price').value)
        })
      });
      $('company-form').reset();
      $('new-price').value = '3.99';
      await loadCompanies();
    } catch (error) { showError($('owner-error'), error.message); }
  });

  $('close-rules').addEventListener('click', () => $('rules-dialog').close());

  window.HuisCheckAuth = { state, refreshSession, api, showApp };
  window.addEventListener('load', () => refreshSession());
})();
