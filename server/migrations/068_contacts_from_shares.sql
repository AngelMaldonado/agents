-- agents#30: sharing an agent no longer gives the person a WhatsApp group; being one of its contacts does. Whoever
-- already has an open group with a shared agent's owner keeps it: they become that agent's contact (by their name).
insert into agent_contacts (agent_id, name, phone)
select distinct on (s.agent_id, w.phone) s.agent_id, p.name, w.phone
from agent_shares s
join agents a on a.id = s.agent_id and a.deleted_at is null
join people p on p.id = s.person_id
join whatsapp_phones w on w.person_id = s.person_id and w.list = 'allow' and not w.external and not w.direct
join whatsapp_groups g on g.number_id = w.number_id and g.owner_id = a.person_id and g.phone = w.phone and g.status = 'open'
order by s.agent_id, w.phone
on conflict do nothing;
