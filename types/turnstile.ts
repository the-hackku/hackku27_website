/** Cloudflare Turnstile always-passes (invisible) dummy site key for automated testing. */
export const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000BB";

/** Cloudflare Turnstile always-passes dummy secret key for automated testing. */
export const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";

export const TURNSTILE_ACTIONS = {
  registerParticipant: "register_participant",
  registerVisitor: "register_visitor",
  registerMentor: "register_mentor",
  registerJudge: "register_judge",
  groupJoin: "group_join",
  groupApprovalRequest: "group_approval_request",
} as const;

export type TurnstileAction =
  (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];
