// Card 1175: what a person's Retry writes to a failed step. The website's
// Retry button (retryWorkflowStep) and the MCP tool retry_step both spread this
// one object, so the two can never drift apart. claim_count: 0 is what gives the
// step another round of tries after the hard stop (card 1160).
export const RETRY_STEP_RESET = {
  status: "pending",
  output: null,
  started_at: null,
  completed_at: null,
  claimed_by: null,
  claim_token_hash: null, // resets invalidate outstanding claim tokens
  work_token_hash: null, // ...and the work token, which is also the attestation key
  // A retry also wipes the previous attempt's agent report and result.
  attested_agent_type: null,
  attested_agent_id: null,
  attested_at: null,
  ran_in_own_agent: null,
  claim_count: 0,
} as const;
