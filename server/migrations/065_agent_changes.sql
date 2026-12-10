-- Ajustes desde el chat (M5, agents#30): the agent changes its own contract and schedules without approval, and
-- every change is kept here for its owner (Ajustes → Historial) with what was before and after, the run and
-- conversation it came from, and whether the owner undid it («Deshacer»).
create table agent_changes (
  id              bigint generated always as identity primary key,
  agent_id        bigint not null references agents on delete cascade,
  person_id       bigint references people on delete set null,   -- whom the run was for (its owner)
  run_id          bigint references runs on delete set null,
  conversation_id bigint references conversations on delete set null,
  kind            text not null check (kind in ('role', 'schedule_add', 'schedule_edit', 'schedule_delete')),
  summary         text not null,
  before          jsonb,
  after           jsonb,
  created_at      timestamptz not null default now(),
  undone_at       timestamptz,
  undone_by       bigint references people on delete set null
);
create index agent_changes_agent on agent_changes (agent_id, id desc);
