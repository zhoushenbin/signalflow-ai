import { findBannedPlaceholder } from '../ai/schema';
import {
  executeIdempotent,
  validateIdempotencyKey,
} from '../credits/idempotency';
import { SystemClock, type Clock } from '../shared/clock';
import {
  LEAD_STAGES,
  type LeadStage,
  type Role,
} from '../shared/domain-types';
import { NotFoundError, ValidationError } from '../shared/errors';
import { createId } from '../shared/ids';
import type {
  AiTriageRecord,
  CrmLeadRecord,
  ListLeadsFilter,
  StorageAdapter,
  TransactionalUnitOfWork,
} from '../storage/types';
import { assertPermission } from '../tenant/rbac';
import {
  buildExportFilename,
  buildExportHeaders,
  exportLeadsCsv,
  exportLeadsJson,
} from './export';
import { assertValidLeadStageTransition } from './state-machine';
import {
  MAX_APPROVED_DRAFT_REPLY_LENGTH,
  MAX_COMPANY_OR_HANDLE_LENGTH,
  MAX_ESTIMATED_VALUE_USD,
  MAX_LEAD_NEXT_ACTION_LENGTH,
  MAX_LEAD_NOTES_LENGTH,
  MAX_LEAD_SOURCE_LENGTH,
  MAX_LEAD_TITLE_LENGTH,
  type ApproveReplyInput,
  type ApproveReplyResult,
  type CreateManualLeadIdempotentInput,
  type CreateManualLeadResult,
  type ExportFormat,
  type ExportLeadsResult,
  type LeadDetail,
  type PromoteSignalResult,
  type UpdateLeadServiceInput,
} from './types';

function isLeadStage(value: unknown): value is LeadStage {
  return (
    typeof value === 'string' &&
    (LEAD_STAGES as readonly string[]).includes(value)
  );
}

function validateEstimatedValueUsd(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_ESTIMATED_VALUE_USD
  ) {
    throw new ValidationError(
      `estimatedValueUsd must be an integer between 0 and ${MAX_ESTIMATED_VALUE_USD}.`,
      { field: 'estimatedValueUsd' },
    );
  }
  return value;
}

function deriveInitialLeadValue(triage: AiTriageRecord | null): number {
  if (!triage) {
    return 15_000;
  }
  switch (triage.priority) {
    case 'urgent':
      return 48_000;
    case 'high':
      return 36_000;
    case 'medium':
      return 24_000;
    case 'low':
      return 15_000;
  }
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  return value instanceof Date ? value : new Date(value);
}

function reviveLeadRecord(raw: CrmLeadRecord): CrmLeadRecord {
  return {
    ...raw,
    replyApprovedAt: toDateOrNull(raw.replyApprovedAt),
    replyCopiedAt: toDateOrNull(raw.replyCopiedAt),
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(raw.createdAt),
    updatedAt: raw.updatedAt instanceof Date ? raw.updatedAt : new Date(raw.updatedAt),
  };
}

export class CrmService {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly clock: Clock = new SystemClock(),
  ) {}

  /**
   * Human-in-the-Loop (HITL) reply approval and manual-copy confirmation.
   * Requires existing triage, explicit `humanConfirmed === true`, non-empty
   * placeholder-free draft, and `manual_copy` delivery channel. Never posts
   * externally.
   */
  async approveReply(
    tenantId: string,
    signalId: string,
    actorRole: Role,
    input: ApproveReplyInput,
  ): Promise<ApproveReplyResult> {
    assertPermission(actorRole, 'signals:approve_reply');

    if (input.humanConfirmed !== true) {
      throw new ValidationError(
        'Explicit human confirmation (humanConfirmed: true) is required before approving a reply.',
        { field: 'humanConfirmed' },
      );
    }

    const deliveryChannel = input.deliveryChannel ?? 'manual_copy';
    if (deliveryChannel !== 'manual_copy') {
      throw new ValidationError(
        "Only 'manual_copy' deliveryChannel is supported; automated outbound posting is forbidden.",
        { field: 'deliveryChannel' },
      );
    }

    if (typeof input.draftReply !== 'string') {
      throw new ValidationError('draftReply must be a non-empty string.', {
        field: 'draftReply',
      });
    }

    const trimmedDraft = input.draftReply.trim();
    if (
      trimmedDraft.length === 0 ||
      trimmedDraft.length > MAX_APPROVED_DRAFT_REPLY_LENGTH
    ) {
      throw new ValidationError(
        `draftReply must be between 1 and ${MAX_APPROVED_DRAFT_REPLY_LENGTH} characters after trimming.`,
        { field: 'draftReply' },
      );
    }

    const placeholder = findBannedPlaceholder(trimmedDraft);
    if (placeholder !== null) {
      throw new ValidationError(
        `draftReply contains forbidden placeholder token '${placeholder}'.`,
        { field: 'draftReply', placeholder },
      );
    }

    return this.storage.runInTransaction(async (tx) => {
      const signal = await tx.getSignalById(tenantId, signalId);
      if (!signal) {
        throw new NotFoundError('Signal not found in active workspace.', {
          signalId,
        });
      }

      const existingTriage = await tx.getAiTriageBySignalId(tenantId, signalId);
      if (!existingTriage) {
        throw new ValidationError(
          'Signal must be triaged before approving a reply draft.',
          { signalId },
        );
      }

      const now = this.clock.now();
      const updatedTriage = await tx.updateAiTriageApproval(tenantId, signalId, {
        editedDraftReply: trimmedDraft,
        humanApprovedAt: now,
        humanApprovedByRole: actorRole,
        replyCopiedAt: now,
        updatedAt: now,
      });
      if (!updatedTriage) {
        throw new NotFoundError('AI triage record not found for signal.', {
          signalId,
        });
      }

      const linkedLead = await tx.syncLeadReplyApprovalBySignalId(
        tenantId,
        signalId,
        {
          approvedReplySnapshot: trimmedDraft,
          replyApprovedAt: now,
          replyCopiedAt: now,
          updatedAt: now,
        },
      );

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'triage',
        entityId: updatedTriage.id,
        action: 'reply_approved',
        fromState: existingTriage.humanApprovedAt
          ? 'approved_manual_copy'
          : 'unapproved',
        toState: 'approved_manual_copy',
        metadata: {
          signalId,
          deliveryChannel: 'manual_copy',
          linkedLeadId: linkedLead?.id ?? null,
        },
        createdAt: now,
      });

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'triage',
        entityId: updatedTriage.id,
        action: 'reply_copied_for_manual_send',
        fromState: 'approved_manual_copy',
        toState: 'copied_for_manual_send',
        metadata: {
          signalId,
          deliveryChannel: 'manual_copy',
          linkedLeadId: linkedLead?.id ?? null,
        },
        createdAt: now,
      });

      if (linkedLead) {
        await tx.appendAuditLog({
          id: createId('aud'),
          tenantId,
          actorRole,
          entityType: 'lead',
          entityId: linkedLead.id,
          action: 'reply_copied_for_manual_send',
          fromState: linkedLead.stage,
          toState: linkedLead.stage,
          metadata: {
            signalId,
            triageId: updatedTriage.id,
            deliveryChannel: 'manual_copy',
          },
          createdAt: now,
        });
      }

      return {
        triage: updatedTriage,
        linkedLead,
        deliveryChannel: 'manual_copy',
      };
    });
  }

  /**
   * Race-safe signal-to-CRM promotion using partial unique index
   * `(tenant_id, signal_id) WHERE signal_id IS NOT NULL`.
   * Sets initial stage to `Qualified` when triaged with `intentScore >= 75`,
   * otherwise `New`.
   */
  async promoteSignal(
    tenantId: string,
    signalId: string,
    actorRole: Role,
  ): Promise<PromoteSignalResult> {
    assertPermission(actorRole, 'signals:promote');

    return this.storage.runInTransaction(async (tx) => {
      const signal = await tx.getSignalById(tenantId, signalId);
      if (!signal) {
        throw new NotFoundError('Signal not found in active workspace.', {
          signalId,
        });
      }

      const triage = await tx.getAiTriageBySignalId(tenantId, signalId);
      const stage: LeadStage =
        triage !== null && triage.intentScore >= 75 ? 'Qualified' : 'New';
      const estimatedValueUsd = deriveInitialLeadValue(triage);
      const now = this.clock.now();

      const approvedSnapshot =
        triage?.humanApprovedAt !== null && triage?.humanApprovedAt !== undefined
          ? (triage.editedDraftReply ?? triage.humanReviewDraftReply)
          : null;

      const companyOrHandle = `${signal.author} (${signal.community})`.slice(
        0,
        MAX_COMPANY_OR_HANDLE_LENGTH,
      );
      const title = signal.title.slice(0, MAX_LEAD_TITLE_LENGTH);
      const notes = (
        triage ? triage.recommendedAngle : signal.body
      ).slice(0, MAX_LEAD_NOTES_LENGTH);
      const nextAction = triage
        ? 'Review human-approved draft reply and follow up manually'
        : 'Run AI lead triage to qualify buying intent';

      const { lead, created } = await tx.promoteSignalToLead({
        id: createId('lead'),
        tenantId,
        signalId,
        triageId: triage?.id ?? null,
        companyOrHandle,
        title,
        source: signal.source,
        stage,
        estimatedValueUsd,
        notes,
        nextAction,
        approvedReplySnapshot: approvedSnapshot,
        replyApprovedAt: triage?.humanApprovedAt ?? null,
        replyCopiedAt: triage?.replyCopiedAt ?? null,
        createdAt: now,
        updatedAt: now,
      });

      if (created) {
        await tx.appendAuditLog({
          id: createId('aud'),
          tenantId,
          actorRole,
          entityType: 'lead',
          entityId: lead.id,
          action: 'lead_promoted',
          fromState: null,
          toState: lead.stage,
          metadata: {
            signalId,
            triageId: triage?.id ?? null,
            intentScore: triage?.intentScore ?? null,
          },
          createdAt: now,
        });
      }

      return {
        lead,
        alreadyPromoted: !created,
      };
    });
  }

  async listLeads(
    tenantId: string,
    actorRole: Role,
    filter: ListLeadsFilter = {},
  ): Promise<CrmLeadRecord[]> {
    assertPermission(actorRole, 'leads:read');
    return this.storage.listLeads(tenantId, filter);
  }

  /**
   * Creates a manual CRM lead (`signal_id = null`, `triage_id = null`) with
   * strict field allowlisting and optional single-tx `Idempotency-Key` support.
   */
  async createManualLead(
    tenantId: string,
    actorRole: Role,
    input: CreateManualLeadIdempotentInput,
  ): Promise<CreateManualLeadResult> {
    assertPermission(actorRole, 'leads:create');

    if (typeof input.companyOrHandle !== 'string') {
      throw new ValidationError('companyOrHandle must be a non-empty string.', {
        field: 'companyOrHandle',
      });
    }
    const companyOrHandle = input.companyOrHandle;
    if (
      companyOrHandle.trim().length === 0 ||
      companyOrHandle.length > MAX_COMPANY_OR_HANDLE_LENGTH
    ) {
      throw new ValidationError(
        `companyOrHandle must be 1-${MAX_COMPANY_OR_HANDLE_LENGTH} characters.`,
        { field: 'companyOrHandle' },
      );
    }

    if (typeof input.title !== 'string') {
      throw new ValidationError('title must be a non-empty string.', {
        field: 'title',
      });
    }
    const title = input.title;
    if (title.trim().length === 0 || title.length > MAX_LEAD_TITLE_LENGTH) {
      throw new ValidationError(
        `title must be 1-${MAX_LEAD_TITLE_LENGTH} characters.`,
        { field: 'title' },
      );
    }

    const rawSource = input.source ?? 'manual';
    if (typeof rawSource !== 'string') {
      throw new ValidationError('source must be a string.', {
        field: 'source',
      });
    }
    const source = rawSource.trim();
    if (source.length === 0 || source.length > MAX_LEAD_SOURCE_LENGTH) {
      throw new ValidationError(
        `source must be 1-${MAX_LEAD_SOURCE_LENGTH} characters.`,
        { field: 'source' },
      );
    }

    const stage: LeadStage = input.stage ?? 'New';
    if (!isLeadStage(stage)) {
      throw new ValidationError(
        `stage must be one of: ${LEAD_STAGES.join(', ')}.`,
        { field: 'stage' },
      );
    }

    const estimatedValueUsd =
      input.estimatedValueUsd !== undefined
        ? validateEstimatedValueUsd(input.estimatedValueUsd)
        : 0;

    const rawNotes = input.notes ?? '';
    if (typeof rawNotes !== 'string' || rawNotes.length > MAX_LEAD_NOTES_LENGTH) {
      throw new ValidationError(
        `notes must be a string of at most ${MAX_LEAD_NOTES_LENGTH} characters.`,
        { field: 'notes' },
      );
    }

    let nextAction: string | null = null;
    if (input.nextAction !== undefined && input.nextAction !== null) {
      if (
        typeof input.nextAction !== 'string' ||
        input.nextAction.length > MAX_LEAD_NEXT_ACTION_LENGTH
      ) {
        throw new ValidationError(
          `nextAction must be a string of at most ${MAX_LEAD_NEXT_ACTION_LENGTH} characters.`,
          { field: 'nextAction' },
        );
      }
      nextAction = input.nextAction.trim().length > 0 ? input.nextAction : null;
    }

    const normalizedPayload = {
      companyOrHandle,
      title,
      source,
      stage,
      estimatedValueUsd,
      notes: rawNotes,
      nextAction,
    };

    const createInTx = async (
      tx: TransactionalUnitOfWork,
    ): Promise<{ status: number; body: CrmLeadRecord; resourceId: string }> => {
      const now = this.clock.now();
      const lead = await tx.createLead({
        id: createId('lead'),
        tenantId,
        signalId: null,
        triageId: null,
        companyOrHandle,
        title,
        source,
        stage,
        estimatedValueUsd,
        notes: rawNotes,
        nextAction,
        approvedReplySnapshot: null,
        replyApprovedAt: null,
        replyCopiedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'lead',
        entityId: lead.id,
        action: 'lead_created',
        fromState: null,
        toState: lead.stage,
        metadata: {
          source: lead.source,
          estimatedValueUsd: lead.estimatedValueUsd,
        },
        createdAt: now,
      });

      return { status: 201, body: lead, resourceId: lead.id };
    };

    if (input.idempotencyKey !== undefined) {
      validateIdempotencyKey(input.idempotencyKey);
      const idempotentResult = await executeIdempotent<CrmLeadRecord>({
        storage: this.storage,
        tenantId,
        scope: input.idempotencyScope ?? 'POST /api/leads',
        key: input.idempotencyKey,
        requestPayload: input.requestPayload ?? normalizedPayload,
        clock: this.clock,
        execute: createInTx,
      });
      return {
        lead: reviveLeadRecord(idempotentResult.body),
        status: idempotentResult.status,
        replayed: idempotentResult.replayed,
      };
    }

    const result = await this.storage.runInTransaction(createInTx);
    return {
      lead: result.body,
      status: result.status,
      replayed: false,
    };
  }

  async getLeadDetail(
    tenantId: string,
    leadId: string,
    actorRole: Role,
  ): Promise<LeadDetail> {
    assertPermission(actorRole, 'leads:read');

    const lead = await this.storage.getLeadById(tenantId, leadId);
    if (!lead) {
      throw new NotFoundError('CRM lead not found in active workspace.', {
        leadId,
      });
    }

    const [signal, triage, auditLogs] = await Promise.all([
      lead.signalId
        ? this.storage.getSignalById(tenantId, lead.signalId)
        : Promise.resolve(null),
      lead.signalId
        ? this.storage.getAiTriageBySignalId(tenantId, lead.signalId)
        : Promise.resolve(null),
      this.storage.listAuditLogs(tenantId, {
        entityType: 'lead',
        entityId: lead.id,
      }),
    ]);

    return {
      lead,
      triage,
      signal,
      auditLogs,
    };
  }

  async updateLead(
    tenantId: string,
    leadId: string,
    actorRole: Role,
    input: UpdateLeadServiceInput,
  ): Promise<CrmLeadRecord> {
    assertPermission(actorRole, 'leads:update');

    const hasMutation =
      input.stage !== undefined ||
      input.estimatedValueUsd !== undefined ||
      input.notes !== undefined ||
      input.nextAction !== undefined;
    if (!hasMutation) {
      throw new ValidationError(
        'At least one updatable field (stage, estimatedValueUsd, notes, nextAction) is required.',
      );
    }

    if (input.stage !== undefined && !isLeadStage(input.stage)) {
      throw new ValidationError(
        `stage must be one of: ${LEAD_STAGES.join(', ')}.`,
        { field: 'stage' },
      );
    }

    const validatedValue =
      input.estimatedValueUsd !== undefined
        ? validateEstimatedValueUsd(input.estimatedValueUsd)
        : undefined;

    if (
      input.notes !== undefined &&
      (typeof input.notes !== 'string' ||
        input.notes.length > MAX_LEAD_NOTES_LENGTH)
    ) {
      throw new ValidationError(
        `notes must be a string of at most ${MAX_LEAD_NOTES_LENGTH} characters.`,
        { field: 'notes' },
      );
    }

    let validatedNextAction: string | null | undefined = undefined;
    if (input.nextAction !== undefined) {
      if (input.nextAction === null) {
        validatedNextAction = null;
      } else if (
        typeof input.nextAction !== 'string' ||
        input.nextAction.length > MAX_LEAD_NEXT_ACTION_LENGTH
      ) {
        throw new ValidationError(
          `nextAction must be a string of at most ${MAX_LEAD_NEXT_ACTION_LENGTH} characters.`,
          { field: 'nextAction' },
        );
      } else {
        validatedNextAction =
          input.nextAction.trim().length > 0 ? input.nextAction : null;
      }
    }

    return this.storage.runInTransaction(async (tx) => {
      const existing = await tx.lockLeadRow(tenantId, leadId);
      if (!existing) {
        throw new NotFoundError('CRM lead not found in active workspace.', {
          leadId,
        });
      }

      if (input.stage !== undefined) {
        assertValidLeadStageTransition(existing.stage, input.stage);
      }

      const now = this.clock.now();
      const updated = await tx.updateLead(tenantId, leadId, {
        stage: input.stage,
        estimatedValueUsd: validatedValue,
        notes: input.notes,
        nextAction: validatedNextAction,
        updatedAt: now,
      });
      if (!updated) {
        throw new NotFoundError('CRM lead not found in active workspace.', {
          leadId,
        });
      }

      const changedFields: string[] = [];
      if (input.stage !== undefined) changedFields.push('stage');
      if (validatedValue !== undefined) changedFields.push('estimatedValueUsd');
      if (input.notes !== undefined) changedFields.push('notes');
      if (validatedNextAction !== undefined) changedFields.push('nextAction');

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'lead',
        entityId: updated.id,
        action: input.stage !== undefined ? 'stage_changed' : 'lead_updated',
        fromState: existing.stage,
        toState: updated.stage,
        metadata: {
          changedFields,
          ...(validatedValue !== undefined
            ? { estimatedValueUsd: validatedValue }
            : {}),
        },
        createdAt: now,
      });

      return updated;
    });
  }

  async exportLeads(
    tenantId: string,
    actorRole: Role,
    format: string,
  ): Promise<ExportLeadsResult> {
    assertPermission(actorRole, 'leads:export');

    if (format !== 'csv' && format !== 'json') {
      throw new ValidationError("Export format must be 'csv' or 'json'.", {
        field: 'format',
      });
    }

    const typedFormat: ExportFormat = format;
    const tenant = await this.storage.getTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundError('Active workspace not found.', { tenantId });
    }

    const leads = await this.storage.listLeads(tenantId);
    const filename = buildExportFilename(tenant.slug, typedFormat);
    const headers = buildExportHeaders(tenant.slug, typedFormat);
    const body =
      typedFormat === 'csv'
        ? exportLeadsCsv(leads)
        : exportLeadsJson(leads, tenant, this.clock.now());

    return {
      format: typedFormat,
      filename,
      contentType: headers['Content-Type']!,
      headers,
      body,
      count: leads.length,
    };
  }
}
