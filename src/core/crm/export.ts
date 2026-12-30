import type { CrmLeadRecord } from '../storage/types';
import type { ExportFormat } from './types';

/**
 * Matches spreadsheet formula injection triggers (including leading ASCII/Unicode
 * whitespace or C0/C1 control characters, fullwidth math/at symbols, and standalone
 * leading `\t` / `\r` control characters).
 *
 * CRITICAL (TSEC-09): This regex MUST run BEFORE `\r\n` / `\r` -> `\n`
 * normalization so standalone `"\rcmd"` is neutralized as `"'\ncmd"` and
 * standalone `"\tcmd"` as `"'\tcmd"`, while `"\n=1+1"` is neutralized as
 * `"'\n=1+1"`.
 */
export const CSV_FORMULA_TRIGGER_REGEX =
  /^[\s\u0000-\u001F\u007F-\u009F]*[=+\-@|\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;

export const LEAD_CSV_HEADERS = [
  'id',
  'companyOrHandle',
  'title',
  'source',
  'stage',
  'estimatedValueUsd',
  'notes',
  'nextAction',
  'approvedReplySnapshot',
  'replyApprovedAt',
  'replyCopiedAt',
  'createdAt',
  'updatedAt',
] as const;

export function serializeCsvCell(raw: unknown): string {
  const str =
    raw === null || raw === undefined
      ? ''
      : raw instanceof Date
        ? raw.toISOString()
        : String(raw);

  // Step 1: Neutralize formula-injection triggers BEFORE normalizing \r -> \n.
  const neutralized = CSV_FORMULA_TRIGGER_REGEX.test(str) ? `'${str}` : str;

  // Step 2: Normalize embedded CRLF / CR line endings to LF inside cell values.
  const normalized = neutralized.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Step 3: Escape internal double quotes and unconditionally wrap in quotes.
  const escaped = normalized.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function exportLeadsCsv(leads: readonly CrmLeadRecord[]): string {
  const rows: string[] = [
    LEAD_CSV_HEADERS.map((header) => serializeCsvCell(header)).join(','),
  ];

  for (const lead of leads) {
    const cells = [
      lead.id,
      lead.companyOrHandle,
      lead.title,
      lead.source,
      lead.stage,
      lead.estimatedValueUsd,
      lead.notes,
      lead.nextAction ?? '',
      lead.approvedReplySnapshot ?? '',
      lead.replyApprovedAt ? lead.replyApprovedAt.toISOString() : '',
      lead.replyCopiedAt ? lead.replyCopiedAt.toISOString() : '',
      lead.createdAt.toISOString(),
      lead.updatedAt.toISOString(),
    ];
    rows.push(cells.map((cell) => serializeCsvCell(cell)).join(','));
  }

  return rows.join('\r\n');
}

export function exportLeadsJson(
  leads: readonly CrmLeadRecord[],
  tenant: { id: string; slug: string; name: string },
  exportedAt: Date,
): string {
  return JSON.stringify(
    {
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
      },
      exportedAt: exportedAt.toISOString(),
      count: leads.length,
      leads: leads.map((lead) => ({
        id: lead.id,
        signalId: lead.signalId,
        triageId: lead.triageId,
        companyOrHandle: lead.companyOrHandle,
        title: lead.title,
        source: lead.source,
        stage: lead.stage,
        estimatedValueUsd: lead.estimatedValueUsd,
        notes: lead.notes,
        nextAction: lead.nextAction,
        approvedReplySnapshot: lead.approvedReplySnapshot,
        replyApprovedAt: lead.replyApprovedAt?.toISOString() ?? null,
        replyCopiedAt: lead.replyCopiedAt?.toISOString() ?? null,
        createdAt: lead.createdAt.toISOString(),
        updatedAt: lead.updatedAt.toISOString(),
      })),
    },
    null,
    2,
  );
}

/**
 * Strips every character outside `[a-z0-9-]` so tenant slugs interpolated into
 * `Content-Disposition` filenames cannot inject header delimiters or paths.
 */
export function sanitizeExportFilenameSlug(slug: string): string {
  const cleaned = slug.replace(/[^a-z0-9-]/gi, '').toLowerCase();
  return cleaned.length > 0 ? cleaned : 'workspace';
}

export function buildExportFilename(
  tenantSlug: string,
  format: ExportFormat,
): string {
  return `signalflow-leads-${sanitizeExportFilenameSlug(tenantSlug)}.${format}`;
}

export function buildExportHeaders(
  tenantSlug: string,
  format: ExportFormat,
): Record<string, string> {
  const filename = buildExportFilename(tenantSlug, format);
  const contentType =
    format === 'csv'
      ? 'text/csv; charset=utf-8'
      : 'application/json; charset=utf-8';
  return {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  };
}
