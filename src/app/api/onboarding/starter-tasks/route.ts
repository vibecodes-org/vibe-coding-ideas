import { after } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { logger } from "@/lib/logger";
import { runStarterTasksJob } from "@/lib/starter-tasks-job";
import { STARTER_TASKS_MAX_ATTEMPTS } from "@/lib/starter-tasks";

// Literal on purpose: Next.js reads it statically. The AI call times out at 90 s;
// the rest is room for the task and workflow inserts.
export const maxDuration = 300;

const BodySchema = z.object({ ideaId: z.string().uuid() });

const REASON_RESPONSES: Record<string, { status: number; error: string }> = {
  running: { status: 409, error: "Your starter tasks are already being written." },
  done: { status: 409, error: "Your starter tasks have already been written." },
  no_tries_left: {
    status: 429,
    error: "You've used all your free tries. Use AI Generate Tasks on your board instead.",
  },
  not_owner: { status: 403, error: "Only the person who created this project can do that." },
  not_eligible: { status: 403, error: "Free starter tasks are only for your first project." },
  already_used: { status: 403, error: "Free starter tasks are only for your first project." },
};

export async function POST(req: Request) {
  let ideaId: string;
  try {
    ({ ideaId } = BodySchema.parse(await req.json()));
  } catch {
    return Response.json({ error: "Invalid project id" }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    logger.error("Starter tasks: ANTHROPIC_API_KEY not set");
    return Response.json(
      { error: "AI board generation is not available right now" },
      { status: 503 }
    );
  }

  const admin = createServiceRoleClient();
  const { data, error } = await admin.rpc("claim_starter_task_run", {
    p_idea_id: ideaId,
    p_user_id: user.id,
    p_max_attempts: STARTER_TASKS_MAX_ATTEMPTS,
  });
  const claim = Array.isArray(data) ? data[0] : data;
  if (error || !claim) {
    logger.error("Starter tasks: claim failed", { ideaId, error: error?.message });
    return Response.json({ error: "Could not start writing your starter tasks" }, { status: 500 });
  }

  if (!claim.claimed) {
    const mapped = REASON_RESPONSES[claim.reason] ?? {
      status: 403,
      error: "Could not start writing your starter tasks",
    };
    return Response.json({ error: mapped.error, reason: claim.reason }, { status: mapped.status });
  }

  const attempt = claim.attempts;

  if (attempt === 1) {
    // Onboarding counts as finished the moment the board opens.
    const { error: onboardingError } = await supabase
      .from("users")
      .update({ onboarding_completed_at: new Date().toISOString() })
      .eq("id", user.id);
    if (onboardingError) {
      logger.warn("Starter tasks: could not mark onboarding complete", {
        ideaId,
        error: onboardingError.message,
      });
    }
  }

  // Fresh cookie client inside the job: the request's one may not outlive the response.
  after(() => runStarterTasksJob(() => createClient(), admin, { userId: user.id, ideaId, attempt }));

  return Response.json({ status: "generating", attempts: attempt }, { status: 202 });
}
