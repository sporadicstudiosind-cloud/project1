import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Paperclip, Smile, Send, X, Hash } from 'lucide-react';
import data from '@emoji-mart/data';
import Picker from '@emoji-mart/react';
import { getUsersByIds } from '../../services/firestore.service';
import { usePresence } from '../../hooks/usePresence';

const MAX_FILE_MB = 25;

export default function MessageInput({
  channelName,
  onSend,
  uploadProgress,
  canUpload = false,
  disabled  = false,
}) {
  const { onlineUsers } = usePresence();
  const [text,          setText]          = useState('');
  const [file,          setFile]          = useState(null);
  const [filePreview,   setFilePreview]   = useState(null);
  const [showEmoji,     setShowEmoji]     = useState(false);
  const [mentionQuery,  setMentionQuery]  = useState('');
  const [mentionUsers,  setMentionUsers]  = useState([]);
  const [mentionActive, setMentionActive] = useState(false);
  const [mentionIndex,  setMentionIndex]  = useState(0);
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  // Detect @mention trigger
  useEffect(() => {
    const match = text.match(/@(\w*)$/);
    if (match) {
      const query = match[1].toLowerCase();
      setMentionQuery(query);
      setMentionActive(true);
      const filtered = onlineUsers
        .filter((u) => u.username.toLowerCase().includes(query))
        .slice(0, 6);
      setMentionUsers(filtered);
      setMentionIndex(0);
    } else {
      setMentionActive(false);
      setMentionUsers([]);
    }
  }, [text, onlineUsers]);

  function insertMention(username) {
    const newText = text.replace(/@(\w*)$/, `@${username} `);
    setText(newText);
    setMentionActive(false);
    textareaRef.current?.focus();
  }

  function handleKeyDown(e) {
    if (mentionActive && mentionUsers.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((i) => (i + 1) % mentionUsers.length); return; }
      if (e.key === 'ArrowUp')   { e.preventDefault(); setMentionIndex((i) => (i - 1 + mentionUsers.length) % mentionUsers.length); return; }
      if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); insertMention(mentionUsers[mentionIndex].username); return; }
      if (e.key === 'Escape') { setMentionActive(false); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  async function handleSend() {
    const trimmed = text.trim();
    if (!trimmed && !file) return;

    await onSend({ text: trimmed, file });
    setText('');
    setFile(null);
    setFilePreview(null);
    textareaRef.current?.focus();
  }

  function handleFileChange(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      alert(`File too large. Max ${MAX_FILE_MB} MB.`);
      return;
    }
    setFile(f);
    if (f.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (ev) => setFilePreview(ev.target.result);
      reader.readAsDataURL(f);
    } else {
      setFilePreview(null);
    }
    e.target.value = '';
  }

  function removeFile() {
    setFile(null);
    setFilePreview(null);
  }

  function addEmoji(emoji) {
    setText((t) => t + emoji.native);
    setShowEmoji(false);
    textareaRef.current?.focus();
  }

  const canSend = (text.trim().length > 0 || !!file) && !disabled && uploadProgress === null;

  return (
    <div className="px-4 pb-4 shrink-0">
      {/* File preview */}
      <AnimatePresence>
        {file && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{   height: 0, opacity: 0 }}
            className="mb-2 flex items-center gap-3 px-3 py-2 rounded-xl overflow-hidden"
            style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)' }}
          >
            {filePreview ? (
              <img src={filePreview} alt="preview" className="w-12 h-12 rounded-lg object-cover shrink-0" />
            ) : (
              <div className="w-12 h-12 rounded-lg flex items-center justify-center shrink-0 text-xl"
                   style={{ background: 'var(--bg-tertiary)' }}>
                📎
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-[var(--text-primary)] truncate">{file.name}</p>
              <p className="text-xs text-[var(--text-muted)]">{(file.size / 1024).toFixed(0)} KB</p>
            </div>
            <button onClick={removeFile} className="text-[var(--text-muted)] hover:text-[var(--danger)] transition-colors">
              <X size={16} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Upload progress */}
      {uploadProgress !== null && (
        <div className="mb-2 rounded-full overflow-hidden h-1.5" style={{ background: 'var(--bg-hover)' }}>
          <motion.div
            className="h-full rounded-full"
            style={{ background: 'var(--accent)' }}
            initial={{ width: '0%' }}
            animate={{ width: `${uploadProgress}%` }}
          />
        </div>
      )}

      {/* @mention autocomplete */}
      <AnimatePresence>
        {mentionActive && mentionUsers.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{   opacity: 0, y: 8 }}
            className="mb-1 rounded-xl overflow-hidden shadow-theme-lg"
            style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}
          >
            {mentionUsers.map((u, i) => (
              <button
                key={u.uid}
                onClick={() => insertMention(u.username)}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors"
                style={{ background: i === mentionIndex ? 'var(--accent-light)' : 'transparent' }}
                onMouseEnter={() => setMentionIndex(i)}
              >
                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>@{u.username}</span>
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ background: 'var(--online)' }}
                />
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main input area */}
      <div
        className="flex items-end gap-2 rounded-xl px-3 py-2"
        style={{ background: 'var(--input-bg)', border: '1px solid var(--border)' }}
      >
        {/* Attach — only shown when Cloudinary is configured */}
        {canUpload && (
          <>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled}
              title="Attach file (image / video)"
              className="shrink-0 mb-0.5 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-all disabled:opacity-40"
            >
              <Paperclip size={18} />
            </button>
            <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileChange} />
          </>
        )}

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={`Message #${channelName ?? 'general'}`}
          disabled={disabled}
          rows={1}
          className="flex-1 bg-transparent resize-none text-sm outline-none min-h-[24px] max-h-[160px] overflow-y-auto"
          style={{ color: 'var(--text-primary)' }}
        />

        {/* Emoji */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setShowEmoji((s) => !s)}
            disabled={disabled}
            title="Emoji"
            className="mb-0.5 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-all disabled:opacity-40"
          >
            <Smile size={18} />
          </button>
          <AnimatePresence>
            {showEmoji && (
              <motion.div
                initial={{ opacity: 0, scale: 0.9, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{   opacity: 0, scale: 0.9, y: 8 }}
                transition={{ duration: 0.15 }}
                className="absolute bottom-full right-0 mb-2 z-50"
              >
                <Picker
                  data={data}
                  onEmojiSelect={addEmoji}
                  theme="dark"
                  previewPosition="none"
                  skinTonePosition="none"
                  maxFrequentRows={2}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Send */}
        <motion.button
          type="button"
          onClick={handleSend}
          disabled={!canSend}
          whileHover={canSend ? { scale: 1.08 } : {}}
          whileTap={canSend ? { scale: 0.9 } : {}}
          className="mb-0.5 p-1.5 rounded-lg transition-all disabled:opacity-30"
          style={{
            background: canSend ? 'var(--accent)' : 'transparent',
            color:      canSend ? '#fff' : 'var(--text-muted)',
          }}
          title="Send (Enter)"
        >
          <Send size={18} />
        </motion.button>
      </div>

      <p className="text-[10px] text-[var(--text-muted)] mt-1 px-1">
        Enter to send · Shift+Enter for new line · @ to mention
      </p>
    </div>
  );
}
