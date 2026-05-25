import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Server, Globe } from 'lucide-react';
import Input from '../components/ui/Input';
import Button from '../components/ui/Button';
import { createServer } from '../services/firestore.service';
import { useAuth } from '../hooks/useAuth';
import toast from 'react-hot-toast';

export default function ServerSetupPage({ onComplete }) {
  const { user } = useAuth();
  const [name,    setName]    = useState('');
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState('');

  const domain = window.location.hostname;

  async function handleCreate(e) {
    e.preventDefault();
    if (!name.trim()) { setError('Server name is required'); return; }
    if (!user)        { toast.error('You must be logged in first'); return; }
    setError('');
    setLoading(true);
    try {
      const server = await createServer({
        domain,
        name: name.trim(),
        ownerId: user.uid,
      });

      // Create a default general channel
      const { createChannel } = await import('../services/firestore.service');
      await createChannel({ serverId: server.serverId, name: 'general', type: 'text' });
      await createChannel({ serverId: server.serverId, name: 'voice',   type: 'voice' });

      toast.success('Server created! Welcome to Nexus Chat 🚀');
      onComplete(server);
    } catch (err) {
      toast.error(err.message);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="min-h-screen flex items-center justify-center p-6"
      style={{ background: 'var(--bg-primary)' }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.3 }}
        className="w-full max-w-lg rounded-2xl shadow-theme-lg"
        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}
      >
        {/* Hero banner */}
        <div
          className="h-32 rounded-t-2xl flex items-center justify-center"
          style={{ background: 'linear-gradient(135deg, var(--accent) 0%, var(--accent-hover) 100%)' }}
        >
          <Server size={48} color="rgba(255,255,255,0.9)" />
        </div>

        <div className="p-8">
          <h1 className="text-2xl font-bold text-[var(--text-primary)] mb-2">
            Create Your Server
          </h1>
          <p className="text-[var(--text-muted)] text-sm mb-6">
            No Nexus Chat server exists for{' '}
            <span className="font-mono text-[var(--accent)] text-xs px-1.5 py-0.5 rounded bg-[var(--accent-light)]">
              {domain}
            </span>{' '}
            yet. Set one up now.
          </p>

          <form onSubmit={handleCreate} className="flex flex-col gap-5">
            <Input
              label="Server Name"
              placeholder="My Awesome Server"
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={error}
              leftIcon={<Globe size={16} />}
              autoFocus
            />

            <div
              className="rounded-xl p-4 text-sm space-y-1"
              style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)' }}
            >
              <p className="font-semibold text-[var(--text-primary)]">What happens next:</p>
              <p className="text-[var(--text-muted)]">• A <strong>#general</strong> and a <strong>voice</strong> channel are created automatically.</p>
              <p className="text-[var(--text-muted)]">• You become the server owner with full admin controls.</p>
              <p className="text-[var(--text-muted)]">• Anyone visiting this domain can join and chat.</p>
            </div>

            <Button type="submit" loading={loading} size="lg">
              Create Server
            </Button>
          </form>
        </div>
      </motion.div>
    </div>
  );
}
