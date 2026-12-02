/* NPI FROTA | Mapa administrativo de rastreamento GPS.
   Consulta sessões ativas e suas últimas posições no Supabase. */
let npiFleetMap = null;
let npiFleetMapRefreshTimer = null;
let npiFleetMapMarkers = new Map();
let npiFleetMapLoading = false;

function fleetMapEscape(value) {
  return typeof esc === 'function' ? esc(value == null ? '' : String(value)) : String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function fleetMapDate(value) {
  if (!value) return 'Sem atualização';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Data indisponível' : date.toLocaleString('pt-BR');
}

function renderGeolocationMap(workspace) {
  if (npiFleetMapRefreshTimer) clearInterval(npiFleetMapRefreshTimer);
  npiFleetMapRefreshTimer = null;
  if (npiFleetMap) { npiFleetMap.remove(); npiFleetMap = null; }
  npiFleetMapMarkers = new Map();
  workspace.innerHTML = `
    <section class="fleet-tracking-page">
      <div class="fleet-tracking-toolbar">
        <div class="fleet-tracking-summary" aria-live="polite">
          <span class="fleet-tracking-live-dot"></span>
          <strong data-tracking-count>Carregando veículos...</strong>
          <small data-tracking-updated>Consultando o Supabase</small>
        </div>
        <button type="button" class="btn btn-light" data-tracking-refresh><i data-lucide="refresh-cw"></i> Atualizar agora</button>
      </div>
      <div class="fleet-tracking-layout">
        <aside class="fleet-tracking-list panel">
          <div class="fleet-tracking-list-head"><div><h3>Veículos rastreados</h3><p>Somente sessões em andamento</p></div></div>
          <div class="fleet-tracking-vehicles" data-tracking-vehicles><div class="empty">Carregando posições...</div></div>
        </aside>
        <div class="fleet-tracking-map-wrap panel">
          <div id="npiFleetTrackingMap" class="fleet-tracking-map" role="region" aria-label="Mapa de localização dos veículos"></div>
          <div class="fleet-tracking-map-legend"><span><i class="legend-dot is-active"></i> Rastreamento ativo</span><span>Atualização automática a cada 20 segundos</span></div>
        </div>
      </div>
      <p class="fleet-tracking-privacy">A localização exibida é a última posição recebida do celular do motorista. A disponibilidade depende de GPS, conexão e permissão de localização.</p>

      <section class="fleet-history-section panel">
        <div class="fleet-history-heading">
          <div><h3>Histórico de rotas</h3><p>Consulte os trajetos registrados por veículo e por dia.</p></div>
        </div>
        <div class="fleet-history-filters">
          <label>Veículo<select data-history-vehicle><option value="">Todos os veículos</option></select></label>
          <label>Data<input type="date" data-history-date></label>
          <button type="button" class="btn btn-primary" data-history-search><i data-lucide="search"></i> Buscar trajetos</button>
        </div>
        <div class="fleet-history-layout">
          <div class="fleet-history-sessions" data-history-sessions><div class="empty">Selecione uma data e busque os trajetos.</div></div>
          <div class="fleet-history-map-wrap panel">
            <div id="npiFleetHistoryMap" class="fleet-history-map" role="region" aria-label="Mapa do histórico de rotas"></div>
            <div class="fleet-history-map-caption" data-history-caption>Selecione um trajeto para visualizar o percurso.</div>
          </div>
        </div>
      </section>
    </section>`;
  refreshIcons();
  const refreshButton = workspace.querySelector('[data-tracking-refresh]');
  refreshButton?.addEventListener('click', () => loadFleetTrackingPositions(true));

  if (!window.L) {
    workspace.querySelector('[data-tracking-vehicles]').innerHTML = '<div class="empty integration-notice">Não foi possível carregar o mapa. Verifique sua conexão com a internet e recarregue a página.</div>';
    return;
  }
  npiFleetMap = L.map('npiFleetTrackingMap', { scrollWheelZoom: true }).setView([-14.2350, -51.9253], 4);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
  }).addTo(npiFleetMap);
  loadFleetTrackingPositions();
  npiFleetMapRefreshTimer = setInterval(() => loadFleetTrackingPositions(false), 20000);
  initializeFleetHistory(workspace);
}

async function loadFleetTrackingPositions(showFeedback = false) {
  if (npiFleetMapLoading || !npiFleetMap) return;
  npiFleetMapLoading = true;
  const list = document.querySelector('[data-tracking-vehicles]');
  try {
    const { data: sessions, error } = await window.npiSupabase
      .from('rastreamento_sessoes')
      .select('id,empresa_id,motorista_id,veiculo_id,status,iniciada_em,ultima_latitude,ultima_longitude,ultima_posicao_em,distancia_metros')
      .eq('status', 'Em andamento')
      .order('ultima_posicao_em', { ascending: false, nullsFirst: false });
    if (error) throw error;

    const validSessions = (sessions || []).filter(s => Number.isFinite(Number(s.ultima_latitude)) && Number.isFinite(Number(s.ultima_longitude)));
    const vehicleIds = [...new Set(validSessions.map(s => s.veiculo_id).filter(Boolean))];
    const driverIds = [...new Set(validSessions.map(s => s.motorista_id).filter(Boolean))];
    const [vehiclesResult, driversResult] = await Promise.all([
      vehicleIds.length ? window.npiSupabase.from('veiculos').select('id,placa,marca,modelo,codigo_interno').in('id', vehicleIds) : Promise.resolve({ data: [], error: null }),
      driverIds.length ? window.npiSupabase.from('motoristas').select('id,nome_completo').in('id', driverIds) : Promise.resolve({ data: [], error: null })
    ]);
    if (vehiclesResult.error) throw vehiclesResult.error;
    if (driversResult.error) throw driversResult.error;
    const vehicles = new Map((vehiclesResult.data || []).map(v => [v.id, v]));
    const drivers = new Map((driversResult.data || []).map(d => [d.id, d]));
    const points = [];
    const cards = validSessions.map(session => {
      const vehicle = vehicles.get(session.veiculo_id) || {};
      const driver = drivers.get(session.motorista_id) || {};
      const label = [vehicle.marca, vehicle.modelo].filter(Boolean).join(' ') || 'Veículo';
      const plate = vehicle.placa || vehicle.codigo_interno || 'Placa não informada';
      const driverName = driver.nome_completo || 'Motorista não identificado';
      const lat = Number(session.ultima_latitude);
      const lng = Number(session.ultima_longitude);
      points.push([lat, lng]);
      const popup = `<div class="fleet-map-popup"><strong>${fleetMapEscape(plate)}</strong><span>${fleetMapEscape(label)}</span><span>${fleetMapEscape(driverName)}</span><small>Última posição: ${fleetMapEscape(fleetMapDate(session.ultima_posicao_em))}</small></div>`;
      let marker = npiFleetMapMarkers.get(session.id);
      if (!marker) {
        marker = L.marker([lat, lng]).addTo(npiFleetMap);
        npiFleetMapMarkers.set(session.id, marker);
      } else marker.setLatLng([lat, lng]);
      marker.bindPopup(popup);
      return { id: session.id, plate, label, driverName, updated: session.ultima_posicao_em, lat, lng, marker };
    });

    for (const [id, marker] of npiFleetMapMarkers) {
      if (!validSessions.some(s => s.id === id)) { npiFleetMap.removeLayer(marker); npiFleetMapMarkers.delete(id); }
    }
    const count = document.querySelector('[data-tracking-count]');
    const updated = document.querySelector('[data-tracking-updated]');
    if (count) count.textContent = `${cards.length} veículo(s) com posição disponível`;
    if (updated) updated.textContent = `Atualizado às ${new Date().toLocaleTimeString('pt-BR')}`;
    if (list) {
      list.innerHTML = cards.length ? cards.map((item, index) => `
        <button type="button" class="fleet-tracking-vehicle" data-tracking-marker="${fleetMapEscape(item.id)}">
          <span class="fleet-tracking-vehicle-icon"><i data-lucide="car-front"></i></span>
          <span class="fleet-tracking-vehicle-copy"><strong>${fleetMapEscape(item.plate)}</strong><small>${fleetMapEscape(item.label)}</small><small>${fleetMapEscape(item.driverName)}</small><small>GPS: ${fleetMapEscape(fleetMapDate(item.updated))}</small></span>
          <i data-lucide="chevron-right" class="fleet-tracking-chevron"></i>
        </button>`).join('') : '<div class="fleet-tracking-empty"><i data-lucide="map-pin-off"></i><strong>Nenhum veículo com posição ativa</strong><p>Quando um motorista ativar o GPS e enviar uma posição, o veículo aparecerá aqui.</p></div>';
      list.querySelectorAll('[data-tracking-marker]').forEach(button => button.addEventListener('click', () => {
        const marker = npiFleetMapMarkers.get(button.dataset.trackingMarker);
        if (marker) { npiFleetMap.setView(marker.getLatLng(), 16); marker.openPopup(); }
      }));
      refreshIcons();
    }
    if (points.length === 1) npiFleetMap.setView(points[0], Math.max(npiFleetMap.getZoom(), 14));
    else if (points.length > 1 && showFeedback) npiFleetMap.fitBounds(points, { padding: [35, 35], maxZoom: 15 });
    else if (!points.length && showFeedback && typeof toast === 'function') toast('Não há posições ativas para exibir.');
    setTimeout(() => npiFleetMap?.invalidateSize(), 100);
  } catch (error) {
    console.error('Erro ao carregar rastreamento da frota:', error);
    if (list) list.innerHTML = `<div class="empty integration-notice">Não foi possível consultar o rastreamento. ${fleetMapEscape(error.message || 'Verifique as permissões e a conexão com o Supabase.')}</div>`;
    if (typeof toast === 'function' && showFeedback) toast('Falha ao atualizar o mapa de rastreamento.');
  } finally {
    npiFleetMapLoading = false;
  }
}


/* HISTÓRICO DE ROTAS: consulta sessões e pontos já gravados no Supabase. */
let npiFleetHistoryMap = null;
let npiFleetHistoryLayer = null;
let npiFleetHistoryLoading = false;

function fleetHistoryLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function fleetHistoryDistance(points) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  const rad = value => value * Math.PI / 180;
  let meters = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dLat = rad(Number(b.latitude) - Number(a.latitude));
    const dLng = rad(Number(b.longitude) - Number(a.longitude));
    const lat1 = rad(Number(a.latitude)), lat2 = rad(Number(b.latitude));
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    meters += 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  return meters;
}

function fleetHistoryKm(meters) {
  return `${(Number(meters || 0) / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} km`;
}

async function initializeFleetHistory(workspace) {
  const mapElement = workspace.querySelector('#npiFleetHistoryMap');
  if (!mapElement || !window.L) return;
  if (npiFleetHistoryMap) { npiFleetHistoryMap.remove(); npiFleetHistoryMap = null; }
  npiFleetHistoryMap = L.map(mapElement, { scrollWheelZoom: true }).setView([-14.2350, -51.9253], 4);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
  }).addTo(npiFleetHistoryMap);
  const dateInput = workspace.querySelector('[data-history-date]');
  if (dateInput) dateInput.value = fleetHistoryLocalDate();
  workspace.querySelector('[data-history-search]')?.addEventListener('click', loadFleetHistorySessions);
  await loadFleetHistoryVehicles();
  setTimeout(() => npiFleetHistoryMap?.invalidateSize(), 150);
}

async function loadFleetHistoryVehicles() {
  const select = document.querySelector('[data-history-vehicle]');
  if (!select) return;
  try {
    const { data, error } = await window.npiSupabase.from('veiculos')
      .select('id,placa,codigo_interno,marca,modelo').order('placa', { ascending: true }).limit(1000);
    if (error) throw error;
    select.innerHTML = '<option value="">Todos os veículos</option>' + (data || []).map(vehicle => {
      const name = vehicle.placa || vehicle.codigo_interno || 'Veículo sem identificação';
      const detail = [vehicle.marca, vehicle.modelo].filter(Boolean).join(' ');
      return `<option value="${fleetMapEscape(vehicle.id)}">${fleetMapEscape(name)}${detail ? ` — ${fleetMapEscape(detail)}` : ''}</option>`;
    }).join('');
  } catch (error) {
    console.error('Erro ao carregar veículos para o histórico:', error);
    const sessions = document.querySelector('[data-history-sessions]');
    if (sessions) sessions.innerHTML = `<div class="empty integration-notice">Não foi possível carregar a lista de veículos. ${fleetMapEscape(error.message || '')}</div>`;
  }
}

async function loadFleetHistorySessions() {
  if (npiFleetHistoryLoading) return;
  const list = document.querySelector('[data-history-sessions]');
  const dateValue = document.querySelector('[data-history-date]')?.value;
  const vehicleId = document.querySelector('[data-history-vehicle]')?.value;
  if (!list || !dateValue) {
    if (list) list.innerHTML = '<div class="empty">Informe uma data para pesquisar.</div>';
    return;
  }
  npiFleetHistoryLoading = true;
  list.innerHTML = '<div class="empty">Buscando trajetos...</div>';
  try {
    const start = new Date(`${dateValue}T00:00:00`).toISOString();
    const endDate = new Date(`${dateValue}T00:00:00`);
    endDate.setDate(endDate.getDate() + 1);
    const end = endDate.toISOString();
    let query = window.npiSupabase.from('rastreamento_sessoes')
      .select('id,empresa_id,motorista_id,veiculo_id,status,iniciada_em,finalizada_em,distancia_metros')
      .gte('iniciada_em', start).lt('iniciada_em', end)
      .order('iniciada_em', { ascending: false }).limit(300);
    if (vehicleId) query = query.eq('veiculo_id', vehicleId);
    const { data: sessions, error } = await query;
    if (error) throw error;
    if (!sessions?.length) {
      list.innerHTML = '<div class="fleet-tracking-empty"><i data-lucide="route-off"></i><strong>Nenhum trajeto encontrado</strong><p>Não há sessões de rastreamento para os filtros selecionados.</p></div>';
      refreshIcons();
      return;
    }
    const vehicleIds = [...new Set(sessions.map(s => s.veiculo_id).filter(Boolean))];
    const driverIds = [...new Set(sessions.map(s => s.motorista_id).filter(Boolean))];
    const [vehiclesResult, driversResult] = await Promise.all([
      vehicleIds.length ? window.npiSupabase.from('veiculos').select('id,placa,codigo_interno,marca,modelo').in('id', vehicleIds) : Promise.resolve({ data: [], error: null }),
      driverIds.length ? window.npiSupabase.from('motoristas').select('id,nome_completo').in('id', driverIds) : Promise.resolve({ data: [], error: null })
    ]);
    if (vehiclesResult.error) throw vehiclesResult.error;
    if (driversResult.error) throw driversResult.error;
    const vehicles = new Map((vehiclesResult.data || []).map(v => [v.id, v]));
    const drivers = new Map((driversResult.data || []).map(d => [d.id, d]));
    list.innerHTML = sessions.map(session => {
      const vehicle = vehicles.get(session.veiculo_id) || {};
      const driver = drivers.get(session.motorista_id) || {};
      const plate = vehicle.placa || vehicle.codigo_interno || 'Veículo sem identificação';
      const status = session.status || 'Status indisponível';
      return `<button type="button" class="fleet-history-session" data-history-session="${fleetMapEscape(session.id)}">
        <span class="fleet-history-session-icon"><i data-lucide="route"></i></span>
        <span class="fleet-history-session-copy"><strong>${fleetMapEscape(plate)}</strong><small>${fleetMapEscape(driver.nome_completo || 'Motorista não identificado')}</small><small>${fleetMapEscape(fleetMapDate(session.iniciada_em))}</small><small>${fleetMapEscape(status)} · ${session.finalizada_em ? `Finalizada ${fleetMapEscape(new Date(session.finalizada_em).toLocaleTimeString('pt-BR'))}` : 'Sem horário de término'}</small></span>
        <i data-lucide="chevron-right" class="fleet-tracking-chevron"></i>
      </button>`;
    }).join('');
    list.querySelectorAll('[data-history-session]').forEach(button => button.addEventListener('click', () => showFleetHistoryRoute(button.dataset.historySession)));
    refreshIcons();
    if (typeof toast === 'function') toast(`${sessions.length} trajeto(s) encontrado(s).`);
  } catch (error) {
    console.error('Erro ao consultar histórico de rotas:', error);
    list.innerHTML = `<div class="empty integration-notice">Não foi possível consultar o histórico. ${fleetMapEscape(error.message || 'Verifique as permissões do Supabase.')}</div>`;
  } finally {
    npiFleetHistoryLoading = false;
  }
}

async function showFleetHistoryRoute(sessionId) {
  const caption = document.querySelector('[data-history-caption]');
  if (!npiFleetHistoryMap || !sessionId) return;
  if (npiFleetHistoryLayer) { npiFleetHistoryMap.removeLayer(npiFleetHistoryLayer); npiFleetHistoryLayer = null; }
  if (caption) caption.textContent = 'Carregando pontos do trajeto...';
  try {
    const { data: positions, error } = await window.npiSupabase.from('rastreamento_posicoes')
      .select('latitude,longitude,registrada_em,precisao_metros,velocidade_m_s')
      .eq('sessao_id', sessionId).order('registrada_em', { ascending: true }).limit(5000);
    if (error) throw error;
    const valid = (positions || []).filter(p => Number.isFinite(Number(p.latitude)) && Number.isFinite(Number(p.longitude)));
    if (!valid.length) {
      if (caption) caption.textContent = 'Este trajeto não possui pontos de localização registrados.';
      return;
    }
    const latLngs = valid.map(p => [Number(p.latitude), Number(p.longitude)]);
    npiFleetHistoryLayer = L.featureGroup();
    const route = L.polyline(latLngs, { color: '#2563eb', weight: 5, opacity: 0.85, lineJoin: 'round' }).addTo(npiFleetHistoryLayer);
    L.marker(latLngs[0]).bindPopup(`<strong>Início</strong><br>${fleetMapEscape(fleetMapDate(valid[0].registrada_em))}`).addTo(npiFleetHistoryLayer);
    L.marker(latLngs[latLngs.length - 1]).bindPopup(`<strong>Última posição</strong><br>${fleetMapEscape(fleetMapDate(valid[valid.length - 1].registrada_em))}`).addTo(npiFleetHistoryLayer);
    npiFleetHistoryLayer.addTo(npiFleetHistoryMap);
    npiFleetHistoryMap.fitBounds(route.getBounds(), { padding: [30, 30], maxZoom: 16 });
    const distance = fleetHistoryDistance(valid);
    const startTime = fleetMapDate(valid[0].registrada_em);
    const endTime = fleetMapDate(valid[valid.length - 1].registrada_em);
    if (caption) caption.textContent = `${valid.length} ponto(s) registrados · Distância estimada: ${fleetHistoryKm(distance)} · De ${startTime} até ${endTime}`;
    setTimeout(() => npiFleetHistoryMap?.invalidateSize(), 100);
  } catch (error) {
    console.error('Erro ao carregar pontos da rota:', error);
    if (caption) caption.textContent = `Não foi possível carregar este trajeto: ${error.message || 'verifique as permissões.'}`;
  }
}
