import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import data from '@emoji-mart/data';
import Picker from '@emoji-mart/react';

export default function ReactionPicker({ position, onSelect, onClose }) {
  const ref = useRef(null);

  // Close on outside click
  useEffect(() => {
    function handler(e) {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  // Adjust position to stay inside viewport
  const left = Math.min(position.x, window.innerWidth  - 360);
  const top  = Math.min(position.y, window.innerHeight - 450);

  return createPortal(
    <motion.div
      ref={ref}
      initial={{ opacity: 0, scale: 0.85 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{   opacity: 0, scale: 0.85 }}
      transition={{ type: 'spring', stiffness: 380, damping: 26 }}
      className="fixed z-[9999]"
      style={{ left, top }}
    >
      <Picker
        data={data}
        onEmojiSelect={(emoji) => { onSelect(emoji.native); onClose(); }}
        theme="dark"
        previewPosition="none"
        skinTonePosition="none"
        maxFrequentRows={2}
      />
    </motion.div>,
    document.body,
  );
}
