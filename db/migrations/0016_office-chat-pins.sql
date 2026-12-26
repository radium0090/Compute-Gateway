-- Reference the original encrypted exchange; no copy, no extended retention.
ALTER TABLE office_chat_turns ADD COLUMN pinned boolean NOT NULL DEFAULT false;
