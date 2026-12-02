'use strict';

(() => {
  const PDOK = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1';
  const BAG_WFS = 'https://service.pdok.nl/lv/bag/wfs/v2_0';
  const HISTORY_KEY = 'huischeck-recent-v1';
  const EP_KEY = 'huischeck-ep-online-key';
  const LAST_HOUSE_KEY = 'huischeck-last-house-v1';
  const WOZ_URL = 'https://www.wozwaardeloket.nl';
  const CBS = 'https://opendata.cbs.nl/ODataApi/odata/85618NED';
  const MODE_LABEL = 2;
  const MODE_STOPLIGHT = 3;
  const MODE_NAMES = { 2: 'Energielabel', 3: 'Subsidie-stoplicht' };
  let serverRules = [];
  let sessionUser = null;
  const DOOR_STATUS_KEY = 'huischeck-door-status-v1';
  const DOOR_STATUS_META = {
    'niet-thuis': { label: 'Niet thuis', glyph: '•' },
    'geen-interesse': { label: 'Geen interesse', glyph: '✕' },
    'afspraak': { label: 'Afspraak', glyph: '✓' }
  };
  let onlyQualifying = false;
  let copyResetTimer = null;

  // Eén actief apparaat: een 401 stuurt de gebruiker terug naar het inlogscherm.
  function noteAuthStatus(response) {
    if (!response || response.status !== 401) return;
    window.dispatchEvent(new CustomEvent('huischeck:session-revoked'));
  }

  const STOPLIGHT_STYLES = {
    green: { fillColor: '#16A34A', fillOpacity: 0.85, color: '#15803D', weight: 1.3, bubblingMouseEvents: false },
    yellow: { fillColor: '#EAB308', fillOpacity: 0.85, color: '#A16207', weight: 1.3, bubblingMouseEvents: false },
    red: { fillColor: '#DC2626', fillOpacity: 0.85, color: '#991B1B', weight: 1.3, bubblingMouseEvents: false },
    gray: { fillColor: '#94A3B8', fillOpacity: 0.7, color: '#64748B', weight: 1.2, bubblingMouseEvents: false }
  };
  let activeMunicipality = '';
  let municipalityTimer = null;
  let municipalityRequestId = 0;

  let heatMode = MODE_LABEL;
  const REGION_ZOOM_MAX = 15;
  const BUILDING_ZOOM_MIN = 16;
  let regionStats = new Map();
  let regionStatsLoading = false;
  let regionTimer = null;
  let regionController = null;
  let selectedRegionLayer = null;
  let selectedRegionName = '';
  let localCountsCache = null;
  const LABEL_CACHE_KEY = 'huischeck-label-cache-v1';
  const labelCache = loadLabelCache();
  const rentalCache = new Map();
  let rentalRequestId = 0;
  let labelQueueTimer = null;
  let labelJob = null;
  let labelKeyWarned = false;
  const pendingLabels = new Set();

  function loadLabelCache() {
    try {
      const stored = JSON.parse(localStorage.getItem(LABEL_CACHE_KEY) || '{}');
      const map = new Map();
      Object.entries(stored).forEach(([key, value]) => {
        if (value && typeof value.label === 'string') map.set(key, { label: value.label, time: Number(value.time) || 0, city: String(value.city || '') });
      });
      return map;
    } catch (_) { return new Map(); }
  }

  function persistLabelCache() {
    try {
      const entries = Array.from(labelCache.entries()).slice(-2000);
      localStorage.setItem(LABEL_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch (_) { /* opslag vol of uitgeschakeld */ }
  }

  function labelKey(postcode, number) {
    return String(postcode || '').replace(/\s+/g, '').toUpperCase() + '|' + String(number || '').trim();
  }

  // Energielabelkleuren: A of beter donkergroen, B lichtgroen, C geel,
  // D lichtoranje, E t/m G rood en geen label neutraal grijs.
  function heatColor(label) {
    const value = String(label || '').trim().toUpperCase();
    if (!value) return '#9ca3af';
    if (/^A(\+{1,4})?$/.test(value)) return '#16a34a';
    if (value === 'B') return '#22c55e';
    if (value === 'C') return '#eab308';
    if (value === 'D') return '#f97316';
    if (/^[EFG]$/.test(value)) return '#dc2626';
    return '#9ca3af';
  }

  // Sleutel per BAG-pand. Gebruikt het midden van de bounding box, net als de
  // reverse-geocoding, zodat adres en label altijd bij hetzelfde pand horen.
  const buildingLabels = new Map();

  function featureCenterKey(feature) {
    const geometry = feature && feature.geometry;
    if (!geometry || !geometry.coordinates) return '';
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    const walk = (coords) => {
      if (!Array.isArray(coords)) return;
      if (typeof coords[0] === 'number') {
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        return;
      }
      coords.forEach(walk);
    };
    walk(geometry.coordinates);
    if (!Number.isFinite(minLat) || !Number.isFinite(minLng)) return '';
    return ((minLat + maxLat) / 2).toFixed(6) + ',' + ((minLng + maxLng) / 2).toFixed(6);
  }

  const map = L.map('map', { zoomControl: false, tap: true }).setView([52.1326, 5.2913], 8);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-bijdragers</a>'
  }).addTo(map);
  L.control.zoom({ position: 'bottomleft' }).addTo(map);

  const searchInput = document.getElementById('address-search');
  const clearSearchButton = document.getElementById('clear-search');
  const suggestions = document.getElementById('suggestions');
  const streetHeading = document.getElementById('street-heading');
  const metaLocation = document.getElementById('meta-location');
  const metaYear = document.getElementById('meta-year');
  const labelBadge = document.getElementById('label-badge');
  const wozSlot = document.getElementById('woz-slot');
  const wozMain = document.getElementById('woz-main');
  const wozLatest = document.getElementById('woz-latest');
  const insightBadges = document.getElementById('insight-badges');
  const modeLabelButton = document.getElementById('mode-label');
  const modeStoplightButton = document.getElementById('mode-stoplight');
  const historyList = document.getElementById('history-list');
  const historyCount = document.getElementById('history-count');
  const emptyState = document.getElementById('empty-state');
  const toast = document.getElementById('toast');
  const settingsDialog = document.getElementById('settings-dialog');
  const epKeyInput = document.getElementById('ep-key');
  const wozButton = document.getElementById('woz-button');
  const copyButton = document.getElementById('copy-button');
  const copyLabel = document.getElementById('copy-label');
  const pitchLine = document.getElementById('pitch-line');
  const doorStatusBlock = document.getElementById('door-status');
  const prevButton = document.getElementById('prev-house');
  const nextButton = document.getElementById('next-house');
  const legend = document.getElementById('map-legend');
  const legendTitle = document.getElementById('legend-title');
  const legendRow = document.getElementById('legend-row');
  const rulesDialog = document.getElementById('rules-dialog');
  const rulesTabs = document.getElementById('rules-tabs');
  const rulesBody = document.getElementById('rules-body');
  const regionCard = document.getElementById('region-card');
  const regionCardName = document.getElementById('region-name');
  const regionCardPlace = document.getElementById('region-place');
  const regionCardScore = document.getElementById('region-score');
  const regionCardBand = document.getElementById('region-label');
  const regionCardLabels = document.getElementById('region-labels');
  const regionCardVisits = document.getElementById('region-visits');
  const regionCloseButton = document.getElementById('region-close');

  let selectedHouse = null;
  let wozData = null;
  let rentalHint = null;
  let addressMarker = null;
  let userMarker = null;
  let currentPosition = null;
  let locationWatchId = null;
  let mapInteracted = false;
  let autoCentered = false;
  let selectedBuildingLayer = null;
  let searchTimer = null;
  let searchController = null;
  let buildingTimer = null;
  let buildingController = null;
  let reverseRequestId = 0;
  let addressController = null;
  let labelRequestId = 0;
  let wozRequestId = 0;
  let toastTimer = null;
  let locationErrorShown = false;
  let selectedSuggestion = -1;
  let neighbourKey = '';
  let neighbourList = [];
  let neighbourIndex = -1;
  let neighbourRequestId = 0;
  let neighbourTimer = null;

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2300);
  }

  function isStandalone() {
    return Boolean(window.navigator.standalone) || window.matchMedia('(display-mode: standalone)').matches;
  }

  function rememberLastHouse(house) {
    try {
      sessionStorage.setItem(LAST_HOUSE_KEY, JSON.stringify({
        street: house.street,
        number: house.number,
        letter: house.letter,
        addition: house.addition,
        postcode: house.postcode,
        city: house.city,
        nummeraanduidingId: house.nummeraanduidingId,
        buildingYear: house.buildingYear,
        lat: house.lat,
        lng: house.lng
      }));
    } catch (_) { /* opslag kan uitgeschakeld zijn */ }
  }

  function readLastHouse() {
    try {
      const value = JSON.parse(sessionStorage.getItem(LAST_HOUSE_KEY) || 'null');
      if (!value || !value.street || !value.number) return null;
      const lat = Number(value.lat);
      const lng = Number(value.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      return { ...value, lat, lng };
    } catch (_) { return null; }
  }

  function readHistory() {
    try {
      const value = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(value) ? value.slice(0, 10) : [];
    } catch (_) { return []; }
  }

  function safeStore(key, value) {
    try { localStorage.setItem(key, value); return true; }
    catch (_) { showToast('Opslaan op dit apparaat is niet gelukt.'); return false; }
  }

  function houseNumberText(house) {
    return [house.number, house.letter, house.addition].filter((part) => String(part || '').trim()).join(' ');
  }

  function streetLine(house) {
    return [house.street, houseNumberText(house)].filter(Boolean).join(' ');
  }

  function fullAddress(house) {
    return [streetLine(house), [house.postcode, house.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  }

  function normalizeHouse(doc, lat, lng, buildingYear) {
    return {
      street: String(doc.straatnaam || doc.openbare_ruimte || doc.openbareruimte || '').trim(),
      number: String(doc.huisnummer ?? doc.huis_nlt ?? '').trim(),
      letter: String(doc.huisletter || '').trim(),
      addition: String(doc.huisnummertoevoeging || '').trim(),
      postcode: String(doc.postcode || '').trim(),
      city: String(doc.woonplaatsnaam || '').trim(),
      municipality: String(doc.gemeentenaam || '').trim(),
      neighbourhood: String(doc.buurtnaam || '').trim(),
      neighbourhoodCode: String(doc.buurtcode || '').trim(),
      usage: String(doc.gebruiksdoel || '').trim(),
      area: Number(doc.oppervlakte || doc.oppervlakte_m2 || doc.oppervlakte_vbo) > 0
        ? Number(doc.oppervlakte || doc.oppervlakte_m2 || doc.oppervlakte_vbo) : null,
      nummeraanduidingId: String(doc.nummeraanduiding_id || doc.nummeraanduidingId || '').trim(),
      lat: Number(lat),
      lng: Number(lng),
      buildingYear: buildingYear || doc.bouwjaar || ''
    };
  }

  function hideSuggestions() {
    if (searchController) {
      searchController.abort();
      searchController = null;
    }
    suggestions.classList.remove('open');
    suggestions.replaceChildren();
    selectedSuggestion = -1;
  }

  function parsePoint(value) {
    const match = String(value || '').match(/POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/i);
    return match ? { lng: Number(match[1]), lat: Number(match[2]) } : null;
  }

  function showLabel(text, className, title) {
    labelBadge.textContent = text;
    labelBadge.className = 'label-badge ' + className + (String(text).length >= 4 ? ' long-label' : '');
    labelBadge.title = title || '';
    labelBadge.setAttribute('aria-label', title ? text + '. ' + title : text);
  }

  function updateYear(year, validUntil = '') {
    const parts = [year ? 'Bouwjaar ' + year : 'Bouwjaar niet beschikbaar'];
    if (validUntil) parts.push('Label geldig t/m ' + cleanDate(validUntil));
    metaYear.textContent = parts.join(' · ');
  }

  function setSelectedHouse(house, options = {}) {
    selectedHouse = house;
    if (!house) return;
    rememberLastHouse(house);
    emptyState.hidden = true;
    streetHeading.textContent = streetLine(house) || 'Adres gevonden';
    metaLocation.textContent = [house.postcode, house.city].filter(Boolean).join(' ') || 'Adresgegevens onvolledig';
    updateYear(house.buildingYear);
    wozButton.disabled = !(house.city && house.postcode && house.street && house.number);
    copyButton.disabled = false;
    copyLabel.textContent = 'Kopieer adres';
    window.clearTimeout(copyResetTimer);
    if (options.marker && Number.isFinite(house.lat) && Number.isFinite(house.lng)) {
      const point = [house.lat, house.lng];
      if (addressMarker) addressMarker.setLatLng(point);
      else {
        addressMarker = L.marker(point, {
          icon: L.divIcon({ className: 'address-marker-wrap', html: '<div class="address-pin" aria-hidden="true"></div>', iconSize: [28, 36], iconAnchor: [14, 34] }),
          keyboard: false,
          title: fullAddress(house)
        }).addTo(map);
      }
    }
    if (options.remember !== false) rememberHouse(house);
    wozData = null;
    rentalHint = null;
    renderInsights();
    renderPitch();
    renderDoorStatus();
    loadEnergyLabel(house);
    loadWozValue(house);
    loadRentalHint(house);
    refreshNeighbours(house);
    if (heatMode === MODE_STOPLIGHT) refreshActiveMunicipality();
  }

  function rememberHouse(house) {
    const history = readHistory();
    const identity = [house.postcode, house.number, house.letter, house.addition, house.street].join('|').toLowerCase();
    const item = { ...house, identity };
    const updated = [item, ...history.filter((entry) => entry.identity !== identity)].slice(0, 10);
    safeStore(HISTORY_KEY, JSON.stringify(updated));
    renderHistory(updated);
  }

  function renderHistory(history = readHistory()) {
    historyCount.textContent = '(' + history.length + '/10)';
    historyList.replaceChildren();
    if (!history.length) {
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent = 'Je bekeken adressen verschijnen hier.';
      historyList.appendChild(empty);
      return;
    }
    history.forEach((house) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'history-item';
      const line = document.createElement('span');
      line.textContent = streetLine(house);
      const place = document.createElement('small');
      place.textContent = [house.postcode, house.city].filter(Boolean).join(' ');
      button.append(line, place);
      button.addEventListener('click', () => {
        mapInteracted = true;
        resetSelectedBuilding();
        map.flyTo([house.lat, house.lng], Math.max(map.getZoom(), 17), { duration: .45 });
        setSelectedHouse(house, { marker: true });
      });
      historyList.appendChild(button);
    });
  }

  function resetSelectedBuilding() {
    if (selectedBuildingLayer && buildingLayer) buildingLayer.resetStyle(selectedBuildingLayer);
    selectedBuildingLayer = null;
  }

  function houseIdentity(house) {
    const number = parseInt(house.number, 10);
    return [
      Number.isFinite(number) ? String(number) : String(house.number || '').toUpperCase(),
      String(house.letter || '').toUpperCase(),
      String(house.addition || '').toUpperCase()
    ].join('|');
  }

  function compareHouses(a, b) {
    const numberA = parseInt(a.number, 10);
    const numberB = parseInt(b.number, 10);
    if (Number.isFinite(numberA) && Number.isFinite(numberB) && numberA !== numberB) return numberA - numberB;
    const letterA = String(a.letter || '').toUpperCase();
    const letterB = String(b.letter || '').toUpperCase();
    if (letterA !== letterB) return letterA < letterB ? -1 : 1;
    const additionA = String(a.addition || '').toUpperCase();
    const additionB = String(b.addition || '').toUpperCase();
    if (additionA !== additionB) return additionA < additionB ? -1 : 1;
    return 0;
  }

  function updateNavButtons() {
    prevButton.disabled = neighbourIndex <= 0;
    nextButton.disabled = neighbourIndex < 0 || neighbourIndex >= neighbourList.length - 1;
  }

  function refreshNeighbourNav() {
    const house = selectedHouse;
    let index = -1;
    if (house && house.street && neighbourList.length) {
      index = neighbourList.findIndex((entry) => houseIdentity(entry) === houseIdentity(house));
      if (index < 0) {
        neighbourList = neighbourList.concat([house]).sort(compareHouses);
        index = neighbourList.findIndex((entry) => houseIdentity(entry) === houseIdentity(house));
      }
    }
    neighbourIndex = index;
    updateNavButtons();
  }

  function refreshNeighbours(house) {
    const key = [String(house.street || ''), String(house.city || '')].join('|').toLowerCase();
    if (!house.street) {
      neighbourKey = '';
      neighbourList = [];
      refreshNeighbourNav();
      return;
    }
    if (key !== neighbourKey) {
      neighbourKey = key;
      neighbourList = [];
      neighbourIndex = -1;
      updateNavButtons();
      window.clearTimeout(neighbourTimer);
      neighbourTimer = window.setTimeout(() => loadNeighbours(house), 180);
      return;
    }
    refreshNeighbourNav();
  }

  function housesFromDocs(docs, street) {
    const wanted = String(street || '').trim().toLowerCase();
    return docs.map((doc) => {
      const point = parsePoint(doc.centroide_ll);
      return normalizeHouse(doc, point ? point.lat : NaN, point ? point.lng : NaN);
    }).filter((entry) => entry.street && entry.number
      && Number.isFinite(entry.lat) && Number.isFinite(entry.lng)
      && entry.street.trim().toLowerCase() === wanted)
      .sort(compareHouses);
  }

  async function fetchStreetDocs(street, city, exact) {
    const params = new URLSearchParams();
    params.append('q', [street, city].filter(Boolean).join(' '));
    params.append('fq', 'type:adres');
    if (exact) {
      params.append('fq', 'straatnaam:"' + street + '"');
      if (city) params.append('fq', 'woonplaatsnaam:"' + city + '"');
    } else if (city) {
      params.append('fq', 'woonplaatsnaam:"' + city + '"');
    }
    params.append('fl', 'straatnaam,huisnummer,huisletter,huisnummertoevoeging,postcode,woonplaatsnaam,gemeentenaam,buurtnaam,buurtcode,gebruiksdoel,nummeraanduiding_id,centroide_ll');
    params.append('rows', '100');
    const response = await fetch(PDOK + '/free?' + params.toString(), { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('PDOK ' + response.status);
    const data = await response.json();
    return (data && data.response && data.response.docs) || [];
  }

  async function loadNeighbours(house) {
    const requestId = ++neighbourRequestId;
    const key = neighbourKey;
    const street = String(house.street || '').replace(/["\\]/g, '');
    const city = String(house.city || '').replace(/["\\]/g, '');
    try {
      let houses = housesFromDocs(await fetchStreetDocs(street, city, true), street);
      if (houses.length < 2) {
        const relaxed = housesFromDocs(await fetchStreetDocs(street, city, false), street);
        if (relaxed.length > houses.length) houses = relaxed;
      }
      if (requestId !== neighbourRequestId || key !== neighbourKey) return;
      neighbourList = houses;
      refreshNeighbourNav();
    } catch (_) {
      if (requestId !== neighbourRequestId) return;
      neighbourList = [];
      refreshNeighbourNav();
    }
  }

  function goToNeighbour(step) {
    const target = neighbourIndex >= 0 ? neighbourList[neighbourIndex + step] : null;
    if (!target) return;
    mapInteracted = true;
    hideSuggestions();
    resetSelectedBuilding();
    searchInput.value = fullAddress(target);
    clearSearchButton.classList.add('visible');
    if (Number.isFinite(target.lat) && Number.isFinite(target.lng)) {
      map.flyTo([target.lat, target.lng], Math.max(map.getZoom(), 18), { duration: .4 });
    }
    setSelectedHouse(target, { marker: true, remember: false });
  }

  function invalidateReverseRequests() {
    reverseRequestId += 1;
  }

  // Skeleton meteen bij de tik neerzetten, voordat er iets is opgehaald.
  function showLoadingSkeleton() {
    selectedHouse = null;
    wozData = null;
    rentalHint = null;
    // Alles wat nog onderweg is voor het vorige pand ongeldig maken, zodat een
    // traag antwoord het adres van de nieuwe tik nooit kan overschrijven.
    labelRequestId += 1;
    rentalRequestId += 1;
    neighbourRequestId += 1;
    wozRequestId += 1;
    neighbourKey = '';
    neighbourList = [];
    renderInsights();
    renderPitch();
    renderDoorStatus();
    clearWozSlot();
    neighbourIndex = -1;
    updateNavButtons();
    wozButton.disabled = true;
    copyButton.disabled = true;
    emptyState.hidden = true;
    streetHeading.textContent = 'Adres zoeken…';
    metaLocation.textContent = 'Adres en energielabel worden opgehaald';
    updateYear('');
    showLabel('…', 'label-loading', 'Energielabel ophalen');
  }

  function noAddressResult(message, buildingYear = '') {
    streetHeading.textContent = 'Geen adres gevonden';
    metaLocation.textContent = 'Tik op een ander gebouw';
    emptyState.textContent = message || 'Geen adres hier gevonden. Tik op een ander gebouw.';
    emptyState.hidden = false;
    updateYear(buildingYear);
    showLabel('Geen label', 'label-none', 'Geen energielabel beschikbaar');
    showToast('Geen adres op deze plek gevonden.');
  }

  // Geometrische point-in-ring test (lon = x, lat = y).
  function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let index = 0, next = ring.length - 1; index < ring.length; next = index, index += 1) {
      const first = ring[index];
      const second = ring[next];
      const xi = Number(first[0]);
      const yi = Number(first[1]);
      const xj = Number(second[0]);
      const yj = Number(second[1]);
      if (((yi > lat) !== (yj > lat)) && (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  function coordinatesInside(feature, lat, lng) {
    const geometry = feature && feature.geometry;
    if (!geometry || !geometry.coordinates) return false;
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
    return polygons.some((rings) => {
      if (!rings || !rings.length) return false;
      const outer = rings[0];
      if (!outer || !pointInRing(lng, lat, outer)) return false;
      // Gaten (binnenringen) tellen niet mee als "binnen het pand".
      return !(rings.slice(1).some((hole) => hole && pointInRing(lng, lat, hole)));
    });
  }

  function featureBounds(feature) {
    const geometry = feature && feature.geometry;
    if (!geometry || !geometry.coordinates) return null;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    const walk = (coords) => {
      if (!Array.isArray(coords)) return;
      if (typeof coords[0] === 'number') {
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        return;
      }
      coords.forEach(walk);
    };
    walk(geometry.coordinates);
    if (!Number.isFinite(minLat) || !Number.isFinite(minLng)) return null;
    return { minLat, maxLat, minLng, maxLng };
  }

  // Exacte pand↔adres-koppeling: vraag verblijfsobjecten van dít pand op via de
  // BAG WFS en filter op pandidentificatie. Nooit zomaar het dichtstbijzijnde
  // adrespunt pakken: die ligt op erfgrenzen vaak bij de buurwoning.
  async function addressForPand(pandId, feature, signal) {
    if (!pandId) return null;
    const bounds = featureBounds(feature);
    if (!bounds) return null;
    const pad = 0.0004;
    const bbox = [bounds.minLat - pad, bounds.minLng - pad, bounds.maxLat + pad, bounds.maxLng + pad].join(',') + ',EPSG:4326';
    const params = new URLSearchParams({
      service: 'WFS', version: '2.0.0', request: 'GetFeature', typeName: 'bag:verblijfsobject',
      outputFormat: 'application/json', srsName: 'EPSG:4326', bbox, count: '200'
    });
    const response = await fetch(BAG_WFS + '?' + params.toString(), { headers: { Accept: 'application/json' }, signal });
    if (!response.ok) throw new Error('BAG WFS ' + response.status);
    const data = await response.json();
    const all = data && Array.isArray(data.features) ? data.features : [];
    // Strikt filteren op het aangeklikte pand: nooit het adres van de buren.
    const features = all.filter((item) => String(item?.properties?.pandidentificatie || '').trim() === pandId);
    if (!features.length) return null;
    // Alleen woonfuncties tellen mee als klikbaar huisadres.
    const usable = features.filter((item) => {
      const props = item?.properties || {};
      const doel = String(props.gebruiksdoel || '').toLowerCase();
      return !doel || doel.includes('woonfunctie');
    });
    const pool = usable.length ? usable : features;
    // Bij meerdere verblijfsobjecten in één pand: het adrespunt strikt binnen de
    // polygoon wint (of het dichtst bij het zwaartepunt), nooit bij de tikrand.
    const center = polygonCenter(feature, { getBounds: () => L.latLngBounds([[0, 0], [0, 0]]) });
    const ranked = pool.map((item, index) => {
      const props = item?.properties || {};
      const coords = item?.geometry?.coordinates;
      const point = Array.isArray(coords) && coords.length >= 2 ? { lng: Number(coords[0]), lat: Number(coords[1]) } : null;
      const inside = point ? coordinatesInside(feature, point.lat, point.lng) : false;
      const distance = point
        ? Math.abs(point.lat - center.lat) + Math.abs(point.lng - center.lng)
        : Number.POSITIVE_INFINITY;
      return { item, inside, distance, index };
    }).sort((a, b) => ((b.inside ? 1 : 0) - (a.inside ? 1 : 0)) || (a.distance - b.distance) || (a.index - b.index));
    const bestItem = ranked[0]?.item;
    const best = bestItem?.properties;
    if (!best) return null;
    const coords = bestItem?.geometry?.coordinates;
    return {
      straatnaam: best.openbare_ruimte || '',
      huisnummer: best.huisnummer ?? '',
      huisletter: best.huisletter || '',
      huisnummertoevoeging: best.toevoeging || '',
      postcode: best.postcode || '',
      woonplaatsnaam: best.woonplaats || '',
      gebruiksdoel: best.gebruiksdoel || '',
      oppervlakte: best.oppervlakte || best.oppervlakte_m2 || best.oppervlakte_vbo || '',
      pandidentificatie: best.pandidentificatie || pandId,
      centroide_ll: Array.isArray(coords) && coords.length >= 2 ? 'POINT(' + Number(coords[0]) + ' ' + Number(coords[1]) + ')' : ''
    };
  }

  function pendingAddress() {
    if (addressController) { addressController.abort(); addressController = null; }
    addressController = new AbortController();
    reverseRequestId += 1;
    showLoadingSkeleton();
    return reverseRequestId;
  }

  function isCurrentReverse(requestId) {
    return requestId === reverseRequestId;
  }

  async function reverseGeocode(lat, lng, buildingYear = '') {
    const requestId = pendingAddress();
    const signal = addressController ? addressController.signal : undefined;
    try {
      const params = new URLSearchParams({ lat: String(lat), lon: String(lng), type: 'adres', fl: '*', rows: '1' });
      const response = await fetch(PDOK + '/reverse?' + params.toString(), { headers: { Accept: 'application/json' }, signal });
      if (!response.ok) throw new Error('PDOK ' + response.status);
      const data = await response.json();
      if (!isCurrentReverse(requestId)) return;
      const doc = data && data.response && data.response.docs && data.response.docs[0];
      if (!doc) {
        noAddressResult('Geen adres hier gevonden. Tik op een ander gebouw.', buildingYear);
        return;
      }
      const house = normalizeHouse(doc, lat, lng, buildingYear);
      searchInput.value = doc.weergavenaam || fullAddress(house);
      clearSearchButton.classList.add('visible');
      setSelectedHouse(house);
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (!isCurrentReverse(requestId)) return;
      streetHeading.textContent = 'Adres niet gevonden';
      metaLocation.textContent = 'Controleer je internetverbinding';
      emptyState.textContent = 'Adres niet opgehaald. Controleer je verbinding of kies een ander huis.';
      emptyState.hidden = false;
      updateYear(buildingYear);
      showLabel('Geen label', 'label-none', 'Adres niet beschikbaar');
      showToast('Adres niet gevonden. Controleer je internetverbinding.');
    }
  }

  // Het verblijfsobject levert het juiste adres, maar geen gemeente, buurt of
  // nummeraanduiding. Die halen we exact op via hetzelfde adres.
  async function enrichHouse(house, signal) {
    if (!house.postcode || !house.number) return house;
    const params = new URLSearchParams();
    params.append('q', [house.postcode, String(house.number) + house.letter].join(' '));
    params.append('fq', 'type:adres');
    params.append('fl', '*');
    params.append('rows', '8');
    try {
      const response = await fetch(PDOK + '/free?' + params.toString(), { headers: { Accept: 'application/json' }, signal });
      if (!response.ok) return house;
      const data = await response.json();
      const docs = (data && data.response && Array.isArray(data.response.docs)) ? data.response.docs : [];
      const wantedPostcode = String(house.postcode).replace(/\s+/g, '').toUpperCase();
      const wantedNumber = String(house.number).trim();
      const wantedLetter = String(house.letter || '').trim().toUpperCase();
      const match = docs.find((doc) => String(doc.postcode || '').replace(/\s+/g, '').toUpperCase() === wantedPostcode
        && String(doc.huisnummer || doc.huis_nlt || '').trim() === wantedNumber
        && String(doc.huisletter || '').trim().toUpperCase() === wantedLetter);
      if (!match) return house;
      return {
        ...house,
        street: house.street || String(match.straatnaam || '').trim(),
        city: house.city || String(match.woonplaatsnaam || '').trim(),
        municipality: String(match.gemeentenaam || '').trim() || house.municipality,
        neighbourhood: String(match.buurtnaam || '').trim(),
        neighbourhoodCode: String(match.buurtcode || '').trim(),
        nummeraanduidingId: String(match.nummeraanduiding_id || match.nummeraanduidingId || '').trim(),
        usage: house.usage || String(match.gebruiksdoel || '').trim()
      };
    } catch (_) {
      return house;
    }
  }

  async function reverseGeocodeForBuilding(feature, layer, lat, lng) {
    const requestId = pendingAddress();
    const signal = addressController ? addressController.signal : undefined;
    const pandId = String(feature?.properties?.identificatie || '').trim();
    const year = feature?.properties?.bouwjaar ? String(feature.properties.bouwjaar) : '';
    const center = { lat, lng };
    try {
      const doc = await addressForPand(pandId, feature, signal);
      if (!isCurrentReverse(requestId)) return;
      if (!doc) {
        // Adres is niet aan dit pand te koppelen: markering weghalen,
        // zodat nooit een verkeerd huisnummer bij de oranje polygoon hoort.
        if (layer === selectedBuildingLayer) resetSelectedBuilding();
        noAddressResult('Geen verblijfsobject in dit pand gevonden. Tik op een ander gebouw.', year);
        return;
      }
      const point = parsePoint(doc.centroide_ll);
      let house = normalizeHouse(doc, point ? point.lat : center.lat, point ? point.lng : center.lng, year);
      if (!house.street || !house.city || !house.municipality) {
        house = await enrichHouse(house, signal);
        if (!isCurrentReverse(requestId)) return;
      }
      searchInput.value = fullAddress(house);
      clearSearchButton.classList.add('visible');
      setSelectedHouse(house);
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (!isCurrentReverse(requestId)) return;
      if (layer === selectedBuildingLayer) resetSelectedBuilding();
      streetHeading.textContent = 'Adres niet gevonden';
      metaLocation.textContent = 'Controleer je internetverbinding';
      emptyState.textContent = 'Adres niet opgehaald. Controleer je verbinding of kies een ander huis.';
      emptyState.hidden = false;
      updateYear(year);
      showLabel('Geen label', 'label-none', 'Adres niet beschikbaar');
      showToast('Adres niet gevonden. Controleer je internetverbinding.');
    }
  }

  function polygonCenter(feature, layer) {
    const geometry = feature && feature.geometry;
    if (!geometry || !geometry.coordinates) return layer.getBounds().getCenter();
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
    let largest = null;
    let largestArea = 0;
    polygons.forEach((polygon) => {
      const ring = polygon[0];
      if (!ring || ring.length < 3) return;
      let twiceArea = 0;
      let centerX = 0;
      let centerY = 0;
      for (let index = 0; index < ring.length; index += 1) {
        const current = ring[index];
        const next = ring[(index + 1) % ring.length];
        const cross = current[0] * next[1] - next[0] * current[1];
        twiceArea += cross;
        centerX += (current[0] + next[0]) * cross;
        centerY += (current[1] + next[1]) * cross;
      }
      if (!twiceArea) return;
      const area = Math.abs(twiceArea / 2);
      if (area > largestArea) {
        largestArea = area;
        largest = [centerX / (3 * twiceArea), centerY / (3 * twiceArea)];
      }
    });
    return largest ? L.latLng(largest[1], largest[0]) : layer.getBounds().getCenter();
  }

  function selectBuilding(feature, layer) {
    mapInteracted = true;
    invalidateReverseRequests();
    resetSelectedBuilding();
    // Oranje markering meteen op het aangeklikte pand zetten: de polygoon en het
    // getoonde huisnummer komen daardoor altijd uit hetzelfde BAG-pand.
    selectedBuildingLayer = layer;
    layer.setStyle({ fillColor: '#F59E0B', fillOpacity: 0.92, color: '#9A4D00', weight: 2.5 });
    layer.bringToFront();
    if (addressMarker) { map.removeLayer(addressMarker); addressMarker = null; }
    // Zoeken vanuit het zwaartepunt van het pand, niet vanaf de tikrand.
    const center = polygonCenter(feature, layer);
    reverseGeocodeForBuilding(feature, layer, center.lat, center.lng);
  }

  // Welk BAG-pand ligt onder dit punt? Zo telt een tik naast de rand ook goed.
  function buildingAt(latlng) {
    if (!buildingLayer || map.getZoom() < BUILDING_ZOOM_MIN) return null;
    let found = null;
    buildingLayer.eachLayer((layer) => {
      if (found) return;
      if (coordinatesInside(layer.feature, latlng.lat, latlng.lng)) found = layer;
    });
    return found;
  }

  const buildingLayer = L.geoJSON(null, {
    style: (feature) => styleForFeature(feature),
    onEachFeature: (feature, layer) => {
      layer.on('click', (event) => {
        L.DomEvent.stopPropagation(event);
        selectBuilding(feature, layer);
      });
    }
  }).addTo(map);

  // Woonplaatsen voor het kansrijke-regio-overzicht (alleen op regionaal zoomniveau).
  const regionLayer = L.geoJSON(null, {
    style: (feature) => regionStyle(feature),
    onEachFeature: (feature, layer) => {
      layer.on('click', (event) => {
        L.DomEvent.stopPropagation(event);
        selectRegionLayer(layer);
      });
    }
  });

  function scheduleBuildingsLoad() {
    window.clearTimeout(buildingTimer);
    if (map.getZoom() < BUILDING_ZOOM_MIN) {
      if (buildingController) { buildingController.abort(); buildingController = null; }
      buildingLayer.clearLayers();
      selectedBuildingLayer = null;
      return;
    }
    buildingTimer = window.setTimeout(loadBuildings, 280);
  }

  async function loadBuildings() {
    if (map.getZoom() < 16) return;
    if (buildingController) buildingController.abort();
    buildingController = new AbortController();
    const controller = buildingController;
    const bounds = map.getBounds();
    const bbox = [bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()].join(',') + ',EPSG:4326';
    const params = new URLSearchParams({
      service: 'WFS', version: '2.0.0', request: 'GetFeature', typeName: 'bag:pand',
      outputFormat: 'application/json', srsName: 'EPSG:4326', bbox, count: '2500'
    });
    try {
      const response = await fetch(BAG_WFS + '?' + params.toString(), { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('BAG WFS ' + response.status);
      const data = await response.json();
      if (controller !== buildingController) return;
      buildingLayer.clearLayers();
      selectedBuildingLayer = null;
      if (data && Array.isArray(data.features)) buildingLayer.addData(data);
      // De labels starten pas nadat de panden op de kaart staan.
      scheduleVisibleLabels();
    } catch (error) {
      if (error.name !== 'AbortError' && controller === buildingController) showToast('Gebouwen laden lukt nu niet.');
    }
  }

  map.on('moveend zoomend', scheduleBuildingsLoad);
  map.on('dragstart zoomstart', () => { mapInteracted = true; });
  map.on('click', (event) => {
    mapInteracted = true;
    // Tik je op een pand, behandel het als een klik op dat pand: dezelfde
    // pand→adres-koppeling, en de oranje markering op precies dat pand.
    const hit = buildingAt(event.latlng);
    if (hit) {
      selectBuilding(hit.feature, hit);
      return;
    }
    invalidateReverseRequests();
    resetSelectedBuilding();
    const lat = event.latlng.lat;
    const lng = event.latlng.lng;
    const point = [lat, lng];
    if (addressMarker) addressMarker.setLatLng(point);
    else addressMarker = L.marker(point, {
      icon: L.divIcon({ className: 'address-marker-wrap', html: '<div class="address-pin" aria-hidden="true"></div>', iconSize: [28, 36], iconAnchor: [14, 34] }),
      keyboard: false
    }).addTo(map);
    reverseGeocode(lat, lng);
  });

  function showSearchStatus(message) {
    suggestions.replaceChildren();
    const status = document.createElement('div');
    status.className = 'search-status';
    status.textContent = message;
    suggestions.appendChild(status);
    suggestions.classList.add('open');
  }

  function renderSuggestions(docs) {
    suggestions.replaceChildren();
    selectedSuggestion = -1;
    if (!docs.length) { showSearchStatus('Geen adressen gevonden.'); return; }
    docs.forEach((doc, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'suggestion';
      button.setAttribute('role', 'option');
      button.dataset.index = String(index);
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('fill', 'none');
      icon.setAttribute('class', 'suggestion-pin');
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.5" stroke="currentColor" stroke-width="2"/>';
      const copy = document.createElement('span');
      copy.className = 'suggestion-copy';
      const title = document.createElement('span');
      title.className = 'suggestion-title';
      const house = normalizeHouse(doc);
      title.textContent = streetLine(house) || doc.weergavenaam || 'Adres';
      const subtitle = document.createElement('span');
      subtitle.className = 'suggestion-subtitle';
      subtitle.textContent = [doc.postcode, doc.woonplaatsnaam].filter(Boolean).join(' ');
      copy.append(title, subtitle);
      button.append(icon, copy);
      button.addEventListener('click', () => selectSearchResult(doc));
      suggestions.appendChild(button);
    });
    suggestions.classList.add('open');
  }

  async function searchAddresses(query) {
    if (searchController) searchController.abort();
    searchController = new AbortController();
    const controller = searchController;
    showSearchStatus('Adressen zoeken…');
    try {
      const params = new URLSearchParams({ q: query, fq: 'type:adres', fl: '*', rows: '5' });
      const response = await fetch(PDOK + '/free?' + params.toString(), { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('PDOK ' + response.status);
      const data = await response.json();
      if (controller === searchController) renderSuggestions((data && data.response && data.response.docs) || []);
    } catch (error) {
      if (error.name !== 'AbortError' && controller === searchController) showSearchStatus('Zoeken lukt nu niet. Probeer het opnieuw.');
    }
  }

  function selectSearchResult(doc) {
    mapInteracted = true;
    invalidateReverseRequests();
    hideSuggestions();
    resetSelectedBuilding();
    const point = parsePoint(doc.geometrie_ll || doc.centroide_ll);
    if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
      showToast('De locatie van dit adres is niet beschikbaar.');
      return;
    }
    searchInput.value = doc.weergavenaam || '';
    clearSearchButton.classList.add('visible');
    const house = normalizeHouse(doc, point.lat, point.lng);
    map.flyTo([point.lat, point.lng], 18, { duration: .5 });
    setSelectedHouse(house, { marker: true });
  }

  searchInput.addEventListener('input', () => {
    const query = searchInput.value.trim();
    clearSearchButton.classList.toggle('visible', query.length > 0);
    window.clearTimeout(searchTimer);
    if (query.length < 3) { hideSuggestions(); return; }
    searchTimer = window.setTimeout(() => searchAddresses(query), 260);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (!suggestions.classList.contains('open')) return;
    const options = Array.from(suggestions.querySelectorAll('.suggestion'));
    if (event.key === 'ArrowDown' && options.length) {
      event.preventDefault();
      selectedSuggestion = (selectedSuggestion + 1) % options.length;
    } else if (event.key === 'ArrowUp' && options.length) {
      event.preventDefault();
      selectedSuggestion = (selectedSuggestion - 1 + options.length) % options.length;
    } else if (event.key === 'Enter' && selectedSuggestion >= 0) {
      event.preventDefault();
      options[selectedSuggestion].click();
    } else if (event.key === 'Escape') hideSuggestions();
    options.forEach((option, index) => option.classList.toggle('selected', index === selectedSuggestion));
  });
  clearSearchButton.addEventListener('click', () => {
    searchInput.value = '';
    clearSearchButton.classList.remove('visible');
    hideSuggestions();
    searchInput.focus();
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.search-area')) hideSuggestions();
  });

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const temporary = document.createElement('textarea');
        temporary.value = text;
        temporary.setAttribute('readonly', '');
        temporary.style.position = 'fixed';
        temporary.style.opacity = '0';
        document.body.appendChild(temporary);
        temporary.select();
        const copied = document.execCommand('copy');
        temporary.remove();
        if (!copied) throw new Error('Kopiëren mislukt');
      }
      return true;
    } catch (_) { return false; }
  }

  copyButton.addEventListener('click', async () => {
    if (!selectedHouse || copyButton.disabled) return;
    const address = fullAddress(selectedHouse);
    const copied = await copyText(address);
    if (!copied) {
      showToast('Kopiëren lukte niet. Selecteer het adres handmatig.');
      return;
    }
    copyLabel.textContent = 'Gekopieerd ✓';
    window.clearTimeout(copyResetTimer);
    copyResetTimer = window.setTimeout(() => { copyLabel.textContent = 'Kopieer adres'; }, 1800);
    showToast('Adres gekopieerd naar klembord');
  });
  wozButton.addEventListener('click', async () => {
    if (!selectedHouse || wozButton.disabled) return;
    const address = fullAddress(selectedHouse);
    const copied = await copyText(address);
    showToast(copied ? 'Adres gekopieerd — WOZ-loket opent' : 'Kopiëren lukte niet. Typ het adres over in het loket.');
    window.open(WOZ_URL, '_blank', 'noopener,noreferrer');
  });
  prevButton.addEventListener('click', () => goToNeighbour(-1));
  nextButton.addEventListener('click', () => goToNeighbour(1));

  function apiErrorText(body) {
    const text = String(body || '').trim();
    if (!text) return 'EP-Online gaf geen fouttekst terug.';
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === 'string') return parsed;
      const message = parsed.error || parsed.Error || parsed.message || parsed.Message || parsed.detail || parsed.title;
      return typeof message === 'string' ? message : text;
    } catch (_) { return text; }
  }

  function showApiError(status, message) {
    const badge = 'API fout: ' + status;
    const detail = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 150);
    showLabel(badge, 'label-error', detail || badge);
    showToast(detail ? badge + ' — ' + detail : badge);
  }

  function buildYearFromRecord(record) {
    const value = record && (record.Bouwjaar || record.bouwjaar || record.bouwJaar);
    const match = String(value || '').match(/\b(?:18|19|20)\d{2}\b/);
    return match ? match[0] : '';
  }

  async function loadEnergyLabel(house) {
    const requestId = ++labelRequestId;
    showLabel('…', 'label-loading', 'Energielabel ophalen');
    try {
      const params = new URLSearchParams({ postcode: house.postcode.replace(/\s+/g, ''), huisnummer: house.number });
      const headers = { Accept: 'application/json' };
      let key = '';
      try { key = localStorage.getItem(EP_KEY) || ''; } catch (_) { /* opslag kan uitgeschakeld zijn */ }
      if (key) headers['X-EP-Online-Key'] = key;
      const response = await fetch('/api/energielabel?' + params.toString(), { headers, cache: 'no-store' });
      noteAuthStatus(response);
      const responseText = await response.text();
      if (requestId !== labelRequestId) return;

      if (response.status === 404) {
        updateYear(house.buildingYear);
        cacheLabel(house, '');
        renderInsights();
        showLabel('Geen label', 'label-none', 'EP-Online heeft geen label voor dit adres gevonden');
        return;
      }
      if (!response.ok) {
        showApiError(response.status, apiErrorText(responseText));
        return;
      }

      let data;
      try { data = JSON.parse(responseText); }
      catch (_) {
        showApiError(response.status, 'EP-Online gaf geen geldige JSON terug. ' + responseText);
        return;
      }
      if (Array.isArray(data) && data.length === 0) {
        updateYear(house.buildingYear);
        cacheLabel(house, '');
        renderInsights();
        showLabel('Geen label', 'label-none', 'EP-Online gaf een lege lijst terug');
        return;
      }

      const record = Array.isArray(data) ? data[0] : data;
      const energyLabel = record?.Energieklasse || record?.energieklasse || record?.label || null;
      const validUntil = record?.Geldig_tot || record?.geldig_tot || null;
      const label = energyLabel === null ? '' : String(energyLabel).trim().toUpperCase();
      if (!record || !label || !/^(?:A\+{0,4}|[B-G])$/.test(label)) {
        showApiError(response.status, 'EP-Online-antwoord bevat geen herkenbaar energielabel.');
        return;
      }

      if (!house.buildingYear) house.buildingYear = buildYearFromRecord(record);
      updateYear(house.buildingYear, validUntil);
      const className = label.startsWith('A') || label === 'B' ? 'label-' + label[0].toLowerCase() : 'label-' + label.toLowerCase();
      const validity = validUntil ? ' · geldig t/m ' + cleanDate(validUntil) : '';
      cacheLabel(house, label);
      renderInsights();
      showLabel(label, className, 'Energielabel ' + label + validity + ' via RVO EP-Online');
    } catch (error) {
      if (requestId !== labelRequestId) return;
      showApiError(error.status || 'netwerk', error.message || 'EP-Online is niet bereikbaar.');
    }
  }

  function formatEuro(amount) {
    return new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(amount);
  }

  function cleanDate(value) {
    const text = String(value || '').trim();
    const iso = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) return iso[3].padStart(2, '0') + '-' + iso[2].padStart(2, '0') + '-' + iso[1];
    return text;
  }

  function cacheLabel(house, label) {
    if (!house.postcode || !house.number) return;
    const key = labelKey(house.postcode, house.number);
    const entry = { label: label || '', time: Date.now(), city: String(house.city || '') };
    labelCache.set(key, entry);
    // Het aangeklikte pand meteen dezelfde kleur geven in de energielabel-kaart.
    if (selectedBuildingLayer) {
      const geoKey = featureCenterKey(selectedBuildingLayer.feature);
      if (geoKey) buildingLabels.set(geoKey, entry);
    }
    localCountsCache = null;
    persistLabelCache();
    refreshMapStyles();
  }

  function currentLabel() {
    if (selectedHouse && selectedHouse.postcode) {
      return labelCache.get(selectedHouse.postcode.replace(/\s+/g, '') + '|' + selectedHouse.number)?.label || '';
    }
    return '';
  }

  function addBadge(text, className, title, onClick) {
    const badge = document.createElement(onClick ? 'button' : 'span');
    if (onClick) badge.type = 'button';
    badge.className = 'insight-badge ' + className;
    badge.textContent = text;
    if (title) badge.title = title;
    if (onClick) badge.addEventListener('click', onClick);
    insightBadges.appendChild(badge);
  }

  function ruleDetail(rule) {
    const max = formatEuro(Number(rule.max_woz_2024) || 0);
    const green = (rule.green_labels || []).join(', ') || 'geen';
    const yellow = (rule.yellow_labels || []).join(', ') || 'geen';
    const red = (rule.red_labels || []).join(', ') || 'geen';
    const custom = (rule.custom_rules || []).filter((entry) => entry.enabled !== false && entry.conditions?.length)
      .map((entry) => entry.name + ': ' + entry.conditions.map((condition) => condition.variable + ' ' + condition.operator + ' ' + condition.value).join(' EN ')
        + ' → anders ' + (entry.fallback_status === 'red' ? 'rood' : 'geel'));
    return `${rule.gemeentenaam}: WOZ ≤ ${max} (overschrijding ${rule.max_woz_action === 'yellow' ? 'geel' : 'rood'}). Groen: ${green}. Geel: ${yellow}. Rood: ${red}.${custom.length ? ' Maatwerk: ' + custom.join(' · ') : ''}`;
  }

  function openRules(initialName) {
    if (!serverRules.length) return;
    let active = serverRules.find((rule) => rule.gemeentenaam.toLowerCase() === String(initialName || '').trim().toLowerCase()) || serverRules[0];
    rulesTabs.replaceChildren();
    const render = () => {
      rulesBody.textContent = ruleDetail(active);
      Array.from(rulesTabs.children).forEach((tab) => {
        const isActive = tab.dataset.name === active.gemeentenaam;
        tab.classList.toggle('active', isActive);
        tab.setAttribute('aria-selected', String(isActive));
      });
    };
    serverRules.forEach((rule) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'rules-tab';
      tab.dataset.name = rule.gemeentenaam;
      tab.textContent = rule.gemeentenaam;
      tab.setAttribute('role', 'tab');
      tab.addEventListener('click', () => { active = rule; render(); });
      rulesTabs.appendChild(tab);
    });
    render();
    if (typeof rulesDialog.showModal === 'function') rulesDialog.showModal();
    else rulesDialog.setAttribute('open', '');
  }

  document.getElementById('close-rules').addEventListener('click', () => {
    if (typeof rulesDialog.close === 'function' && rulesDialog.open) rulesDialog.close();
    else rulesDialog.removeAttribute('open');
  });
  rulesDialog.addEventListener('click', (event) => {
    if (event.target === rulesDialog) {
      if (typeof rulesDialog.close === 'function' && rulesDialog.open) rulesDialog.close();
      else rulesDialog.removeAttribute('open');
    }
  });

  function customConditionMatches(condition, house, label, woz) {
    const variable = String(condition.variable || '');
    const raw = variable === 'woz' ? woz
      : variable === 'bouwjaar' ? house.buildingYear
        : variable === 'label' ? label
          : variable === 'oppervlakte' ? house.area
            : variable === 'woningtype' ? String(house.usage || '') : null;
    const expected = condition.value;
    const numeric = ['woz', 'bouwjaar', 'oppervlakte'].includes(variable);
    const labelRank = (value) => {
      const match = String(value || '').trim().toUpperCase().match(/^([A-G])(\+{0,4})?$/);
      if (!match) return NaN;
      const grade = 'ABCDEFG'.indexOf(match[1]) + 1;
      return Math.max(0.5, grade - (match[2] || '').length * 0.25);
    };
    const comparable = (value) => {
      if (numeric) return value === null || value === undefined || String(value).trim() === '' ? NaN : Number(value);
      if (variable === 'label') return labelRank(value);
      return String(value || '').trim().toLowerCase();
    };
    const actual = comparable(raw);
    const wanted = comparable(expected);
    if (condition.operator === 'lt') return Number.isFinite(actual) && Number.isFinite(wanted) && actual < wanted;
    if (condition.operator === 'gt') return Number.isFinite(actual) && Number.isFinite(wanted) && actual > wanted;
    if (condition.operator === 'eq') {
      return numeric || variable === 'label'
        ? Number.isFinite(actual) && Number.isFinite(wanted) && actual === wanted
        : actual !== '' && actual === wanted;
    }
    if (condition.operator === 'in') {
      const values = String(expected || '').split(/[;,]/).map((value) => comparable(value)).filter((value) => value !== '' && value !== null);
      return values.some((value) => numeric || variable === 'label'
        ? Number.isFinite(actual) && Number.isFinite(value) && actual === value
        : actual === value);
    }
    return false;
  }

  function evaluateMunicipalStatus(rule, house, label, woz) {
    const severity = { gray: -1, green: 0, yellow: 1, red: 2 };
    let color = 'gray';
    let status = 'Check gemeenteregels';
    const max = Number(rule.max_woz_2024);
    const greens = (rule.green_labels || []).map((value) => String(value).toUpperCase());
    const yellows = (rule.yellow_labels || []).map((value) => String(value).toUpperCase());
    const reds = (rule.red_labels || []).map((value) => String(value).toUpperCase());
    if (Number.isFinite(woz) && Number.isFinite(max) && woz > max) {
      color = rule.max_woz_action === 'yellow' ? 'yellow' : 'red';
      status = color === 'yellow'
        ? 'Let op: WOZ boven ' + formatEuro(max)
        : 'Afgewezen: WOZ boven ' + formatEuro(max);
    }
    if (label && reds.includes(label) && severity.red > severity[color]) {
      color = 'red';
      status = 'Afgewezen: energielabel uitgesloten';
    } else if (label && yellows.includes(label) && severity.yellow > severity[color]) {
      color = 'yellow';
      status = 'Let op: Check 2 slecht geïsoleerde bouwdelen';
    } else if (label && greens.includes(label) && severity.green > severity[color]) {
      color = 'green';
      status = 'Subsidie kansrijk';
    }
    (rule.custom_rules || []).forEach((custom) => {
      if (custom.enabled === false || !Array.isArray(custom.conditions) || !custom.conditions.length) return;
      const passed = custom.conditions.every((condition) => customConditionMatches(condition, house, label, woz));
      const outcome = passed ? 'green' : (custom.fallback_status === 'red' ? 'red' : 'yellow');
      if (severity[outcome] > severity[color]) {
        color = outcome;
        status = passed ? 'Groen: ' + custom.name : (outcome === 'red' ? 'Afgewezen: ' + custom.name : 'Geel: ' + custom.name);
      }
    });
    return { color, status };
  }

  function renderInsights() {
    insightBadges.replaceChildren();
    renderPitch();
    const traffic = document.getElementById('traffic-status');
    const dot = document.getElementById('traffic-dot');
    const text = document.getElementById('traffic-text');
    traffic.hidden = true;
    const house = selectedHouse;
    if (!house) return;
    const woz = wozAmount(wozData?.woz2024);
    const name = String(house.municipality || house.city || '').trim();
    const rule = serverRules.find((entry) => entry.gemeentenaam.trim().toLowerCase() === name.toLowerCase());
    const showRules = () => openRules(name);
    if (rule) {
      const result = evaluateMunicipalStatus(rule, house, currentLabel().toUpperCase(), woz);
      dot.className = 'traffic-dot dot-' + result.color;
      text.textContent = result.status;
      traffic.hidden = false;
      document.getElementById('traffic-button').onclick = showRules;
    } else {
      addBadge('Check gemeenteregels', 'badge-gray', name || 'Gemeente onbekend', showRules);
    }
    if (rentalHint) addBadge(rentalHint.text, 'badge-amber', rentalHint.title);
  }

  let regionStatsRequestId = 0;

  async function loadAllRules() {
    try {
      const response = await fetch('/api/rules', { cache: 'no-store' });
      noteAuthStatus(response);
      if (!response.ok) return;
      const data = await response.json();
      serverRules = (data.rules || []).map((rule) => ({
        gemeentenaam: rule.gemeentenaam,
        max_woz_2024: rule.max_woz_2024,
        max_woz_action: rule.max_woz_action || 'red',
        green_labels: rule.green_labels || [],
        yellow_labels: rule.yellow_labels || [],
        red_labels: rule.red_labels || [],
        custom_rules: rule.custom_rules || []
      }));
      renderInsights();
      if (heatMode === MODE_STOPLIGHT) { refreshMapStyles(); renderLegend(); }
    } catch (_) { /* offline */ }
  }

  window.addEventListener('huischeck:session', (event) => {
    sessionUser = event.detail.user;
    regionStatsRequestId += 1;
    regionStatsLoading = false;
    if (sessionUser) {
      loadAllRules();
      regionStats = new Map();
      loadRegionStats();
    } else {
      serverRules = [];
      regionStats = new Map();
    }
    renderInsights();
  });

  window.addEventListener('huischeck:planning-changed', () => loadRegionStats(true));

  // Vanuit het Managerportaal: woonplaats op de kaart tonen.
  window.addEventListener('huischeck:focus-region', (event) => {
    focusRegion(event.detail?.name || '');
  });

  function rentalKey(house) {
    return (house.neighbourhoodCode || [house.postcode.slice(0, 4), house.city].join('|')).toLowerCase();
  }

  function rentalFromCbs(data, code) {
    const rows = data?.value || [];
    const match = rows.find((row) => String(row.Codering_3 || '').toUpperCase() === code.toUpperCase());
    if (!match) return null;
    const rent = Number(match.HuurwoningenTotaal_42);
    const corp = Number(match.InBezitWoningcorporatie_43);
    if (!Number.isFinite(rent) || rent < 45) return null;
    return {
      text: 'Let op: Mogelijk huurwoning',
      title: 'CBS: ' + rent + '% huurwoningen in deze buurt' + (Number.isFinite(corp) ? ', ' + corp + '% woningcorporatie' : '')
    };
  }

  function rentalFromBuilding(house) {
    const usage = String(house.usage || '').toLowerCase();
    if (usage.includes('vereniging') || usage.includes('woon') === false) return null;
    const code = rentalKey(house);
    return rentalCache.get(code) || null;
  }

  async function loadRentalHint(house) {
    const requestId = ++rentalRequestId;
    rentalHint = null;
    renderInsights();
    const code = rentalKey(house);
    if (!code) return;
    if (rentalCache.has(code)) {
      rentalHint = rentalCache.get(code);
      renderInsights();
      return;
    }
    try {
      const params = new URLSearchParams({
        $filter: "SoortRegio_2 eq 'Buurt' and Codering_3 eq '" + code.replace(/'/g, '') + "'",
        $select: 'Codering_3,HuurwoningenTotaal_42,InBezitWoningcorporatie_43',
        $top: '1'
      });
      const response = await fetch(CBS + '/TypedDataSet?' + params.toString(), { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!response.ok) throw new Error('CBS ' + response.status);
      const data = await response.json();
      const hint = rentalFromCbs(data, code);
      rentalCache.set(code, hint);
      if (requestId !== rentalRequestId) return;
      rentalHint = hint || rentalFromBuilding(house);
      renderInsights();
    } catch (_) {
      if (requestId !== rentalRequestId) return;
      rentalHint = rentalFromBuilding(house);
      renderInsights();
    }
  }

  function buildingEntry(feature) {
    const geoKey = featureCenterKey(feature);
    const house = normalizeHouse(feature?.properties || {});
    const addressEntry = house.postcode && house.number ? labelCache.get(labelKey(house.postcode, house.number)) : null;
    return { geoKey, entry: buildingLabels.get(geoKey) || addressEntry };
  }

  function baseStyleForFeature(feature) {
    if (heatMode === MODE_STOPLIGHT) return stoplightStyleForFeature(feature);
    const base = { fillColor: '#9ca3af', fillOpacity: 0.72, color: '#6b7280', weight: 1.3, bubblingMouseEvents: false };
    const { geoKey, entry } = buildingEntry(feature);
    if (entry && entry.label) {
      const color = heatColor(entry.label);
      return { fillColor: color, fillOpacity: 0.88, color: color, weight: 1.3, bubblingMouseEvents: false };
    }
    if (entry) return base;
    if (geoKey && pendingLabels.has(geoKey)) {
      return { fillColor: '#93C5FD', fillOpacity: 0.8, color: '#6B9BC4', weight: 1.3, bubblingMouseEvents: false };
    }
    return base;
  }

  // Alleen kansrijk: groene subsidiepanden, of in labelmodus de labels E, F en G.
  function qualifiesForFocus(feature) {
    if (heatMode === MODE_STOPLIGHT) return stoplightStyleForFeature(feature) === STOPLIGHT_STYLES.green;
    const label = String(buildingEntry(feature).entry?.label || '').trim().toUpperCase();
    return /^[EFG]$/.test(label);
  }

  function styleForFeature(feature) {
    const style = baseStyleForFeature(feature);
    if (!onlyQualifying || qualifiesForFocus(feature)) return style;
    return { ...style, fillOpacity: 0.16, opacity: 0.3 };
  }

  // ---- Subsidie-stoplicht: elk pand op de regels van de actieve gemeente ----

  function ruleForMunicipality(name) {
    const key = String(name || '').trim().toLowerCase();
    if (!key) return null;
    return serverRules.find((rule) => String(rule.gemeentenaam || '').trim().toLowerCase() === key) || null;
  }

  function activeMunicipalityName() {
    return String(activeMunicipality || selectedHouse?.municipality || '').trim().toLowerCase();
  }

  function buildingHouseFor(feature) {
    const properties = feature?.properties || {};
    const year = Number(String(properties.bouwjaar || '').match(/\b(?:18|19|20)\d{2}\b/)?.[0]);
    const areaText = String(properties.oppervlakte || '').replace(/[^\d]/g, '');
    const area = Number(areaText);
    return {
      buildingYear: Number.isFinite(year) ? year : NaN,
      area: Number.isFinite(area) && area > 0 ? area : null,
      usage: String(properties.gebruiksdoel || properties.gebruik || '').trim(),
      postcode: '',
      number: '',
      nummeraanduidingId: String(properties.nummeraanduiding_id || properties.nummeraanduidingId || '').trim()
    };
  }

  function stoplightStyleForFeature(feature) {
    const rule = ruleForMunicipality(activeMunicipalityName());
    if (!rule) return STOPLIGHT_STYLES.gray;
    const geoKey = featureCenterKey(feature);
    const house = buildingHouseFor(feature);
    const addressEntry = house.postcode && house.number ? labelCache.get(labelKey(house.postcode, house.number)) : null;
    const entry = buildingLabels.get(geoKey) || addressEntry;
    const label = String(entry?.label || '').trim().toUpperCase();
    const sameAddress = house.nummeraanduidingId
      && String(selectedHouse?.nummeraanduidingId || '') === house.nummeraanduidingId;
    const selectedKey = selectedBuildingLayer?.feature ? featureCenterKey(selectedBuildingLayer.feature) : '';
    const sameBuilding = Boolean(selectedKey) && Boolean(geoKey) && selectedKey === geoKey;
    const woz = sameAddress || sameBuilding ? wozAmount(wozData?.woz2024) : NaN;
    const result = evaluateMunicipalStatus(rule, house, label, woz);
    return STOPLIGHT_STYLES[result.color] || STOPLIGHT_STYLES.gray;
  }

  // De gemeente van de regels volgt de gekozen woning of anders het midden van de kaart.
  function refreshActiveMunicipality() {
    if (heatMode !== MODE_STOPLIGHT) return;
    const selected = String(selectedHouse?.municipality || '').trim();
    if (selected) {
      if (activeMunicipality !== selected) {
        activeMunicipality = selected;
        refreshMapStyles();
        renderLegend();
      }
      return;
    }
    const requestId = ++municipalityRequestId;
    window.clearTimeout(municipalityTimer);
    municipalityTimer = window.setTimeout(async () => {
      const center = map.getCenter();
      const name = await reverseMunicipality(center.lat, center.lng);
      if (requestId !== municipalityRequestId) return;
      const next = String(name || '').trim();
      if (next === activeMunicipality) return;
      activeMunicipality = next;
      refreshMapStyles();
      renderLegend();
    }, 320);
  }

  function setHeatMode(mode, silent) {
    heatMode = mode === MODE_STOPLIGHT ? MODE_STOPLIGHT : MODE_LABEL;
    const labelActive = heatMode === MODE_LABEL;
    modeLabelButton.classList.toggle('active', labelActive);
    modeStoplightButton.classList.toggle('active', !labelActive);
    modeLabelButton.setAttribute('aria-selected', String(labelActive));
    modeStoplightButton.setAttribute('aria-selected', String(!labelActive));
    if (!silent) {
      renderLegend();
      refreshMapStyles();
      scheduleVisibleLabels();
      if (!labelActive) refreshActiveMunicipality();
      scheduleRegionLoad();
      showToast('Kaart: ' + MODE_NAMES[heatMode]);
      return;
    }
    renderLegend();
    refreshMapStyles();
    scheduleVisibleLabels();
    scheduleRegionLoad();
  }

  function refreshMapStyles() {
    if (!buildingLayer) return;
    buildingLayer.eachLayer((layer) => {
      if (layer !== selectedBuildingLayer) layer.setStyle(styleForFeature(layer.feature));
    });
  }

  function buildingKey(layer) {
    const center = layer.getBounds().getCenter();
    return center.lat.toFixed(6) + ',' + center.lng.toFixed(6);
  }

  const addressCache = new Map();

  async function addressForLayer(layer) {
    const pandId = String(layer.feature?.properties?.identificatie || '').trim();
    const key = pandId || buildingKey(layer);
    if (addressCache.has(key)) return addressCache.get(key);
    const center = layer.getBounds().getCenter();
    try {
      // Gebruik dezelfde exacte BAG-pandkoppeling als bij een tik op een pand.
      // Reverse-geocoding op het polygoonmidden kan anders een buuradres kiezen.
      const doc = await addressForPand(pandId, layer.feature, AbortSignal.timeout(10000));
      if (!doc) {
        addressCache.set(key, null);
        return null;
      }
      const point = parsePoint(doc.centroide_ll);
      const house = normalizeHouse(
        doc,
        point ? point.lat : center.lat,
        point ? point.lng : center.lng,
        layer.feature?.properties?.bouwjaar || ''
      );
      const result = house.postcode && house.number
        ? { postcode: house.postcode, number: house.number, city: house.city }
        : null;
      addressCache.set(key, result);
      return result;
    } catch (_) {
      // Onderscheid netwerkfout van geen BAG-adres, zodat de kaart later kan herproberen.
      return undefined;
    }
  }

  function visibleLayers() {
    if (!buildingLayer || map.getZoom() < BUILDING_ZOOM_MIN) return [];
    const bounds = map.getBounds().pad(0.05);
    const layers = [];
    buildingLayer.eachLayer((layer) => {
      if (bounds.contains(layer.getBounds().getCenter())) layers.push(layer);
    });
    return layers.slice(0, 80);
  }

  // Haalt het energielabel van één pand op en kleurt het zodra het binnen is.
  async function labelForLayer(layer) {
    const geoKey = featureCenterKey(layer.feature);
    if (!geoKey) return;
    if (buildingLabels.has(geoKey)) {
      pendingLabels.delete(geoKey);
      refreshBuildingStyle(layer);
      return;
    }
    const address = await addressForLayer(layer);
    if (!address) {
      pendingLabels.delete(geoKey);
      // null betekent: BAG heeft geen adres; undefined betekent: tijdelijk netwerkprobleem.
      if (address === null) buildingLabels.set(geoKey, { label: '', time: Date.now() });
      refreshBuildingStyle(layer);
      return;
    }
    const addressKey = labelKey(address.postcode, address.number);
    const known = labelCache.get(addressKey);
    if (known) {
      buildingLabels.set(geoKey, known);
      pendingLabels.delete(geoKey);
      refreshBuildingStyle(layer);
      return;
    }
    pendingLabels.add(geoKey);
    refreshBuildingStyle(layer);
    try {
      const params = new URLSearchParams({ postcode: address.postcode.replace(/\s+/g, ''), huisnummer: address.number });
      const headers = { Accept: 'application/json' };
      let key = '';
      try { key = localStorage.getItem(EP_KEY) || ''; } catch (_) { /* opslag kan uitgeschakeld zijn */ }
      if (key) headers['X-EP-Online-Key'] = key;
      const response = await fetch('/api/energielabel?' + params.toString(), {
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(15000)
      });
      noteAuthStatus(response);
      let label = '';
      if (response.status === 200) {
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch (_) { data = null; }
        const record = Array.isArray(data) ? data[0] : data;
        const raw = record?.Energieklasse || record?.energieklasse || record?.label;
        if (/^(?:A\+{0,4}|[B-G])$/i.test(String(raw || ''))) label = String(raw).toUpperCase();
      } else if (response.status === 404) {
        label = '';
      } else if (response.status === 503 || response.status === 401) {
        // Zonder EP-Online-sleutel of sessie heeft doorzoeken geen zin: één keer melden.
        if (!labelKeyWarned) {
          labelKeyWarned = true;
          const text = await response.text().catch(() => '');
          showToast(text.includes('EP_ONLINE_API_KEY')
            ? 'EP-Online-sleutel ontbreekt op de server; kaartkleuren werken niet.'
            : 'Geen toegang tot EP-Online. Log opnieuw in.');
        }
        return;
      } else {
        return;
      }
      const entry = { label, time: Date.now(), city: address.city || '' };
      buildingLabels.set(geoKey, entry);
      labelCache.set(addressKey, entry);
      localCountsCache = null;
      persistLabelCache();
    } catch (_) {
      /* volgende ronde opnieuw */
    } finally {
      pendingLabels.delete(geoKey);
      refreshBuildingStyle(layer);
    }
  }

  function refreshBuildingStyle(layer) {
    if (!layer || layer === selectedBuildingLayer) return;
    layer.setStyle(styleForFeature(layer.feature));
  }

  async function fetchVisibleLabels() {
    if (map.getZoom() < BUILDING_ZOOM_MIN) return;
    if (labelJob?.running) { labelJob.pending = true; return; }
    labelJob = { running: true, pending: false };
    const layers = visibleLayers();
    const active = document.getElementById('label-progress');
    let done = 0;
    // Meteen lichtblauw tonen voor alles wat nog geen label heeft.
    layers.forEach((layer) => {
      const geoKey = featureCenterKey(layer.feature);
      if (geoKey && !buildingLabels.has(geoKey)) pendingLabels.add(geoKey);
    });
    refreshMapStyles();
    if (active) active.textContent = layers.length ? 'Labels laden… 0/' + layers.length : 'Geen panden in beeld';
    const queue = layers.slice();
    const total = queue.length;
    const workers = Array.from({ length: Math.min(5, total) }, async () => {
      while (queue.length) {
        const layer = queue.shift();
        await labelForLayer(layer);
        done += 1;
        if (active) active.textContent = 'Labels laden… ' + Math.min(done, total) + '/' + total;
      }
    });
    await Promise.all(workers);
    labelJob.running = false;
    if (active) {
      const colored = layers.filter((layer) => {
        const entry = buildingLabels.get(featureCenterKey(layer.feature));
        return entry && entry.label;
      }).length;
      active.textContent = layers.length ? colored + '/' + layers.length + ' met label' : '';
    }
    if (labelJob.pending) {
      labelJob.pending = false;
      scheduleVisibleLabels();
    }
  }

  function scheduleVisibleLabels() {
    window.clearTimeout(labelQueueTimer);
    labelQueueTimer = window.setTimeout(fetchVisibleLabels, 350);
  }

  const LEGENDS = {
    2: { title: 'Energielabel', items: [['#16a34a', 'A++ t/m A'], ['#22c55e', 'B'], ['#eab308', 'C'], ['#f97316', 'D'], ['#dc2626', 'E t/m G'], ['#9ca3af', 'Geen label']] },
    stoplight: { title: 'Subsidie-stoplicht', items: [['#16a34a', 'Groen: kansrijk'], ['#eab308', 'Geel: check nodig'], ['#dc2626', 'Rood: afgewezen'], ['#94a3b8', 'Geen gemeenteregel']] },
    region: { title: 'Kansrijke regio', items: [['#16a34a', 'Zeer kansrijk'], ['#84cc16', 'Kansrijk'], ['#f59e0b', 'Matig'], ['#dc2626', 'Verzadigd']] }
  };

  function legendForMode() {
    if (heatMode === MODE_STOPLIGHT) return LEGENDS.stoplight;
    if (heatMode === MODE_LABEL) return map.getZoom() <= REGION_ZOOM_MAX ? LEGENDS.region : LEGENDS[2];
    return null;
  }

  function renderLegend() {
    const config = legendForMode();
    legend.hidden = !config;
    if (!config) return;
    legendTitle.textContent = config.title;
    legendRow.replaceChildren();
    config.items.forEach(([color, label]) => {
      const item = document.createElement('span');
      item.className = 'legend-item';
      const dot = document.createElement('span');
      dot.className = 'legend-dot';
      dot.style.background = color;
      item.append(dot, document.createTextNode(label));
      legendRow.appendChild(item);
    });
  }

  // ---- Kansrijke regio: score per woonplaats ----

  function regionKey(name) {
    return String(name || '').trim().toLowerCase();
  }

  function regionEntry(name) {
    return regionStats.get(regionKey(name)) || null;
  }

  function labelGroup(label) {
    const value = String(label || '').trim().toUpperCase();
    if (/^A(\+{1,4})?$/.test(value)) return 'A';
    if (/^[B-G]$/.test(value)) return value;
    return 'unknown';
  }

  function localLabelCounts(name) {
    if (!localCountsCache) {
      localCountsCache = new Map();
      labelCache.forEach((entry) => {
        const key = regionKey(entry.city);
        if (!key) return;
        const counts = localCountsCache.get(key) || {};
        const group = labelGroup(entry.label);
        counts[group] = (counts[group] || 0) + 1;
        localCountsCache.set(key, counts);
      });
    }
    return localCountsCache.get(regionKey(name)) || {};
  }

  function regionLabels(name) {
    const entry = regionEntry(name);
    const counts = { ...(entry?.labels || {}) };
    Object.entries(localLabelCounts(name)).forEach(([group, value]) => {
      counts[group] = Math.max(Number(counts[group] || 0), Number(value) || 0);
    });
    return counts;
  }

  // Kansscore 0-100: slechte of ontbrekende labels verhogen de kans,
  // terwijl opgeslagen dagblokken de kans op onbewerkt werk verlagen.
  function regionScore(name) {
    const entry = regionEntry(name);
    const labels = regionLabels(name);
    const known = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].reduce((sum, group) => sum + Number(labels[group] || 0), 0);
    const missing = Number(labels.unknown || 0);
    const sample = known + missing;
    const visits = Number(entry?.visits || 0);
    const planned = Number(entry?.planned || 0);
    const lastVisit = entry?.lastVisit ? Date.parse(entry.lastVisit) : 0;
    const days = lastVisit ? (Date.now() - lastVisit) / 86400000 : Infinity;
    let score = 58;
    if (sample >= 3) {
      const poor = ['C', 'D', 'E', 'F', 'G'].reduce((sum, group) => sum + Number(labels[group] || 0), 0) + missing;
      score = 30 + Math.round(65 * (poor / sample));
    }
    if (!visits) score += 15;
    else {
      score -= Math.min(28, visits * 5);
      if (days <= 60) score -= 12;
      else if (days <= 180) score -= 6;
    }
    score -= Math.min(20, planned * 8);
    return Math.max(0, Math.min(100, Math.round(score)));
  }

  function regionColor(score) {
    if (score >= 70) return '#16a34a';
    if (score >= 55) return '#84cc16';
    if (score >= 40) return '#f59e0b';
    return '#dc2626';
  }

  function regionBand(score) {
    if (score >= 70) return 'zeer kansrijk';
    if (score >= 55) return 'kansrijk';
    if (score >= 40) return 'matig';
    return 'verzadigd of minder geschikt';
  }

  function scoreClass(score) {
    if (score >= 70) return 'score-green';
    if (score >= 55) return 'score-lime';
    if (score >= 40) return 'score-amber';
    return 'score-red';
  }

  function regionStyle(feature) {
    const score = regionScore(feature?.properties?.woonplaats || '');
    return { fillColor: regionColor(score), fillOpacity: 0.5, color: '#124d2a', weight: 1.2 };
  }

  function dominantLabelText(labels) {
    const order = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'unknown'];
    let best = '';
    let bestCount = 0;
    order.forEach((group) => {
      const count = Number(labels[group] || 0);
      if (count > bestCount) { bestCount = count; best = group; }
    });
    if (!best) return 'nog geen energielabels bekend';
    if (best === 'unknown') return 'vooral geen of onbekend label';
    if (best === 'A') return 'vooral label A of hoger';
    return 'vooral label ' + best;
  }

  function labelSummary(labels) {
    const parts = [];
    ['A', 'B', 'C', 'D', 'E', 'F', 'G'].forEach((group) => {
      if (Number(labels[group] || 0)) parts.push(group + ' ' + labels[group] + '×');
    });
    if (Number(labels.unknown || 0)) parts.push('geen ' + labels.unknown + '×');
    return parts.length ? parts.join(' · ') : 'nog geen energielabels bekend';
  }

  function relativeDays(value) {
    const time = Date.parse(String(value || ''));
    if (!Number.isFinite(time)) return 'onbekend';
    const days = Math.floor((Date.now() - time) / 86400000);
    if (days <= 0) return 'vandaag';
    if (days === 1) return 'gisteren';
    if (days < 31) return days + ' dagen geleden';
    if (days < 365) return Math.round(days / 30) + ' maanden geleden';
    return cleanDate(value);
  }

  async function reverseMunicipality(lat, lng) {
    try {
      const params = new URLSearchParams({ lat: String(lat), lon: String(lng), type: 'woonplaats', fl: '*', rows: '1' });
      const response = await fetch(PDOK + '/reverse?' + params.toString(), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!response.ok) return '';
      const data = await response.json();
      return String(data?.response?.docs?.[0]?.gemeentenaam || '').trim();
    } catch (_) { return ''; }
  }

  function resetRegionSelection() {
    if (selectedRegionLayer && regionLayer.hasLayer(selectedRegionLayer)) {
      selectedRegionLayer.setStyle(regionStyle(selectedRegionLayer.feature));
    }
    selectedRegionLayer = null;
  }

  async function renderRegionCard(name) {
    if (!regionCard) return;
    const entry = regionEntry(name);
    const labels = regionLabels(name);
    const score = regionScore(name);
    const visits = Number(entry?.visits || 0);
    const planned = Number(entry?.planned || 0);
    const plannedDate = entry?.lastPlanned
      ? new Date(entry.lastPlanned + 'T12:00:00').toLocaleDateString('nl-NL') : '';
    regionCardName.textContent = name || 'Woonplaats';
    regionCardPlace.textContent = entry?.gemeente || 'Gemeente onbekend';
    regionCardScore.textContent = score + '%';
    regionCardScore.className = 'region-score ' + scoreClass(score);
    regionCardBand.textContent = 'Kansrijk: ' + regionBand(score);
    regionCardLabels.textContent = dominantLabelText(labels) + ' (' + labelSummary(labels) + ')';
    const visitSummary = visits
      ? 'Dagblokken: ' + visits + ' gewerkt · laatst ' + relativeDays(entry.lastVisit)
      : 'Nog geen dagblok in dit gebied';
    const planningSummary = planned
      ? 'Gepland: ' + planned + ' blok' + (planned === 1 ? '' : 'ken') + (plannedDate ? ' · t/m ' + plannedDate : '')
      : 'Geen toekomstige planning';
    regionCardVisits.textContent = visitSummary + ' · ' + planningSummary;
    regionCard.hidden = false;
    if (!entry?.gemeente && selectedRegionLayer) {
      const center = selectedRegionLayer.getBounds().getCenter();
      const municipality = await reverseMunicipality(center.lat, center.lng);
      if (regionCardName.textContent === name && municipality && regionCardPlace.textContent === 'Gemeente onbekend') {
        regionCardPlace.textContent = municipality;
      }
    }
  }

  function selectRegionLayer(layer) {
    resetRegionSelection();
    selectedRegionLayer = layer;
    selectedRegionName = String(layer.feature?.properties?.woonplaats || '').trim();
    layer.setStyle({ fillOpacity: 0.8, weight: 2.4, color: '#0b4ea8' });
    layer.bringToFront();
    renderRegionCard(selectedRegionName);
  }

  function hideRegionCard() {
    resetRegionSelection();
    selectedRegionName = '';
    if (regionCard) regionCard.hidden = true;
  }

  const REGION_MAX_POINTS = 260;

  function decimateRing(ring) {
    if (!Array.isArray(ring) || ring.length <= REGION_MAX_POINTS) return ring;
    const step = ring.length / REGION_MAX_POINTS;
    const result = [];
    for (let index = 0; index < REGION_MAX_POINTS; index += 1) result.push(ring[Math.floor(index * step)]);
    result.push(ring[ring.length - 1]);
    return result;
  }

  function simplifyGeometry(geometry) {
    if (!geometry || !geometry.coordinates) return geometry;
    if (geometry.type === 'Polygon') {
      return { type: 'Polygon', coordinates: geometry.coordinates.map(decimateRing) };
    }
    if (geometry.type === 'MultiPolygon') {
      return { type: 'MultiPolygon', coordinates: geometry.coordinates.map((polygon) => polygon.map(decimateRing)) };
    }
    return geometry;
  }

  function simplifyFeatures(features) {
    return features.map((feature) => (feature && feature.geometry
      ? { ...feature, geometry: simplifyGeometry(feature.geometry) }
      : feature));
  }

  async function loadRegions() {
    if (regionController) regionController.abort();
    regionController = new AbortController();
    const controller = regionController;
    const bounds = map.getBounds();
    const bbox = [bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()].join(',') + ',EPSG:4326';
    const params = new URLSearchParams({
      service: 'WFS', version: '2.0.0', request: 'GetFeature', typeName: 'bag:woonplaats',
      outputFormat: 'application/json', srsName: 'EPSG:4326', bbox, count: '400'
    });
    try {
      const response = await fetch(BAG_WFS + '?' + params.toString(), { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('BAG ' + response.status);
      const data = await response.json();
      if (controller !== regionController) return;
      regionLayer.clearLayers();
      selectedRegionLayer = null;
      if (data && Array.isArray(data.features)) regionLayer.addData(simplifyFeatures(data.features));
    } catch (error) {
      if (error.name !== 'AbortError' && controller === regionController) showToast('Woonplaatsen laden lukt nu niet.');
    }
  }

  function refreshRegionStyles() {
    if (!regionLayer) return;
    regionLayer.eachLayer((layer) => {
      if (layer === selectedRegionLayer) return;
      layer.setStyle(regionStyle(layer.feature));
    });
    if (selectedRegionName && selectedRegionLayer) renderRegionCard(selectedRegionName);
  }

  async function loadRegionStats(force = false) {
    if (!sessionUser || (regionStatsLoading && !force)) return;
    regionStatsLoading = true;
    const requestId = ++regionStatsRequestId;
    try {
      const response = await fetch('/api/visits', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      noteAuthStatus(response);
      if (!response.ok) return;
      const data = await response.json();
      if (requestId !== regionStatsRequestId) return;
      regionStats = new Map();
      (data.regions || []).forEach((entry) => {
        const key = regionKey(entry.woonplaats);
        if (key) regionStats.set(key, entry);
      });
      refreshRegionStyles();
    } catch (_) {
      /* het regio-overzicht werkt ook zonder bezoeklog */
    } finally {
      if (requestId === regionStatsRequestId) regionStatsLoading = false;
    }
  }

  function syncRegionLayer() {
    const regional = heatMode === MODE_LABEL && map.getZoom() <= REGION_ZOOM_MAX;
    if (regional) {
      if (!map.hasLayer(regionLayer)) regionLayer.addTo(map);
      loadRegionStats();
      loadRegions();
    } else {
      if (map.hasLayer(regionLayer)) map.removeLayer(regionLayer);
      hideRegionCard();
    }
    renderLegend();
  }

  function scheduleRegionLoad() {
    window.clearTimeout(regionTimer);
    regionTimer = window.setTimeout(syncRegionLayer, 280);
  }

  function focusRegion(name) {
    const target = String(name || '').trim();
    if (!target) return;
    if (heatMode !== MODE_LABEL) {
      setHeatMode(MODE_LABEL, true);
    }
    mapInteracted = true;
    const findLayer = () => {
      let found = null;
      regionLayer.eachLayer((layer) => {
        if (found) return;
        if (regionKey(layer.feature?.properties?.woonplaats) === regionKey(target)) found = layer;
      });
      return found;
    };
    const direct = findLayer();
    if (direct) {
      map.fitBounds(direct.getBounds());
      selectRegionLayer(direct);
      return;
    }
    map.setView(map.getCenter(), Math.min(map.getZoom(), 11));
    scheduleRegionLoad();
    window.setTimeout(() => {
      const later = findLayer();
      if (later) {
        map.fitBounds(later.getBounds());
        selectRegionLayer(later);
      } else {
        showToast('Woonplaats niet op deze kaart gevonden. Zoom zelf naar de regio.');
      }
    }, 2000);
  }

  regionCloseButton.addEventListener('click', hideRegionCard);

  modeLabelButton.addEventListener('click', () => setHeatMode(MODE_LABEL));
  modeStoplightButton.addEventListener('click', () => setHeatMode(MODE_STOPLIGHT));

  const modeFocusButton = document.getElementById('mode-focus');

  function setFocusFilter(next) {
    onlyQualifying = Boolean(next);
    modeFocusButton.classList.toggle('active', onlyQualifying);
    modeFocusButton.setAttribute('aria-pressed', String(onlyQualifying));
    refreshMapStyles();
    showToast(onlyQualifying ? 'Alleen kansrijke woningen in beeld' : 'Alle woningen weer zichtbaar');
  }

  modeFocusButton.addEventListener('click', () => setFocusFilter(!onlyQualifying));
  map.on('moveend zoomend', () => { if (heatMode === MODE_LABEL) scheduleVisibleLabels(); });
  map.on('moveend zoomend', () => { renderLegend(); scheduleRegionLoad(); if (heatMode === MODE_STOPLIGHT) refreshActiveMunicipality(); });
  renderLegend();

  function wozAmount(value) {
    if (value === null || value === undefined || value === '') return NaN;
    const amount = Number(value);
    return Number.isFinite(amount) && amount > 0 ? amount : NaN;
  }

  function clearWozSlot() {
    wozSlot.hidden = true;
    wozSlot.className = 'woz-slot';
    wozMain.textContent = '';
    wozMain.removeAttribute('title');
    wozLatest.textContent = '';
  }

  async function loadWozValue(house) {
    const requestId = ++wozRequestId;
    wozData = null;
    renderInsights();
    if (!house.nummeraanduidingId) {
      clearWozSlot();
      return;
    }
    wozSlot.hidden = false;
    wozSlot.className = 'woz-slot woz-loading';
    wozMain.textContent = 'WOZ laden…';
    wozLatest.textContent = '';
    try {
      const params = new URLSearchParams({ nummeraanduidingId: house.nummeraanduidingId });
      const response = await fetch('/api/woz?' + params.toString(), { headers: { Accept: 'application/json' }, cache: 'no-store' });
      noteAuthStatus(response);
      if (!response.ok) throw new Error('WOZ ' + response.status);
      const data = await response.json();
      if (requestId !== wozRequestId) return;
      wozData = data;
      const amount2024 = wozAmount(data.woz2024);
      const amountLatest = wozAmount(data.wozLatest);
      if (!Number.isFinite(amount2024) && !Number.isFinite(amountLatest)) {
        clearWozSlot();
        renderInsights();
        return;
      }

      const has2024 = Number.isFinite(amount2024);
      wozSlot.hidden = false;
      wozSlot.className = 'woz-slot ' + (has2024 ? 'woz-ready' : 'woz-missing');
      wozMain.textContent = has2024 ? 'WOZ 2024: ' + formatEuro(amount2024) : 'WOZ 2024: niet bekend';
      wozMain.title = has2024
        ? 'Officiële WOZ-waarde met peildatum 01-01-2024'
        : 'Geen WOZ-waarde met peildatum 01-01-2024 beschikbaar';

      const latestYear = Number(data.wozLatestYear);
      const showLatest = Number.isFinite(amountLatest) && (!has2024 || Math.round(amountLatest) !== Math.round(amount2024));
      wozLatest.textContent = showLatest
        ? (Number.isFinite(latestYear) ? String(latestYear) : 'Laatst') + ': ' + formatEuro(amountLatest)
        : '';
      renderInsights();
    } catch (_) {
      if (requestId !== wozRequestId) return;
      clearWozSlot();
      renderInsights();
    }
  }

  function openSettings() {
    try { epKeyInput.value = localStorage.getItem(EP_KEY) || ''; } catch (_) { epKeyInput.value = ''; }
    if (typeof settingsDialog.showModal === 'function') settingsDialog.showModal();
    else settingsDialog.setAttribute('open', '');
  }
  function closeSettings() {
    if (typeof settingsDialog.close === 'function' && settingsDialog.open) settingsDialog.close();
    else settingsDialog.removeAttribute('open');
  }
  const adminMode = window.location.hash.toLowerCase() === '#admin';
  if (adminMode) {
    document.getElementById('settings-button').addEventListener('click', openSettings);
    document.getElementById('close-settings').addEventListener('click', closeSettings);
    document.getElementById('cancel-settings').addEventListener('click', closeSettings);
    document.getElementById('remove-key').addEventListener('click', () => {
      try { localStorage.removeItem(EP_KEY); } catch (_) { /* negeren */ }
      epKeyInput.value = '';
      closeSettings();
      if (selectedHouse) loadEnergyLabel(selectedHouse);
      showToast('Sleutel van dit apparaat verwijderd.');
    });
    document.getElementById('settings-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const key = epKeyInput.value.trim();
      if (key && !safeStore(EP_KEY, key)) return;
      if (!key) {
        try { localStorage.removeItem(EP_KEY); } catch (_) { /* negeren */ }
      }
      closeSettings();
      if (selectedHouse) loadEnergyLabel(selectedHouse);
      showToast(key ? 'EP-Online-sleutel opgeslagen.' : 'EP-Online uitgeschakeld.');
    });
    settingsDialog.addEventListener('click', (event) => {
      if (event.target === settingsDialog) closeSettings();
    });
  }

  function startLocationWatch() {
    if (!('geolocation' in navigator)) { showToast('Locatie wordt niet ondersteund op dit apparaat.'); return; }
    if (locationWatchId !== null) return;
    locationWatchId = navigator.geolocation.watchPosition((position) => {
      locationErrorShown = false;
      currentPosition = { lat: position.coords.latitude, lng: position.coords.longitude };
      const point = [currentPosition.lat, currentPosition.lng];
      if (userMarker) userMarker.setLatLng(point);
      else {
        userMarker = L.marker(point, {
          icon: L.divIcon({ className: 'user-location-wrap', html: '<div class="user-location-dot" aria-hidden="true"></div>', iconSize: [19, 19], iconAnchor: [9.5, 9.5] }),
          interactive: false,
          keyboard: false,
          zIndexOffset: 1000
        }).addTo(map);
      }
      if (!autoCentered && !mapInteracted) {
        autoCentered = true;
        map.setView(point, 16);
      }
    }, (error) => {
      if (locationErrorShown) return;
      locationErrorShown = true;
      if (error.code === error.PERMISSION_DENIED) showToast('Geef HuisCheck locatietoegang om je positie te zien.');
      else if (error.code === error.TIMEOUT) showToast('Je locatie ophalen duurt te lang.');
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
  }
  document.getElementById('center-button').addEventListener('click', () => {
    if (!currentPosition) { startLocationWatch(); showToast('Locatie ophalen…'); return; }
    mapInteracted = true;
    map.flyTo([currentPosition.lat, currentPosition.lng], Math.max(map.getZoom(), 17), { duration: .5 });
  });

  // ---- Praatpunt op de stoep, deurstatus en statusbadges op de kaart ----

  function pitchForHouse(house, label) {
    const year = String(house.buildingYear || '').trim();
    const grade = String(label || '').toUpperCase();
    const age = year ? 'Woning uit ' + year : 'Deze woning';
    if (/^[EFG]$/.test(grade)) return age + ' met label ' + grade + ' — sterk aanknopingspunt voor isolatie met gemeentesubsidie.';
    if (/^A(\+{1,4})?$/.test(grade) || grade === 'B') return 'Nieuwer pand (label ' + grade + ') — minder kansrijk, snel doorlopen.';
    if (/^[CD]$/.test(grade)) return age + ' met label ' + grade + ' — check de slechte bouwdelen en de gemeentegrens.';
    return 'Nog geen energielabel bekend — vraag naar bouwjaar, glas en isolatie.';
  }

  function renderPitch() {
    if (!pitchLine) return;
    if (!selectedHouse) {
      pitchLine.hidden = true;
      pitchLine.textContent = '';
      return;
    }
    pitchLine.textContent = pitchForHouse(selectedHouse, currentLabel());
    pitchLine.hidden = false;
  }

  function readDoorStatuses() {
    try {
      const value = JSON.parse(localStorage.getItem(DOOR_STATUS_KEY) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (_) { return {}; }
  }

  function saveDoorStatuses(statuses) {
    try { localStorage.setItem(DOOR_STATUS_KEY, JSON.stringify(statuses)); }
    catch (_) { showToast('Status opslaan op dit apparaat is niet gelukt.'); }
  }

  function doorKeyFor(house) {
    return [house.postcode, house.number, house.letter, house.addition]
      .map((part) => String(part || '').trim().toUpperCase()).join('|');
  }

  function renderDoorStatus() {
    if (!doorStatusBlock) return;
    const key = selectedHouse ? doorKeyFor(selectedHouse) : '';
    const status = key ? String(readDoorStatuses()[key]?.status || '') : '';
    doorStatusBlock.hidden = !selectedHouse;
    document.querySelectorAll('[data-door]').forEach((pill) => {
      const active = Boolean(status) && pill.dataset.door === status;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', String(active));
    });
  }

  const doorBadgeLayer = L.layerGroup().addTo(map);

  function renderDoorBadges() {
    doorBadgeLayer.clearLayers();
    const statuses = readDoorStatuses();
    Object.values(statuses).forEach((entry) => {
      if (!entry || !entry.status) return;
      const lat = Number(entry.lat);
      const lng = Number(entry.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const meta = DOOR_STATUS_META[entry.status];
      L.marker([lat, lng], {
        icon: L.divIcon({
          className: 'status-badge-wrap',
          html: '<span class="status-badge ' + entry.status + '">' + (meta ? meta.glyph : '•') + '</span>',
          iconSize: [18, 18],
          iconAnchor: [9, 9]
        }),
        interactive: false,
        keyboard: false
      }).addTo(doorBadgeLayer);
    });
  }

  document.querySelectorAll('[data-door]').forEach((pill) => {
    pill.addEventListener('click', () => {
      if (!selectedHouse) return;
      const statuses = readDoorStatuses();
      const key = doorKeyFor(selectedHouse);
      const currentStatus = statuses[key]?.status || '';
      if (currentStatus === pill.dataset.door) delete statuses[key];
      else statuses[key] = {
        status: pill.dataset.door,
        street: selectedHouse.street,
        number: selectedHouse.number,
        letter: selectedHouse.letter,
        addition: selectedHouse.addition,
        postcode: selectedHouse.postcode,
        city: selectedHouse.city,
        lat: selectedHouse.lat,
        lng: selectedHouse.lng,
        time: Date.now()
      };
      saveDoorStatuses(statuses);
      renderDoorStatus();
      renderDoorBadges();
      const nextStatus = statuses[key]?.status;
      showToast(nextStatus ? 'Status opgeslagen: ' + (DOOR_STATUS_META[nextStatus]?.label || nextStatus) : 'Deurstatus gewist');
    });
  });

  renderDoorBadges();
  renderDoorStatus();

  renderHistory();
  let sessionStarted = false;
  window.addEventListener('huischeck:session', (event) => {
    if (event.detail.user && !sessionStarted) {
      sessionStarted = true;
      window.setTimeout(() => map.invalidateSize(), 100);
      startLocationWatch();
      const lastHouse = readLastHouse();
      if (lastHouse) {
        mapInteracted = true;
        map.setView([lastHouse.lat, lastHouse.lng], 17);
        setSelectedHouse(lastHouse, { marker: true, remember: false });
      }
    }
  });
  window.setTimeout(() => map.invalidateSize(), 100);
  window.addEventListener('resize', () => map.invalidateSize());
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }
})();
