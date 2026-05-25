import React, { useEffect, useState } from 'react';
import { Plus, Hash, Users, Search } from 'lucide-react';
import { motion } from 'framer-motion';
import ChannelItem from '../channels/ChannelItem';
import UserList from '../users/UserList';
import CreateChannelModal from '../channels/CreateChannelModal';
import { subscribeToChannels, deleteChannel } from '../../services/firestore.service';
import { useAuth } from '../../hooks/useAuth';
import toast from 'react-hot-toast';

export default function Sidebar({
  server,
  activeChannel,
  onChannelSelect,
  onOpenSearch,
}) {
  const { profile } = useAuth();
  const [channels,    setChannels]    = useState([]);
  const [showCreate,  setShowCreate]  = useState(false);
  const [activeTab,   setActiveTab]   = useState('channels'); // 'channels' | 'members'

  const isOwner = profile?.uid === server?.ownerId;

  useEffect(() => {
    if (!server?.serverId) return;
    const unsub = subscribeToChannels(server.serverId, setChannels);
    return unsub;
  }, [server?.serverId]);

  const textChannels  = channels.filter((c) => c.type === 'text');
  const voiceChannels = channels.filter((c) => c.type === 'voice');

  async function handleDeleteChannel(channel) {
    if (!window.confirm(`Delete #${channel.name}? This can't be undone.`)) return;
    try {
      await deleteChannel(channel.channelId);
      toast.success(`#${channel.name} deleted`);
      if (activeChannel?.channelId === channel.channelId) onChannelSelect(null);
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <aside
      className="flex flex-col shrink-0 overflow-hidden"
      style={{
        width:      '240px',
        background: 'var(--bg-secondary)',
        borderRight:'1px solid var(--border)',
      }}
    >
      {/* Server header */}
      <div
        className="flex items-center justify-between px-4 py-3.5 shrink-0"
        style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg-secondary)' }}
      >
        <h2 className="font-semibold text-sm text-[var(--text-primary)] truncate">
          {server?.name}
        </h2>
      </div>

      {/* Search shortcut */}
      <button
        onClick={onOpenSearch}
        className="mx-3 my-2 flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)]"
        style={{ background: 'var(--bg-tertiary)', border: '1px solid var(--border)' }}
      >
        <Search size={14} />
        <span className="flex-1 text-left">Search messages…</span>
        <kbd className="text-[10px] px-1 rounded" style={{ background: 'var(--bg-hover)' }}>
          ⌘K
        </kbd>
      </button>

      {/* Tab switcher */}
      <div className="flex mx-3 mb-1 rounded-lg overflow-hidden shrink-0" style={{ background: 'var(--bg-tertiary)' }}>
        {[
          { id: 'channels', icon: <Hash    size={14} />, label: 'Channels' },
          { id: 'members',  icon: <Users   size={14} />, label: 'Members'  },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium transition-all duration-150"
            style={{
              background: activeTab === tab.id ? 'var(--bg-hover)' : 'transparent',
              color:      activeTab === tab.id ? 'var(--text-primary)' : 'var(--text-muted)',
              borderRadius: '6px',
              margin:     '2px',
            }}
          >
            {tab.icon}{tab.label}
          </button>
        ))}
      </div>

      {/* Scrollable area */}
      <div className="flex-1 overflow-y-auto px-2 py-1">
        {activeTab === 'channels' ? (
          <div className="space-y-3">
            {/* Text Channels */}
            <div>
              <div className="flex items-center justify-between px-2 py-1">
                <span className="text-xs font-semibold uppercase tracking-widest text-[var(--text-muted)]">
                  Text Channels
                </span>
                {isOwner && (
                  <button
                    onClick={() => setShowCreate(true)}
                    title="Add channel"
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    <Plus size={16} />
                  </button>
                )}
              </div>
              <div className="space-y-0.5">
                {textChannels.map((ch) => (
                  <ChannelItem
                    key={ch.channelId}
                    channel={ch}
                    isActive={activeChannel?.channelId === ch.channelId}
                    onSelect={onChannelSelect}
                    onDelete={handleDeleteChannel}
                    isOwner={isOwner}
                    unreadCount={0}
                  />
                ))}
              </div>
            </div>

            {/* Voice Channels */}
            {voiceChannels.length > 0 && (
              <div>
                <div className="flex items-center justify-between px-2 py-1">
                  <span className="text-xs font-semibold uppercase tracking-widest text-[var(--text-muted)]">
                    Voice Channels
                  </span>
                  {isOwner && (
                    <button
                      onClick={() => setShowCreate(true)}
                      title="Add channel"
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      <Plus size={16} />
                    </button>
                  )}
                </div>
                <div className="space-y-0.5">
                  {voiceChannels.map((ch) => (
                    <ChannelItem
                      key={ch.channelId}
                      channel={ch}
                      isActive={activeChannel?.channelId === ch.channelId}
                      onSelect={onChannelSelect}
                      onDelete={handleDeleteChannel}
                      isOwner={isOwner}
                      unreadCount={0}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <UserList serverId={server?.serverId} />
        )}
      </div>

      {/* Create Channel Modal */}
      <CreateChannelModal
        isOpen={showCreate}
        onClose={() => setShowCreate(false)}
        serverId={server?.serverId}
      />
    </aside>
  );
}
