import React from 'react';
import { Hash, Volume2, Lock, Trash2 } from 'lucide-react';
import { motion } from 'framer-motion';
import { clsx } from 'clsx';

export default function ChannelItem({
  channel,
  isActive,
  unreadCount,
  onSelect,
  onDelete,
  isOwner,
}) {
  const isVoice = channel.type === 'voice';
  const Icon    = isVoice ? Volume2 : channel.allowedUsers?.length > 0 ? Lock : Hash;

  return (
    <motion.div
      layout
      whileTap={{ scale: 0.98 }}
      onClick={() => onSelect(channel)}
      className={clsx(
        'group flex items-center justify-between px-2 py-1.5 rounded-lg cursor-pointer transition-all duration-100 select-none',
        isActive
          ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]',
      )}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <Icon
          size={16}
          className="shrink-0"
          style={{ color: isActive ? 'var(--text-primary)' : 'var(--text-muted)' }}
        />
        <span
          className={clsx(
            'text-sm truncate',
            isActive      && 'font-semibold',
            unreadCount > 0 && !isActive && 'font-semibold text-[var(--text-primary)]',
          )}
        >
          {channel.name}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {unreadCount > 0 && !isActive && (
          <span
            className="text-[10px] font-bold px-1.5 py-0.5 rounded-full leading-none"
            style={{ background: 'var(--danger)', color: '#fff' }}
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
        {isOwner && (
          <button
            onClick={(e) => { e.stopPropagation(); onDelete?.(channel); }}
            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:text-[var(--danger)] transition-all"
            title="Delete channel"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>
    </motion.div>
  );
}
