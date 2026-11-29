'use strict';

(() => {
  const PDOK = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1';
  const BAG_WFS = 'https://service.pdok.nl/lv/bag/wfs/v2_0';
  const HISTORY_KEY = 'huischeck-recent-v1';
  const EP_KEY = 'huischeck-ep-online-key';
  const LAST_HOUSE_KEY = 'huischeck-last-house-v1';
  const WOZ_URL = 'https://www.wozwaardeloket.nl';
  const CBS = 'https://opendata.cbs.nl/ODataApi/odata/85618NED';
  const WARMTE_MODES = ['Standaard', 'Bouwjaar', 'Energielabel'];
  let serverRules = [];
  let sessionUser = null;
  const DEFAULT_STYLE = { fillColor: '#14919B', fillOpacity: 0.75, color: '#0B4F6C', weight: 1.5, bubblingMouseEvents: false };
  const HEAT_STYLES = {
    old: { fillColor: '#e1573c', fillOpacity: 0.8, color: '#9c341f', weight: 1.5 },
    mid: { fillColor: '#f2c53d', fillOpacity: 0.8, color: '#9a7510', weight: 1.5 },
    new: { fillColor: '#4ba96b', fillOpacity: 0.8, color: '#266e3f', weight: 1.5 },
    unknown: { fillColor: '#aebbc6', fillOpacity: 0.75, color: '#758693', weight: 1.5 },
    good: { fillColor: '#4ba96b', fillOpacity: 0.8, color: '#266e3f', weight: 1.5 },
    poor: { fillColor: '#e1573c', fillOpacity: 0.8, color: '#9c341f', weight: 1.5 },
    unchecked: { fillColor: '#bcd9ed', fillOpacity: 0.7, color: '#6b9bbd', weight: 1.5 }
  };

  let heatMode = 0;
  const LABEL_CACHE_KEY = 'huischeck-label-cache-v1';
  const labelCache = loadLabelCache();
  const rentalCache = new Map();
  let rentalRequestId = 0;
  let labelQueueTimer = null;
  let labelJob = null;
  const pendingLabels = new Set();

  function loadLabelCache() {
    try {
      const stored = JSON.parse(localStorage.getItem(LABEL_CACHE_KEY) || '{}');
      const map = new Map();
      Object.entries(stored).forEach(([key, value]) => {
        if (value && typeof value.label === 'string') map.set(key, { label: value.label, time: Number(value.time) || 0 });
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

  function heatColor(label) {
    if (!label) return HEAT_STYLES.unknown;
    const value = String(label).toUpperCase();
    if (/^A\+*$/.test(value) || value === 'B') return '#16A34A';
    if (value === 'C') return '#65A30D';
    if (value === 'D' || value === 'E') return '#F59E0B';
    if (value === 'F' || value === 'G') return '#DC2626';
    return HEAT_STYLES.unknown.fillColor;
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
  const layerButton = document.getElementById('layer-button');
  const layerName = document.getElementById('layer-name');
  const historyList = document.getElementById('history-list');
  const historyCount = document.getElementById('history-count');
  const emptyState = document.getElementById('empty-state');
  const toast = document.getElementById('toast');
  const settingsDialog = document.getElementById('settings-dialog');
  const epKeyInput = document.getElementById('ep-key');
  const wozButton = document.getElementById('woz-button');
  const copyButton = document.getElementById('copy-button');
  const prevButton = document.getElementById('prev-house');
  const nextButton = document.getElementById('next-house');
  const legend = document.getElementById('map-legend');
  const legendTitle = document.getElementById('legend-title');
  const legendRow = document.getElementById('legend-row');
  const rulesDialog = document.getElementById('rules-dialog');
  const rulesTabs = document.getElementById('rules-tabs');
  const rulesBody = document.getElementById('rules-body');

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
    loadEnergyLabel(house);
    loadWozValue(house);
    loadRentalHint(house);
    refreshNeighbours(house);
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

  function pendingAddress() {
    selectedHouse = null;
    wozData = null;
    rentalHint = null;
    renderInsights();
    wozRequestId += 1;
    clearWozSlot();
    neighbourIndex = -1;
    updateNavButtons();
    wozButton.disabled = true;
    copyButton.disabled = true;
    emptyState.hidden = true;
    streetHeading.textContent = 'Adres zoeken…';
    metaLocation.textContent = 'PDOK-adres wordt opgehaald';
    updateYear('');
    showLabel('…', 'label-loading', 'Energielabel ophalen');
  }

  async function reverseGeocode(lat, lng, buildingYear = '') {
    const requestId = ++reverseRequestId;
    pendingAddress();
    try {
      const params = new URLSearchParams({ lat: String(lat), lon: String(lng), type: 'adres', fl: '*', rows: '1' });
      const response = await fetch(PDOK + '/reverse?' + params.toString(), { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('PDOK ' + response.status);
      const data = await response.json();
      if (requestId !== reverseRequestId) return;
      const doc = data && data.response && data.response.docs && data.response.docs[0];
      if (!doc) {
        streetHeading.textContent = 'Geen adres gevonden';
        metaLocation.textContent = 'Tik op een ander gebouw';
        emptyState.textContent = 'Geen adres hier gevonden. Tik op een ander gebouw.';
        emptyState.hidden = false;
        updateYear(buildingYear);
        showLabel('Geen label', 'label-none', 'Geen energielabel beschikbaar');
        showToast('Geen adres op deze plek gevonden.');
        return;
      }
      const house = normalizeHouse(doc, lat, lng, buildingYear);
      searchInput.value = doc.weergavenaam || fullAddress(house);
      clearSearchButton.classList.add('visible');
      setSelectedHouse(house);
    } catch (_) {
      if (requestId !== reverseRequestId) return;
      streetHeading.textContent = 'Adres niet gevonden';
      metaLocation.textContent = 'Controleer je internetverbinding';
      emptyState.textContent = 'Adres niet opgehaald. Controleer je verbinding of kies een ander huis.';
      emptyState.hidden = false;
      updateYear(buildingYear);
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
    selectedBuildingLayer = layer;
    layer.setStyle({ fillColor: '#F59E0B', fillOpacity: 0.92, color: '#9A4D00', weight: 2.5 });
    layer.bringToFront();
    if (addressMarker) { map.removeLayer(addressMarker); addressMarker = null; }
    const center = polygonCenter(feature, layer);
    const year = feature.properties && feature.properties.bouwjaar ? feature.properties.bouwjaar : '';
    pendingAddress();
    reverseGeocode(center.lat, center.lng, year);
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

  function scheduleBuildingsLoad() {
    window.clearTimeout(buildingTimer);
    if (map.getZoom() < 16) {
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
    } catch (error) {
      if (error.name !== 'AbortError' && controller === buildingController) showToast('Gebouwen laden lukt nu niet.');
    }
  }

  map.on('moveend zoomend', scheduleBuildingsLoad);
  map.on('dragstart zoomstart', () => { mapInteracted = true; });
  map.on('click', (event) => {
    mapInteracted = true;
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

  copyButton.addEventListener('click', () => {
    if (!selectedHouse) return;
    try { window.location.href = 'briggs://'; }
    catch (_) { /* desktop of app niet aanwezig */ }
    window.setTimeout(() => {
      if (!document.hidden) showToast('Briggs niet geopend? Installeer de app of open Briggs op je telefoon.');
    }, 900);
  });
  wozButton.addEventListener('click', async () => {
    if (!selectedHouse || wozButton.disabled) return;
    const address = fullAddress(selectedHouse);
    const copied = await copyText(address);
    showToast(copied ? 'Adres gekopieerd! Plak in WOZ-loket' : 'Kopiëren lukte niet. Typ het adres over in het loket.');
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
    if (label) labelCache.set(key, { label, time: Date.now() });
    else labelCache.set(key, { label: '', time: Date.now() });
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
    return `${rule.gemeentenaam}: WOZ 2024 ≤ ${max}. Groen bij label ${green}. Geel bij label ${yellow} (min. 2 slecht geïsoleerde bouwdelen vereist).`;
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

  function renderInsights() {
    insightBadges.replaceChildren();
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
      const max = Number(rule.max_woz_2024);
      const label = currentLabel().toUpperCase();
      const greens = (rule.green_labels || []).map((x) => String(x).toUpperCase());
      const yellows = (rule.yellow_labels || []).map((x) => String(x).toUpperCase());
      let color = 'gray';
      let status = 'Check gemeenteregels';
      if (Number.isFinite(woz) && Number.isFinite(max) && woz > max) {
        color = 'red';
        status = 'Geen subsidie: WOZ boven ' + formatEuro(max);
      } else if (yellows.includes(label)) {
        color = 'yellow';
        status = 'Let op: Check 2 slecht geïsoleerde bouwdelen';
      } else if (greens.includes(label)) {
        color = 'green';
        status = 'Subsidie kansrijk';
      }
      dot.className = 'traffic-dot dot-' + color;
      text.textContent = status;
      traffic.hidden = false;
      document.getElementById('traffic-button').onclick = showRules;
    } else {
      addBadge('Check gemeenteregels', 'badge-gray', name || 'Gemeente onbekend', showRules);
    }
    if (rentalHint) addBadge(rentalHint.text, 'badge-amber', rentalHint.title);
  }

  async function loadAllRules() {
    try {
      const response = await fetch('/api/rules', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      serverRules = (data.rules || []).map((rule) => ({
        gemeentenaam: rule.gemeentenaam,
        max_woz_2024: rule.max_woz_2024,
        green_labels: rule.green_labels || [],
        yellow_labels: rule.yellow_labels || []
      }));
      renderInsights();
    } catch (_) { /* offline */ }
  }

  window.addEventListener('huischeck:session', (event) => {
    sessionUser = event.detail.user;
    if (sessionUser) loadAllRules();
    else serverRules = [];
    renderInsights();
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

  function styleForFeature(feature) {
    if (heatMode === 1) {
      const year = Number(String(feature?.properties?.bouwjaar || '').match(/\b(?:18|19|20)\d{2}\b/)?.[0]);
      if (!year) return HEAT_STYLES.unknown;
      if (year < 1975) return HEAT_STYLES.old;
      if (year <= 1992) return HEAT_STYLES.mid;
      return HEAT_STYLES.new;
    }
    if (heatMode === 2) {
      const house = normalizeHouse(feature?.properties || {});
      const key = labelKey(house.postcode, house.number);
      const cached = labelCache.get(key);
      const style = { ...HEAT_STYLES.unchecked };
      if (cached?.label) {
        style.fillColor = heatColor(cached.label);
        style.color = style.fillColor;
      } else if (pendingLabels.has(key)) {
        style.fillColor = '#93C5FD';
        style.color = '#6B9BC4';
      }
      return style;
    }
    return DEFAULT_STYLE;
  }

  function refreshMapStyles() {
    if (!buildingLayer || heatMode === 0) return;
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
    const key = buildingKey(layer);
    if (addressCache.has(key)) return addressCache.get(key);
    const center = layer.getBounds().getCenter();
    try {
      const params = new URLSearchParams({ lat: String(center.lat), lon: String(center.lng), type: 'adres', fl: '*', rows: '1' });
      const response = await fetch(PDOK + '/reverse?' + params.toString(), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('PDOK');
      const data = await response.json();
      const doc = data?.response?.docs?.[0];
      const house = doc ? normalizeHouse(doc, center.lat, center.lng) : null;
      const result = house && house.postcode && house.number ? { postcode: house.postcode, number: house.number } : null;
      addressCache.set(key, result);
      return result;
    } catch (_) {
      addressCache.set(key, null);
      return null;
    }
  }

  function visibleLayers() {
    if (!buildingLayer || map.getZoom() < 17) return [];
    const bounds = map.getBounds();
    const layers = [];
    buildingLayer.eachLayer((layer) => {
      if (bounds.contains(layer.getBounds().getCenter())) layers.push(layer);
    });
    return layers.slice(0, 100);
  }

  async function fetchVisibleLabels() {
    if (heatMode !== 2) return;
    if (labelJob?.running) { labelJob.pending = true; return; }
    labelJob = { running: true, pending: false };
    const layers = visibleLayers();
    const active = document.getElementById('label-progress');
    if (active) active.textContent = layers.length ? 'Labels laden… (' + layers.length + ')' : '';
    const queue = layers.slice();
    const workers = Array.from({ length: Math.min(5, queue.length) }, async () => {
      while (queue.length) {
        const layer = queue.shift();
        const key = buildingKey(layer);
        const address = await addressForLayer(layer);
        if (!address) continue;
        const labelKeyName = labelKey(address.postcode, address.number);
        if (labelCache.has(labelKeyName)) continue;
        pendingLabels.add(labelKeyName);
        refreshMapStyles();
        try {
          const params = new URLSearchParams({ postcode: address.postcode.replace(/\s+/g, ''), huisnummer: address.number });
          const response = await fetch('/api/energielabel?' + params.toString(), { headers: { Accept: 'application/json' }, cache: 'no-store' });
          let label = '';
          if (response.status === 200) {
            const text = await response.text();
            let data;
            try { data = JSON.parse(text); } catch (_) { data = null; }
            const record = Array.isArray(data) ? data[0] : data;
            const raw = record?.Energieklasse || record?.energieklasse || record?.label;
            if (/^(?:A\+{0,4}|[B-G])$/i.test(String(raw || ''))) label = String(raw).toUpperCase();
          }
          labelCache.set(labelKeyName, { label, time: Date.now() });
          refreshMapStyles();
        } catch (_) { /* volgende adres */ }
        finally {
          pendingLabels.delete(labelKeyName);
          refreshMapStyles();
        }
      }
    });
    await Promise.all(workers);
    persistLabelCache();
    labelJob.running = false;
    if (active) active.textContent = '';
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
    1: { title: 'Bouwjaar', items: [['#e1573c', '< 1975'], ['#f2c53d', '1975–1992'], ['#4ba96b', '> 1992'], ['#aebbc6', 'Onbekend']] },
    2: { title: 'Energielabel', items: [['#16A34A', 'A–B'], ['#65A30D', 'C'], ['#F59E0B', 'D/E'], ['#DC2626', 'F/G'], ['#94A3B8', 'Geen label'], ['#93C5FD', 'Laden']] }
  };

  function renderLegend() {
    const config = LEGENDS[heatMode];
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

  layerButton.addEventListener('click', () => {
    heatMode = (heatMode + 1) % WARMTE_MODES.length;
    layerName.textContent = 'Kaart: ' + WARMTE_MODES[heatMode];
    layerButton.title = 'Kaartkleuren: ' + WARMTE_MODES[heatMode];
    renderLegend();
    refreshMapStyles();
    if (heatMode === 2) scheduleVisibleLabels();
    showToast('Kaart: ' + WARMTE_MODES[heatMode]);
  });
  map.on('moveend zoomend', () => { if (heatMode === 2) scheduleVisibleLabels(); });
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
