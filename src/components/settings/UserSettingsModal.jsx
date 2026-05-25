import React, { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Camera, User, FileText, Palette } from 'lucide-react';
import Modal from '../ui/Modal';
import Input from '../ui/Input';
import Button from '../ui/Button';
import Avatar from '../ui/Avatar';
import { useAuth } from '../../hooks/useAuth';
import { useTheme } from '../../contexts/ThemeContext';
import { updateUserProfile } from '../../services/firestore.service';
import { uploadFile, userAssetFolder, isUploadEnabled } from '../../services/storage.service';
import { THEMES, getThemeList } from '../../utils/themes';
import { useNotifications } from '../../hooks/useNotifications';
import toast from 'react-hot-toast';

const TABS = ['Profile', 'Appearance', 'Notifications'];

export default function UserSettingsModal({ isOpen, onClose }) {
  const { profile } = useAuth();
  const { themeId, changeTheme, unlockedThemes } = useTheme();
  const { permission, requestPermission } = useNotifications();
  const [tab,         setTab]         = useState('Profile');
  const [bio,         setBio]         = useState(profile?.bio ?? '');
  const [saving,      setSaving]      = useState(false);
  const [uploading,   setUploading]   = useState(false);
  const pfpInputRef   = useRef(null);
  const bgInputRef    = useRef(null);

  async function handleSaveProfile() {
    setSaving(true);
    try {
      await updateUserProfile(profile.uid, { bio: bio.trim() });
      toast.success('Profile updated!');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleUploadPfp(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const folder = userAssetFolder(profile.uid, 'pfp');
      const { url } = await uploadFile(file, folder);
      await updateUserProfile(profile.uid, { pfpURL: url });
      toast.success('Profile picture updated!');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  async function handleUploadBg(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const folder = userAssetFolder(profile.uid, 'bg');
      const { url } = await uploadFile(file, folder);
      await updateUserProfile(profile.uid, { hoverBgURL: url });
      toast.success('Chat background updated!');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  const allThemes = getThemeList();

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Settings" size="lg">
      <div className="flex gap-4">
        {/* Tab sidebar */}
        <div className="flex flex-col gap-1 shrink-0 w-36">
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className="px-3 py-2 rounded-lg text-sm text-left font-medium transition-all"
              style={{
                background: tab === t ? 'var(--accent-light)' : 'transparent',
                color:      tab === t ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="flex-1 min-w-0">
          {tab === 'Profile' && (
            <div className="flex flex-col gap-5">
              {/* Avatar */}
              <div className="flex items-center gap-4">
                <div className="relative">
                  <Avatar src={profile?.pfpURL} username={profile?.username} size="2xl" />
                  <button
                    onClick={() => pfpInputRef.current?.click()}
                    disabled={uploading}
                    className="absolute bottom-0 right-0 w-8 h-8 rounded-full flex items-center justify-center shadow-theme-sm transition-opacity hover:opacity-90"
                    style={{ background: 'var(--accent)' }}
                    title="Change profile picture"
                  >
                    <Camera size={14} color="#fff" />
                  </button>
                  <input ref={pfpInputRef} type="file" accept="image/*" className="hidden" onChange={handleUploadPfp} />
                </div>
                <div>
                  <p className="font-bold text-[var(--text-primary)]">{profile?.username}</p>
                  <p className="text-sm text-[var(--text-muted)]">{profile?.email}</p>
                  <p className="text-xs mt-1" style={{ color: 'var(--warning)' }}>{profile?.points ?? 0} points</p>
                </div>
              </div>

              {/* Bio */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Bio</label>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  maxLength={160}
                  rows={3}
                  placeholder="Tell people a little about yourself…"
                  className="rounded-lg px-3 py-2.5 text-sm resize-none"
                  style={{
                    background: 'var(--input-bg)',
                    border:     '1px solid var(--border)',
                    color:      'var(--text-primary)',
                    outline:    'none',
                  }}
                  onFocus={(e) => e.target.style.borderColor = 'var(--accent)'}
                  onBlur={(e) => e.target.style.borderColor = 'var(--border)'}
                />
                <p className="text-[10px] text-[var(--text-muted)]">{bio.length}/160</p>
              </div>

              {/* Chat background */}
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  Chat Background
                </label>
                <p className="text-xs text-[var(--text-muted)] mt-0.5 mb-2">
                  A full-bleed background applied to your chat panels.
                </p>
                <div className="flex items-center gap-3">
                  {profile?.hoverBgURL && (
                    <img
                      src={profile.hoverBgURL}
                      alt="current background"
                      className="w-20 h-12 rounded-lg object-cover border border-[var(--border)]"
                    />
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => bgInputRef.current?.click()}
                    loading={uploading}
                    leftIcon={<Camera size={14} />}
                  >
                    {profile?.hoverBgURL ? 'Change' : 'Upload'}
                  </Button>
                  {profile?.hoverBgURL && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => updateUserProfile(profile.uid, { hoverBgURL: null })}
                    >
                      Remove
                    </Button>
                  )}
                  <input ref={bgInputRef} type="file" accept="image/*" className="hidden" onChange={handleUploadBg} />
                </div>
              </div>

              <Button onClick={handleSaveProfile} loading={saving}>Save Profile</Button>
            </div>
          )}

          {tab === 'Appearance' && (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-[var(--text-muted)]">
                Select a theme. Locked themes can be purchased in the Shop.
              </p>
              <div className="grid grid-cols-2 gap-3">
                {allThemes.map((t) => {
                  const isActive  = themeId === t.id;
                  const isUnlocked = unlockedThemes.includes(t.id);
                  return (
                    <motion.button
                      key={t.id}
                      whileHover={isUnlocked ? { scale: 1.03 } : {}}
                      whileTap={isUnlocked ? { scale: 0.97 } : {}}
                      onClick={() => isUnlocked && changeTheme(t.id)}
                      disabled={!isUnlocked}
                      className="flex items-center gap-3 p-3 rounded-xl text-left transition-all"
                      style={{
                        background:  isActive ? 'var(--accent-light)' : 'var(--bg-hover)',
                        border:      `1px solid ${isActive ? 'var(--accent)' : 'var(--border)'}`,
                        opacity:     isUnlocked ? 1 : 0.45,
                        cursor:      isUnlocked ? 'pointer' : 'not-allowed',
                      }}
                    >
                      <div className="flex gap-1 shrink-0">
                        {(t.preview ?? []).map((c, i) => (
                          <span key={i} className="w-4 h-4 rounded-full" style={{ background: c }} />
                        ))}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-[var(--text-primary)] truncate">{t.name}</p>
                        {!isUnlocked && <p className="text-[10px] text-[var(--text-muted)]">{t.price} pts to unlock</p>}
                      </div>
                      {isActive && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full shrink-0" style={{ background: 'var(--accent)', color: '#fff' }}>
                          Active
                        </span>
                      )}
                    </motion.button>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'Notifications' && (
            <div className="flex flex-col gap-4">
              <div
                className="p-4 rounded-xl flex items-start gap-3"
                style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)' }}
              >
                <div className="flex-1">
                  <p className="font-medium text-[var(--text-primary)] text-sm">Browser Notifications</p>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    Get notified for new messages when the tab is unfocused.
                  </p>
                  <p className="text-xs mt-2" style={{ color: permission === 'granted' ? 'var(--online)' : 'var(--text-muted)' }}>
                    Status: <strong>{permission}</strong>
                  </p>
                </div>
                {permission !== 'granted' && (
                  <Button size="sm" onClick={requestPermission}>
                    Enable
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
