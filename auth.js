'use strict';

(() => {
  const state = { user: null, rules: [], members: [], companies: [], visits: [] };
  const $ = (id) => document.getElementById(id);
  const authScreen = $('auth-screen');
  const landingPage = $('landing-page');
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
      // Een sessie die op een ander apparaat is ingehaald, stuurt de gebruiker direct terug.
      if (response.status === 401 && state.user) {
        forceSignOut(data.code === 'SESSION_REVOKED'
          ? 'Je bent uitgelogd omdat er op een ander apparaat is ingelogd met dit account.'
          : 'Je sessie is verlopen. Log opnieuw in.');
      }
      const reason = data.error || ('Verzoek mislukt (HTTP ' + response.status + ').');
      throw new Error(data.detail ? reason + ' | ' + data.detail : reason + ' [' + path + ', HTTP ' + response.status + ']');
    }
    return data;
  }

  function forceSignOut(message) {
    state.user = null;
    appMain.hidden = true;
    hidePortals();
    if (landingPage) landingPage.hidden = true;
    authScreen.hidden = false;
    showError(authError, message || '');
    window.dispatchEvent(new CustomEvent('huischeck:session', { detail: { user: null } }));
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

  function teamCodeOf(member) {
    return String(member?.code || String(member?.username || '').replace(/^.*-/, '') || '').toUpperCase();
  }

  function teamNameOf(member) {
    const name = [member?.first_name, member?.last_name]
      .map((part) => String(part || '').trim()).filter(Boolean).join(' ');
    return name || teamCodeOf(member);
  }

  function teamLabel(member) {
    const code = teamCodeOf(member);
    const name = teamNameOf(member);
    return code && name && name.toUpperCase() !== code ? code + ' — ' + name : (name || code);
  }

  function userDisplayName(user) {
    const name = [user?.first_name, user?.last_name].map((part) => String(part || '').trim()).filter(Boolean).join(' ');
    return name || teamCodeOf(user) || 'Gebruiker';
  }

  function formatEuro(value) {
    return new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
      .format(Number(value) || 0);
  }

  function plural(count, single, many) {
    const value = Number(count) || 0;
    return value + ' ' + (value === 1 ? single : many);
  }

  const PLAN_OPTIONS = [
    { name: 'Gratis - Partner', seats: 999, price: 0 },
    { name: 'Proefperiode', seats: 30, price: 0 },
    { name: 'Starter 10', seats: 10, price: 49 },
    { name: 'Groei 30', seats: 30, price: 119 },
    { name: 'Scale 75', seats: 75, price: 249 }
  ];

  function planDefaults(name) {
    return PLAN_OPTIONS.find((plan) => plan.name === name) || PLAN_OPTIONS[0];
  }

  // Werkgebieden komen uit regions.js, zodat server en browser dezelfde lijst gebruiken.
  const REGION_DATA = (typeof window !== 'undefined' && window.HUISCHECK_REGIONS) || { maxTeams: 2, regions: [] };
  const WORK_REGIONS = Array.isArray(REGION_DATA.regions) ? REGION_DATA.regions : [];
  const REGION_NAMES = WORK_REGIONS.map((region) => region.name);
  const REGION_MAX_TEAMS = Number(REGION_DATA.maxTeams) || 2;
  const MULTI_REGION_LABEL = "Meerdere regio's / Landelijk";

  const INSTALL_PROMPT_KEY = 'huischeck-install-prompt-v1';
  const INSTALL_PROMPT_DAYS = 7;

  function isIosDevice() {
    const agent = window.navigator.userAgent || '';
    if (/iP(hone|ad|od)/.test(agent)) return true;
    return window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1;
  }

  function isStandaloneApp() {
    return window.navigator.standalone === true
      || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
  }

  function installPromptDismissed() {
    try {
      const value = Number(window.localStorage.getItem(INSTALL_PROMPT_KEY) || 0);
      return Number.isFinite(value) && value > 0 && Date.now() - value < INSTALL_PROMPT_DAYS * 86400000;
    } catch (_) { return false; }
  }

  // Alleen voor reps, alleen in Safari op een iPhone/iPad en alleen buiten de app.
  function maybeShowInstallPrompt(user) {
    if (!user || user.role !== 'rep' || !isIosDevice() || isStandaloneApp() || installPromptDismissed()) return;
    window.setTimeout(() => {
      const dialog = $('install-dialog');
      if (!dialog || dialog.open || appMain.hidden) return;
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }, 1200);
  }

  function rememberInstallDismissal() {
    try { window.localStorage.setItem(INSTALL_PROMPT_KEY, String(Date.now())); } catch (_) { /* negeren */ }
  }

  const installDialog = $('install-dialog');
  installDialog.addEventListener('close', rememberInstallDismissal);
  $('install-close').addEventListener('click', () => {
    if (typeof installDialog.close === 'function' && installDialog.open) installDialog.close();
    else { installDialog.removeAttribute('open'); rememberInstallDismissal(); }
  });

  // Rollen en toegang: de managerpil en de ownerpil hangen aan rol en owner-vlag.
  function renderAccess(user) {
    $('user-name').textContent = user.first_name || user.username;
    $('user-badge').title = [userDisplayName(user), user.company?.name].filter(Boolean).join(' · ');
    $('user-avatar').textContent = (user.first_name || teamCodeOf(user) || 'H').charAt(0).toUpperCase();
    $('pill-manager').hidden = !['manager', 'owner'].includes(user.role);
    $('pill-owner').hidden = !user.is_owner;
  }

  function renderOwnerRole() {
    const role = state.user?.role === 'manager' ? 'manager' : 'rep';
    document.querySelectorAll('[data-owner-role]').forEach((button) => {
      button.classList.toggle('active', button.dataset.ownerRole === role);
    });
  }

  document.querySelectorAll('[data-owner-role]').forEach((button) => button.addEventListener('click', async () => {
    const role = button.dataset.ownerRole;
    if (!state.user || state.user.role === role) return;
    showError($('owner-role-error'), '');
    button.disabled = true;
    try {
      const data = await api('/api/auth/role', { method: 'POST', body: JSON.stringify({ role }) });
      if (data.user) {
        state.user = data.user;
        renderAccess(data.user);
        renderOwnerRole();
        updatePills('owner');
        window.dispatchEvent(new CustomEvent('huischeck:session', { detail: { user: data.user } }));
      }
      showToast('Je rol is nu ' + (role === 'manager' ? 'manager' : 'rep') + '. Owner-toegang blijft staan.');
    } catch (error) {
      renderOwnerRole();
      showError($('owner-role-error'), error.message);
    } finally {
      button.disabled = false;
    }
  }));

  // Vanuit de kaart: een ingehaalde sessie sluit het scherm meteen af.
  window.addEventListener('huischeck:session-revoked', () => {
    forceSignOut('Je bent uitgelogd omdat er op een ander apparaat is ingelogd met dit account.');
  });

  function showApp(user) {
    state.user = user;
    if (landingPage) landingPage.hidden = true;
    authScreen.hidden = true;
    appMain.hidden = false;
    hidePortals();
    renderAccess(user);
    updatePills('map');
    window.dispatchEvent(new CustomEvent('huischeck:session', { detail: { user } }));
    maybeShowInstallPrompt(user);
  }

  function showLanding() {
    state.user = null;
    appMain.hidden = true;
    hidePortals();
    if (landingPage) landingPage.hidden = false;
    authScreen.hidden = true;
    window.dispatchEvent(new CustomEvent('huischeck:session', { detail: { user: null } }));
  }

  function showAuth() {
    state.user = null;
    appMain.hidden = true;
    hidePortals();
    if (landingPage) landingPage.hidden = true;
    authScreen.hidden = false;
    window.dispatchEvent(new CustomEvent('huischeck:session', { detail: { user: null } }));
  }

  async function refreshSession() {
    try {
      const data = await api('/api/auth/session');
      if (data.user) showApp(data.user);
      else if (data.revoked) {
        showAuth();
        showError(authError, 'Je bent uitgelogd omdat er op een ander apparaat is ingelogd met dit account.');
      } else showLanding();
      return data.user;
    } catch (error) {
      showAuth();
      showError(authError, 'Sessie controleren mislukt: ' + (error.message || 'onbekende fout'));
      return null;
    }
  }

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = $('username').value.trim().toLowerCase();
    const password = $('password').value;
    showError(authError, '');
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      $('password').value = '';
      showApp(data.user);
    } catch (error) {
      // Foutmelding blijft staan: geen herlaad, geen terugsprong naar het begin.
      showError(authError, 'Inloggen mislukt: ' + (error.message || 'onbekende fout'));
    }
  });


  // Landingspagina, inloggen en de proefperiode van 14 dagen.
  $('landing-login').addEventListener('click', showAuth);
  $('landing-login-hero').addEventListener('click', showAuth);
  $('auth-back').addEventListener('click', showLanding);

  const trialDialog = $('trial-dialog');

  function fillTrialRegions() {
    const list = $('trial-region-options');
    if (!list) return;
    list.replaceChildren();
    REGION_NAMES.forEach((name) => {
      const option = document.createElement('option');
      option.value = name;
      list.appendChild(option);
    });
    const multiple = document.createElement('option');
    multiple.value = MULTI_REGION_LABEL;
    list.appendChild(multiple);
  }

  fillTrialRegions();

  function openTrial() {
    $('trial-form').reset();
    $('trial-runners').value = '15';
    $('trial-region').value = '';
    $('trial-error').hidden = true;
    $('trial-success').hidden = true;
    if (typeof trialDialog.showModal === 'function') {
      if (!trialDialog.open) trialDialog.showModal();
    } else trialDialog.setAttribute('open', '');
  }

  function closeTrial() {
    if (typeof trialDialog.close === 'function' && trialDialog.open) trialDialog.close();
    else trialDialog.removeAttribute('open');
  }

  $('landing-trial').addEventListener('click', openTrial);
  document.querySelectorAll('[data-plan]').forEach((button) => button.addEventListener('click', openTrial));
  $('close-trial').addEventListener('click', closeTrial);
  trialDialog.addEventListener('click', (event) => { if (event.target === trialDialog) closeTrial(); });

  $('trial-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('trial-error').hidden = true;
    $('trial-success').hidden = true;
    const submit = event.target.querySelector('.sheet-save');
    if (submit) submit.disabled = true;
    try {
      const email = $('trial-email').value.trim();
      const region = $('trial-region').value.trim();
      if (region && region !== MULTI_REGION_LABEL && !REGION_NAMES.includes(region)) {
        showError($('trial-error'), 'Kies een werkgebied uit de lijst of "' + MULTI_REGION_LABEL + '".');
        return;
      }
      await api('/api/public/trial-request', { method: 'POST', body: JSON.stringify({
        company_name: $('trial-company').value.trim(),
        contact_name: $('trial-contact').value.trim(),
        phone: $('trial-phone').value.trim(),
        email,
        runners_count: Number($('trial-runners').value) || 0,
        region: region || MULTI_REGION_LABEL,
        note: $('trial-note').value.trim()
      }) });
      const success = $('trial-success');
      success.hidden = false;
      success.textContent = 'Aanvraag ontvangen. We nemen binnen één werkdag contact op via ' + email + '.';
      $('trial-form').reset();
      $('trial-runners').value = '15';
      $('trial-region').value = '';
      showToast('Aanvraag verstuurd.');
    } catch (error) {
      showError($('trial-error'), error.message);
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  // Bètafeedback vanuit de app: categorie, tekst, account en het adres dat openstond.
  const feedbackDialog = $('feedback-dialog');
  let feedbackCategory = 'kaart-gps';

  function currentAddressText() {
    try {
      const value = JSON.parse(sessionStorage.getItem('huischeck-last-house-v1') || 'null');
      if (!value || !value.street || !value.number) return '';
      const number = [value.number, value.letter, value.addition]
        .filter((part) => String(part || '').trim()).join(' ');
      return [[value.street, number].filter(Boolean).join(' '), [value.postcode, value.city].filter(Boolean).join(' ')]
        .filter(Boolean).join(', ');
    } catch (_) { return ''; }
  }

  function syncFeedbackTags(active) {
    document.querySelectorAll('[data-feedback-category]').forEach((button) => {
      const on = button.dataset.feedbackCategory === active;
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    });
  }

  function openFeedback() {
    if (!state.user) return;
    $('feedback-form').reset();
    feedbackCategory = 'kaart-gps';
    syncFeedbackTags(feedbackCategory);
    showError($('feedback-error'), '');
    $('feedback-success').hidden = true;
    if (typeof feedbackDialog.showModal === 'function') {
      if (!feedbackDialog.open) feedbackDialog.showModal();
    } else feedbackDialog.setAttribute('open', '');
  }

  function closeFeedback() {
    if (typeof feedbackDialog.close === 'function' && feedbackDialog.open) feedbackDialog.close();
    else feedbackDialog.removeAttribute('open');
  }

  document.querySelectorAll('[data-feedback-category]').forEach((button) => button.addEventListener('click', () => {
    feedbackCategory = button.dataset.feedbackCategory;
    syncFeedbackTags(feedbackCategory);
  }));
  $('feedback-button').addEventListener('click', openFeedback);
  $('close-feedback').addEventListener('click', closeFeedback);
  $('cancel-feedback').addEventListener('click', closeFeedback);
  feedbackDialog.addEventListener('click', (event) => { if (event.target === feedbackDialog) closeFeedback(); });

  $('feedback-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    showError($('feedback-error'), '');
    const submit = event.target.querySelector('.dialog-save');
    if (submit) submit.disabled = true;
    try {
      await api('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({
          category: feedbackCategory,
          message: $('feedback-message').value.trim(),
          current_address: currentAddressText()
        })
      });
      $('feedback-form').reset();
      const success = $('feedback-success');
      success.hidden = false;
      success.textContent = 'Dank je! Je feedback staat bij ons.';
      window.setTimeout(closeFeedback, 1400);
      showToast('Feedback verstuurd.');
    } catch (error) {
      showError($('feedback-error'), error.message);
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  // Landingspagina: interactieve app-preview met straatlookup en de ROI-calculator.
  const PREVIEW_SLOTS = [
    { left: '4%', top: '7%', width: '18%', height: '27%', points: '6,8 94,8 94,92 6,92' },
    { left: '27%', top: '7%', width: '18%', height: '27%', points: '6,4 62,4 62,10 94,10 94,94 6,94' },
    { left: '50%', top: '7%', width: '18%', height: '27%', points: '6,6 94,6 94,94 40,94 40,70 6,70' },
    { left: '73%', top: '7%', width: '18%', height: '27%', points: '6,6 94,6 94,66 88,66 88,94 6,94' },
    { left: '4%', top: '59%', width: '18%', height: '27%', points: '6,8 94,8 94,92 30,92 30,72 6,72' },
    { left: '27%', top: '59%', width: '18%', height: '27%', points: '6,4 94,4 94,94 6,94' },
    { left: '50%', top: '59%', width: '18%', height: '27%', points: '6,10 60,10 60,4 94,4 94,94 6,94' },
    { left: '73%', top: '59%', width: '18%', height: '27%', points: '6,6 94,6 94,72 70,72 70,94 6,94' }
  ];
  const PREVIEW_LABEL_COLORS = { A: '#16a34a', B: '#22c55e', C: '#eab308', D: '#f97316', E: '#dc2626', F: '#dc2626', G: '#dc2626' };
  const PREVIEW_LABEL_TONES = { A: 'green', B: 'green', C: 'yellow', D: 'orange', E: 'red', F: 'red', G: 'red' };
  const PREVIEW_STATUS_COLORS = { green: '#16A34A', yellow: '#EAB308', red: '#DC2626', gray: '#94A3B8' };
  const PREVIEW_LEGENDS = {
    label: [['#16a34a', 'A'], ['#22c55e', 'B'], ['#eab308', 'C'], ['#f97316', 'D'], ['#dc2626', 'E t/m G'], ['#9ca3af', 'Geen label']],
    stoplight: [['#16A34A', 'Kansrijk'], ['#EAB308', 'Check'], ['#DC2626', 'Niet kansrijk'], ['#94A3B8', 'Geen regel']]
  };
  const PREVIEW_DEMO_STREET = { name: 'Amelandstraat', city: 'Alkmaar', postcode: '1823 CD' };
  const PREVIEW_DEMO_HOUSES = [
    { number: '10', label: 'E', year: 1954, woz: 352000, status: 'green', statusText: 'Groen: Subsidie kansrijk' },
    { number: '12', label: 'F', year: 1968, woz: 365000, status: 'green', statusText: 'Groen: Subsidie kansrijk' },
    { number: '14', label: 'D', year: 1986, woz: 410000, status: 'yellow', statusText: 'Geel: Check voorwaarden' },
    { number: '16', label: 'A', year: 2019, woz: 515000, status: 'red', statusText: 'Rood: Niet kansrijk' },
    { number: '18', label: 'C', year: 2004, woz: 462000, status: 'yellow', statusText: 'Geel: Check voorwaarden' },
    { number: '20', label: 'G', year: 1972, woz: 388000, status: 'green', statusText: 'Groen: Subsidie kansrijk' },
    { number: '22', label: 'B', year: 1991, woz: 498000, status: 'red', statusText: 'Rood: Niet kansrijk' },
    { number: '24', label: 'E', year: 1959, woz: 371000, status: 'green', statusText: 'Groen: Subsidie kansrijk' }
  ];
  let previewStreet = { ...PREVIEW_DEMO_STREET };
  let previewHouses = PREVIEW_DEMO_HOUSES.map((house) => ({ ...house, postcode: PREVIEW_DEMO_STREET.postcode, city: PREVIEW_DEMO_STREET.city }));
  let previewIndex = 1;
  let previewMode = 'label';
  let previewFeedbackTimer = null;
  let previewCopyTimer = null;

  function escapePreviewText(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
  }

  function previewStatusForLabel(label) {
    const grade = String(label || '').trim().toUpperCase();
    if (/^[EFG]$/.test(grade)) return { status: 'green', text: 'Groen: Subsidie kansrijk' };
    if (/^[CD]$/.test(grade)) return { status: 'yellow', text: 'Geel: Check voorwaarden' };
    if (/^A(\+{1,4})?$/.test(grade) || grade === 'B') return { status: 'red', text: 'Rood: Niet kansrijk' };
    return { status: 'gray', text: 'Nog geen label bekend' };
  }

  function previewNumberText(house) {
    return [house.number, house.letter, house.addition]
      .filter((part) => String(part || '').trim()).join(' ');
  }

  function previewAddress(house) {
    return [previewStreet.name, previewNumberText(house)].filter(Boolean).join(' ');
  }

  function previewFullAddress(house) {
    const place = [house.postcode || previewStreet.postcode, house.city || previewStreet.city]
      .filter(Boolean).join(' ');
    return [previewAddress(house), place].filter(Boolean).join(', ');
  }

  function previewHouseColor(house) {
    if (previewMode === 'stoplight') return PREVIEW_STATUS_COLORS[house.status] || PREVIEW_STATUS_COLORS.gray;
    return PREVIEW_LABEL_COLORS[house.label] || '#9ca3af';
  }

  function renderPreviewHouses() {
    const container = $('preview-houses');
    if (!container) return;
    container.replaceChildren();
    previewHouses.slice(0, PREVIEW_SLOTS.length).forEach((house, index) => {
      const slot = PREVIEW_SLOTS[index];
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mini-house' + (index === previewIndex ? ' active' : '');
      button.dataset.index = String(index);
      button.setAttribute('aria-pressed', String(index === previewIndex));
      button.setAttribute('aria-label', previewAddress(house));
      button.style.left = slot.left;
      button.style.top = slot.top;
      button.style.width = slot.width;
      button.style.height = slot.height;
      button.style.setProperty('--house', previewHouseColor(house));
      button.innerHTML = '<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="'
        + slot.points + '"></polygon></svg><span class="mini-house-num">'
        + escapePreviewText(house.number) + '</span>';
      button.addEventListener('click', () => selectPreviewHouse(index));
      container.appendChild(button);
    });
    $('preview-prev').disabled = previewIndex <= 0;
    $('preview-next').disabled = previewIndex >= previewHouses.length - 1;
  }

  function renderPreviewLegend() {
    const legend = $('preview-legend');
    if (!legend) return;
    legend.replaceChildren();
    (PREVIEW_LEGENDS[previewMode] || []).forEach(([color, text]) => {
      const item = document.createElement('span');
      item.className = 'legend-item';
      const dot = document.createElement('span');
      dot.className = 'legend-dot';
      dot.style.background = color;
      item.append(dot, document.createTextNode(text));
      legend.appendChild(item);
    });
  }

  function renderPreviewSheet() {
    const house = previewHouses[previewIndex];
    if (!house) return;
    $('preview-street').textContent = [previewStreet.name, previewStreet.city].filter(Boolean).join(' · ');
    $('preview-address').textContent = previewAddress(house);
    const year = house.year ? 'Bouwjaar ' + house.year : 'Bouwjaar onbekend';
    const woz = Number(house.woz) > 0 ? formatEuro(house.woz) : 'Beschikbaar na activatie';
    $('preview-facts').textContent = year + ' · WOZ: ' + woz;
    const label = $('preview-label');
    label.textContent = house.label || '?';
    label.dataset.tone = PREVIEW_LABEL_TONES[house.label] || 'gray';
    $('preview-status').dataset.tone = house.status || 'gray';
    $('preview-status-text').textContent = house.statusText || 'Geen gemeenteregel';
    $('preview-copy-label').textContent = 'Kopieer adres';
  }

  function showPreviewFeedback(message, isError) {
    const feedback = $('preview-feedback');
    if (!feedback) return;
    feedback.textContent = message;
    feedback.classList.toggle('is-error', Boolean(isError));
    feedback.hidden = false;
    window.clearTimeout(previewFeedbackTimer);
    previewFeedbackTimer = window.setTimeout(() => { feedback.hidden = true; }, 3200);
  }

  function selectPreviewHouse(index) {
    if (!Number.isInteger(index) || index < 0 || index >= previewHouses.length) return;
    previewIndex = index;
    renderPreviewHouses();
    renderPreviewSheet();
  }

  function setPreviewMode(mode) {
    previewMode = mode === 'stoplight' ? 'stoplight' : 'label';
    const labelActive = previewMode === 'label';
    $('preview-mode-label').classList.toggle('active', labelActive);
    $('preview-mode-stoplight').classList.toggle('active', !labelActive);
    $('preview-mode-label').setAttribute('aria-selected', String(labelActive));
    $('preview-mode-stoplight').setAttribute('aria-selected', String(!labelActive));
    renderPreviewHouses();
    renderPreviewLegend();
  }

  $('preview-mode-label').addEventListener('click', () => setPreviewMode('label'));
  $('preview-mode-stoplight').addEventListener('click', () => setPreviewMode('stoplight'));
  $('preview-prev').addEventListener('click', () => selectPreviewHouse(previewIndex - 1));
  $('preview-next').addEventListener('click', () => selectPreviewHouse(previewIndex + 1));

  async function copyLandingText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      return copied;
    } catch (_) { return false; }
  }

  $('preview-woz').addEventListener('click', async () => {
    const house = previewHouses[previewIndex];
    if (!house) return;
    const copied = await copyLandingText(previewFullAddress(house));
    showPreviewFeedback(
      copied ? 'Adres gekopieerd voor WOZ-loket!' : 'Kopiëren lukte niet. Selecteer het adres handmatig.',
      !copied
    );
  });

  $('preview-copy').addEventListener('click', async () => {
    const house = previewHouses[previewIndex];
    if (!house) return;
    const copied = await copyLandingText(previewFullAddress(house));
    const label = $('preview-copy-label');
    label.textContent = 'Gekopieerd ✓';
    window.clearTimeout(previewCopyTimer);
    previewCopyTimer = window.setTimeout(() => { label.textContent = 'Kopieer adres'; }, 1800);
    showPreviewFeedback(
      copied ? 'Adres gekopieerd naar klembord' : 'Kopiëren lukte niet. Selecteer het adres handmatig.',
      !copied
    );
  });

  // Test je eigen straat: echte adressen, bouwjaren en labels via de server.
  $('preview-search').addEventListener('submit', async (event) => {
    event.preventDefault();
    const status = $('preview-search-status');
    const submit = $('preview-search').querySelector('button[type="submit"]');
    const postcode = $('preview-postcode').value.replace(/\s+/g, '').toUpperCase();
    const number = $('preview-housenumber').value.replace(/[^\d]/g, '').trim();
    status.classList.remove('is-error');
    if (!/^\d{4}[A-Z]{2}$/.test(postcode) || !number) {
      status.textContent = 'Vul een postcode als 1721 BB en een huisnummer in.';
      status.classList.add('is-error');
      return;
    }
    status.textContent = 'Straat ophalen…';
    if (submit) {
      submit.disabled = true;
      submit.classList.add('is-loading');
      submit.setAttribute('aria-busy', 'true');
    }
    try {
      const response = await fetch('/api/public/street-preview?postcode=' + encodeURIComponent(postcode)
        + '&huisnummer=' + encodeURIComponent(number), { headers: { Accept: 'application/json' }, cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (response.status === 404) {
        status.textContent = 'Adres niet gevonden — controleer postcode en huisnummer';
        status.classList.add('is-error');
        return;
      }
      if (!response.ok || !Array.isArray(data.houses) || !data.houses.length) {
        status.textContent = data.error || 'Deze straat kon niet worden opgehaald. Probeer het zo opnieuw.';
        status.classList.add('is-error');
        return;
      }
      previewStreet = {
        name: String(data.street?.name || 'Jouw straat'),
        city: String(data.street?.city || ''),
        postcode: String(data.street?.postcode || postcode.slice(0, 4) + ' ' + postcode.slice(4))
      };
      previewHouses = data.houses.map((house) => {
        const label = house.label ? String(house.label).toUpperCase() : '';
        const derived = previewStatusForLabel(label);
        return {
          number: String(house.number || ''),
          letter: String(house.letter || ''),
          addition: String(house.addition || ''),
          postcode: String(house.postcode || previewStreet.postcode),
          city: String(house.city || previewStreet.city),
          label,
          year: Number(house.year) || null,
          woz: null,
          status: derived.status,
          statusText: derived.text
        };
      });
      const found = previewHouses.findIndex((house) => String(house.number) === number);
      previewIndex = found >= 0 ? found : 0;
      renderPreviewHouses();
      renderPreviewSheet();
      status.textContent = previewHouses.length + ' woningen in ' + previewStreet.name
        + ' geladen · exacte WOZ na activatie.';
      status.classList.remove('is-error');
    } catch (_) {
      status.textContent = 'Straat ophalen lukt nu niet. Probeer het later opnieuw.';
      status.classList.add('is-error');
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.classList.remove('is-loading');
        submit.removeAttribute('aria-busy');
      }
    }
  });

  setPreviewMode(previewMode);
  renderPreviewHouses();
  renderPreviewSheet();
  renderPreviewLegend();

  function roiPlanFor(reps) {
    if (reps <= 10) return { name: 'Starter', seats: 10, price: 49 };
    if (reps <= 30) return { name: 'Groei', seats: 30, price: 119 };
    return { name: 'Scale', seats: 75, price: 249 };
  }

  function renderRoi() {
    const input = $('roi-reps');
    if (!input) return;
    const min = Number(input.min) || 5;
    const max = Number(input.max) || 75;
    const reps = Math.min(max, Math.max(min, Number(input.value) || min));
    const appointments = reps * 2;
    const revenue = appointments * 150;
    const plan = roiPlanFor(reps);
    input.style.setProperty('--roi-fill', (((reps - min) / (max - min)) * 100).toFixed(1) + '%');
    input.setAttribute('aria-valuetext', reps + ' lopers');
    $('roi-reps-value').textContent = String(reps);
    $('roi-appointments').textContent = String(appointments);
    $('roi-value').textContent = formatEuro(revenue);
    $('roi-plan').textContent = formatEuro(plan.price) + ' / mnd';
    $('roi-plan').title = plan.name + ': tot ' + plan.seats + ' actieve teamleden';
    $('roi-times').textContent = Math.round(revenue / plan.price) + 'x';
  }

  ['input', 'change'].forEach((name) => $('roi-reps').addEventListener(name, renderRoi));
  renderRoi();

  $('user-badge').addEventListener('click', () => { $('user-menu').hidden = !$('user-menu').hidden; });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.user-menu-wrap')) $('user-menu').hidden = true;
  });

  $('nav-logout').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) { /* negeren */ }
    showLanding();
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

  const ruleLabels = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const ruleTiers = [
    { key: 'green', label: 'Groen · direct kansrijk' },
    { key: 'yellow', label: 'Geel · check 2 bouwdelen' },
    { key: 'red', label: 'Rood · uitgesloten' }
  ];
  const ruleVariables = [['woz', 'WOZ-waarde'], ['bouwjaar', 'Bouwjaar'], ['label', 'Energielabel'], ['oppervlakte', 'Oppervlakte m²'], ['woningtype', 'Woningtype']];
  const ruleOperators = [['lt', 'moet onder'], ['gt', 'moet boven'], ['eq', 'is gelijk aan'], ['in', 'is een van']];
  let selectedMunicipality = '';
  let municipalityTimer = null;

  function newRuleId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function createEmptyMunicipality(name) {
    return {
      gemeentenaam: name,
      max_woz_2024: 477000,
      max_woz_action: 'red',
      green_labels: ['D', 'E', 'F', 'G'],
      yellow_labels: ['A', 'B', 'C'],
      red_labels: [],
      custom_rules: []
    };
  }

  function selectControl(options, value) {
    const select = document.createElement('select');
    options.forEach(([optionValue, title]) => {
      const option = document.createElement('option');
      option.value = optionValue;
      option.textContent = title;
      option.selected = optionValue === value;
      select.appendChild(option);
    });
    return select;
  }

  function renderRuleCard(rule) {
    const draft = {
      ...rule,
      max_woz_action: rule.max_woz_action === 'yellow' ? 'yellow' : 'red',
      green_labels: Array.isArray(rule.green_labels) ? [...rule.green_labels] : [],
      yellow_labels: Array.isArray(rule.yellow_labels) ? [...rule.yellow_labels] : [],
      red_labels: Array.isArray(rule.red_labels) ? [...rule.red_labels] : [],
      custom_rules: Array.isArray(rule.custom_rules) ? rule.custom_rules.map((entry) => ({
        id: entry.id || newRuleId(), name: entry.name || '', enabled: entry.enabled !== false,
        fallback_status: entry.fallback_status === 'red' ? 'red' : 'yellow',
        conditions: Array.isArray(entry.conditions) ? entry.conditions.map((condition) => ({ ...condition })) : []
      })) : []
    };
    const card = document.createElement('details');
    card.className = 'municipality-rule-card';
    card.dataset.ruleId = String(draft.id || '');

    const summary = document.createElement('summary');
    const summaryTitle = document.createElement('span');
    summaryTitle.className = 'rule-summary-title';
    summaryTitle.textContent = draft.gemeentenaam;
    const summaryMeta = document.createElement('span');
    summaryMeta.className = 'rule-summary-meta';
    summaryMeta.textContent = 'WOZ ≤ ' + formatEuro(draft.max_woz_2024) + ' · '
      + (draft.max_woz_action === 'yellow' ? 'geel' : 'rood') + ' bij overschrijding';
    const summaryLabels = document.createElement('span');
    summaryLabels.className = 'rule-summary-labels';
    [['green', 'Groen', draft.green_labels], ['yellow', 'Geel', draft.yellow_labels], ['red', 'Rood', draft.red_labels]].forEach(([key, text, labels]) => {
      const pill = document.createElement('span');
      pill.className = key;
      pill.textContent = text + ' ' + (Array.isArray(labels) && labels.length ? labels.join(' ') : '—');
      summaryLabels.appendChild(pill);
    });
    summary.append(summaryTitle, summaryMeta, summaryLabels);
    card.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'rule-body';
    const head = document.createElement('div');
    head.className = 'municipality-rule-head';
    const headActions = document.createElement('div');
    headActions.className = 'custom-rule-actions';
    const removeMunicipality = document.createElement('button');
    removeMunicipality.type = 'button';
    removeMunicipality.className = 'mini-button';
    removeMunicipality.textContent = 'Gemeente verwijderen';
    removeMunicipality.addEventListener('click', async (event) => {
      event.preventDefault();
      if (!window.confirm('Alle regels voor ' + draft.gemeentenaam + ' verwijderen?')) return;
      try { await api('/api/rules?id=' + encodeURIComponent(draft.id), { method: 'DELETE' }); await loadRules(); }
      catch (error) { showError($('rules-error'), error.message); }
    });
    headActions.appendChild(removeMunicipality);
    head.appendChild(headActions);
    body.appendChild(head);

    const controls = document.createElement('div');
    controls.className = 'municipality-controls';
    const maxWrap = document.createElement('div');
    const maxLabel = document.createElement('label');
    maxLabel.textContent = 'Maximale WOZ-waarde (2024)';
    const maxInput = document.createElement('input');
    maxInput.type = 'number'; maxInput.min = '1'; maxInput.step = '1000'; maxInput.value = String(draft.max_woz_2024 ?? 477000);
    maxWrap.append(maxLabel, maxInput);
    const actionWrap = document.createElement('div');
    const actionLabel = document.createElement('label');
    actionLabel.textContent = 'Boven de grens';
    const actionSelect = selectControl([['red', 'Rood · afgewezen'], ['yellow', 'Geel · extra controle']], draft.max_woz_action);
    actionWrap.append(actionLabel, actionSelect);
    controls.append(maxWrap, actionWrap);
    body.appendChild(controls);

    const tiers = document.createElement('div');
    tiers.className = 'tier-grid';
    const refreshTiers = () => {
      tiers.replaceChildren();
      ruleTiers.forEach((tier) => {
        const group = document.createElement('div'); group.className = 'tier-group ' + tier.key;
        const label = document.createElement('span'); label.className = 'tier-group-label'; label.textContent = tier.label;
        const pills = document.createElement('div'); pills.className = 'tier-pills';
        ruleLabels.forEach((letter) => {
          const pill = document.createElement('button'); pill.type = 'button'; pill.className = 'rule-tier-pill';
          const active = draft[tier.key + '_labels'].includes(letter);
          pill.classList.toggle('active', active); pill.classList.toggle(tier.key, active); pill.textContent = letter;
          pill.setAttribute('aria-pressed', String(active));
          pill.addEventListener('click', () => {
            ruleTiers.forEach((other) => { draft[other.key + '_labels'] = draft[other.key + '_labels'].filter((item) => item !== letter); });
            if (!active) draft[tier.key + '_labels'].push(letter);
            refreshTiers();
          });
          pills.appendChild(pill);
        });
        group.append(label, pills); tiers.appendChild(group);
      });
    };
    refreshTiers();
    body.appendChild(tiers);

    const customTitle = document.createElement('div');
    customTitle.className = 'custom-rule-head';
    const customHeading = document.createElement('strong'); customHeading.textContent = 'Maatwerkregels';
    customTitle.appendChild(customHeading);
    body.appendChild(customTitle);
    const customList = document.createElement('div'); customList.className = 'custom-rules';
    const renderCustomRules = () => {
      customList.replaceChildren();
      draft.custom_rules.forEach((custom, ruleIndex) => {
        const customCard = document.createElement('div'); customCard.className = 'custom-rule-card';
        const customHead = document.createElement('div'); customHead.className = 'custom-rule-head';
        const nameInput = document.createElement('input'); nameInput.value = custom.name; nameInput.placeholder = 'Regelnaam, bijv. Oude bouw zonder label';
        nameInput.setAttribute('aria-label', 'Naam van de maatwerkregel');
        nameInput.addEventListener('input', () => { custom.name = nameInput.value; });
        const actions = document.createElement('div'); actions.className = 'custom-rule-actions';
        const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'mini-button' + (custom.enabled ? '' : ' is-off');
        toggle.textContent = custom.enabled ? 'Actief' : 'Uit'; toggle.setAttribute('aria-pressed', String(custom.enabled));
        toggle.addEventListener('click', () => { custom.enabled = !custom.enabled; renderCustomRules(); });
        const deleteRule = document.createElement('button'); deleteRule.type = 'button'; deleteRule.className = 'mini-button'; deleteRule.textContent = 'Verwijderen';
        deleteRule.addEventListener('click', () => { draft.custom_rules.splice(ruleIndex, 1); renderCustomRules(); });
        actions.append(toggle, deleteRule);
        customHead.append(nameInput, actions);
        customCard.appendChild(customHead);
        const conditionList = document.createElement('div'); conditionList.className = 'condition-list';
        custom.conditions.forEach((condition, conditionIndex) => {
          const row = document.createElement('div'); row.className = 'condition-row';
          const variable = selectControl(ruleVariables, condition.variable || 'woz');
          variable.setAttribute('aria-label', 'Variabele'); variable.addEventListener('change', () => { condition.variable = variable.value; });
          const operator = selectControl(ruleOperators, condition.operator || 'lt');
          operator.setAttribute('aria-label', 'Operator'); operator.addEventListener('change', () => { condition.operator = operator.value; });
          const value = document.createElement('input'); value.value = condition.value || ''; value.placeholder = condition.operator === 'in' ? 'Waarden, gescheiden met komma' : 'Waarde';
          value.setAttribute('aria-label', 'Waarde'); value.addEventListener('input', () => { condition.value = value.value; });
          const removeCondition = document.createElement('button'); removeCondition.type = 'button'; removeCondition.className = 'condition-remove'; removeCondition.textContent = '×';
          removeCondition.setAttribute('aria-label', 'Voorwaarde verwijderen');
          removeCondition.disabled = custom.conditions.length <= 1;
          removeCondition.addEventListener('click', () => { custom.conditions.splice(conditionIndex, 1); renderCustomRules(); });
          row.append(variable, operator, value, removeCondition); conditionList.appendChild(row);
        });
        const andLabel = document.createElement('div'); andLabel.className = 'condition-copy'; andLabel.textContent = 'Alle voorwaarden hierboven moeten kloppen (EN).';
        const footer = document.createElement('div'); footer.className = 'custom-rule-footer';
        const addCondition = document.createElement('button'); addCondition.type = 'button'; addCondition.className = 'mini-button';
        addCondition.textContent = '+ Extra regel onder deze regelnaam toevoegen';
        addCondition.addEventListener('click', () => { custom.conditions.push({ variable: 'bouwjaar', operator: 'lt', value: '' }); renderCustomRules(); });
        const fallbackWrap = document.createElement('label'); fallbackWrap.className = 'condition-copy'; fallbackWrap.textContent = 'Anders wordt het';
        const fallback = selectControl([['yellow', 'Geel'], ['red', 'Rood']], custom.fallback_status);
        fallback.setAttribute('aria-label', 'Fallback status'); fallback.addEventListener('change', () => { custom.fallback_status = fallback.value; });
        fallbackWrap.appendChild(fallback);
        footer.append(addCondition, fallbackWrap);
        customCard.append(andLabel, conditionList, footer);
        customList.appendChild(customCard);
      });
    };
    renderCustomRules();
    body.appendChild(customList);
    const addCustom = document.createElement('button'); addCustom.type = 'button'; addCustom.className = 'mini-button';
    addCustom.textContent = '+ Nieuwe regel';
    addCustom.addEventListener('click', () => {
      draft.custom_rules.push({ id: newRuleId(), name: '', enabled: true, fallback_status: 'yellow', conditions: [{ variable: 'woz', operator: 'lt', value: '' }] });
      renderCustomRules();
    });
    body.appendChild(addCustom);
    const saveRow = document.createElement('div'); saveRow.className = 'rule-save-row';
    const save = document.createElement('button'); save.type = 'button'; save.className = 'portal-button primary'; save.textContent = 'Regels opslaan';
    save.addEventListener('click', async () => {
      showError($('rules-error'), '');
      const payload = {
        id: draft.id,
        gemeentenaam: draft.gemeentenaam,
        max_woz_2024: Number(maxInput.value),
        max_woz_action: actionSelect.value,
        green_labels: draft.green_labels,
        yellow_labels: draft.yellow_labels,
        red_labels: draft.red_labels,
        custom_rules: draft.custom_rules
      };
      try { await api('/api/rules', { method: 'POST', body: JSON.stringify(payload) }); await loadRules(); showToast('Gemeenteregels opgeslagen.'); }
      catch (error) { showError($('rules-error'), error.message); }
    });
    saveRow.appendChild(save); body.appendChild(saveRow);
    card.appendChild(body);
    maxInput.addEventListener('input', () => { draft.max_woz_2024 = Number(maxInput.value); });
    actionSelect.addEventListener('change', () => { draft.max_woz_action = actionSelect.value; });
    return card;
  }

  async function loadRules() {
    const data = await api('/api/rules');
    state.rules = data.rules || [];
    const container = $('rules-rows');
    container.replaceChildren();
    if (!state.rules.length) {
      const empty = document.createElement('div'); empty.className = 'block-empty'; empty.textContent = 'Nog geen gemeenteregels. Zoek hierboven een gemeente om te beginnen.';
      container.appendChild(empty);
    }
    state.rules.forEach((rule) => container.appendChild(renderRuleCard(rule)));
    const copySelect = $('copy-rules-from');
    const previous = copySelect.value;
    copySelect.replaceChildren();
    const none = document.createElement('option'); none.value = ''; none.textContent = 'Niet kopiëren — lege regelkaart';
    copySelect.appendChild(none);
    state.rules.forEach((rule) => {
      const option = document.createElement('option'); option.value = String(rule.id); option.textContent = rule.gemeentenaam;
      copySelect.appendChild(option);
    });
    copySelect.value = previous;
  }

  $('municipality-search').addEventListener('input', () => {
    selectedMunicipality = '';
    window.clearTimeout(municipalityTimer);
    const query = $('municipality-search').value.trim();
    const box = $('municipality-suggestions');
    if (query.length < 2) { box.replaceChildren(); box.classList.remove('open'); return; }
    municipalityTimer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, fq: 'type:gemeente', fl: 'gemeentenaam,weergavenaam,woonplaatsnaam', rows: '8' });
        const response = await fetch('https://api.pdok.nl/bzk/locatieserver/search/v3_1/free?' + params.toString(), { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('PDOK');
        const data = await response.json();
        box.replaceChildren();
        const seen = new Set();
        (data?.response?.docs || []).forEach((doc) => {
          const name = String(doc.gemeentenaam || doc.weergavenaam || '').replace(/^\s*gemeente\s+/i, '').trim();
          if (!name || seen.has(name.toLowerCase())) return;
          seen.add(name.toLowerCase());
          const option = document.createElement('button'); option.type = 'button'; option.className = 'suggestion'; option.textContent = name;
          option.addEventListener('click', () => { selectedMunicipality = name; $('municipality-search').value = name; box.replaceChildren(); box.classList.remove('open'); });
          box.appendChild(option);
        });
        box.classList.toggle('open', box.childElementCount > 0);
      } catch (error) { showError($('rules-error'), 'PDOK-gemeente zoeken lukt niet. ' + error.message); }
    }, 250);
  });

  $('add-rule').addEventListener('click', async () => {
    const name = selectedMunicipality;
    if (!name || name.toLowerCase() !== $('municipality-search').value.trim().toLowerCase()) {
      showError($('rules-error'), 'Selecteer eerst een gemeente uit de PDOK-suggesties.'); return;
    }
    const existing = state.rules.find((rule) => rule.gemeentenaam.toLowerCase() === name.toLowerCase());
    if (existing) {
      showError($('rules-error'), 'Voor deze gemeente bestaat al een regelkaart.');
      document.querySelector(`[data-rule-id="${CSS.escape(String(existing.id))}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    try {
      const payload = createEmptyMunicipality(name);
      const source = state.rules.find((rule) => String(rule.id) === $('copy-rules-from').value);
      if (source) {
        payload.max_woz_2024 = Number(source.max_woz_2024) || payload.max_woz_2024;
        payload.max_woz_action = source.max_woz_action === 'yellow' ? 'yellow' : 'red';
        payload.green_labels = [...(source.green_labels || [])];
        payload.yellow_labels = [...(source.yellow_labels || [])];
        payload.red_labels = [...(source.red_labels || [])];
        payload.custom_rules = (source.custom_rules || []).map((entry) => ({ ...entry, id: newRuleId() }));
      }
      await api('/api/rules', { method: 'POST', body: JSON.stringify(payload) });
      $('municipality-search').value = ''; selectedMunicipality = ''; showError($('rules-error'), ''); await loadRules();
      showToast(source ? 'Regels van ' + source.gemeentenaam + ' gekopieerd.' : 'Gemeente toegevoegd.');
    } catch (error) { showError($('rules-error'), error.message); }
  });

  function renderSeats(seats) {
    const pill = $('seat-counter');
    const note = $('seat-note');
    if (!pill) return;
    if (!seats) { pill.textContent = '—'; return; }
    const used = Number(seats.used) || 0;
    const max = Number(seats.max) || 0;
    pill.textContent = used + ' / ' + max + ' actieve plekken in gebruik';
    pill.classList.toggle('full', max > 0 && used >= max);
    if (note) note.textContent = seats.plan === 'Gratis - Partner'
      ? 'Gratis partnerpakket: onbeperkt actieve plekken.'
      : 'Managers en verkopers tellen allebei mee. Zet een vertrekkend teamlid op Inactief om plek vrij te maken.';
  }

  async function loadTeam() {
    const data = await api('/api/team');
    state.members = data.members || [];
    renderSeats(data.seats);
    const container = $('team-rows');
    container.replaceChildren();
    const sortByName = (a, b) => teamNameOf(a).localeCompare(teamNameOf(b), 'nl');
    const groups = [
      { title: 'Managers', members: state.members.filter((member) => member.role === 'manager').slice().sort(sortByName) },
      { title: 'Reps · Verkopers', members: state.members.filter((member) => member.role !== 'manager').slice().sort(sortByName) }
    ];
    groups.forEach((group) => {
      const section = document.createElement('section'); section.className = 'team-group';
      const heading = document.createElement('div'); heading.className = 'team-group-head';
      heading.textContent = group.title;
      const count = document.createElement('span'); count.textContent = String(group.members.length);
      heading.appendChild(count); section.appendChild(heading);
      if (!group.members.length) {
        const empty = document.createElement('div'); empty.className = 'team-empty'; empty.textContent = 'Nog geen teamleden in deze groep.'; section.appendChild(empty);
      }
      group.members.forEach((member) => {
        const row = document.createElement('div'); row.className = 'member-row';
        const identity = document.createElement('div'); identity.className = 'member-identity';
        const label = document.createElement('strong'); label.textContent = teamLabel(member);
        const username = document.createElement('span'); username.textContent = member.username;
        identity.append(label, username); row.appendChild(identity);

        const select = document.createElement('select');
        [['rep', 'Rep · Verkoper'], ['manager', 'Manager']].forEach(([value, title]) => {
          const option = document.createElement('option'); option.value = value; option.textContent = title; select.appendChild(option);
        });
        select.value = member.role === 'manager' ? 'manager' : 'rep';
        select.setAttribute('aria-label', 'Rol van ' + teamNameOf(member));
        select.addEventListener('change', async () => {
          try {
            await api('/api/team', { method: 'PATCH', body: JSON.stringify({ id: member.id, role: select.value }) });
            if (member.id === state.user?.id) await refreshSession();
            else await loadTeam();
            showToast(teamLabel(member) + ' is nu ' + (select.value === 'manager' ? 'manager' : 'rep') + '.');
          } catch (error) {
            select.value = member.role === 'manager' ? 'manager' : 'rep';
            showError($('team-error'), error.message);
          }
        });
        row.appendChild(select);

        const status = document.createElement('span'); status.className = 'member-status' + (member.active ? '' : ' inactive');
        status.textContent = member.active ? 'Actief' : 'Inactief'; row.appendChild(status);

        // De owner-vlag is onzichtbaar en beschermt alleen de toegang tot /owner.
        if (!member.is_owner) {
          const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'portal-button';
          reset.textContent = 'Wachtwoord';
          reset.title = 'Startwachtwoord terugzetten op huischeck';
          reset.addEventListener('click', async () => {
            if (!window.confirm('Wachtwoord van ' + teamLabel(member) + ' terugzetten naar huischeck?')) return;
            try { await api('/api/team', { method: 'PATCH', body: JSON.stringify({ id: member.id, reset_password: true }) }); showToast('Startwachtwoord hersteld.'); }
            catch (error) { showError($('team-error'), error.message); }
          });
          row.appendChild(reset);

          const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'portal-button';
          toggle.textContent = member.active ? 'Deactiveren' : 'Activeren';
          toggle.addEventListener('click', async () => {
            try { await api('/api/team', { method: 'PATCH', body: JSON.stringify({ id: member.id, active: !member.active }) }); await loadTeam(); }
            catch (error) { showError($('team-error'), error.message); }
          });
          row.appendChild(toggle);

          if (!member.active) {
            const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'portal-button';
            remove.textContent = 'Verwijderen';
            remove.addEventListener('click', async () => {
              if (!window.confirm(teamLabel(member) + ' definitief verwijderen?')) return;
              try { await api('/api/team?id=' + encodeURIComponent(member.id), { method: 'DELETE' }); await loadTeam(); showToast('Teamlid verwijderd.'); }
              catch (error) { showError($('team-error'), error.message); }
            });
            row.appendChild(remove);
          }
        }
        section.appendChild(row);
      });
      container.appendChild(section);
    });
    renderPlannerMemberSuggestions($('planner-member-search').value);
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
      const row = document.createElement('tr'); const cell = document.createElement('td');
      cell.colSpan = 6; cell.textContent = 'Nog geen dagblokken of geplande gebieden.'; row.appendChild(cell); tbody.appendChild(row); return;
    }
    state.visits.slice(0, 60).forEach((entry) => {
      const row = document.createElement('tr');
      const name = document.createElement('td'); name.textContent = entry.woonplaats;
      const municipality = document.createElement('td'); municipality.textContent = entry.gemeente || '—';
      const visits = document.createElement('td'); visits.textContent = String(entry.visits || 0);
      const planned = document.createElement('td'); planned.textContent = String(entry.planned || 0);
      const last = document.createElement('td'); last.textContent = relativeVisit(entry.lastVisit);
      const actions = document.createElement('td');
      const show = document.createElement('button'); show.type = 'button'; show.className = 'portal-button'; show.textContent = 'Toon op kaart';
      show.addEventListener('click', () => {
        backToMap();
        window.dispatchEvent(new CustomEvent('huischeck:focus-region', { detail: { name: entry.woonplaats } }));
      });
      actions.appendChild(show); row.append(name, municipality, visits, planned, last, actions); tbody.appendChild(row);
    });
  }

  let selectedPlannerLocation = null;
  const selectedPlannerMembers = new Map();
  let plannerLocationTimer = null;
  const planningDialog = $('planning-dialog');

  function plannerMemberMatches(query) {
    const prefix = String(state.user?.company?.prefix || '').toLowerCase();
    let normalized = String(query || '').trim().toLowerCase();
    if (prefix && normalized.startsWith(prefix + '-')) normalized = normalized.slice(prefix.length + 1);
    if (!normalized) return [];
    return state.members
      .filter((member) => member.active && (
        teamCodeOf(member).toLowerCase().startsWith(normalized)
        || teamNameOf(member).toLowerCase().includes(normalized)
        || member.username.toLowerCase().includes(normalized)))
      .sort((a, b) => {
        const aStarts = teamCodeOf(a).toLowerCase().startsWith(normalized) ? 0 : 1;
        const bStarts = teamCodeOf(b).toLowerCase().startsWith(normalized) ? 0 : 1;
        return aStarts - bStarts || teamNameOf(a).localeCompare(teamNameOf(b), 'nl');
      });
  }

  function renderPlannerMemberChips() {
    const chips = $('planner-member-chips'); chips.replaceChildren();
    selectedPlannerMembers.forEach((member) => {
      const chip = document.createElement('span'); chip.className = 'planner-chip';
      const name = document.createElement('span'); name.textContent = teamLabel(member);
      const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', teamLabel(member) + ' verwijderen');
      remove.addEventListener('click', () => { selectedPlannerMembers.delete(member.id); renderPlannerMemberChips(); });
      chip.append(name, remove); chips.appendChild(chip);
    });
  }

  function addPlannerMember(member) {
    selectedPlannerMembers.set(member.id, member);
    $('planner-member-search').value = '';
    $('planner-member-suggestions').replaceChildren();
    $('planner-member-suggestions').classList.remove('open');
    renderPlannerMemberChips();
    $('planner-member-search').focus();
  }

  function renderPlannerMemberSuggestions(query) {
    const box = $('planner-member-suggestions');
    if (!box) return;
    box.replaceChildren();
    const matches = plannerMemberMatches(query).filter((member) => !selectedPlannerMembers.has(member.id)).slice(0, 7);
    matches.forEach((member) => {
      const option = document.createElement('button'); option.type = 'button'; option.className = 'suggestion';
      const copy = document.createElement('span'); copy.className = 'suggestion-copy';
      const title = document.createElement('span'); title.className = 'suggestion-title'; title.textContent = teamLabel(member);
      const meta = document.createElement('span'); meta.className = 'suggestion-subtitle';
      meta.textContent = member.role === 'manager' ? 'Manager' : 'Rep · Verkoper';
      copy.append(title, meta); option.appendChild(copy);
      option.addEventListener('click', () => addPlannerMember(member)); box.appendChild(option);
    });
    box.classList.toggle('open', matches.length > 0);
  }

  function setPlannerDateToday() {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    $('planner-date').value = now.toISOString().slice(0, 10);
  }

  function openPlanning() {
    selectedPlannerLocation = null;
    selectedPlannerMembers.clear();
    renderPlannerMemberChips();
    $('planner-location-type').value = 'woonplaats';
    $('planner-location-search').value = '';
    $('planner-location-picked').textContent = '';
    $('planner-location-suggestions').replaceChildren();
    $('planner-location-suggestions').classList.remove('open');
    $('planner-member-search').value = '';
    $('planner-member-suggestions').replaceChildren();
    $('planner-member-suggestions').classList.remove('open');
    $('planner-period').value = 'morning';
    setPlannerDateToday();
    showError($('planning-error'), '');
    showError($('planning-blocks-error'), '');
    if (typeof planningDialog.showModal === 'function') {
      if (!planningDialog.open) planningDialog.showModal();
    } else planningDialog.setAttribute('open', '');
    if (!state.members.length) loadTeam().catch((error) => showError($('planning-blocks-error'), error.message));
  }

  function closePlanning() {
    if (typeof planningDialog.close === 'function' && planningDialog.open) planningDialog.close();
    else planningDialog.removeAttribute('open');
  }

  async function loadPlanner() {
    const data = await api('/api/planning');
    const blocks = data.blocks || [];
    const container = $('planning-blocks'); container.replaceChildren();
    if (!blocks.length) {
      const empty = document.createElement('div'); empty.className = 'block-empty'; empty.textContent = 'Nog geen dagblokken. Tik op “+ Nieuw dagblok” om een gebied te plannen.'; container.appendChild(empty); return;
    }
    const periodNames = { morning: 'Ochtend', afternoon: 'Middag', full_day: 'Hele dag' };
    blocks.forEach((block) => {
      const card = document.createElement('article'); card.className = 'block-card';
      const head = document.createElement('div'); head.className = 'block-head';
      const details = document.createElement('div');
      const title = document.createElement('div'); title.className = 'block-title'; title.textContent = block.location_name;
      const date = new Date(block.block_date + 'T12:00:00').toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
      const meta = document.createElement('div'); meta.className = 'block-meta';
      meta.textContent = date + ' · ' + (periodNames[block.period] || block.period) + ' · ' + (block.location_type || 'woonplaats');
      details.append(title, meta); head.appendChild(details);
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'mini-button'; remove.textContent = 'Blok verwijderen';
      remove.addEventListener('click', async () => {
        if (!window.confirm('Dit dagblok verwijderen?')) return;
        try { await api('/api/planning?id=' + encodeURIComponent(block.id), { method: 'DELETE' }); await loadPlanner(); await loadVisits(); window.dispatchEvent(new Event('huischeck:planning-changed')); }
        catch (error) { showError($('planning-blocks-error'), error.message); }
      });
      head.appendChild(remove); card.appendChild(head);
      const assigned = document.createElement('div'); assigned.className = 'block-assignees';
      (block.members || []).forEach((member) => { const chip = document.createElement('span'); chip.className = 'assigned-chip'; chip.textContent = teamLabel(member); assigned.appendChild(chip); });
      card.appendChild(assigned); container.appendChild(card);
    });
  }

  function selectPlannerLocation(doc, type) {
    const cleaned = (value) => String(value || '').replace(/^\s*gemeente\s+/i, '').trim();
    const name = type === 'gemeente' ? cleaned(doc.gemeentenaam || doc.weergavenaam)
      : type === 'wijk' ? cleaned(doc.wijknaam || doc.weergavenaam || doc.buurtnaam)
        : cleaned(doc.woonplaatsnaam || doc.weergavenaam);
    if (!name) return;
    selectedPlannerLocation = {
      name,
      type,
      municipality: cleaned(doc.gemeentenaam || (type === 'gemeente' ? name : '')),
      mapRegion: cleaned(doc.woonplaatsnaam || (type === 'woonplaats' ? name : name))
    };
    $('planner-location-search').value = name;
    $('planner-location-picked').textContent = (selectedPlannerLocation.municipality ? selectedPlannerLocation.municipality + ' · ' : '') + 'PDOK-gebied geselecteerd';
    $('planner-location-suggestions').replaceChildren();
    $('planner-location-suggestions').classList.remove('open');
  }

  $('planner-location-type').addEventListener('change', () => {
    selectedPlannerLocation = null; $('planner-location-search').value = ''; $('planner-location-picked').textContent = '';
  });
  $('planner-location-search').addEventListener('input', () => {
    selectedPlannerLocation = null; $('planner-location-picked').textContent = '';
    window.clearTimeout(plannerLocationTimer);
    const query = $('planner-location-search').value.trim(); const type = $('planner-location-type').value;
    const box = $('planner-location-suggestions');
    if (query.length < 2) { box.replaceChildren(); box.classList.remove('open'); return; }
    plannerLocationTimer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, fq: 'type:' + type, fl: 'weergavenaam,woonplaatsnaam,gemeentenaam,wijknaam,buurtnaam', rows: '8' });
        const response = await fetch('https://api.pdok.nl/bzk/locatieserver/search/v3_1/free?' + params.toString(), { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('PDOK ' + response.status);
        const data = await response.json(); box.replaceChildren();
        (data?.response?.docs || []).forEach((doc) => {
          const preview = type === 'gemeente' ? doc.gemeentenaam || doc.weergavenaam : type === 'wijk' ? doc.wijknaam || doc.weergavenaam : doc.woonplaatsnaam || doc.weergavenaam;
          if (!preview) return;
          const option = document.createElement('button'); option.type = 'button'; option.className = 'suggestion';
          const line = document.createElement('span'); line.className = 'suggestion-copy'; line.textContent = String(preview) + (doc.gemeentenaam ? ' · ' + doc.gemeentenaam : '');
          option.appendChild(line); option.addEventListener('click', () => selectPlannerLocation(doc, type)); box.appendChild(option);
        });
        box.classList.toggle('open', box.childElementCount > 0);
      } catch (error) { showError($('planning-error'), 'PDOK-gebied zoeken lukt niet. ' + error.message); }
    }, 250);
  });
  $('planner-location-search').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const box = $('planner-location-suggestions');
    if (!box.classList.contains('open')) return;
    event.preventDefault();
    const first = box.querySelector('.suggestion');
    if (first) first.click();
  });
  $('planner-member-search').addEventListener('input', () => renderPlannerMemberSuggestions($('planner-member-search').value));
  $('planner-member-search').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const member = plannerMemberMatches($('planner-member-search').value).find((entry) => !selectedPlannerMembers.has(entry.id));
    if (member) addPlannerMember(member);
  });
  $('planner-member-search').addEventListener('focus', () => {
    if ($('planner-member-search').value.trim()) renderPlannerMemberSuggestions($('planner-member-search').value);
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.planner-location')) $('planner-location-suggestions').classList.remove('open');
    if (!event.target.closest('.planner-assignees')) $('planner-member-suggestions').classList.remove('open');
  });

  $('planning-add').addEventListener('click', openPlanning);
  $('close-planning').addEventListener('click', closePlanning);
  planningDialog.addEventListener('cancel', () => showError($('planning-error'), ''));
  planningDialog.addEventListener('click', (event) => {
    if (event.target === planningDialog) closePlanning();
  });

  $('planning-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    showError($('planning-error'), '');
    if (!selectedPlannerLocation) {
      showError($('planning-error'), 'Selecteer eerst een gebied uit de PDOK-suggesties.');
      $('planner-location-search').focus();
      return;
    }
    if (!selectedPlannerMembers.size) {
      showError($('planning-error'), 'Voeg minimaal één actief teamlid toe.');
      $('planner-member-search').focus();
      return;
    }
    const submitButton = event.target.querySelector('.sheet-save');
    if (submitButton) submitButton.disabled = true;
    try {
      await api('/api/planning', { method: 'POST', body: JSON.stringify({
        location_name: selectedPlannerLocation.name, location_type: selectedPlannerLocation.type,
        map_region: selectedPlannerLocation.mapRegion, municipality: selectedPlannerLocation.municipality,
        block_date: $('planner-date').value, period: $('planner-period').value,
        member_ids: Array.from(selectedPlannerMembers.keys())
      }) });
      closePlanning();
      selectedPlannerMembers.clear(); renderPlannerMemberChips();
      $('planner-location-search').value = ''; $('planner-location-picked').textContent = ''; selectedPlannerLocation = null;
      await Promise.all([loadPlanner(), loadVisits()]);
      window.dispatchEvent(new Event('huischeck:planning-changed'));
      showToast('Dagblok opgeslagen.');
    } catch (error) {
      showError($('planning-error'), error.message);
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  });
  setPlannerDateToday();

  let teamCodeTouched = false;

  function suggestTeamCode(firstName, lastName) {
    const clean = (value) => String(value || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]/g, '');
    const first = clean(firstName);
    const last = clean(lastName);
    return ((first.slice(0, 3) + last.slice(0, 2)) || first.slice(0, 6) || last.slice(0, 6)).toUpperCase();
  }

  function refreshTeamPreview() {
    const prefix = String(state.user?.company?.prefix || '').toLowerCase();
    let code = $('team-code').value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
    if (prefix && code.startsWith(prefix + '-')) code = code.slice(prefix.length + 1);
    const name = [$('team-first-name').value.trim(), $('team-last-name').value.trim()].filter(Boolean).join(' ');
    $('team-preview').textContent = prefix && code.length >= 2 ? prefix + '-' + code : prefix ? prefix + '…' : '—';
    $('team-preview-name').textContent = code || name
      ? [code.toUpperCase(), name].filter(Boolean).join(' — ')
      : '—';
  }

  function syncTeamCodeFromNames() {
    if (!teamCodeTouched) {
      const suggested = suggestTeamCode($('team-first-name').value, $('team-last-name').value);
      if (suggested) $('team-code').value = suggested;
    }
    refreshTeamPreview();
  }

  function closeTeamDialog() {
    const dialog = $('team-dialog');
    if (typeof dialog.close === 'function' && dialog.open) dialog.close(); else dialog.removeAttribute('open');
  }
  $('team-add').addEventListener('click', () => {
    $('team-form').reset(); showError($('team-form-error'), '');
    teamCodeTouched = false;
    document.querySelectorAll('.role-choice-pill').forEach((button) => button.classList.toggle('active', button.dataset.role === 'rep'));
    $('team-form').dataset.role = 'rep'; refreshTeamPreview();
    if (typeof $('team-dialog').showModal === 'function') $('team-dialog').showModal(); else $('team-dialog').setAttribute('open', '');
  });
  $('team-first-name').addEventListener('input', syncTeamCodeFromNames);
  $('team-last-name').addEventListener('input', syncTeamCodeFromNames);
  $('team-code').addEventListener('input', () => { teamCodeTouched = true; refreshTeamPreview(); });
  document.querySelectorAll('.role-choice-pill').forEach((button) => button.addEventListener('click', () => {
    $('team-form').dataset.role = button.dataset.role;
    document.querySelectorAll('.role-choice-pill').forEach((entry) => entry.classList.toggle('active', entry === button));
  }));
  $('close-team').addEventListener('click', closeTeamDialog);
  $('cancel-team').addEventListener('click', closeTeamDialog);
  $('team-form').addEventListener('submit', async (event) => {
    event.preventDefault(); showError($('team-form-error'), '');
    try {
      const data = await api('/api/team', { method: 'POST', body: JSON.stringify({
        first_name: $('team-first-name').value.trim(),
        last_name: $('team-last-name').value.trim(),
        code: $('team-code').value,
        role: $('team-form').dataset.role || 'rep'
      }) });
      closeTeamDialog(); await loadTeam();
      showToast(teamLabel(data.member) + ' aangemaakt · startwachtwoord: huischeck');
    } catch (error) { showError($('team-form-error'), error.message); }
  });

  async function loadCompanies() {
    const data = await api('/api/companies');
    state.companies = data.companies || [];
    const total = state.companies.reduce((sum, company) => sum + Number(company.active_users || 0), 0);
    const paying = state.companies.filter((company) => company.active
      && company.plan_name !== 'Gratis - Partner' && company.plan_name !== 'Proefperiode').length;
    $('owner-summary').textContent = plural(state.companies.length, 'bedrijf', 'bedrijven') + ' · '
      + plural(total, 'actieve gebruiker', 'actieve gebruikers');
    $('owner-mrr').textContent = formatEuro(data.mrr);
    $('owner-mrr-note').textContent = plural(paying, 'betalende tenant', 'betalende tenants') + ' · '
      + plural(total, 'actieve gebruiker', 'actieve gebruikers') + ' over alle tenants.';
    const container = $('company-rows');
    container.replaceChildren();
    if (!state.companies.length) {
      const empty = document.createElement('div'); empty.className = 'block-empty'; empty.textContent = 'Nog geen bedrijven.'; container.appendChild(empty);
    }
    state.companies.forEach((company) => {
      const row = document.createElement('div');
      row.className = 'company-row';
      const info = document.createElement('div');
      info.className = 'company-info';
      const title = document.createElement('strong');
      title.textContent = company.name;
      const detail = document.createElement('span');
      const companyRegions = Array.isArray(company.regions) ? company.regions : [];
      detail.textContent = company.prefix + ' · ' + plural(company.active_users, 'actieve gebruiker', 'actieve gebruikers')
        + ' · ' + (companyRegions.length ? companyRegions.join(', ') : 'landelijk')
        + (company.trial_ends_at ? ' · proef t/m ' + new Date(company.trial_ends_at).toLocaleDateString('nl-NL') : '');
      info.append(title, detail);
      row.appendChild(info);

      const plan = document.createElement('div');
      plan.className = 'company-plan';
      const planSelect = document.createElement('select');
      PLAN_OPTIONS.forEach((option) => {
        const item = document.createElement('option'); item.value = option.name; item.textContent = option.name; planSelect.appendChild(item);
      });
      planSelect.value = company.plan_name || 'Gratis - Partner';
      planSelect.setAttribute('aria-label', 'Pakket van ' + company.name);
      const seatsInput = document.createElement('input');
      seatsInput.type = 'number'; seatsInput.min = '1'; seatsInput.max = '999'; seatsInput.step = '1';
      seatsInput.value = String(company.max_seats ?? 999);
      seatsInput.setAttribute('aria-label', 'Maximaal actieve plekken van ' + company.name);
      const priceInput = document.createElement('input');
      priceInput.type = 'number'; priceInput.min = '0'; priceInput.step = '1';
      priceInput.value = String(Number(company.monthly_price) || 0);
      priceInput.setAttribute('aria-label', 'Prijs per maand van ' + company.name);
      planSelect.addEventListener('change', () => {
        const defaults = planDefaults(planSelect.value);
        seatsInput.value = String(defaults.seats);
        priceInput.value = String(defaults.price);
      });
      const save = document.createElement('button');
      save.type = 'button'; save.className = 'portal-button company-save'; save.textContent = 'Opslaan';
      save.addEventListener('click', async () => {
        try {
          await api('/api/companies', { method: 'PATCH', body: JSON.stringify({
            id: company.id, plan_name: planSelect.value,
            max_seats: Number(seatsInput.value), monthly_price: Number(priceInput.value)
          }) });
          await loadCompanies();
          showToast('Pakket van ' + company.name + ' bijgewerkt.');
        } catch (error) { showError($('owner-error'), error.message); }
      });
      plan.append(planSelect, seatsInput, priceInput, save);
      row.appendChild(plan);

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'portal-button';
      toggle.textContent = company.active ? 'Schorsen' : 'Activeren';
      toggle.addEventListener('click', async () => {
        try { await api('/api/companies', { method: 'PATCH', body: JSON.stringify({ id: company.id, active: !company.active }) }); await loadCompanies(); }
        catch (error) { showError($('owner-error'), error.message); }
      });
      row.appendChild(toggle);

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'portal-button';
      edit.textContent = 'Bewerken';
      edit.addEventListener('click', () => openCompanyDialog(company));
      row.appendChild(edit);

      container.appendChild(row);
    });
    renderRegionOverview();
  }

  let editingCompany = null;

  function renderRegionPicker(selected) {
    const container = $('edit-regions');
    if (!container) return;
    container.replaceChildren();
    const chosen = Array.isArray(selected) ? selected : [];
    WORK_REGIONS.forEach((region) => {
      const label = document.createElement('label');
      label.className = 'region-option';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = region.name;
      input.checked = chosen.includes(region.name);
      const text = document.createElement('span');
      text.textContent = region.name;
      label.append(input, text);
      container.appendChild(label);
    });
  }

  function openCompanyDialog(company) {
    editingCompany = company;
    $('company-edit-form').reset();
    showError($('company-dialog-error'), '');
    $('edit-name').value = company.name || '';
    $('edit-prefix').value = company.prefix || '';
    $('edit-seats').value = String(company.max_seats ?? 10);
    renderRegionPicker(company.regions);
    const dialog = $('company-dialog');
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else dialog.setAttribute('open', '');
  }

  function closeCompanyDialog() {
    const dialog = $('company-dialog');
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  $('close-company').addEventListener('click', closeCompanyDialog);
  $('cancel-company').addEventListener('click', closeCompanyDialog);
  $('company-dialog').addEventListener('click', (event) => {
    if (event.target === $('company-dialog')) closeCompanyDialog();
  });

  $('company-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!editingCompany) return;
    showError($('company-dialog-error'), '');
    const regions = Array.from(document.querySelectorAll('#edit-regions input:checked')).map((input) => input.value);
    const submit = event.target.querySelector('.dialog-save');
    if (submit) submit.disabled = true;
    try {
      await api('/api/companies', { method: 'PATCH', body: JSON.stringify({
        id: editingCompany.id,
        name: $('edit-name').value.trim(),
        prefix: $('edit-prefix').value.trim().toLowerCase(),
        max_seats: Number($('edit-seats').value),
        regions
      }) });
      closeCompanyDialog();
      await loadCompanies();
      showToast('Vestiging bijgewerkt.');
    } catch (error) {
      showError($('company-dialog-error'), error.message);
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  function renderRegionOverview() {
    const container = $('region-overview');
    if (!container) return;
    container.replaceChildren();
    WORK_REGIONS.forEach((region) => {
      const teams = state.companies.filter((company) => company.active
        && Array.isArray(company.regions) && company.regions.includes(region.name));
      const full = teams.length >= REGION_MAX_TEAMS;
      const line = document.createElement('div');
      line.className = 'region-line';
      const name = document.createElement('span');
      name.className = 'region-name';
      name.textContent = region.name;
      const province = document.createElement('span');
      province.className = 'region-province';
      province.textContent = region.province || '';
      const slots = document.createElement('span');
      slots.className = 'region-slots' + (full ? ' full' : '');
      slots.textContent = teams.length + '/' + REGION_MAX_TEAMS + (full ? ' Vol' : '');
      const teamsWrap = document.createElement('span');
      teamsWrap.className = 'region-teams';
      if (!teams.length) {
        const empty = document.createElement('span');
        empty.className = 'region-team';
        empty.textContent = 'nog vrij';
        teamsWrap.appendChild(empty);
      } else {
        teams.forEach((company) => {
          const chip = document.createElement('span');
          chip.className = 'region-team';
          chip.textContent = company.name + ' (' + company.prefix + ')';
          teamsWrap.appendChild(chip);
        });
      }
      line.append(name, province, slots, teamsWrap);
      container.appendChild(line);
    });
  }

  function shortDate(value) {
    const time = Date.parse(String(value || ''));
    if (!Number.isFinite(time)) return '';
    return new Date(time).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  async function loadTrialRequests() {
    const data = await api('/api/trial-requests');
    const requests = data.requests || [];
    const container = $('trial-request-rows');
    container.replaceChildren();
    if (!requests.length) {
      const empty = document.createElement('div');
      empty.className = 'block-empty';
      empty.textContent = 'Nog geen testaanvragen.';
      container.appendChild(empty);
      return;
    }
    requests.forEach((request) => {
      const row = document.createElement('div');
      row.className = 'request-row';
      const head = document.createElement('div');
      head.className = 'request-head';
      const title = document.createElement('strong');
      title.textContent = request.company_name;
      const status = document.createElement('span');
      const approved = request.status === 'goedgekeurd';
      status.className = 'request-status' + (approved ? ' done' : '');
      status.textContent = approved ? 'Omgezet' : 'Nieuw';
      head.append(title, status);
      row.appendChild(head);

      const meta = document.createElement('p');
      meta.className = 'request-meta';
      meta.textContent = [
        request.contact_name,
        request.phone,
        request.email,
        request.region,
        request.runners_count ? request.runners_count + ' lopers' : request.team_size,
        shortDate(request.created_at)
      ].filter(Boolean).join(' · ');
      row.appendChild(meta);

      if (request.note) {
        const note = document.createElement('p');
        note.className = 'request-meta';
        note.textContent = '“' + request.note + '”';
        row.appendChild(note);
      }

      if (!approved) {
        const actions = document.createElement('div');
        actions.className = 'request-actions';
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.className = 'portal-button primary';
        approve.textContent = 'Zet om naar bedrijf';
        approve.addEventListener('click', async () => {
          showError($('trial-request-error'), '');
          approve.disabled = true;
          try {
            const created = await api('/api/trial-requests', { method: 'PATCH', body: JSON.stringify({ id: request.id }) });
            await Promise.all([loadTrialRequests(), loadCompanies()]);
            showToast('Bedrijf ' + created.prefix + ' klaar · inloggen als ' + created.username + ' met wachtwoord huischeck.');
          } catch (error) {
            showError($('trial-request-error'), error.message);
          } finally {
            approve.disabled = false;
          }
        });
        actions.appendChild(approve);
        row.appendChild(actions);
      }
      container.appendChild(row);
    });
  }

  const FEEDBACK_LABELS = {
    'kaart-gps': 'Kaart / GPS',
    'energielabel-woz': 'Energielabel / WOZ',
    gemeenteregels: 'Gemeenteregels',
    idee: 'Idee',
    overig: 'Overig'
  };

  async function loadOwnerFeedback() {
    const data = await api('/api/feedback');
    const entries = data.feedback || [];
    const container = $('feedback-rows');
    container.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'block-empty';
      empty.textContent = 'Nog geen feedback ontvangen.';
      container.appendChild(empty);
      return;
    }
    entries.slice(0, 80).forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'feedback-row';
      const head = document.createElement('div');
      head.className = 'request-head';
      const tag = document.createElement('span');
      tag.className = 'feedback-tag-line';
      tag.textContent = FEEDBACK_LABELS[entry.category] || 'Overig';
      const who = document.createElement('strong');
      who.textContent = entry.username || entry.tenant_prefix || 'Onbekend';
      const status = document.createElement('span');
      const handled = entry.status === 'behandeld';
      status.className = 'request-status' + (handled ? ' done' : '');
      status.textContent = handled ? 'Behandeld' : 'Nieuw';
      head.append(tag, who, status);
      row.appendChild(head);

      const copy = document.createElement('p');
      copy.className = 'feedback-copy';
      copy.textContent = entry.message;
      row.appendChild(copy);

      const meta = document.createElement('p');
      meta.className = 'request-meta';
      meta.textContent = [entry.tenant_prefix, entry.current_address, shortDate(entry.created_at)].filter(Boolean).join(' · ');
      row.appendChild(meta);

      if (!handled) {
        const actions = document.createElement('div');
        actions.className = 'request-actions';
        const done = document.createElement('button');
        done.type = 'button';
        done.className = 'portal-button';
        done.textContent = 'Markeer als behandeld';
        done.addEventListener('click', async () => {
          try {
            await api('/api/feedback', { method: 'PATCH', body: JSON.stringify({ id: entry.id }) });
            await loadOwnerFeedback();
          } catch (error) {
            showError($('owner-feedback-error'), error.message);
          }
        });
        actions.appendChild(done);
        row.appendChild(actions);
      }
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
    loadTeam()
      .catch((error) => showError($('team-error'), error.message))
      .then(() => loadPlanner().catch((error) => showError($('planning-blocks-error'), error.message)));
    loadVisits().catch((error) => showError($('visits-error'), error.message));
  }

  function openOwner() {
    if (!state.user?.is_owner) return;
    hidePortals();
    ownerPage.hidden = false;
    appMain.hidden = true;
    updatePills('owner');
    showError($('owner-error'), '');
    showError($('owner-role-error'), '');
    renderOwnerRole();
    loadCompanies().catch((error) => showError($('owner-error'), error.message));
    loadTrialRequests().catch((error) => showError($('trial-request-error'), error.message));
    loadOwnerFeedback().catch((error) => showError($('owner-feedback-error'), error.message));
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

  $('visit-refresh').addEventListener('click', () => {
    showError($('visits-error'), '');
    loadVisits().catch((error) => showError($('visits-error'), error.message));
  });

  $('visit-clear').addEventListener('click', async () => {
    if (!window.confirm('De oude, automatisch gelogde bezoeken wissen? Opgeslagen dagblokken blijven staan.')) return;
    try {
      await api('/api/visits', { method: 'DELETE' });
      await loadVisits();
      showToast('Oude bezoeklog gewist.');
    } catch (error) {
      showError($('visits-error'), error.message);
    }
  });

  $('new-plan').addEventListener('change', () => {
    const defaults = planDefaults($('new-plan').value);
    $('new-seats').value = String(defaults.seats);
    $('new-price').value = String(defaults.price);
  });

  $('company-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api('/api/companies', {
        method: 'POST',
        body: JSON.stringify({
          prefix: $('new-prefix').value.trim().toLowerCase(),
          name: $('new-name').value.trim(),
          plan_name: $('new-plan').value,
          max_seats: Number($('new-seats').value),
          monthly_price: Number($('new-price').value)
        })
      });
      $('company-form').reset();
      const defaults = planDefaults('Starter 10');
      $('new-plan').value = 'Starter 10';
      $('new-seats').value = String(defaults.seats);
      $('new-price').value = String(defaults.price);
      await loadCompanies();
      showToast('Bedrijf aangemaakt.');
    } catch (error) { showError($('owner-error'), error.message); }
  });

  $('close-rules').addEventListener('click', () => $('rules-dialog').close());

  window.HuisCheckAuth = { state, refreshSession, api, showApp };
  window.addEventListener('load', () => refreshSession());
})();
