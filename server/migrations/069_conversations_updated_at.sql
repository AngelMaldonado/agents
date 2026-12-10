-- The Trabajos table refreshes with ?since= (conversations.page): a trabajo's updated_at moves when it, its runs
-- (their status), its messages, its task list, its evaluation or its lessons change.
alter table conversations add column updated_at timestamptz not null default now();

create function conversations_set_updated_at() returns trigger language plpgsql as $$
begin
  -- Unless the update sets it itself.
  if new.updated_at is not distinct from old.updated_at then new.updated_at := now(); end if;
  return new;
end $$;
create trigger conversations_updated_at before update on conversations
  for each row execute function conversations_set_updated_at();

create function conversations_touch() returns trigger language plpgsql as $$
begin
  if new.conversation_id is not null then
    update conversations set updated_at = now() where id = new.conversation_id;
  end if;
  return null;
end $$;
create trigger runs_touch_conversation after insert or update of status on runs
  for each row execute function conversations_touch();
create trigger messages_touch_conversation after insert on messages
  for each row execute function conversations_touch();
create trigger flows_touch_conversation after insert or update on flows
  for each row execute function conversations_touch();
create trigger job_evaluations_touch_conversation after insert or update on job_evaluations
  for each row execute function conversations_touch();
create trigger agent_lessons_touch_conversation after insert on agent_lessons
  for each row execute function conversations_touch();

create function flow_steps_touch() returns trigger language plpgsql as $$
begin
  update conversations set updated_at = now()
   where id = (select f.conversation_id from flows f where f.id = new.flow_id);
  return null;
end $$;
create trigger flow_steps_touch_conversation after insert or update on flow_steps
  for each row execute function flow_steps_touch();

create index conversations_agent_updated on conversations (agent_id, updated_at);
