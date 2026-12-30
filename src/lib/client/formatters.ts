import type {
  BuyingStage,
  JobStatus,
  LedgerEntryType,
  Priority,
  Role,
  SignalSource,
} from '@/core/shared/domain-types';

export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(' ');
}

const SOURCE_LABELS: Record<SignalSource, string> = {
  reddit: 'Reddit',
  github_issues: 'GitHub Issues',
  hacker_news: 'Hacker News',
  product_hunt: 'Product Hunt',
  web_community: 'Web Community',
  http_feed: 'HTTP Feed',
};

const BUYING_STAGE_LABELS: Record<BuyingStage, string> = {
  awareness: 'Awareness',
  consideration: 'Consideration',
  evaluation: 'Evaluation',
  decision: 'Decision',
};

const PRIORITY_LABELS: Record<Priority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
};

const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  dead_letter: 'Dead Letter',
  canceled: 'Canceled',
};

const LEDGER_ENTRY_TYPE_LABELS: Record<LedgerEntryType, string> = {
  grant: 'Grant',
  reserve: 'Reserve',
  commit: 'Commit',
  refund: 'Refund',
  adjustment: 'Adjustment',
};

const ROLE_LABELS: Record<Role, string> = {
  Owner: 'Owner',
  Analyst: 'Analyst',
  Viewer: 'Viewer',
};

const CREDIT_ACTION_LABELS: Record<string, string> = {
  ...SOURCE_LABELS,
  ai_triage: 'AI Triage',
  ai_draft_reply: 'AI Draft Reply',
  grant: 'Credit Grant',
  manual_adjustment: 'Adjustment',
};

export function formatSourceLabel(source: string): string {
  return (SOURCE_LABELS as Record<string, string>)[source] ?? humanizeSlug(source);
}

export function formatBuyingStageLabel(stage: string): string {
  return (BUYING_STAGE_LABELS as Record<string, string>)[stage] ?? humanizeSlug(stage);
}

export function formatPriorityLabel(priority: string): string {
  return (PRIORITY_LABELS as Record<string, string>)[priority] ?? humanizeSlug(priority);
}

export function formatJobStatusLabel(status: string): string {
  return (JOB_STATUS_LABELS as Record<string, string>)[status] ?? humanizeSlug(status);
}

export function formatLedgerEntryTypeLabel(entryType: string): string {
  return (
    (LEDGER_ENTRY_TYPE_LABELS as Record<string, string>)[entryType] ??
    humanizeSlug(entryType)
  );
}

export function formatRoleLabel(role: string): string {
  return (ROLE_LABELS as Record<string, string>)[role] ?? humanizeSlug(role);
}

export function formatCreditActionLabel(action: string): string {
  return (CREDIT_ACTION_LABELS as Record<string, string>)[action] ?? humanizeSlug(action);
}

export function humanizeSlug(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function formatCurrencyUsd(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(Number.isFinite(amount) ? amount : 0);
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(Number.isFinite(value) ? value : 0);
}

export function formatPercent(value: number, decimals = 0): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe.toFixed(decimals)}%`;
}

export function formatCadence(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

export function formatShortDate(dateInput: string | Date): string {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function formatDateTime(dateInput: string | Date | null | undefined): string {
  if (!dateInput) return '—';
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatRelativeTime(
  dateInput: string | Date | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!dateInput) return 'Never';
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const timeMs = date.getTime();
  if (Number.isNaN(timeMs)) return '—';

  const diffSec = Math.round((nowMs - timeMs) / 1000);
  if (Math.abs(diffSec) < 45) return diffSec >= 0 ? 'Just now' : 'In a moment';

  const absSec = Math.abs(diffSec);
  const suffix = diffSec >= 0 ? 'ago' : 'from now';
  if (absSec < 3600) {
    const mins = Math.round(absSec / 60);
    return `${mins}m ${suffix}`;
  }
  if (absSec < 86_400) {
    const hours = Math.round(absSec / 3600);
    return `${hours}h ${suffix}`;
  }
  const days = Math.round(absSec / 86_400);
  if (days < 30) {
    return `${days}d ${suffix}`;
  }
  return formatShortDate(date);
}

export function isSafeHttpUrl(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function safeExternalHref(raw: string | null | undefined): string | null {
  if (!isSafeHttpUrl(raw)) return null;
  return raw!.trim();
}

export function shortenId(id: string | null | undefined, keep = 8): string {
  if (!id) return '—';
  const parts = id.split('_');
  if (parts.length >= 2 && parts[0] && parts[1]) {
    const tail = parts.slice(1).join('_');
    if (tail.length <= keep) return id;
    return `${parts[0]}_${tail.slice(0, keep)}`;
  }
  if (id.length <= keep + 4) return id;
  return `${id.slice(0, keep)}…`;
}
