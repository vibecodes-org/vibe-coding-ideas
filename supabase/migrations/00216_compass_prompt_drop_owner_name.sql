-- Card 738126d9: the library UX designer agent (seeded in 00149) said
-- "the house format other agents and Nick review". Replace the owner's name
-- with "reviewers". Wording only.
--
-- Changes the library agent and any copy whose prompt is still word-for-word
-- the 00149 original (matched by hash), so copies their owners have edited
-- are left alone.

UPDATE public.bot_profiles
SET system_prompt = replace(
      system_prompt,
      'the house format other agents and Nick review',
      'the house format other agents and reviewers review'
    ),
    updated_at = now()
WHERE md5(system_prompt) = 'a87366a4d860ad5903b6ff794e0494f2';
