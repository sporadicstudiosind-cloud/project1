import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { MessageSquare } from 'lucide-react';
import LoginForm from '../components/auth/LoginForm';
import RegisterForm from '../components/auth/RegisterForm';
import Modal from '../components/ui/Modal';
import Input from '../components/ui/Input';
import Button from '../components/ui/Button';
import { resetPassword } from '../services/auth.service';
import toast from 'react-hot-toast';

export default function AuthPage() {
  const [view,          setView]          = useState('login'); // 'login' | 'register'
  const [forgotOpen,    setForgotOpen]    = useState(false);
  const [forgotEmail,   setForgotEmail]   = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);

  async function handleForgotSubmit(e) {
    e.preventDefault();
    if (!forgotEmail.trim()) return;
    setForgotLoading(true);
    try {
      await resetPassword(forgotEmail.trim());
      toast.success('Password reset email sent!');
      setForgotOpen(false);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setForgotLoading(false);
    }
  }

  return (
    <div
      className="min-h-screen flex items-center justify-center p-4"
      style={{ background: 'linear-gradient(135deg, var(--bg-tertiary) 0%, var(--bg-primary) 50%, var(--bg-secondary) 100%)' }}
    >
      {/* Decorative blobs */}
      <div
        className="fixed top-[-10%] left-[-10%] w-[50vw] h-[50vw] rounded-full blur-3xl opacity-20 pointer-events-none"
        style={{ background: 'var(--accent)' }}
      />
      <div
        className="fixed bottom-[-10%] right-[-10%] w-[40vw] h-[40vw] rounded-full blur-3xl opacity-15 pointer-events-none"
        style={{ background: 'var(--accent-hover)' }}
      />

      {/* Card */}
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0,  scale: 1 }}
        transition={{ duration: 0.35, ease: 'easeOut' }}
        className="relative w-full max-w-md rounded-2xl shadow-theme-lg overflow-hidden"
        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}
      >
        {/* Header */}
        <div
          className="px-8 pt-8 pb-6 text-center"
          style={{ background: 'linear-gradient(180deg, var(--accent-light) 0%, transparent 100%)' }}
        >
          <div className="flex items-center justify-center gap-3 mb-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shadow-glow"
              style={{ background: 'var(--accent)' }}
            >
              <MessageSquare size={22} color="#fff" />
            </div>
            <h1 className="text-2xl font-bold text-[var(--text-primary)]">Nexus Chat</h1>
          </div>
          <p className="text-sm text-[var(--text-muted)]">
            {view === 'login'
              ? 'Welcome back! Sign in to continue.'
              : 'Join the conversation today.'}
          </p>
        </div>

        {/* Tab switcher */}
        <div className="flex mx-8 mb-6 rounded-lg overflow-hidden border border-[var(--border)]">
          {['login', 'register'].map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className="flex-1 py-2 text-sm font-medium transition-all duration-200"
              style={{
                background: view === v ? 'var(--accent)' : 'transparent',
                color:      view === v ? '#fff' : 'var(--text-muted)',
              }}
            >
              {v === 'login' ? 'Sign In' : 'Register'}
            </button>
          ))}
        </div>

        {/* Forms */}
        <div className="px-8 pb-8">
          <AnimatePresence mode="wait">
            {view === 'login' ? (
              <motion.div key="login" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <LoginForm
                  onSwitchToRegister={() => setView('register')}
                  onForgotPassword={() => setForgotOpen(true)}
                />
              </motion.div>
            ) : (
              <motion.div key="register" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <RegisterForm onSwitchToLogin={() => setView('login')} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>

      {/* Forgot Password Modal */}
      <Modal
        isOpen={forgotOpen}
        onClose={() => setForgotOpen(false)}
        title="Reset Password"
        size="sm"
      >
        <form onSubmit={handleForgotSubmit} className="flex flex-col gap-4">
          <p className="text-sm text-[var(--text-muted)]">
            Enter your email and we&apos;ll send a reset link.
          </p>
          <Input
            type="email"
            placeholder="you@example.com"
            value={forgotEmail}
            onChange={(e) => setForgotEmail(e.target.value)}
            autoFocus
          />
          <Button type="submit" loading={forgotLoading} className="w-full">
            Send Reset Link
          </Button>
        </form>
      </Modal>
    </div>
  );
}
