-- Internal services per agent: a person with the «dev» flag (an admin turns it on) defines services of the
-- internal network (Postgres, a NAS, S3, MQTT, SSH, a web panel) and grants each to their own agents. The
-- egress proxy routes a run only to what its agent was granted, and only while its owner is dev: taking the
-- flag away closes the door. Replaces the admin's global list (settings.internalHosts), which every agent shared.
alter table people add column dev boolean not null default false;

create table internal_services (
  id          bigint generated always as identity primary key,
  person_id   bigint not null references people on delete cascade,
  name        text not null,
  description text not null default '',
  -- web: HTTP(S) (CLIs and MCP through the proxy, the browser too); tcp: any other protocol, through a local
  -- tunnel; ssh: a tunnel plus an ssh alias.
  kind        text not null check (kind in ('web', 'tcp', 'ssh')),
  host        text not null,
  port        integer not null check (port between 1 and 65535),
  -- Where the proxy connects (host or IP, optional :port); null: the host itself (a web one on 80/443
  -- through Traefik, in production).
  target      text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (person_id, name)
);

create table internal_service_grants (
  service_id bigint not null references internal_services on delete cascade,
  agent_id   bigint not null references agents on delete cascade,
  primary key (service_id, agent_id)
);
