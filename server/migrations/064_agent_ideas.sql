-- Asistente (M11, agents#30): the three idea cards an agent made from a prompt shows in its empty chat
-- (one to do now, two recurring). Read only while it has no message; null for agents made any other way.
alter table agents add column ideas jsonb;
