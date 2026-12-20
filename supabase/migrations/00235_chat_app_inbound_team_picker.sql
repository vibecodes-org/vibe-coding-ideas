-- Telegram /team picker (card #1165): choosing who a message is for before writing it.
--
-- Additive only: two new states, two nullable columns and one partial index. The live site keeps
-- working before and after this runs (old code never writes the new states).
--   picking        the person pressed /team and is choosing a name
--   awaiting_words a name was picked; the bot's question is waiting for the reply
-- mention: the "@Name" to put in front of the reply. chosen_sid: the coding session picked, if any.

ALTER TABLE public.chat_app_inbound DROP CONSTRAINT chat_app_inbound_state_check;
ALTER TABLE public.chat_app_inbound
  ADD CONSTRAINT chat_app_inbound_state_check
  CHECK (state IN ('received', 'awaiting_project', 'picking', 'awaiting_words', 'posted', 'refused', 'cancelled'));

ALTER TABLE public.chat_app_inbound
  ADD COLUMN chosen_sid text,
  ADD COLUMN mention text;

CREATE INDEX chat_app_inbound_awaiting_words_idx
  ON public.chat_app_inbound (user_id, prompt_message_id)
  WHERE state = 'awaiting_words';
