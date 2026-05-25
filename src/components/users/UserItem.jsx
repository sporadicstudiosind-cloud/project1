import React, { useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Avatar from '../ui/Avatar';
import UserHoverCard from '../chat/UserHoverCard';
import { usePresence } from '../../hooks/usePresence';

export default function UserItem({ user }) {
  const { isOnline }           = usePresence();
  const [showCard, setShowCard] = useState(false);
  const [cardPos,  setCardPos]  = useState({ x: 0, y: 0 });
  const timerRef                = useRef(null);
  const online                  = isOnline(user.uid);

  function handleMouseEnter(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    setCardPos({ x: rect.right + 8, y: rect.top });
    timerRef.current = setTimeout(() => setShowCard(true), 400);
  }
  function handleMouseLeave() {
    clearTimeout(timerRef.current);
    setShowCard(false);
  }

  return (
    <div className="relative" onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave}>
      <div
        className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg cursor-pointer"
        style={{ opacity: online ? 1 : 0.55 }}
        onMouseEnter={(e) => e.currentTarget.style.background = 'var(--bg-hover)'}
        onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
      >
        <div className="relative shrink-0">
          <Avatar src={user.pfpURL} username={user.username} size="sm" />
          <span
            className="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2"
            style={{
              background:  online ? 'var(--online)' : 'var(--text-muted)',
              borderColor: 'var(--bg-secondary)',
            }}
          />
        </div>
        <span
          className="text-sm truncate"
          style={{ color: online ? 'var(--text-secondary)' : 'var(--text-muted)' }}
        >
          {user.username}
        </span>
      </div>

      <AnimatePresence>
        {showCard && (
          <UserHoverCard
            key="card"
            user={user}
            position={cardPos}
            onClose={() => setShowCard(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
