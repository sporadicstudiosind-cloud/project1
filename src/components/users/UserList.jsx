import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown, ChevronRight } from 'lucide-react';
import UserItem from './UserItem';
import { getUsersByIds } from '../../services/firestore.service';
import { usePresence } from '../../hooks/usePresence';

export default function UserList({ serverId }) {
  const { onlineUsers }       = usePresence();
  const [users,   setUsers]   = useState([]);
  const [onlineOpen,  setOnlineOpen]  = useState(true);
  const [offlineOpen, setOfflineOpen] = useState(false);

  // We derive users from onlineUsers (real-time) + a static fetch for known members
  useEffect(() => {
    if (onlineUsers.length === 0) { setUsers([]); return; }
    // onlineUsers already contain profile data from subscribeToOnlineUsers
    setUsers(onlineUsers);
  }, [onlineUsers]);

  const online  = users.filter((u) => u.isOnline);
  const offline = users.filter((u) => !u.isOnline);

  function Section({ label, count, open, toggle, list }) {
    return (
      <div>
        <button
          onClick={toggle}
          className="flex items-center gap-1 w-full px-2 py-1.5 text-xs font-semibold uppercase tracking-widest text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors"
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {label} — {count}
        </button>
        <AnimatePresence>
          {open && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{   height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              {list.map((u) => <UserItem key={u.uid} user={u} />)}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  return (
    <div className="py-2 space-y-1">
      <Section
        label="Online"
        count={online.length}
        open={onlineOpen}
        toggle={() => setOnlineOpen((o) => !o)}
        list={online}
      />
      {offline.length > 0 && (
        <Section
          label="Offline"
          count={offline.length}
          open={offlineOpen}
          toggle={() => setOfflineOpen((o) => !o)}
          list={offline}
        />
      )}
    </div>
  );
}
