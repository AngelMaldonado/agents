-- Simulación en Conversaciones (angel 11-dic-2026): the model that plays its contacts in the simulator, one for the
-- whole agent (null: the agent's own model). Each contact's persona and goal stay in whatsapp_sim_actors.
alter table agents add column sim_model text;
