import { useCallback, useEffect, useRef, useState } from 'react';
import {
  subscribeToMessages,
  sendMessage as firestoreSend,
  deleteMessage,
  editMessage,
  toggleReaction,
  loadMoreMessages,
  recordMessageSent,
} from '../services/firestore.service';
import {
  uploadFile,
  messageMediaFolder,
  getMediaType,
  isUploadEnabled,
} from '../services/storage.service';
import { parseMentions } from '../utils/mentions';
import { useAuth } from './useAuth';
import { showAchievementToast } from '../components/achievements/AchievementToast';
import { getAchievementForMilestone } from '../utils/achievements';

const PAGE_SIZE = 40;

export function useChat(channelId) {
  const { user } = useAuth();
  const [messages,       setMessages]       = useState([]);
  const [loading,        setLoading]        = useState(true);
  const [hasMore,        setHasMore]        = useState(true);
  const [uploadProgress, setUploadProgress] = useState(null); // 0–100 or null
  const oldestRef = useRef(null);
  const unsubRef  = useRef(null);

  useEffect(() => {
    if (!channelId) { setMessages([]); setLoading(false); return; }

    setLoading(true);
    setMessages([]);
    setHasMore(true);
    oldestRef.current = null;

    if (unsubRef.current) unsubRef.current();

    unsubRef.current = subscribeToMessages(channelId, (msgs) => {
      setMessages(msgs);
      setLoading(false);
      if (msgs.length > 0) oldestRef.current = msgs[0];
      if (msgs.length < PAGE_SIZE) setHasMore(false);
    }, PAGE_SIZE);

    return () => { if (unsubRef.current) unsubRef.current(); };
  }, [channelId]);

  const sendMessage = useCallback(async ({ text, file, tags = [] }) => {
    if (!user || !channelId) return;
    let mediaURL  = null;
    let mediaType = null;

    if (file) {
      const folder = messageMediaFolder(channelId);
      setUploadProgress(0);
      try {
        const result = await uploadFile(file, folder, (pct) => setUploadProgress(pct));
        mediaURL  = result.url;
        mediaType = getMediaType(file.type);
      } finally {
        setUploadProgress(null);
      }
    }

    const mentions = parseMentions(text);
    await firestoreSend({
      channelId,
      senderId: user.uid,
      text:     text ?? '',
      mediaURL,
      mediaType,
      tags,
      mentions,
    });

    // Track message count and check milestones client-side (replaces Cloud Function).
    // recordMessageSent uses a Firestore transaction so concurrent tabs can't double-award.
    try {
      const unlocked = await recordMessageSent(user.uid);
      if (unlocked) {
        // Look up the full achievement definition (icon, rarity, etc.)
        const def = getAchievementForMilestone(unlocked.milestone);
        if (def) showAchievementToast(def);
      }
    } catch {
      // Non-fatal — message was already sent successfully
    }
  }, [channelId, user]);

  const deleteMsg = useCallback((messageId) => deleteMessage(messageId), []);

  const editMsg = useCallback((messageId, newText) => editMessage(messageId, newText), []);

  const reactToMessage = useCallback((messageId, emoji) => {
    if (!user) return;
    return toggleReaction(messageId, emoji, user.uid);
  }, [user]);

  const fetchMore = useCallback(async () => {
    if (!hasMore || !oldestRef.current || !channelId) return;
    const older = await loadMoreMessages(channelId, oldestRef.current);
    if (older.length === 0) { setHasMore(false); return; }
    setMessages((prev) => {
      const ids   = new Set(prev.map((m) => m.messageId));
      const fresh = older.filter((m) => !ids.has(m.messageId));
      return [...fresh, ...prev];
    });
    oldestRef.current = older[0];
    if (older.length < PAGE_SIZE) setHasMore(false);
  }, [channelId, hasMore]);

  return {
    messages,
    loading,
    hasMore,
    uploadProgress,
    canUpload: isUploadEnabled(),
    sendMessage,
    deleteMessage: deleteMsg,
    editMessage:   editMsg,
    reactToMessage,
    fetchMore,
  };
}
