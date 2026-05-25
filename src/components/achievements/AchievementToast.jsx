import React from 'react';
import { motion } from 'framer-motion';
import { RARITY_COLORS } from '../../utils/achievements';
import toast from 'react-hot-toast';

export function showAchievementToast(achievement) {
  toast.custom(
    (t) => (
      <motion.div
        initial={{ opacity: 0, y: -32, scale: 0.85 }}
        animate={{ opacity: t.visible ? 1 : 0, y: t.visible ? 0 : -32, scale: t.visible ? 1 : 0.85 }}
        className="pointer-events-auto max-w-sm w-full rounded-2xl shadow-theme-lg overflow-hidden"
        style={{
          background: 'var(--bg-card)',
          border:     `2px solid ${RARITY_COLORS[achievement.rarity] ?? 'var(--accent)'}`,
        }}
      >
        {/* Glowing top strip */}
        <div
          className="h-1.5 w-full"
          style={{ background: RARITY_COLORS[achievement.rarity] ?? 'var(--accent)' }}
        />

        <div className="flex items-center gap-4 p-4">
          <motion.span
            animate={{ rotate: [0, -10, 10, -10, 0] }}
            transition={{ delay: 0.3, duration: 0.5 }}
            className="text-4xl shrink-0"
          >
            {achievement.icon}
          </motion.span>

          <div className="flex-1 min-w-0">
            <p
              className="text-[10px] font-bold uppercase tracking-widest mb-0.5"
              style={{ color: RARITY_COLORS[achievement.rarity] ?? 'var(--accent)' }}
            >
              Achievement Unlocked · {achievement.rarity}
            </p>
            <p className="font-bold text-[var(--text-primary)]">{achievement.title}</p>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">{achievement.description}</p>
          </div>

          <div
            className="flex flex-col items-center shrink-0 px-3 py-2 rounded-xl"
            style={{ background: 'var(--bg-hover)' }}
          >
            <span className="text-lg font-black" style={{ color: 'var(--warning)' }}>
              +{achievement.points}
            </span>
            <span className="text-[9px] text-[var(--text-muted)]">POINTS</span>
          </div>
        </div>
      </motion.div>
    ),
    { duration: 6000, position: 'top-right' },
  );
}
