-- The new-agent wizard (agents#30, M11 + M12): a draft that lives in «Borradores» until its agent is created.
-- Secrets never live here: each one is saved at once as the person's key (person_keys); only its name is kept.
-- `problems` holds what could not be set up after the agent existed (a grant, a contact); `setup_at` marks that
-- the grants and contacts were attempted, so a repeated create never redoes them.
create table assistant_drafts (
  id               uuid primary key default gen_random_uuid(),
  person_id        bigint not null references people on delete cascade,
  step             text not null default 'pedido',
  prompt           text not null,
  questions        jsonb,                                  -- null until asked; [] when the prompt was clear
  answers          jsonb not null default '[]',
  secrets          jsonb not null default '[]',            -- AssistantSecretRequest[]
  saved_secrets    text[] not null default '{}',
  accesses         jsonb not null default '[]',            -- AssistantAccess[]
  whatsapp         jsonb not null default '{"enabled": true}',
  contacts         jsonb not null default '[]',            -- AgentContactInput[]
  name             text not null default '',
  created_agent_id bigint references agents on delete cascade,
  setup_at         timestamptz,
  problems         jsonb not null default '[]',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index assistant_drafts_owner on assistant_drafts (person_id, updated_at desc) where created_agent_id is null;
