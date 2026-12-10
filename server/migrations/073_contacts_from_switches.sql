-- agents#30 (Angel, 10-dic-2026): on WhatsApp an agent talks only with its owner and its own contacts (agent_contacts),
-- whoever writes first. The old per-agent switches of the number's allow list (whatsapp_agent_phones.enabled: guests,
-- «direct» guests and «external» contacts) no longer give access. Whoever has it today through one becomes that
-- agent's contact: switched on, on the allow list, for a live agent, not its owner. A person of Agents switched on
-- without being a contact had no access (their group needed the contact too), so they are left out. The name is
-- their label on the list, else «Invitado»; when the agent already has a contact by that name (or it is one of the
-- owner's words, «Yo»…), the phone's last 4 digits are added, then a counter: nobody loses access over a name.
do $$
declare
  r record;
  base text;
  candidate text;
  n int;
begin
  for r in
    select distinct on (x.agent_id, x.phone) x.agent_id, x.phone, coalesce(nullif(trim(w.label), ''), 'Invitado') as name
    from whatsapp_agent_phones x
    join agents a on a.id = x.agent_id and a.deleted_at is null
    join whatsapp_phones w on w.number_id = x.number_id and w.phone = x.phone and w.list = 'allow'
    where x.enabled and w.person_id is null
    order by x.agent_id, x.phone, x.updated_at desc
  loop
    continue when exists (select 1 from agent_contacts k where k.agent_id = r.agent_id and k.phone = r.phone);
    base := left(r.name, 70);
    candidate := base;
    n := 1;
    while lower(candidate) in ('yo', 'dueño', 'dueno', 'mi dueño', 'mi dueno')
          or exists (select 1 from agent_contacts k where k.agent_id = r.agent_id and lower(k.name) = lower(candidate)) loop
      candidate := base || ' ' || right(r.phone, 4) || case when n > 1 then ' ' || n else '' end;
      n := n + 1;
    end loop;
    insert into agent_contacts (agent_id, name, phone) values (r.agent_id, candidate, r.phone)
    on conflict (agent_id, phone) do nothing;
  end loop;
end $$;
