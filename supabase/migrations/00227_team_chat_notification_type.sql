-- Team chat (card #1144): new notification type for @mentions in a project's chat.
-- Its own file because Postgres will not let a new enum value be used in the
-- same transaction that adds it (same reason as 00143).
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'team_chat_mention';
