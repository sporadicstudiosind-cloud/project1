import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Settings, ShoppingBag, Trophy, LogOut } from 'lucide-react';
import Avatar from '../ui/Avatar';
import { useAuth } from '../../hooks/useAuth';
import toast from 'react-hot-toast';

export default function ServerBar({ server, onOpenShop, onOpenAchievements, onOpenSettings }) {
  const { profile, logout } = useAuth();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logout();
    } catch {
      toast.error('Logout failed');
    } finally {
      setLoggingOut(false);
    }
  }

  const initial = server?.name?.[0]?.toUpperCase() ?? 'N';

  const actionButtons = [
    { icon: <ShoppingBag size={20} />, label: 'Shop',         action: onOpenShop },
    { icon: <Trophy      size={20} />, label: 'Achievements', action: onOpenAchievements },
    { icon: <Settings    size={20} />, label: 'Settings',     action: onOpenSettings },
  ];

  return (
    <aside
      className="flex flex-col items-center gap-3 py-3 px-2 shrink-0"
      style={{
        width:       '72px',
        background:  'var(--bg-tertiary)',
        borderRight: '1px solid var(--border)',
      }}
    >
      {/* Server Icon */}
      <motion.div
        whileHover={{ scale: 1.08 }}
        whileTap={{ scale: 0.96 }}
        title={server?.name}
        className="relative group cursor-pointer"
      >
        <div
          className="w-12 h-12 rounded-2xl flex items-center justify-center font-bold text-lg text-white transition-all duration-200 group-hover:rounded-xl shadow-theme-sm"
          style={{ background: 'var(--accent)' }}
        >
          {initial}
        </div>
        <span
          className="absolute left-0 top-1/2 -translate-y-1/2 -translate-x-1 w-1 h-6 rounded-r-full"
          style={{ background: 'var(--text-primary)' }}
        />
      </motion.div>

      <div className="w-8 h-px" style={{ background: 'var(--border)' }} />

      {/* Spacer — pushes everything below to the bottom */}
      <div className="flex-1" />

      {/* Shop / Achievements / Settings — above the user section */}
      {actionButtons.map(({ icon, label, action }) => (
        <motion.button
          key={label}
          whileHover={{ scale: 1.1 }}
          whileTap={{ scale: 0.92 }}
          onClick={action}
          title={label}
          className="w-12 h-12 rounded-2xl flex items-center justify-center transition-all duration-200 hover:rounded-xl"
          style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = 'var(--accent)';
            e.currentTarget.style.color      = '#fff';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'var(--bg-hover)';
            e.currentTarget.style.color      = 'var(--text-muted)';
          }}
        >
          {icon}
        </motion.button>
      ))}

      <div className="w-8 h-px" style={{ background: 'var(--border)' }} />

      {/* Points */}
      {profile && (
        <div className="flex flex-col items-center gap-0.5 text-center" title={`${profile.points ?? 0} points`}>
          <span className="text-[10px] font-bold" style={{ color: 'var(--warning)' }}>
            {profile.points ?? 0}
          </span>
          <span className="text-[8px]" style={{ color: 'var(--text-muted)' }}>pts</span>
        </div>
      )}

      {/* Current user avatar */}
      {profile && (
        <div className="relative group cursor-pointer" onClick={onOpenSettings} title={profile.username}>
          <Avatar src={profile.pfpURL} username={profile.username} size="sm" />
          <span
            className="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2"
            style={{ background: 'var(--online)', borderColor: 'var(--bg-tertiary)' }}
          />
        </div>
      )}

      {/* Logout */}
      <motion.button
        whileHover={{ scale: 1.1 }}
        whileTap={{ scale: 0.9 }}
        onClick={handleLogout}
        disabled={loggingOut}
        title="Log out"
        className="w-9 h-9 rounded-xl flex items-center justify-center transition-colors"
        style={{ color: 'var(--text-muted)' }}
        onMouseEnter={(e) => e.currentTarget.style.color = 'var(--danger)'}
        onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
      >
        <LogOut size={17} />
      </motion.button>
    </aside>
  );
}
