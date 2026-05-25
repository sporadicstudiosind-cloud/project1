import React, { useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { format, isToday, isYesterday } from 'date-fns';
import { Trash2, SmilePlus, Pencil, Check, X, Download } from 'lucide-react';
import Avatar from '../ui/Avatar';
import UserHoverCard from './UserHoverCard';
import ReactionPicker from './ReactionPicker';
import LinkPreview from './LinkPreview';
import { renderMentions, renderTextWithLinks, extractFirstUrl } from '../../utils/mentions';
import { useAuth } from '../../hooks/useAuth';

function formatTimestamp(ts) {
  if (!ts) return '';
  const date = ts.toDate ? ts.toDate() : new Date(ts);
  if (isToday(date))     return format(date, 'h:mm a');
  if (isYesterday(date)) return `Yesterday ${format(date, 'h:mm a')}`;
  return format(date, 'MMM d, h:mm a');
}

function ReactionChip({ emoji, users, currentUid, onToggle }) {
  const isMine = users.includes(currentUid);
  return (
    <motion.button
      whileHover={{ scale: 1.1 }}
      whileTap={{ scale: 0.9 }}
      onClick={() => onToggle(emoji)}
      className="flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium transition-all"
      style={{
        background:  isMine ? 'var(--accent-light)' : 'var(--bg-tertiary)',
        border:      `1px solid ${isMine ? 'var(--accent)' : 'var(--border)'}`,
        color:       isMine ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      <span>{emoji}</span>
      <span>{users.length}</span>
    </motion.button>
  );
}

export default function MessageItem({
  message,
  senderProfile,
  isOwn,
  isConsecutive,
  onDelete,
  onReact,
  onEdit,
}) {
  const { user, profile } = useAuth();
  const [showHover,   setShowHover]   = useState(false);
  const [hoverPos,    setHoverPos]    = useState({ x: 0, y: 0 });
  const [showPicker,  setShowPicker]  = useState(false);
  const [pickerPos,   setPickerPos]   = useState({ x: 0, y: 0 });
  const [isEditing,   setIsEditing]   = useState(false);
  const [editText,    setEditText]    = useState(message.text);
  const [savingEdit,  setSavingEdit]  = useState(false);
  const avatarRef = useRef(null);
  const hoverTimer = useRef(null);

  const reactions   = message.reactions ?? {};
  const reactionEntries = Object.entries(reactions).filter(([, users]) => users.length > 0);
  const firstUrl    = extractFirstUrl(message.text);
  const textParts   = renderTextWithLinks(message.text ?? '');

  function handleAvatarEnter(e) {
    if (!senderProfile) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setHoverPos({ x: rect.right + 8, y: rect.top });
    hoverTimer.current = setTimeout(() => setShowHover(true), 400);
  }
  function handleAvatarLeave() {
    clearTimeout(hoverTimer.current);
    setShowHover(false);
  }

  function openPicker(e) {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    setPickerPos({ x: rect.left, y: rect.bottom + 4 });
    setShowPicker(true);
  }

  async function saveEdit() {
    if (!editText.trim()) return;
    setSavingEdit(true);
    try {
      await onEdit(message.messageId, editText.trim());
      setIsEditing(false);
    } finally {
      setSavingEdit(false);
    }
  }

  function cancelEdit() {
    setEditText(message.text);
    setIsEditing(false);
  }

  const canDelete = isOwn || false; // server owners handled separately

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{   opacity: 0 }}
      transition={{ duration: 0.18 }}
      className="message-row group relative flex gap-3 px-4 py-0.5 hover:rounded-lg"
      style={{ paddingTop: isConsecutive ? '1px' : '10px' }}
    >
      {/* Avatar / spacer */}
      <div className="w-10 shrink-0 flex justify-center">
        {!isConsecutive ? (
          <div
            ref={avatarRef}
            onMouseEnter={handleAvatarEnter}
            onMouseLeave={handleAvatarLeave}
            className="mt-0.5"
          >
            <Avatar
              src={senderProfile?.pfpURL}
              username={senderProfile?.username ?? '?'}
              size="md"
              className="cursor-pointer"
            />
          </div>
        ) : (
          <span className="text-[10px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 mt-1 select-none transition-opacity">
            {formatTimestamp(message.createdAt)}
          </span>
        )}
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        {!isConsecutive && (
          <div className="flex items-baseline gap-2 mb-0.5">
            <span
              className="font-semibold text-sm text-[var(--text-primary)] cursor-pointer hover:underline"
              onMouseEnter={handleAvatarEnter}
              onMouseLeave={handleAvatarLeave}
            >
              {senderProfile?.username ?? 'Unknown'}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              {formatTimestamp(message.createdAt)}
            </span>
            {message.editedAt && (
              <span className="text-[10px] text-[var(--text-muted)] italic">(edited)</span>
            )}
          </div>
        )}

        {/* Message text / edit box */}
        {isEditing ? (
          <div className="flex flex-col gap-2">
            <textarea
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit(); }
                if (e.key === 'Escape') cancelEdit();
              }}
              className="w-full rounded-lg px-3 py-2 text-sm resize-none"
              style={{
                background: 'var(--input-bg)',
                border:     '1px solid var(--accent)',
                color:      'var(--text-primary)',
                outline:    'none',
              }}
              rows={2}
              autoFocus
            />
            <div className="flex gap-2 text-xs text-[var(--text-muted)]">
              <span>Enter to save · Esc to cancel</span>
              <button onClick={saveEdit} disabled={savingEdit} className="flex items-center gap-1 text-[var(--online)] hover:opacity-80">
                <Check size={13} /> Save
              </button>
              <button onClick={cancelEdit} className="flex items-center gap-1 text-[var(--danger)] hover:opacity-80">
                <X size={13} /> Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="text-sm leading-relaxed break-words" style={{ color: 'var(--text-primary)' }}>
            {textParts.map((part, i) =>
              part.type === 'url' ? (
                <a key={i} href={part.value} target="_blank" rel="noopener noreferrer" className="chat-link">
                  {part.value}
                </a>
              ) : (
                <span key={i}>{renderMentions(part.value, profile?.username, () => {}).map((seg, j) =>
                  typeof seg === 'string' ? (
                    <span key={j}>{seg}</span>
                  ) : (
                    <span key={j} className="mention">@{seg.username}</span>
                  ),
                )}</span>
              ),
            )}
          </div>
        )}

        {/* Media attachment */}
        {message.mediaURL && message.mediaType === 'image' && (
          <div className="mt-2">
            <img
              src={message.mediaURL}
              alt="attachment"
              className="max-w-xs max-h-64 rounded-lg object-cover cursor-zoom-in"
              onClick={() => window.open(message.mediaURL, '_blank')}
            />
          </div>
        )}
        {message.mediaURL && message.mediaType === 'video' && (
          <video
            src={message.mediaURL}
            controls
            className="mt-2 max-w-sm max-h-64 rounded-lg"
          />
        )}
        {message.mediaURL && message.mediaType === 'file' && (
          <a
            href={message.mediaURL}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 flex items-center gap-2 px-3 py-2 rounded-lg text-sm hover:opacity-80 transition-opacity"
            style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
          >
            <Download size={16} style={{ color: 'var(--accent)' }} />
            Download attachment
          </a>
        )}

        {/* Link preview */}
        {firstUrl && !message.mediaURL && <LinkPreview url={firstUrl} />}

        {/* Reactions */}
        {reactionEntries.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1.5">
            {reactionEntries.map(([emoji, users]) => (
              <ReactionChip
                key={emoji}
                emoji={emoji}
                users={users}
                currentUid={user?.uid}
                onToggle={(e) => onReact(message.messageId, e)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Hover action bar */}
      <div className="absolute right-4 top-0 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-all duration-100 pointer-events-none group-hover:pointer-events-auto flex items-center gap-0.5 rounded-lg px-1.5 py-1 shadow-theme-sm z-10" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
        <button
          onClick={openPicker}
          title="React"
          className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
        >
          <SmilePlus size={15} />
        </button>
        {isOwn && (
          <button
            onClick={() => { setEditText(message.text); setIsEditing(true); }}
            title="Edit"
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          >
            <Pencil size={15} />
          </button>
        )}
        {canDelete && (
          <button
            onClick={() => onDelete(message.messageId)}
            title="Delete"
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--danger)] transition-colors"
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>

      {/* Hover card (portal) */}
      <AnimatePresence>
        {showHover && senderProfile && (
          <UserHoverCard
            key="hovercard"
            user={senderProfile}
            position={hoverPos}
            onClose={() => setShowHover(false)}
          />
        )}
      </AnimatePresence>

      {/* Reaction picker (portal) */}
      <AnimatePresence>
        {showPicker && (
          <ReactionPicker
            key="picker"
            position={pickerPos}
            onSelect={(emoji) => onReact(message.messageId, emoji)}
            onClose={() => setShowPicker(false)}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}
