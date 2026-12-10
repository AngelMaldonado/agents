-- The wizard's «afinar» call (agents#30): the owner's problem rewritten clearly and the catalog apps suggested for
-- it ({slug, reason}), written with the mini contract, the ideas and the secrets when leaving «Detalles».
alter table assistant_drafts
  add column problem_statement text,
  add column suggestions       jsonb not null default '[]';
