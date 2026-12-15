-- Sin recetas ni encargos (angel 11-dic-2026): the agent writes to its contacts itself (whatsapp_notify) and
-- their reply lands in the trabajo it wrote from; its lists of tasks are its own (task_plan), never preloaded.
-- Contracts lose their `flows` and `delegations` keys and those two tools, keeping the rest of the tools in their
-- order: an older computer image validates them with its own copy of sandbox/harness.ts and reaches the same
-- digest. The history stays: delegations, delegation_messages, the delegation_id columns and runs.definition.
update agents set harness = (harness - 'flows' - 'delegations') || jsonb_build_object('tools', coalesce(
    (select jsonb_agg(t.value order by t.i) from jsonb_array_elements_text(harness->'tools') with ordinality t(value, i)
      where t.value not in ('flows', 'delegations')), '[]'::jsonb))
  where harness ? 'flows' or harness ? 'delegations' or harness->'tools' ?| array['flows', 'delegations'];
update agent_designs set harness = (harness - 'flows' - 'delegations') || jsonb_build_object('tools', coalesce(
    (select jsonb_agg(t.value order by t.i) from jsonb_array_elements_text(harness->'tools') with ordinality t(value, i)
      where t.value not in ('flows', 'delegations')), '[]'::jsonb))
  where harness ? 'flows' or harness ? 'delegations' or harness->'tools' ?| array['flows', 'delegations'];
-- Nothing runs an encargo any more: the ones still going end, and so do the tasks of a list that waited for one.
update delegations set status = 'cancelled', end_reason = 'se quitaron los encargos', ended_at = now()
  where status = 'active';
update flow_steps set status = 'skipped', note = 'se quitaron los encargos', ended_at = now()
  where kind = 'delegation' and status in ('pending', 'working', 'waiting', 'blocked');
