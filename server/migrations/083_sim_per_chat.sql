-- Simulación por chat (angel 11-dic-2026): each contact's chat has its own switch (real WhatsApp or the
-- simulator), not the whole agent. Kept by phone: a contact's group (g:) and one to one chat (e:) go together.
-- No row: real. An agent that had its switch on keeps every contact it has (and every chat it simulated) simulated.
create table whatsapp_sim_on (
  agent_id bigint not null references agents on delete cascade,
  phone text not null,
  created_at timestamptz not null default now(),
  primary key (agent_id, phone)
);

insert into whatsapp_sim_on (agent_id, phone)
select a.id, k.phone from agents a join agent_contacts k on k.agent_id = a.id where a.simulated_conversations
union
select a.id, substr(m.chat, 3) from agents a join whatsapp_sim_messages m on m.agent_id = a.id
 where a.simulated_conversations and m.chat ~ '^[ge]:[0-9]{8,15}$'
union
select a.id, substr(x.chat, 3) from agents a join whatsapp_sim_actors x on x.agent_id = a.id
 where a.simulated_conversations and x.chat ~ '^[ge]:[0-9]{8,15}$'
on conflict do nothing;

alter table agents drop column simulated_conversations;
