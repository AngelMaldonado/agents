-- The wizard's mini contract (agents#30): 1–2 short paragraphs composed in «Revisar» (or written by the owner,
-- contract_edited), the idea cards composed with it, and the avatar the new agent gets (agents.seed).
alter table assistant_drafts
  add column avatar_seed     text not null default substr(md5(random()::text), 1, 12),
  add column contract        text,
  add column contract_edited boolean not null default false,
  add column ideas           jsonb not null default '[]';
