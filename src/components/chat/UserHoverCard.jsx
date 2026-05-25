import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import Avatar from '../ui/Avatar';
import Badge from '../ui/Badge';
import { usePresence } from '../../hooks/usePresence';
import { ACHIEVEMENTS } from '../../utils/achievements';

export default function UserHoverCard({ user, position, onClose }) {
  const { isOnline } = usePresence();
  const online       = isOnline(user.uid);
  const cardRef      = useRef(null);

  // Keep card inside viewport
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.right > window.innerWidth)  el.style.left = `${position.x - rect.width - 16}px`;
    if (rect.bottom > window.innerHeight) el.style.top  = `${window.innerHeight - rect.height - 8}px`;
  }, [position]);

  const unlockedAchievements = (user.achievements ?? [])
    .map((a) => ACHIEVEMENTS.find((def) => def.id === a.id))
    .filter(Boolean)
    .slice(0, 5);

  return createPortal(
    <motion.div
      ref={cardRef}
      initial={{ opacity: 0, scale: 0.9, x: -8 }}
      animate={{ opacity: 1, scale: 1,   x: 0   }}
      exit={{   opacity: 0, scale: 0.9, x: -8   }}
      transition={{ type: 'spring', stiffness: 340, damping: 24 }}
      onMouseLeave={onClose}
      className="fixed z-[9999] w-72 rounded-xl overflow-hidden shadow-theme-lg pointer-events-auto"
      style={{
        left:   position.x,
        top:    position.y,
        border: '1px solid var(--border)',
      }}
    >
      {/* Hover background (full bleed) */}
      <div
        className="h-24 w-full relative"
        style={{
          background: user.hoverBgURL
            ? `url(${user.hoverBgURL}) center/cover`
            : 'linear-gradient(135deg, var(--accent) 0%, var(--accent-hover) 100%)',
        }}
      />

      {/* Body */}
      <div style={{ background: 'var(--bg-card)' }}>
        {/* Avatar row */}
        <div className="flex items-end gap-3 px-4 -mt-8 mb-3">
          <div className="relative">
            <Avatar
              src={user.pfpURL}
              username={user.username}
              size="xl"
              className="border-4"
              style={{ borderColor: 'var(--bg-card)' }}
            />
            <span
              className="absolute bottom-1 right-1 w-4 h-4 rounded-full border-2"
              style={{
                background:  online ? 'var(--online)' : 'var(--text-muted)',
                borderColor: 'var(--bg-card)',
              }}
            />
          </div>
          <div className="pb-1 flex-1 min-w-0">
            <p className="font-bold text-[var(--text-primary)] truncate">{user.username}</p>
            <p className="text-xs text-[var(--text-muted)]">
              {online ? '🟢 Online' : '⚫ Offline'}
            </p>
          </div>
        </div>

        {/* Stats row */}
        <div
          className="mx-4 mb-3 rounded-lg p-3 flex items-center justify-around"
          style={{ background: 'var(--bg-tertiary)' }}
        >
          <div className="text-center">
            <p className="text-sm font-bold" style={{ color: 'var(--warning)' }}>{user.points ?? 0}</p>
            <p className="text-[10px] text-[var(--text-muted)]">Points</p>
          </div>
          <div className="w-px h-8" style={{ background: 'var(--border)' }} />
          <div className="text-center">
            <p className="text-sm font-bold text-[var(--text-primary)]">{user.messageCount ?? 0}</p>
            <p className="text-[10px] text-[var(--text-muted)]">Messages</p>
          </div>
          <div className="w-px h-8" style={{ background: 'var(--border)' }} />
          <div className="text-center">
            <p className="text-sm font-bold text-[var(--text-primary)]">{(user.achievements ?? []).length}</p>
            <p className="text-[10px] text-[var(--text-muted)]">Badges</p>
          </div>
        </div>

        {/* Bio */}
        {user.bio && (
          <p
            className="mx-4 mb-3 text-sm text-[var(--text-secondary)] leading-relaxed p-2 rounded-lg"
            style={{ background: 'var(--bg-hover)', fontStyle: 'italic' }}
          >
            "{user.bio}"
          </p>
        )}

        {/* Achievements preview */}
        {unlockedAchievements.length > 0 && (
          <div className="px-4 pb-4">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-muted)] mb-2">
              Badges
            </p>
            <div className="flex gap-1.5 flex-wrap">
              {unlockedAchievements.map((ach) => (
                <span
                  key={ach.id}
                  title={`${ach.title}: ${ach.description}`}
                  className="text-lg cursor-help"
                >
                  {ach.icon}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </motion.div>,
    document.body,
  );
}
