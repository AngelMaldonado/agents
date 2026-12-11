-- Internal services (076), second step: an SSH service gets one key per agent it is granted to (the private half
-- sealed, delivered to that agent's runs; the public half shown to its owner to add on the host), the user it
-- logs in as, and the last «Probar conexión»: the technology it recognized (its logo in Apps) and how it went.
alter table internal_services
  add column ssh_user     text,
  add column tech         text,
  add column checked_at   timestamptz,
  add column check_ok     boolean,
  add column check_detail text;

create table internal_service_keys (
  service_id  bigint not null references internal_services on delete cascade,
  agent_id    bigint not null references agents on delete cascade,
  public_key  text not null,
  private_key text not null, -- sealed (crypto.ts)
  created_at  timestamptz not null default now(),
  primary key (service_id, agent_id)
);
