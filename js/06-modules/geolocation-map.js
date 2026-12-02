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
