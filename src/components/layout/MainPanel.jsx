import React, { useState } from 'react';
import { Hash, Volume2, Link2, Users, Search } from 'lucide-react';
import { motion } from 'framer-motion';
import MessageList from '../chat/MessageList';
import MessageInput from '../chat/MessageInput';
import VoiceChannel from '../voice/VoiceChannel';
import { useChat } from '../../hooks/useChat';
import { useAuth } from '../../hooks/useAuth';
import { copyToClipboard, generateChannelLink } from '../../utils/deeplinks';
import toast from 'react-hot-toast';

export default function MainPanel({
  server,
  channel,
  onOpenSearch,
  onOpenUserList,
}) {
  const { profile } = useAuth();
  const {
    messages,
    loading,
    hasMore,
    uploadProgress,
    canUpload,
    sendMessage,
    deleteMessage,
    editMessage,
    reactToMessage,
    fetchMore,
  } = useChat(channel?.channelId);

  const [searchHighlight, setSearchHighlight] = useState('');

  if (!channel) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-4" style={{ background: 'var(--bg-primary)' }}>
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          className="text-center"
        >
          <div className="text-6xl mb-4">👈</div>
          <h2 className="text-xl font-bold text-[var(--text-primary)] mb-2">Pick a channel</h2>
          <p className="text-sm text-[var(--text-muted)]">Select a channel from the sidebar to start chatting.</p>
        </motion.div>
      </div>
    );
  }

  const isVoice = channel.type === 'voice';

  async function handleCopyLink() {
    const link = generateChannelLink(server?.serverId, channel.channelId);
    await copyToClipboard(link);
    toast.success('Channel link copied!');
  }

  // Apply user's custom chat background if set
  const chatBgStyle = profile?.hoverBgURL
    ? {
        backgroundImage: `url(${profile.hoverBgURL})`,
        backgroundSize:  'cover',
        backgroundPosition: 'center',
      }
    : { background: 'var(--bg-primary)' };

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={chatBgStyle}>
      {/* Channel header */}
      <div
        className="flex items-center justify-between px-5 py-3 shrink-0"
        style={{
          background:   'var(--bg-secondary)',
          borderBottom: '1px solid var(--border)',
          backdropFilter: profile?.hoverBgURL ? 'blur(8px)' : 'none',
        }}
      >
        <div className="flex items-center gap-2.5">
          {isVoice
            ? <Volume2 size={18} style={{ color: 'var(--text-muted)' }} />
            : <Hash    size={18} style={{ color: 'var(--text-muted)' }} />
          }
          <h2 className="font-semibold text-[var(--text-primary)]">{channel.name}</h2>
          {channel.tags?.length > 0 && (
            <div className="flex gap-1">
              {channel.tags.map((tag) => (
                <span
                  key={tag}
                  className="text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                  style={{ background: 'var(--accent-light)', color: 'var(--accent)' }}
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Header actions */}
        <div className="flex items-center gap-1">
          <button
            onClick={onOpenSearch}
            title="Search messages"
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <Search size={18} />
          </button>
          <button
            onClick={handleCopyLink}
            title="Copy channel link"
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <Link2 size={18} />
          </button>
          <button
            onClick={onOpenUserList}
            title="Toggle member list"
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <Users size={18} />
          </button>
        </div>
      </div>

      {/* Content */}
      {isVoice ? (
        <VoiceChannel channel={channel} />
      ) : (
        <>
          <MessageList
            messages={messages}
            loading={loading}
            hasMore={hasMore}
            onLoadMore={fetchMore}
            onDelete={deleteMessage}
            onReact={reactToMessage}
            onEdit={editMessage}
            searchHighlight={searchHighlight}
          />
          <MessageInput
            channelName={channel.name}
            onSend={sendMessage}
            uploadProgress={uploadProgress}
            canUpload={canUpload}
          />
        </>
      )}
    </div>
  );
}
