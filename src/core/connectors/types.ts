import type { SignalSource } from '../shared/domain-types';
import type { MonitorRecord } from '../storage/types';

export interface NormalizedSignalItem {
  externalId: string;
  url: string;
  author: string;
  community: string;
  title: string;
  body: string;
  matchedKeywords: string[];
  competitorMentions: string[];
  engagementScore: number;
  publishedAt: Date;
}

export interface ConnectorContext {
  tenantId: string;
  tenantSlug?: string;
  monitor: MonitorRecord;
  jobId: string;
  now: Date;
  signal?: AbortSignal;
}

export interface ConnectorFetchResult {
  items: NormalizedSignalItem[];
  metadata?: Record<string, unknown>;
}

export interface SignalConnector {
  readonly source: SignalSource;
  fetchSignals(ctx: ConnectorContext): Promise<ConnectorFetchResult>;
}
