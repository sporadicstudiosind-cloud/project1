import React from 'react';
import { clsx } from 'clsx';

const variants = {
  default: 'bg-[var(--accent)] text-white',
  danger:  'bg-[var(--danger)] text-white',
  warning: 'bg-[var(--warning)] text-black',
  success: 'bg-[var(--online)] text-white',
  muted:   'bg-[var(--bg-hover)] text-[var(--text-muted)]',
};

export default function Badge({ children, variant = 'default', className, dot = false }) {
  if (dot) {
    return (
      <span
        className={clsx(
          'inline-block w-2.5 h-2.5 rounded-full shrink-0 animate-pulse-dot',
          variants[variant],
          className,
        )}
      />
    );
  }

  return (
    <span
      className={clsx(
        'inline-flex items-center justify-center',
        'text-[10px] font-bold leading-none rounded-full px-1.5 min-w-[18px] h-[18px]',
        variants[variant],
        className,
      )}
    >
      {typeof children === 'number' && children > 99 ? '99+' : children}
    </span>
  );
}
