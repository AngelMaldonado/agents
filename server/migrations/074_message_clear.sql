-- /clear (M2): a message that marks where a conversation's model context restarted; it never routes.
alter table messages drop constraint messages_routed_as_check;
alter table messages add constraint messages_routed_as_check check (routed_as in ('new_run', 'queued_with', 'follow_up', 'unblock', 'queued', 'steer', 'clear'));
