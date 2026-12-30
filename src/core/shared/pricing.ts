import type { SignalSource } from './domain-types';

export const SIGNAL_SOURCE_CREDIT_COSTS = {
  reddit: 3,
  github_issues: 2,
  hacker_news: 2,
  product_hunt: 3,
  web_community: 4,
  http_feed: 3,
} as const satisfies Record<SignalSource, number>;

export const AI_ACTION_CREDIT_COSTS = {
  ai_triage: 2,
  ai_draft_reply: 1,
} as const;

export type AiActionType = keyof typeof AI_ACTION_CREDIT_COSTS;
export type CreditActionType = SignalSource | AiActionType;

export const CREDIT_COST_TABLE = {
  ...SIGNAL_SOURCE_CREDIT_COSTS,
  ...AI_ACTION_CREDIT_COSTS,
} as const satisfies Record<CreditActionType, number>;

export function getSourceCreditCost(source: SignalSource): number {
  return SIGNAL_SOURCE_CREDIT_COSTS[source];
}

export function getAiActionCreditCost(action: AiActionType): number {
  return AI_ACTION_CREDIT_COSTS[action];
}

export function getCreditCost(actionType: CreditActionType): number {
  return CREDIT_COST_TABLE[actionType];
}
