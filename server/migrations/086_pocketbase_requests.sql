-- Wizard PocketBase provisioning option + in-chat PocketBase request cards.

alter table assistant_drafts
  add column if not exists pocketbase jsonb not null default '{"enabled":false,"reason":null,"slug":null}'::jsonb;

create table agent_pb_requests (
  id              uuid primary key default gen_random_uuid(),
  agent_id        bigint not null references agents(id) on delete cascade,
  run_id          bigint references runs(id) on delete set null,
  conversation_id bigint references conversations(id) on delete set null,
  status          text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reason          text not null,
  suggested_slug  text,
  decided_by      bigint references people(id) on delete set null,
  decided_at      timestamptz,
  error           text,
  created_at      timestamptz not null default now()
);
create index agent_pb_requests_agent on agent_pb_requests (agent_id, created_at desc);
create unique index agent_pb_requests_one_pending on agent_pb_requests (agent_id) where status = 'pending';
