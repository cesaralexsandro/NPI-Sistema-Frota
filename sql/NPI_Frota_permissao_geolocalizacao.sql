-- NPI FROTA | Permissão de visualização do mapa de rastreamento
-- Execute no Supabase > SQL Editor depois de aplicar a Etapa 1 da geolocalização.
-- Administrador já possui acesso total pela regra do sistema.
-- Gestor de Frota e Supervisor recebem visualização do mapa.

insert into public.permissoes
  (perfil_id, modulo, visualizar, incluir, alterar, excluir, aprovar, exportar)
select p.id, 'geolocalizacao', true, false, false, false, false, false
from public.perfis p
where p.nome in ('Gestor de Frota', 'Supervisor')
on conflict (perfil_id, modulo) do update set
  visualizar = excluded.visualizar,
  incluir = false,
  alterar = false,
  excluir = false,
  aprovar = false,
  exportar = false;
