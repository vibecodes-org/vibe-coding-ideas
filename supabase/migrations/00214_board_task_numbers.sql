-- Card 1f8e5e7b: a short, permanent number per card, counted per board.
CREATE TABLE IF NOT EXISTS public.board_task_counters (
  idea_id uuid PRIMARY KEY REFERENCES public.ideas(id) ON DELETE CASCADE,
  last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);
ALTER TABLE public.board_task_counters ENABLE ROW LEVEL SECURITY;  -- no policies: only the trigger touches it
REVOKE ALL ON public.board_task_counters FROM anon, authenticated;

ALTER TABLE public.board_tasks ADD COLUMN IF NOT EXISTS task_number integer;

-- Backfill: oldest first per board. Keep updated_at as it is (dashboard "latest activity" reads it).
ALTER TABLE public.board_tasks DISABLE TRIGGER set_board_tasks_updated_at;
WITH numbered AS (
  SELECT id, row_number() OVER (PARTITION BY idea_id ORDER BY created_at, position, id) AS n
  FROM public.board_tasks
)
UPDATE public.board_tasks t SET task_number = numbered.n
FROM numbered WHERE t.id = numbered.id AND t.task_number IS NULL;
ALTER TABLE public.board_tasks ENABLE TRIGGER set_board_tasks_updated_at;

INSERT INTO public.board_task_counters (idea_id, last_number)
SELECT idea_id, max(task_number) FROM public.board_tasks GROUP BY idea_id
ON CONFLICT (idea_id) DO UPDATE
  SET last_number = GREATEST(public.board_task_counters.last_number, EXCLUDED.last_number);

ALTER TABLE public.board_tasks ALTER COLUMN task_number SET NOT NULL;
ALTER TABLE public.board_tasks DROP CONSTRAINT IF EXISTS board_tasks_idea_task_number_key;
ALTER TABLE public.board_tasks ADD CONSTRAINT board_tasks_idea_task_number_key UNIQUE (idea_id, task_number);

-- New cards: the database hands out the number; anything the caller sends is overwritten.
CREATE OR REPLACE FUNCTION public.assign_board_task_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.board_task_counters AS c (idea_id, last_number)
  VALUES (NEW.idea_id, 1)
  ON CONFLICT (idea_id) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO NEW.task_number;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.assign_board_task_number() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS assign_board_task_number ON public.board_tasks;
CREATE TRIGGER assign_board_task_number BEFORE INSERT ON public.board_tasks
  FOR EACH ROW EXECUTE FUNCTION public.assign_board_task_number();

-- A number never changes.
CREATE OR REPLACE FUNCTION public.keep_board_task_number() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.task_number IS NOT NULL THEN NEW.task_number := OLD.task_number; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS keep_board_task_number ON public.board_tasks;
CREATE TRIGGER keep_board_task_number BEFORE UPDATE ON public.board_tasks
  FOR EACH ROW EXECUTE FUNCTION public.keep_board_task_number();
