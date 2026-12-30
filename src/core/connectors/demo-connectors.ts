import {
  CLOUDPULSE_DEMO_FIXTURES,
  METRICFORGE_DEMO_FIXTURES,
  type DemoConnectorSource,
  type DemoSignalFixture,
} from './demo-fixtures';
import type {
  ConnectorContext,
  ConnectorFetchResult,
  NormalizedSignalItem,
  SignalConnector,
} from './types';

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) {
    return;
  }
  const err =
    signal.reason instanceof Error
      ? signal.reason
      : Object.assign(new Error('Connector fetch aborted.'), {
          name: 'AbortError',
        });
  throw err;
}

function selectFixtures(
  source: DemoConnectorSource,
  tenantId: string,
  tenantSlug?: string,
): readonly DemoSignalFixture[] {
  const key = `${tenantId} ${tenantSlug ?? ''}`.toLowerCase();
  if (key.includes('metricforge')) {
    return METRICFORGE_DEMO_FIXTURES[source];
  }
  return CLOUDPULSE_DEMO_FIXTURES[source];
}

function matchTerms(
  haystack: string,
  requestedTerms: readonly string[],
  fallbackTerms: readonly string[],
): string[] {
  const lower = haystack.toLowerCase();
  const matched: string[] = [];
  const seen = new Set<string>();

  for (const term of requestedTerms) {
    const trimmed = term.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key) && lower.includes(key)) {
      seen.add(key);
      matched.push(trimmed);
    }
  }

  for (const term of fallbackTerms) {
    const trimmed = term.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      matched.push(trimmed);
    }
  }

  return matched;
}

function createDemoConnector(source: DemoConnectorSource): SignalConnector {
  return {
    source,
    async fetchSignals(ctx: ConnectorContext): Promise<ConnectorFetchResult> {
      throwIfAborted(ctx.signal);

      const fixtures = selectFixtures(source, ctx.tenantId, ctx.tenantSlug);
      const items: NormalizedSignalItem[] = fixtures.map((fixture) => {
        const haystack = `${fixture.title} ${fixture.body}`;
        const matchedKeywords = matchTerms(
          haystack,
          ctx.monitor.keywords,
          fixture.defaultKeywords,
        );
        const competitorMentions = matchTerms(
          haystack,
          ctx.monitor.competitors,
          fixture.defaultCompetitors,
        );

        return {
          externalId: fixture.externalId,
          url: fixture.url,
          author: fixture.author,
          community: fixture.community,
          title: fixture.title,
          body: fixture.body,
          matchedKeywords,
          competitorMentions,
          engagementScore: fixture.engagementScore,
          publishedAt: new Date(ctx.now.getTime() - fixture.hoursAgo * 3_600_000),
        };
      });

      throwIfAborted(ctx.signal);

      return {
        items,
        metadata: {
          mode: 'demo_fixture',
          source,
          fixtureCount: items.length,
        },
      };
    },
  };
}

export function createDemoConnectors(): SignalConnector[] {
  const sources: readonly DemoConnectorSource[] = [
    'reddit',
    'github_issues',
    'hacker_news',
    'product_hunt',
    'web_community',
  ];
  return sources.map(createDemoConnector);
}

export const redditConnector = createDemoConnector('reddit');
export const githubIssuesConnector = createDemoConnector('github_issues');
export const hackerNewsConnector = createDemoConnector('hacker_news');
export const productHuntConnector = createDemoConnector('product_hunt');
export const webCommunityConnector = createDemoConnector('web_community');
