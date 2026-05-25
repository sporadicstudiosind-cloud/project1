import React from 'react';
import { motion } from 'framer-motion';
import { Check, Lock, Palette, ImageIcon } from 'lucide-react';
import Button from '../ui/Button';
import { THEMES } from '../../utils/themes';
import { clsx } from 'clsx';

const TYPE_LABELS = { theme: 'Theme', bg: 'Background', pfp: 'Avatar Frame' };
const TYPE_ICONS  = { theme: <Palette size={16} />, bg: <ImageIcon size={16} />, pfp: <ImageIcon size={16} /> };

export default function ShopItem({ item, isOwned, canAfford, onBuy, onApply, applying }) {
  const theme   = item.type === 'theme' ? THEMES[item.itemId] : null;
  const isTheme = item.type === 'theme';

  return (
    <motion.div
      layout
      whileHover={{ y: -3 }}
      className="rounded-2xl overflow-hidden flex flex-col"
      style={{
        background: 'var(--bg-card)',
        border:     `1px solid ${isOwned ? 'var(--accent)' : 'var(--border)'}`,
        transition: 'box-shadow 0.2s',
        boxShadow:  isOwned ? '0 0 0 1px var(--accent)' : 'none',
      }}
    >
      {/* Preview thumbnail */}
      <div
        className="h-28 relative overflow-hidden"
        style={{
          background: isTheme && theme
            ? `linear-gradient(135deg, ${theme.preview[0]} 0%, ${theme.preview[1]}80 100%)`
            : item.assetURL
            ? `url(${item.assetURL}) center/cover`
            : 'var(--bg-tertiary)',
        }}
      >
        {isTheme && theme && (
          <div className="absolute inset-0 flex items-center justify-center gap-2">
            {theme.preview.map((c, i) => (
              <span key={i} className="w-5 h-5 rounded-full border-2 border-white/20" style={{ background: c }} />
            ))}
          </div>
        )}
        {isOwned && (
          <span
            className="absolute top-2 right-2 flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full"
            style={{ background: 'var(--accent)', color: '#fff' }}
          >
            <Check size={10} /> Owned
          </span>
        )}
        <span
          className="absolute top-2 left-2 flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full"
          style={{ background: 'rgba(0,0,0,0.5)', color: '#fff' }}
        >
          {TYPE_ICONS[item.type]}
          {TYPE_LABELS[item.type]}
        </span>
      </div>

      {/* Info */}
      <div className="flex flex-col gap-3 p-4 flex-1">
        <div>
          <p className="font-semibold text-sm text-[var(--text-primary)]">{item.name}</p>
          {!isOwned && (
            <p className="text-xs text-[var(--text-muted)] mt-0.5 flex items-center gap-1">
              <span className="font-bold" style={{ color: 'var(--warning)' }}>{item.price}</span>
              <span>points</span>
              {!canAfford && <Lock size={10} style={{ color: 'var(--danger)' }} />}
            </p>
          )}
        </div>

        {isOwned ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onApply(item)}
            loading={applying}
            className="w-full"
          >
            Apply
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() => onBuy(item)}
            disabled={!canAfford}
            className="w-full"
            title={!canAfford ? `Need ${item.price} points` : ''}
          >
            Buy · {item.price} pts
          </Button>
        )}
      </div>
    </motion.div>
  );
}
