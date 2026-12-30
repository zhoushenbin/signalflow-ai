import { TriageView } from '@/components/triage/triage-view';

interface TriagePageProps {
  searchParams: Promise<{
    competitor?: string | string[];
    signalId?: string | string[];
  }>;
}

function normalizeParam(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    const trimmed = value[0].trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

export default async function TriagePage({ searchParams }: TriagePageProps) {
  const params = await searchParams;
  const initialCompetitor = normalizeParam(params.competitor);
  const initialSignalId = normalizeParam(params.signalId);

  return (
    <TriageView
      initialCompetitor={initialCompetitor}
      initialSignalId={initialSignalId}
    />
  );
}
