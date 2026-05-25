import React from 'react';
import { motion } from 'framer-motion';
import Modal from '../ui/Modal';
import { ACHIEVEMENTS, RARITY_COLORS, getNextMilestone } from '../../utils/achievements';
import { useAuth } from '../../hooks/useAuth';
import { clsx } from 'clsx';

export default function AchievementsModal({ isOpen, onClose }) {
  const { profile } = useAuth();
  const unlockedIds = (profile?.achievements ?? []).map((a) => a.id);
  const count       = profile?.messageCount ?? 0;
  const nextMile    = getNextMilestone(count);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Achievements" size="lg">
      {/* Progress bar to next milestone */}
      {nextMile && (
        <div
          className="mb-6 p-4 rounded-xl"
          style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)' }}
        >
          <div className="flex justify-between items-center mb-2">
            <span className="text-sm font-medium text-[var(--text-secondary)]">
              Progress to next milestone
            </span>
            <span className="text-sm font-bold" style={{ color: 'var(--accent)' }}>
              {count} / {nextMile}
            </span>
          </div>
          <div className="rounded-full overflow-hidden h-2.5" style={{ background: 'var(--bg-tertiary)' }}>
            <motion.div
              className="h-full rounded-full"
              style={{ background: 'var(--accent)' }}
              initial={{ width: 0 }}
              animate={{ width: `${Math.min((count / nextMile) * 100, 100)}%` }}
              transition={{ duration: 0.8, ease: 'easeOut' }}
            />
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-1.5">
            {nextMile - count} messages until next achievement
          </p>
        </div>
      )}

      {/* Stats row */}
      <div className="grid grid-cols-3 gap-3 mb-6">
        {[
          { label: 'Messages Sent',  value: count,                        color: 'var(--text-primary)' },
          { label: 'Achievements',   value: `${unlockedIds.length}/${ACHIEVEMENTS.length}`, color: 'var(--accent)' },
          { label: 'Total Points',   value: profile?.points ?? 0,         color: 'var(--warning)' },
        ].map((stat) => (
          <div
            key={stat.label}
            className="flex flex-col items-center gap-1 p-3 rounded-xl"
            style={{ background: 'var(--bg-hover)' }}
          >
            <span className="text-xl font-black" style={{ color: stat.color }}>{stat.value}</span>
            <span className="text-[10px] text-[var(--text-muted)] text-center">{stat.label}</span>
          </div>
        ))}
      </div>

      {/* Achievement grid */}
      <div className="grid grid-cols-2 gap-3">
        {ACHIEVEMENTS.map((ach) => {
          const unlocked = unlockedIds.includes(ach.id);
          const unlockedData = (profile?.achievements ?? []).find((a) => a.id === ach.id);
          return (
            <motion.div
              key={ach.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex items-center gap-3 p-3 rounded-xl transition-all"
              style={{
                background:  unlocked ? 'var(--bg-hover)' : 'var(--bg-tertiary)',
                border:      `1px solid ${unlocked ? RARITY_COLORS[ach.rarity] : 'var(--border)'}`,
                opacity:     unlocked ? 1 : 0.5,
              }}
            >
              <span className={clsx('text-2xl shrink-0', !unlocked && 'grayscale opacity-40')}>
                {ach.icon}
              </span>
              <div className="flex-1 min-w-0">
                <p
                  className="text-sm font-semibold truncate"
                  style={{ color: unlocked ? 'var(--text-primary)' : 'var(--text-muted)' }}
                >
                  {ach.title}
                </p>
                <p className="text-[10px] text-[var(--text-muted)] truncate">{ach.description}</p>
                {unlocked ? (
                  <p className="text-[10px] font-bold mt-0.5" style={{ color: 'var(--warning)' }}>
                    +{ach.points} pts earned
                  </p>
                ) : (
                  <p className="text-[10px] text-[var(--text-muted)] mt-0.5">
                    {ach.milestone} messages required
                  </p>
                )}
              </div>
              {unlocked && (
                <span
                  className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full shrink-0"
                  style={{
                    background: RARITY_COLORS[ach.rarity] + '30',
                    color:      RARITY_COLORS[ach.rarity],
                    border:     `1px solid ${RARITY_COLORS[ach.rarity]}`,
                  }}
                >
                  {ach.rarity}
                </span>
              )}
            </motion.div>
          );
        })}
      </div>
    </Modal>
  );
}
