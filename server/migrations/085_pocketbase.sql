-- Per-agent managed PocketBase instances: isolated SQLite + files (pb_data) and versioned
-- pb_hooks / pb_migrations / pb_public releases with backups, staging dry-runs, and rollback.

create table agent_pocketbases (
  agent_id                bigint primary key references agents(id) on delete cascade,
  slug                    text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  status                  text not null default 'provisioning'
                            check (status in ('provisioning', 'running', 'stopped', 'error')),
  pb_image                text not null,
  container_id            text,
  data_volume             text not null,
  active_release_id       bigint,
  superuser_email         text not null,
  superuser_password_enc  text not null,
  device_id               bigint references devices(id) on delete set null,
  device_token_enc        text,
  callback_path           text check (callback_path is null or callback_path ~ '^/[A-Za-z0-9._~/-]{1,200}$'),
  callback_secret_enc     text not null,
  dev_port                integer,
  last_error              text,
  last_health_at          timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create table agent_pb_releases (
  id                bigint generated always as identity primary key,
  agent_id          bigint not null references agent_pocketbases(agent_id) on delete cascade,
  version           integer not null,
  status            text not null
                      check (status in ('validating', 'testing', 'deploying', 'active', 'superseded', 'failed', 'rolled_back')),
  sha256            text not null,
  bundle_path       text not null,
  volume_name       text,
  summary           text not null default '',
  files_manifest    jsonb not null default '{}'::jsonb,
  has_migrations    boolean not null default false,
  migration_names   text[] not null default '{}',
  callback_path     text,
  actor             text not null check (actor in ('agent', 'owner')),
  run_id            bigint references runs(id) on delete set null,
  pre_backup_id     bigint,
  staging_log       text,
  error             text,
  created_at        timestamptz not null default now(),
  activated_at      timestamptz,
  unique (agent_id, version)
);
create index agent_pb_releases_agent on agent_pb_releases (agent_id, id desc);
create unique index agent_pb_releases_inflight
  on agent_pb_releases (agent_id)
  where status in ('validating', 'testing', 'deploying');

alter table agent_pocketbases
  add constraint agent_pocketbases_active_release_fk
  foreign key (active_release_id) references agent_pb_releases(id) on delete set null;

create table agent_pb_backups (
  id          bigint generated always as identity primary key,
  agent_id    bigint not null references agent_pocketbases(agent_id) on delete cascade,
  release_id  bigint references agent_pb_releases(id) on delete set null,
  reason      text not null check (reason in ('pre_deploy', 'manual', 'pre_restore')),
  file_path   text not null,
  size_bytes  bigint not null,
  sha256      text not null,
  created_at  timestamptz not null default now()
);
create index agent_pb_backups_agent on agent_pb_backups (agent_id, id desc);

alter table agent_pb_releases
  add constraint agent_pb_releases_pre_backup_fk
  foreign key (pre_backup_id) references agent_pb_backups(id) on delete set null;

create table agent_pb_env (
  agent_id    bigint not null references agent_pocketbases(agent_id) on delete cascade,
  name        text not null,
  value_enc   text not null,
  updated_at  timestamptz not null default now(),
  primary key (agent_id, name)
);

-- Allow durable outbound run callbacks to target PocketBase without clobbering external webhooks.
alter table webhook_deliveries
  add column if not exists target text not null default 'webhook'
  check (target in ('webhook', 'pocketbase'));
