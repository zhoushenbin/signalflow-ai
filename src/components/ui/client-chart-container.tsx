'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/client/formatters';
import { Skeleton } from './skeleton';

export interface ClientChartContainerProps {
  height?: number;
  className?: string;
  children: ReactNode;
}

/**
 * Delays Recharts mounting until after client hydration so SSR never emits
 * `width(-1)` warnings and ResponsiveContainer always receives positive bounds.
 */
export function ClientChartContainer({
  height = 240,
  className,
  children,
}: ClientChartContainerProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <div
      className={cn('relative w-full min-w-0', className)}
      style={{ height, minHeight: height }}
    >
      {mounted ? (
        <div className="h-full w-full min-w-0">{children}</div>
      ) : (
        <Skeleton className="h-full w-full rounded-lg" />
      )}
    </div>
  );
}
