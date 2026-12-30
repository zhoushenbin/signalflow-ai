import type { LeadStage } from '../shared/domain-types';
import type {
  AiTriageRecord,
  CrmAuditLogRecord,
  CrmLeadRecord,
  SignalRecord,
} from '../storage/types';

export const MAX_ESTIMATED_VALUE_USD = 100_000_000;
export const MAX_COMPANY_OR_HANDLE_LENGTH = 160;
export const MAX_LEAD_TITLE_LENGTH = 240;
export const MAX_LEAD_SOURCE_LENGTH = 64;
export const MAX_LEAD_NOTES_LENGTH = 4_000;
export const MAX_LEAD_NEXT_ACTION_LENGTH = 500;
export const MAX_APPROVED_DRAFT_REPLY_LENGTH = 1_500;

export type ExportFormat = 'csv' | 'json';

export interface ApproveReplyInput {
  draftReply: string;
  humanConfirmed: boolean;
  deliveryChannel?: 'manual_copy';
}

export interface ApproveReplyResult {
  triage: AiTriageRecord;
  linkedLead: CrmLeadRecord | null;
  deliveryChannel: 'manual_copy';
}

export interface PromoteSignalResult {
  lead: CrmLeadRecord;
  alreadyPromoted: boolean;
}

export interface CreateManualLeadInput {
  companyOrHandle: string;
  title: string;
  source?: string;
  stage?: LeadStage;
  estimatedValueUsd?: number;
  notes?: string;
  nextAction?: string | null;
}

export interface CreateManualLeadIdempotentInput extends CreateManualLeadInput {
  idempotencyKey?: string;
  idempotencyScope?: string;
  requestPayload?: unknown;
}

export interface CreateManualLeadResult {
  lead: CrmLeadRecord;
  status: number;
  replayed: boolean;
}

export interface UpdateLeadServiceInput {
  stage?: LeadStage;
  estimatedValueUsd?: number;
  notes?: string;
  nextAction?: string | null;
}

export interface LeadDetail {
  lead: CrmLeadRecord;
  triage: AiTriageRecord | null;
  signal: SignalRecord | null;
  auditLogs: CrmAuditLogRecord[];
}

export interface ExportLeadsResult {
  format: ExportFormat;
  filename: string;
  contentType: string;
  headers: Record<string, string>;
  body: string;
  count: number;
}
