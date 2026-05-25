import React, { useState } from 'react';
import { Mail, Lock, User, Eye, EyeOff } from 'lucide-react';
import { motion } from 'framer-motion';
import Input from '../ui/Input';
import Button from '../ui/Button';
import { useAuth } from '../../hooks/useAuth';
import toast from 'react-hot-toast';

const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,20}$/;

export default function RegisterForm({ onSwitchToLogin }) {
  const { register } = useAuth();
  const [username, setUsername] = useState('');
  const [email,    setEmail]    = useState('');
  const [password, setPassword] = useState('');
  const [confirm,  setConfirm]  = useState('');
  const [showPass, setShowPass] = useState(false);
  const [loading,  setLoading]  = useState(false);
  const [errors,   setErrors]   = useState({});

  function validate() {
    const e = {};
    if (!username.trim())
      e.username = 'Username is required';
    else if (!USERNAME_REGEX.test(username))
      e.username = '3–20 characters; letters, numbers, underscores only';
    if (!email.trim())
      e.email = 'Email is required';
    else if (!/\S+@\S+\.\S+/.test(email))
      e.email = 'Enter a valid email';
    if (!password)
      e.password = 'Password is required';
    else if (password.length < 8)
      e.password = 'Must be at least 8 characters';
    if (password !== confirm)
      e.confirm = 'Passwords do not match';
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSubmit(ev) {
    ev.preventDefault();
    if (!validate()) return;
    setLoading(true);
    try {
      await register(email.trim(), password, username.trim());
      toast.success('Welcome to Nexus Chat! 🎉');
    } catch (err) {
      const msg = err.code === 'auth/email-already-in-use'
        ? 'An account with this email already exists.'
        : err.message;
      toast.error(msg);
      setErrors({ form: msg });
    } finally {
      setLoading(false);
    }
  }

  return (
    <motion.form
      onSubmit={handleSubmit}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col gap-4"
      noValidate
    >
      <Input
        label="Username"
        type="text"
        placeholder="cool_username"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        error={errors.username}
        leftIcon={<User size={16} />}
        autoComplete="username"
        autoFocus
      />

      <Input
        label="Email"
        type="email"
        placeholder="you@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={errors.email}
        leftIcon={<Mail size={16} />}
        autoComplete="email"
      />

      <Input
        label="Password"
        type={showPass ? 'text' : 'password'}
        placeholder="Min. 8 characters"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={errors.password}
        leftIcon={<Lock size={16} />}
        rightIcon={
          <button
            type="button"
            onClick={() => setShowPass((s) => !s)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          >
            {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        }
        autoComplete="new-password"
      />

      <Input
        label="Confirm Password"
        type={showPass ? 'text' : 'password'}
        placeholder="Repeat your password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={errors.confirm}
        leftIcon={<Lock size={16} />}
        autoComplete="new-password"
      />

      <Button type="submit" loading={loading} size="lg" className="w-full mt-2">
        Create Account
      </Button>

      <p className="text-center text-sm text-[var(--text-muted)]">
        Already have an account?{' '}
        <button
          type="button"
          onClick={onSwitchToLogin}
          className="text-[var(--accent)] hover:underline font-medium"
        >
          Sign in
        </button>
      </p>
    </motion.form>
  );
}
