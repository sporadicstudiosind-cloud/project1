import React, { useState } from 'react';
import { clsx } from 'clsx';

const sizes = {
  xs:   'w-6 h-6 text-[10px]',
  sm:   'w-8 h-8 text-xs',
  md:   'w-10 h-10 text-sm',
  lg:   'w-12 h-12 text-base',
  xl:   'w-16 h-16 text-xl',
  '2xl':'w-24 h-24 text-3xl',
};

const COLORS = [
  '#5865F2','#57F287','#FEE75C','#EB459E','#ED4245',
  '#9c59b6','#3498db','#e67e22','#1abc9c','#e91e63',
];

function colorForUsername(username) {
  if (!username) return COLORS[0];
  let hash = 0;
  for (let i = 0; i < username.length; i++) hash = username.charCodeAt(i) + ((hash << 5) - hash);
  return COLORS[Math.abs(hash) % COLORS.length];
}

export default function Avatar({
  src,
  username,
  size      = 'md',
  className,
  showRing  = false,
  ringColor,
  onClick,
  ...props
}) {
  const [imgError, setImgError] = useState(false);
  const initial   = (username?.[0] ?? '?').toUpperCase();
  const bgColor   = colorForUsername(username);
  const showImg   = src && !imgError;

  return (
    <div
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => e.key === 'Enter' && onClick(e) : undefined}
      className={clsx(
        'relative rounded-full shrink-0 flex items-center justify-center',
        'overflow-hidden select-none transition-opacity',
        sizes[size],
        onClick && 'cursor-pointer hover:opacity-90',
        showRing && 'ring-2 ring-offset-2 ring-offset-[var(--bg-secondary)]',
        className,
      )}
      style={showRing ? { '--tw-ring-color': ringColor ?? 'var(--accent)' } : undefined}
      {...props}
    >
      {showImg ? (
        <img
          src={src}
          alt={username}
          onError={() => setImgError(true)}
          className="w-full h-full object-cover"
          draggable={false}
        />
      ) : (
        <span
          className="font-bold leading-none"
          style={{ background: bgColor, width: '100%', height: '100%',
                   display: 'flex', alignItems: 'center', justifyContent: 'center',
                   color: '#fff' }}
        >
          {initial}
        </span>
      )}
    </div>
  );
}
