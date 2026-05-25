import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { createPortal } from 'react-dom';
import { Search, X, Clock, Hash } from 'lucide-react';
import { searchMessages } from '../../services/search.service';
import { format } from 'date-fns';
import Spinner from '../ui/Spinner';

const HISTORY_KEY = 'nexus_search_history';

function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]'); } catch { return []; }
}
function saveHistory(queries) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(queries.slice(0, 8)));
}

export default function SearchModal({ isOpen, onClose, channels, onNavigateToMessage }) {
  const [query,    setQuery]    = useState('');
  const [results,  setResults]  = useState([]);
  const [loading,  setLoading]  = useState(false);
  const [history,  setHistory]  = useState(loadHistory);
  const [selChan,  setSelChan]  = useState(channels[0]?.channelId ?? '');
  const inputRef   = useRef(null);
  const debounceRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setResults([]);
      setTimeout(() => inputRef.current?.focus(), 80);
    }
  }, [isOpen]);

  const runSearch = useCallback(async (q, channelId) => {
    if (!q.trim() || !channelId) { setResults([]); return; }
    setLoading(true);
    try {
      const res = await searchMessages(channelId, q.trim());
      setResults(res);
    } finally {
      setLoading(false);
    }
  }, []);

  function handleChange(e) {
    const q = e.target.value;
    setQuery(q);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => runSearch(q, selChan), 350);
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!query.trim()) return;
    const next = [query.trim(), ...history.filter((h) => h !== query.trim())];
    setHistory(next);
    saveHistory(next);
    runSearch(query, selChan);
  }

  function useHistoryEntry(h) {
    setQuery(h);
    runSearch(h, selChan);
  }

  function clearHistory() {
    setHistory([]);
    localStorage.removeItem(HISTORY_KEY);
  }

  if (!isOpen) return null;

  return createPortal(
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[9990]"
        onClick={onClose}
      />
      <motion.div
        initial={{ opacity: 0, y: -20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0,   scale: 1 }}
        exit={{   opacity: 0, y: -20, scale: 0.96 }}
        transition={{ type: 'spring', stiffness: 360, damping: 28 }}
        className="fixed top-[10%] left-1/2 -translate-x-1/2 w-full max-w-xl z-[9991] rounded-2xl overflow-hidden shadow-theme-lg"
        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search bar */}
        <form onSubmit={handleSubmit} className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border)]">
          <Search size={18} style={{ color: 'var(--text-muted)', shrink: 0 }} />
          <input
            ref={inputRef}
            value={query}
            onChange={handleChange}
            placeholder="Search messages…"
            className="flex-1 bg-transparent outline-none text-[var(--text-primary)] text-sm placeholder:text-[var(--text-muted)]"
          />
          {loading && <Spinner size="sm" />}
          {query && (
            <button type="button" onClick={() => { setQuery(''); setResults([]); }} className="text-[var(--text-muted)] hover:text-[var(--text-primary)]">
              <X size={16} />
            </button>
          )}
        </form>

        {/* Channel filter */}
        {channels.length > 1 && (
          <div className="flex gap-1.5 px-4 py-2 border-b border-[var(--border)] overflow-x-auto hide-scrollbar">
            {channels.filter((c) => c.type === 'text').map((ch) => (
              <button
                key={ch.channelId}
                onClick={() => { setSelChan(ch.channelId); runSearch(query, ch.channelId); }}
                className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs whitespace-nowrap transition-all"
                style={{
                  background: selChan === ch.channelId ? 'var(--accent)' : 'var(--bg-hover)',
                  color:      selChan === ch.channelId ? '#fff' : 'var(--text-muted)',
                }}
              >
                <Hash size={10} />
                {ch.name}
              </button>
            ))}
          </div>
        )}

        {/* Content area */}
        <div className="max-h-[60vh] overflow-y-auto">
          {!query && history.length > 0 && (
            <div className="py-2">
              <div className="flex items-center justify-between px-4 py-1.5">
                <p className="text-[10px] font-bold uppercase tracking-widest text-[var(--text-muted)]">Recent Searches</p>
                <button onClick={clearHistory} className="text-[10px] text-[var(--text-muted)] hover:text-[var(--danger)]">Clear</button>
              </div>
              {history.map((h) => (
                <button
                  key={h}
                  onClick={() => useHistoryEntry(h)}
                  className="flex items-center gap-3 w-full px-4 py-2.5 text-sm text-left hover:bg-[var(--bg-hover)] transition-colors"
                >
                  <Clock size={14} style={{ color: 'var(--text-muted)', shrink: 0 }} />
                  <span style={{ color: 'var(--text-secondary)' }}>{h}</span>
                </button>
              ))}
            </div>
          )}

          {query && !loading && results.length === 0 && (
            <div className="flex flex-col items-center gap-2 py-12 text-center">
              <Search size={32} style={{ color: 'var(--text-muted)', opacity: 0.4 }} />
              <p className="text-sm text-[var(--text-muted)]">No messages found for "{query}"</p>
            </div>
          )}

          {results.length > 0 && (
            <div>
              <p className="px-4 py-2 text-[10px] font-bold uppercase tracking-widest text-[var(--text-muted)]">
                {results.length} result{results.length !== 1 ? 's' : ''}
              </p>
              {results.map((msg) => (
                <button
                  key={msg.messageId}
                  onClick={() => { onNavigateToMessage?.(msg); onClose(); }}
                  className="flex flex-col gap-0.5 w-full px-4 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ borderBottom: '1px solid var(--border)' }}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold" style={{ color: 'var(--accent)' }}>
                      #{channels.find((c) => c.channelId === msg.channelId)?.name ?? 'unknown'}
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {msg.createdAt?.toDate ? format(msg.createdAt.toDate(), 'MMM d, h:mm a') : ''}
                    </span>
                  </div>
                  <p className="text-sm text-[var(--text-secondary)] line-clamp-2">{msg.text}</p>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border)]">
          <p className="text-[10px] text-[var(--text-muted)]">Enter to search · Esc to close</p>
        </div>
      </motion.div>
    </>,
    document.body,
  );
}
