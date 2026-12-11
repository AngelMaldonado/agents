-- MCP OAuth sign-ins an agent holds (its tokens live in its volume, pi's mcp-auth.json): names only, so its
-- Apps tell «Sesión iniciada» from «Iniciar sesión». The supervisor reports them; a lost grant drops them.
create table mcp_sessions (
  agent_id  bigint not null references agents on delete cascade,
  server    text not null,
  signed_at timestamptz not null default now(),
  primary key (agent_id, server)
);
