import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowDown, Loader2 } from 'lucide-react';
import MessageItem from './MessageItem';
import Spinner from '../ui/Spinner';
import { useAuth } from '../../hooks/useAuth';
import { getUserProfile } from '../../services/firestore.service';

const PROFILE_CACHE = new Map();

async function getProfile(uid) {
  if (!uid) return null;
  if (PROFILE_CACHE.has(uid)) return PROFILE_CACHE.get(uid);
  const p = await getUserProfile(uid);
  PROFILE_CACHE.set(uid, p);
  return p;
}

export default function MessageList({
  messages,
  loading,
  hasMore,
  onLoadMore,
  onDelete,
  onReact,
  onEdit,
  searchHighlight,
}) {
  const { user } = useAuth();
  const bottomRef   = useRef(null);
  const listRef     = useRef(null);
  const [profiles,     setProfiles]     = useState({});
  const [atBottom,     setAtBottom]     = useState(true);
  const [loadingMore,  setLoadingMore]  = useState(false);
  const prevScrollTop = useRef(0);

  // Fetch sender profiles
  useEffect(() => {
    const missing = [...new Set(messages.map((m) => m.senderId))].filter(
      (uid) => uid && !profiles[uid],
    );
    if (!missing.length) return;
    Promise.all(missing.map((uid) => getProfile(uid))).then((results) => {
      const map = {};
      results.forEach((p) => { if (p) map[p.uid] = p; });
      setProfiles((prev) => ({ ...prev, ...map }));
    });
  }, [messages]);

  // Auto-scroll to bottom on new messages when already at bottom
  useEffect(() => {
    if (atBottom && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, atBottom]);

  function handleScroll(e) {
    const el          = e.currentTarget;
    const isAtBottom  = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAtBottom(isAtBottom);

    // Load more when scrolling near top
    if (el.scrollTop < 120 && hasMore && !loadingMore) {
      const savedTop = el.scrollHeight - el.scrollTop;
      setLoadingMore(true);
      onLoadMore().finally(() => {
        setLoadingMore(false);
        // Restore scroll position after prepend
        requestAnimationFrame(() => {
          el.scrollTop = el.scrollHeight - savedTop;
        });
      });
    }
    prevScrollTop.current = el.scrollTop;
  }

  function scrollToBottom() {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    setAtBottom(true);
  }

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // Group consecutive messages from the same sender
  const grouped = messages.map((msg, idx) => {
    const prev = messages[idx - 1];
    const isConsecutive =
      prev &&
      prev.senderId === msg.senderId &&
      msg.createdAt &&
      prev.createdAt &&
      (msg.createdAt.toMillis?.() ?? 0) - (prev.createdAt.toMillis?.() ?? 0) < 5 * 60 * 1000;
    return { msg, isConsecutive: !!isConsecutive };
  });

  return (
    <div className="relative flex-1 overflow-hidden">
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto pb-4"
      >
        {/* Load-more indicator at top */}
        {loadingMore && (
          <div className="flex justify-center py-3">
            <Spinner size="sm" />
          </div>
        )}
        {!hasMore && messages.length > 0 && (
          <div className="text-center py-8 text-xs text-[var(--text-muted)]">
            — Beginning of channel history —
          </div>
        )}

        {messages.length === 0 && !loading && (
          <div className="flex flex-col items-center justify-center h-full text-center px-8">
            <div
              className="w-16 h-16 rounded-full flex items-center justify-center mb-4 text-3xl"
              style={{ background: 'var(--bg-hover)' }}
            >
              💬
            </div>
            <p className="font-semibold text-[var(--text-primary)]">No messages yet</p>
            <p className="text-sm text-[var(--text-muted)] mt-1">Be the first to say something!</p>
          </div>
        )}

        <AnimatePresence initial={false}>
          {grouped.map(({ msg, isConsecutive }) => {
            const highlight = searchHighlight && msg.text?.toLowerCase().includes(searchHighlight.toLowerCase());
            return (
              <div
                key={msg.messageId}
                className={highlight ? 'rounded-lg' : ''}
                style={highlight ? { background: 'var(--accent-light)', outline: '1px solid var(--accent)' } : {}}
              >
                <MessageItem
                  message={msg}
                  senderProfile={profiles[msg.senderId]}
                  isOwn={msg.senderId === user?.uid}
                  isConsecutive={isConsecutive}
                  onDelete={onDelete}
                  onReact={onReact}
                  onEdit={onEdit}
                />
              </div>
            );
          })}
        </AnimatePresence>

        <div ref={bottomRef} />
      </div>

      {/* Jump-to-bottom button */}
      <AnimatePresence>
        {!atBottom && (
          <motion.button
            key="jump"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{   opacity: 0, y: 8 }}
            onClick={scrollToBottom}
            className="absolute bottom-4 right-4 flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-medium shadow-theme-lg text-white"
            style={{ background: 'var(--accent)' }}
          >
            <ArrowDown size={13} />
            Jump to latest
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
