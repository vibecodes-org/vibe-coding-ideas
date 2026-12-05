-- Phase B of the agent-voice retirement (card ec2bde45): set_agent_identity is
-- gone and nothing reads or writes mcp_agent_sessions. Drop its weekly cleanup
-- job (00117) first, or the job fails every Sunday once the table is gone.
-- SEQUENCING: apply only after the Phase B code deploy is live.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'cleanup-mcp-agent-sessions';
DROP TABLE IF EXISTS public.mcp_agent_sessions;
