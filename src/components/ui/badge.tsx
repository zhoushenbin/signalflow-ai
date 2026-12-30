import * as React from 'react';
import { cn } from '@/lib/client/formatters';

export type BadgeVariant =
  | 'default'
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'outline'
  | 'neutral';

export type BadgeSize = 'sm' | 'md';

const BADGE_CLASSES: Record<BadgeVariant, string> = {
  default: 'bg-elevated text-secondary border-subtle',
  accent: 'bg-accent-soft text-accent-ink border-accent/25',
  success: 'bg-success-soft text-success-ink border-success/25',
  warning: 'bg-warning-soft text-warning-ink border-warning/25',
  danger: 'bg-danger-soft text-danger-ink border-danger/25',
  info: 'bg-info-soft text-info-ink border-info/25',
  outline: 'bg-transparent text-secondary border-subtle',
  neutral: 'bg-transparent text-primary border-subtle',
};

const BADGE_SIZE_CLASSES: Record<BadgeSize, string> = {
  sm: 'px-1.5 py-0 text-[10px] leading-4',
  md: 'px-2 py-0.5 text-[11px] leading-4',
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  size?: BadgeSize;
}

export function Badge({
  className,
  variant = 'default',
  size = 'md',
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border font-medium whitespace-nowrap',
        BADGE_SIZE_CLASSES[size],
        BADGE_CLASSES[variant],
        className,
      )}
      {...props}
    />
  );
}
