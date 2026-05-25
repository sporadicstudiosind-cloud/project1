import React, { useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import ServerBar from './ServerBar';
import Sidebar from './Sidebar';
import MainPanel from './MainPanel';
import ShopModal from '../shop/ShopModal';
import AchievementsModal from '../achievements/AchievementsModal';
import UserSettingsModal from '../settings/UserSettingsModal';
import SearchModal from '../search/SearchModal';
import { showAchievementToast } from '../achievements/AchievementToast';
import { useAuth } from '../../hooks/useAuth';
import { useNotifications } from '../../hooks/useNotifications';
import { getAchievementForMilestone } from '../../utils/achievements';
import { subscribeToChannels } from '../../services/firestore.service';

export default function AppLayout({ server }) {
  const { profile } = useAuth();
  const { sendNotification } = useNotifications();

  const [activeChannel, setActiveChannel] = useState(null);
  const [channels,      setChannels]      = useState([]);
  const [shopOpen,      setShopOpen]      = useState(false);
  const [achOpen,       setAchOpen]       = useState(false);
  const [settingsOpen,  setSettingsOpen]  = useState(false);
  const [searchOpen,    setSearchOpen]    = useState(false);

  // Subscribe to channel list (needed for search dropdown)
  useEffect(() => {
    if (!server?.serverId) return;
    const unsub = subscribeToChannels(server.serverId, (chs) => {
      setChannels(chs);
      // Auto-select first text channel on load if none active
      setActiveChannel((prev) => {
        if (prev) return prev;
        return chs.find((c) => c.type === 'text') ?? chs[0] ?? null;
      });
    });
    return unsub;
  }, [server?.serverId]);

  // Achievement detection — fire toasts when profile.achievements grows
  const prevAchCount = React.useRef((profile?.achievements ?? []).length);
  useEffect(() => {
    const current = profile?.achievements ?? [];
    if (current.length > prevAchCount.current) {
      const newest = current[current.length - 1];
      const def    = getAchievementForMilestone(newest?.milestone);
      if (def) showAchievementToast(def);
    }
    prevAchCount.current = current.length;
  }, [profile?.achievements?.length]);

  // Global keyboard shortcuts
  useEffect(() => {
    function handler(e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    }
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: 'var(--bg-primary)' }}>
      {/* Leftmost server bar */}
      <ServerBar
        server={server}
        onOpenShop={()         => setShopOpen(true)}
        onOpenAchievements={() => setAchOpen(true)}
        onOpenSettings={()     => setSettingsOpen(true)}
      />

      {/* Channel / member sidebar */}
      <Sidebar
        server={server}
        activeChannel={activeChannel}
        onChannelSelect={setActiveChannel}
        onOpenSearch={() => setSearchOpen(true)}
      />

      {/* Main chat panel */}
      <MainPanel
        server={server}
        channel={activeChannel}
        onOpenSearch={() => setSearchOpen(true)}
      />

      {/* Global modals */}
      <ShopModal         isOpen={shopOpen}     onClose={() => setShopOpen(false)} />
      <AchievementsModal isOpen={achOpen}      onClose={() => setAchOpen(false)} />
      <UserSettingsModal isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />

      <AnimatePresence>
        {searchOpen && (
          <SearchModal
            key="search"
            isOpen={searchOpen}
            onClose={() => setSearchOpen(false)}
            channels={channels}
            onNavigateToMessage={(msg) => {
              const ch = channels.find((c) => c.channelId === msg.channelId);
              if (ch) setActiveChannel(ch);
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
