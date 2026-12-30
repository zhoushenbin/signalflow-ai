import * as React from 'react';
import { cn } from '@/lib/client/formatters';

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        'flex min-h-[88px] w-full rounded-md border border-subtle bg-surface px-3 py-2 text-sm text-primary',
        'placeholder:text-secondary/65 transition-colors resize-y leading-relaxed',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:border-accent',
        'disabled:cursor-not-allowed disabled:opacity-55 disabled:bg-elevated',
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = 'Textarea';
