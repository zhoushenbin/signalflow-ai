export const ROLES = ['Owner', 'Analyst', 'Viewer'] as const;
export type Role = (typeof ROLES)[number];

export const SIGNAL_SOURCES = [
  'reddit',
  'github_issues',
  'hacker_news',
  'product_hunt',
  'web_community',
  'http_feed',
] as const;
export type SignalSource = (typeof SIGNAL_SOURCES)[number];

export const JOB_TYPES = ['monitor_run', 'ai_triage_batch'] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'dead_letter',
  'canceled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const BUYING_STAGES = [
  'awareness',
  'consideration',
  'evaluation',
  'decision',
] as const;
export type BuyingStage = (typeof BUYING_STAGES)[number];

export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const LEAD_STAGES = [
  'New',
  'Qualified',
  'Contacted',
  'Booked',
  'Archived',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const RESERVATION_STATUSES = [
  'reserved',
  'committed',
  'refunded',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const RESERVATION_REFERENCE_TYPES = ['job', 'ai_triage'] as const;
export type ReservationReferenceType =
  (typeof RESERVATION_REFERENCE_TYPES)[number];

export const LEDGER_ENTRY_TYPES = [
  'grant',
  'reserve',
  'commit',
  'refund',
  'adjustment',
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

export const MODEL_MODES = ['zero_key', 'byok'] as const;
export type ModelMode = (typeof MODEL_MODES)[number];
