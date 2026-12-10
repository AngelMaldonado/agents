-- Who made each change of Ajustes → Historial: the agent from chat (M5) or its owner from Configuración → Horarios.
alter table agent_changes add column actor text not null default 'agent' check (actor in ('agent', 'owner'));
