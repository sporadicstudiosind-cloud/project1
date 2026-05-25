import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import Modal from '../ui/Modal';
import ShopItem from './ShopItem';
import Spinner from '../ui/Spinner';
import { useAuth } from '../../hooks/useAuth';
import { useTheme } from '../../contexts/ThemeContext';
import { getShopItems, purchaseShopItem, updateUserProfile } from '../../services/firestore.service';
import { THEMES, getThemeList } from '../../utils/themes';
import toast from 'react-hot-toast';

const FILTER_TABS = ['All', 'Themes', 'Backgrounds', 'Avatars'];
const TYPE_MAP    = { Themes: 'theme', Backgrounds: 'bg', Avatars: 'pfp' };

export default function ShopModal({ isOpen, onClose }) {
  const { profile } = useAuth();
  const { changeTheme, unlockedThemes } = useTheme();
  const [items,    setItems]    = useState([]);
  const [loading,  setLoading]  = useState(true);
  const [filter,   setFilter]   = useState('All');
  const [applying, setApplying] = useState(null);
  const [buying,   setBuying]   = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    // Merge Firestore shop items with built-in theme items
    getShopItems()
      .then((firestoreItems) => {
        const themeItems = getThemeList()
          .filter((t) => t.isPremium)
          .map((t) => ({
            itemId:   t.id,
            type:     'theme',
            name:     t.name,
            price:    t.price,
            assetURL: null,
          }));
        setItems([...themeItems, ...firestoreItems]);
      })
      .finally(() => setLoading(false));
  }, [isOpen]);

  const points  = profile?.points ?? 0;

  const filtered = filter === 'All' ? items : items.filter((i) => i.type === TYPE_MAP[filter]);

  async function handleBuy(item) {
    if (buying) return;
    setBuying(item.itemId);
    try {
      await purchaseShopItem(profile.uid, item);
      toast.success(`${item.name} unlocked! 🎉`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBuying(null);
    }
  }

  async function handleApply(item) {
    if (applying) return;
    setApplying(item.itemId);
    try {
      if (item.type === 'theme') {
        await changeTheme(item.itemId);
        toast.success(`Theme "${item.name}" applied!`);
      } else if (item.type === 'bg') {
        await updateUserProfile(profile.uid, { hoverBgURL: item.assetURL });
        toast.success('Chat background updated!');
      } else if (item.type === 'pfp') {
        await updateUserProfile(profile.uid, { pfpURL: item.assetURL });
        toast.success('Profile picture updated!');
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setApplying(null);
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Customization Shop" size="2xl">
      {/* Points balance */}
      <div
        className="flex items-center justify-between px-4 py-3 rounded-xl mb-5"
        style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)' }}
      >
        <div>
          <p className="text-xs text-[var(--text-muted)] uppercase tracking-widest font-semibold">Your Balance</p>
          <p className="text-2xl font-black" style={{ color: 'var(--warning)' }}>
            {points.toLocaleString()} pts
          </p>
        </div>
        <p className="text-xs text-[var(--text-muted)] max-w-[180px] text-right leading-relaxed">
          Earn points by reaching message milestones and unlocking achievements.
        </p>
      </div>

      {/* Filter tabs */}
      <div className="flex gap-1.5 mb-5 flex-wrap">
        {FILTER_TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setFilter(tab)}
            className="px-3 py-1.5 rounded-full text-xs font-medium transition-all"
            style={{
              background: filter === tab ? 'var(--accent)' : 'var(--bg-hover)',
              color:      filter === tab ? '#fff' : 'var(--text-muted)',
              border:     filter === tab ? 'none' : '1px solid var(--border)',
            }}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Items grid */}
      {loading ? (
        <div className="flex justify-center py-12"><Spinner size="lg" /></div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12 text-[var(--text-muted)]">No items in this category yet.</div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {filtered.map((item) => (
            <ShopItem
              key={item.itemId}
              item={item}
              isOwned={
                item.type === 'theme'
                  ? unlockedThemes.includes(item.itemId)
                  : false
              }
              canAfford={points >= item.price}
              onBuy={handleBuy}
              onApply={handleApply}
              applying={applying === item.itemId}
            />
          ))}
        </div>
      )}
    </Modal>
  );
}
