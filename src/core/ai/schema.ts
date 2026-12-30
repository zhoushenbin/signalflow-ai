import { z } from 'zod';
import {
  BUYING_STAGES,
  PRIORITIES,
  type BuyingStage,
  type ModelMode,
  type Priority,
} from '../shared/domain-types';
import { ValidationError } from '../shared/errors';
import type { AiTriageRecord } from '../storage/types';

export const BANNED_PLACEHOLDER_CHECKS: ReadonlyArray<{
  label: string;
  pattern: RegExp;
}> = [
  { label: 'TODO', pattern: /(?:^|[^a-z])todo(?:$|[^a-z])/i },
  { label: 'TBD', pattern: /(?:^|[^a-z])tbd(?:$|[^a-z])/i },
  { label: '[Insert', pattern: /\[insert/i },
  { label: '{{', pattern: /\{\{/ },
  { label: '}}', pattern: /\}\}/ },
  { label: '<company>', pattern: /<company>/i },
  { label: 'Lorem ipsum', pattern: /lorem\s+ipsum/i },
];

export function findBannedPlaceholder(text: string): string | null {
  for (const check of BANNED_PLACEHOLDER_CHECKS) {
    if (check.pattern.test(text)) {
      return check.label;
    }
  }
  return null;
}

export function hasBannedPlaceholder(text: string): boolean {
  return findBannedPlaceholder(text) !== null;
}

export const TriageResultSchema = z.object({
  intentScore: z.number().int().min(0).max(100),
  buyingStage: z.enum(BUYING_STAGES),
  priority: z.enum(PRIORITIES),
  confidence: z.number().finite().min(0).max(1),
  painPoints: z
    .array(z.string().trim().min(4).max(240))
    .min(2)
    .max(5),
  recommendedAngle: z.string().trim().min(10).max(500),
  humanReviewDraftReply: z.string().trim().min(20).max(1500),
});

export type TriageResult = z.infer<typeof TriageResultSchema>;

export interface TriageSemanticValidationResult {
  valid: boolean;
  violations: string[];
}

export function validateTriageSemantics(
  result: TriageResult,
): TriageSemanticValidationResult {
  const violations: string[] = [];

  // Intent-to-priority consistency invariants
  if (
    result.intentScore >= 85 &&
    result.priority !== 'high' &&
    result.priority !== 'urgent'
  ) {
    violations.push(
      `intentScore (${result.intentScore}) >= 85 requires priority 'high' or 'urgent', received '${result.priority}'.`,
    );
  } else if (
    result.intentScore >= 65 &&
    result.priority !== 'medium' &&
    result.priority !== 'high' &&
    result.priority !== 'urgent'
  ) {
    violations.push(
      `intentScore (${result.intentScore}) >= 65 requires priority 'medium', 'high', or 'urgent', received '${result.priority}'.`,
    );
  } else if (
    result.intentScore < 40 &&
    result.priority !== 'low' &&
    result.priority !== 'medium'
  ) {
    violations.push(
      `intentScore (${result.intentScore}) < 40 requires priority 'low' or 'medium', received '${result.priority}'.`,
    );
  }

  // Zero banned placeholder leaks across all generated text fields
  const anglePlaceholder = findBannedPlaceholder(result.recommendedAngle);
  if (anglePlaceholder !== null) {
    violations.push(
      `recommendedAngle contains banned placeholder token '${anglePlaceholder}'.`,
    );
  }

  const draftPlaceholder = findBannedPlaceholder(result.humanReviewDraftReply);
  if (draftPlaceholder !== null) {
    violations.push(
      `humanReviewDraftReply contains banned placeholder token '${draftPlaceholder}'.`,
    );
  }

  for (let i = 0; i < result.painPoints.length; i += 1) {
    const itemPlaceholder = findBannedPlaceholder(result.painPoints[i]!);
    if (itemPlaceholder !== null) {
      violations.push(
        `painPoints[${i}] contains banned placeholder token '${itemPlaceholder}'.`,
      );
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

export function assertTriageSemantics(result: TriageResult): void {
  const check = validateTriageSemantics(result);
  if (!check.valid) {
    throw new ValidationError(
      `AI triage output failed semantic invariants: ${check.violations.join(' ')}`,
      { violations: check.violations },
    );
  }
}

export function parseAndValidateTriageResult(raw: unknown): TriageResult {
  const parsedResult = TriageResultSchema.safeParse(raw);
  if (!parsedResult.success) {
    const issues = parsedResult.error.issues.map(
      (issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`,
    );
    throw new ValidationError(
      `AI triage output failed schema validation: ${issues.join('; ')}`,
      { issues },
    );
  }

  assertTriageSemantics(parsedResult.data);
  return parsedResult.data;
}

export const BYOK_MODEL_REGEX = /^[A-Za-z0-9._:/-]{1,64}$/;

const SECRET_MODEL_PATTERNS: readonly RegExp[] = [
  /^sk-/i,
  /^gsk_/i,
  /^AIza/,
  /bearer\s+/i,
  /sk-[A-Za-z0-9_-]{8,}/,
  /gsk_[A-Za-z0-9_-]{8,}/,
  /AIza[0-9A-Za-z_-]{20,}/,
];

/**
 * Validates `x-byok-model` strictly so API credentials accidentally pasted into
 * the model field are rejected with `400 VALIDATION_ERROR` and never echoed.
 */
export function validateByokModel(model: string, apiKey?: string): string {
  if (typeof model !== 'string' || !BYOK_MODEL_REGEX.test(model)) {
    throw new ValidationError(
      'x-byok-model must be 1-64 characters matching [A-Za-z0-9._:/-].',
      { field: 'x-byok-model' },
    );
  }

  const trimmedKey = apiKey?.trim();
  if (
    (apiKey !== undefined && apiKey.length > 0 && model === apiKey) ||
    (trimmedKey !== undefined &&
      trimmedKey.length > 0 &&
      model.trim() === trimmedKey)
  ) {
    throw new ValidationError(
      'x-byok-model must not contain an API key.',
      { field: 'x-byok-model' },
    );
  }

  for (const pattern of SECRET_MODEL_PATTERNS) {
    if (pattern.test(model)) {
      throw new ValidationError(
        'x-byok-model appears to contain a secret credential rather than a model identifier.',
        { field: 'x-byok-model' },
      );
    }
  }

  return model;
}

export interface TriageMetaEventData {
  signalId: string;
  mode: ModelMode;
  modelId: string;
  reservationId: string;
  creditCost: number;
  startedAt: string;
}

export interface TriageDeltaEventData {
  channel: 'reasoning' | 'draft';
  text: string;
  seq: number;
}

export interface TriageResultEventData {
  triage: AiTriageRecord;
  result: TriageResult;
  creditCost: number;
  creditsRemaining: number;
}

export interface TriageErrorEventData {
  code: string;
  message: string;
  refunded: boolean;
}

export interface TriageDoneEventData {
  ok: boolean;
  signalId: string;
  mode: ModelMode;
  modelId: string;
  refunded: boolean;
  completedAt: string;
}

export type TriageSseEvent =
  | { type: 'meta'; data: TriageMetaEventData }
  | { type: 'delta'; data: TriageDeltaEventData }
  | { type: 'result'; data: TriageResultEventData }
  | { type: 'error'; data: TriageErrorEventData }
  | { type: 'done'; data: TriageDoneEventData };

export function formatSseEvent(event: TriageSseEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export type { BuyingStage, Priority };
