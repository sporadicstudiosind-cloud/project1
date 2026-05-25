import React, { useState } from 'react';
import { Hash, Volume2 } from 'lucide-react';
import Modal from '../ui/Modal';
import Input from '../ui/Input';
import Button from '../ui/Button';
import { createChannel } from '../../services/firestore.service';
import toast from 'react-hot-toast';

export default function CreateChannelModal({ isOpen, onClose, serverId }) {
  const [name,    setName]    = useState('');
  const [type,    setType]    = useState('text');
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState('');

  async function handleCreate(e) {
    e.preventDefault();
    const cleaned = name.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    if (!cleaned) { setError('Channel name is required'); return; }
    setError('');
    setLoading(true);
    try {
      await createChannel({ serverId, name: cleaned, type });
      toast.success(`#${cleaned} created!`);
      setName('');
      onClose();
    } catch (err) {
      toast.error(err.message);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Create Channel" size="sm">
      <form onSubmit={handleCreate} className="flex flex-col gap-5">
        {/* Type selector */}
        <div className="flex flex-col gap-2">
          <label className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
            Channel Type
          </label>
          <div className="grid grid-cols-2 gap-3">
            {[
              { value: 'text',  icon: <Hash size={20} />,     label: 'Text',  desc: 'Send messages, images, files' },
              { value: 'voice', icon: <Volume2 size={20} />,  label: 'Voice', desc: 'Hang out with voice chat' },
            ].map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setType(opt.value)}
                className="flex flex-col gap-1 p-3 rounded-lg border text-left transition-all"
                style={{
                  background:   type === opt.value ? 'var(--accent-light)' : 'var(--bg-hover)',
                  borderColor:  type === opt.value ? 'var(--accent)' : 'var(--border)',
                  color:        type === opt.value ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {opt.icon}
                <span className="font-semibold text-sm">{opt.label}</span>
                <span className="text-xs opacity-70">{opt.desc}</span>
              </button>
            ))}
          </div>
        </div>

        <Input
          label="Channel Name"
          placeholder={type === 'voice' ? 'voice-chat' : 'general-chat'}
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={error}
          leftIcon={type === 'text' ? <Hash size={15} /> : <Volume2 size={15} />}
          helper="Lowercase letters, numbers, dashes only"
          autoFocus
        />

        <div className="flex gap-3">
          <Button variant="secondary" type="button" onClick={onClose} className="flex-1">
            Cancel
          </Button>
          <Button type="submit" loading={loading} className="flex-1">
            Create Channel
          </Button>
        </div>
      </form>
    </Modal>
  );
}
