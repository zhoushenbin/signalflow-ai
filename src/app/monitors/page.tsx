import { JOB_STATUSES, type JobStatus } from '@/core/shared/domain-types';
import { MonitorsView } from '@/components/monitors/monitors-view';

export default async function MonitorsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const resolved = await searchParams;
  const candidate = resolved.status;
  const initialStatus: 'all' | JobStatus =
    candidate && (JOB_STATUSES as readonly string[]).includes(candidate)
      ? (candidate as JobStatus)
      : 'all';

  return <MonitorsView initialStatus={initialStatus} />;
}
