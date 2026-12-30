import type { LeadStage } from '../shared/domain-types';
import { ValidationError } from '../shared/errors';

export const ALLOWED_LEAD_STAGE_TRANSITIONS: Readonly<
  Record<LeadStage, readonly LeadStage[]>
> = {
  New: ['Qualified', 'Archived'],
  Qualified: ['New', 'Contacted', 'Archived'],
  Contacted: ['Qualified', 'Booked', 'Archived'],
  Booked: ['Contacted', 'Archived'],
  Archived: ['New', 'Qualified'],
};

export function getAllowedNextStages(stage: LeadStage): readonly LeadStage[] {
  return ALLOWED_LEAD_STAGE_TRANSITIONS[stage];
}

export function canTransitionLeadStage(
  from: LeadStage,
  to: LeadStage,
): boolean {
  if (from === to) {
    return false;
  }
  return ALLOWED_LEAD_STAGE_TRANSITIONS[from].includes(to);
}

export function assertValidLeadStageTransition(
  from: LeadStage,
  to: LeadStage,
): void {
  if (!canTransitionLeadStage(from, to)) {
    const allowed = ALLOWED_LEAD_STAGE_TRANSITIONS[from];
    throw new ValidationError(
      `Invalid CRM lead stage transition from '${from}' to '${to}'. Allowed transitions: ${allowed.join(', ')}.`,
      {
        field: 'stage',
        from,
        to,
        allowed: [...allowed],
      },
    );
  }
}
