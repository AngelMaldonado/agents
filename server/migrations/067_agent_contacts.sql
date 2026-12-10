-- WhatsApp per agent, simplified (agents#30): one switch for the agent's WhatsApp channel, and its own contacts,
-- apart from the number's global allow list. The owner's own phone stays global (whatsapp_phones) and shows in the
-- list as «Yo». A contact is meant to become a person of the agent's memory plus a channel (M9/M10):
-- memory_person_id is that link, empty until the memory exists.
alter table agents add column whatsapp_enabled boolean not null default true;

create table agent_contacts (
  id               bigint generated always as identity primary key,
  agent_id         bigint not null references agents on delete cascade,
  name             text not null,
  phone            text not null,                  -- digits with country code (canonical, whatsapp.ts)
  note             text not null default '',
  memory_person_id bigint,                         -- M9/M10 (no table yet)
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (agent_id, phone)
);
create unique index agent_contacts_name on agent_contacts (agent_id, lower(name));
create index agent_contacts_phone on agent_contacts (phone);
