-- Aprendizajes al estilo Nod (BW-30 M9, angel 11-dic-2026). Two kinds, apart:
--   note: a lasting fact about its owner, only from its owner's own messages (never a third party, a web page or a
--         tool result), each with the messages it cites and a short quote. Mencionado una vez (inferred from one
--         message) → Aprendido (two or more) → Confirmado (its owner asked to remember it, wrote, edited or confirmed it).
--   procedure: how the agent does something (a site, an app, a flow), written by the agent or its evaluator after a
--         trabajo; once its owner edits one, the agent no longer changes it.
-- Archived («Olvidado») instead of deleted: its owner brings it back; «Borrar» deletes for good.
-- Decision of angel: the bank before this (lessons of the ACE pattern) is deleted, and each agent starts from zero.
-- On deploy this deletes the Aprendizajes in prod.
drop table agent_lessons;
update conversations set playbook = null, playbook_goal = null, taught = null
  where playbook is not null or playbook_goal is not null or taught is not null;

create table agent_lessons (
  id              bigint generated always as identity primary key,
  agent_id        bigint not null references agents on delete cascade,
  kind            text not null check (kind in ('note', 'procedure')),
  -- A procedure's name («Pedir en Chedraui»); a note has none.
  title           text check ((kind = 'note' and title is null) or (kind = 'procedure' and length(title) between 1 and 80)),
  text            text not null check (length(text) between 1 and (case when kind = 'note' then 400 else 2000 end)),
  -- A note its owner asked to remember, wrote, edited or confirmed (Confirmado).
  stated          boolean not null default false,
  -- A note's evidence: [{message, conversation, quote|null, at}], its owner's messages only.
  sources         jsonb not null default '[]',
  -- Where it came from: the conversation of a note's first message, the trabajo of a procedure.
  conversation_id bigint references conversations on delete set null,
  -- A procedure: what its trabajos showed (useful / caused an error), and whether its owner edited it.
  helpful         int not null default 0,
  harmful         int not null default 0,
  owner_edited    boolean not null default false,
  archived_at     timestamptz,
  archived_reason text,
  replaced_by     bigint references agent_lessons on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  search tsvector generated always as (to_tsvector('spanish', lesson_text(coalesce(title, '') || ' ' || text))) stored
);
create index agent_lessons_agent on agent_lessons (agent_id, id) where archived_at is null;
create index agent_lessons_origin on agent_lessons (conversation_id);
create index agent_lessons_search on agent_lessons using gin (search);

-- Reflection reads its owner's messages after this id (when a trabajo closes or a turn of the Principal ends).
-- It starts at today's last message: nothing from before is read again.
alter table agents add column notes_watermark bigint not null default 0;
update agents set notes_watermark = coalesce((select max(id) from messages), 0);
