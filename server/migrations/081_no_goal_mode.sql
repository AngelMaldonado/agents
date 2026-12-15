-- Sin modo objetivo (angel 11-dic-2026): the platform no longer keeps a trabajo going after each turn, caps it with a
-- budget nor audits its job_done; every trabajo that ends is judged the same way (evaluations.ts). Its objective
-- (/goal, job_goal) stays.
alter table agents drop column goal_mode;
alter table agent_designs drop column goal_mode;
alter table conversations drop column budget_usd, drop column budget_turns, drop column idle_turns,
  drop column audit_rejections, drop column budget_noticed_at;
