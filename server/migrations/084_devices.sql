-- Device / bridge tokens (chefsito#3): scoped auth via `Authorization: Device <token>` on `/api/*` and `/ws`.
-- Stored as sha256 only; never grants admin. Optionally bound to a single agent (`agent_id`).
create table devices (
  id           bigint generated always as identity primary key,
  token_hash   bytea not null unique,
  person_id    bigint not null references people on delete cascade,
  agent_id     bigint references agents on delete cascade,
  label        text not null,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at   timestamptz
);
create index devices_person on devices (person_id) where revoked_at is null;
create index devices_agent on devices (agent_id) where revoked_at is null and agent_id is not null;
