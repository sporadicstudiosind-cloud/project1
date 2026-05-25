import React, { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Mic, MicOff, PhoneOff, Volume2 } from 'lucide-react';
import Avatar from '../ui/Avatar';
import Button from '../ui/Button';
import { useWebRTC } from '../../hooks/useWebRTC';
import { getUserProfile } from '../../services/firestore.service';
import { useState } from 'react';

function RemoteAudio({ stream }) {
  const audioRef = useRef(null);
  useEffect(() => {
    if (audioRef.current && stream) {
      audioRef.current.srcObject = stream;
    }
  }, [stream]);
  return <audio ref={audioRef} autoPlay playsInline />;
}

function ParticipantTile({ uid, stream, isMuted: muted }) {
  const [profile, setProfile] = useState(null);
  useEffect(() => {
    getUserProfile(uid).then(setProfile);
  }, [uid]);

  return (
    <motion.div
      initial={{ scale: 0.8, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{   scale: 0.8, opacity: 0 }}
      className="flex flex-col items-center gap-2 p-4 rounded-2xl"
      style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)', minWidth: 100 }}
    >
      <div className="relative">
        <Avatar src={profile?.pfpURL} username={profile?.username} size="xl" />
        {/* Speaking ring */}
        {stream && !muted && (
          <span
            className="absolute inset-0 rounded-full border-2 animate-pulse"
            style={{ borderColor: 'var(--online)' }}
          />
        )}
      </div>
      <p className="text-xs font-medium text-[var(--text-secondary)] max-w-[90px] truncate">
        {profile?.username ?? uid.slice(0, 8)}
      </p>
      {muted && <MicOff size={12} style={{ color: 'var(--danger)' }} />}
      {stream && <RemoteAudio stream={stream} />}
    </motion.div>
  );
}

export default function VoiceChannel({ channel }) {
  const {
    isInCall,
    localStream,
    remoteStreams,
    participants,
    isMuted,
    joinCall,
    leaveCall,
    toggleMute,
  } = useWebRTC(channel.channelId);

  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-8 p-8">
      {/* Voice channel header */}
      <div className="flex flex-col items-center gap-2">
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center"
          style={{ background: 'var(--bg-hover)', border: '1px solid var(--border)' }}
        >
          <Volume2 size={28} style={{ color: 'var(--accent)' }} />
        </div>
        <h2 className="text-xl font-bold text-[var(--text-primary)]">
          {channel.name}
        </h2>
        <p className="text-sm text-[var(--text-muted)]">
          {isInCall
            ? `${participants.length} participant${participants.length !== 1 ? 's' : ''} connected`
            : 'Voice Channel'}
        </p>
      </div>

      {/* Participants grid */}
      {isInCall && (
        <div className="flex flex-wrap justify-center gap-4 max-w-2xl">
          <AnimatePresence>
            {participants.map((p) => (
              <ParticipantTile
                key={p.uid}
                uid={p.uid}
                stream={remoteStreams[p.uid] ?? null}
                isMuted={false}
              />
            ))}
          </AnimatePresence>
        </div>
      )}

      {/* Controls */}
      {!isInCall ? (
        <Button
          onClick={joinCall}
          size="lg"
          className="flex items-center gap-2 px-8"
          leftIcon={<Mic size={18} />}
        >
          Join Voice Channel
        </Button>
      ) : (
        <div className="flex items-center gap-3">
          <motion.button
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.9 }}
            onClick={toggleMute}
            className="flex flex-col items-center gap-1 p-4 rounded-2xl transition-all"
            style={{
              background: isMuted ? 'var(--danger)' : 'var(--bg-hover)',
              border:     '1px solid var(--border)',
              color:      isMuted ? '#fff' : 'var(--text-secondary)',
            }}
          >
            {isMuted ? <MicOff size={22} /> : <Mic size={22} />}
            <span className="text-xs">{isMuted ? 'Unmute' : 'Mute'}</span>
          </motion.button>

          <motion.button
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.9 }}
            onClick={leaveCall}
            className="flex flex-col items-center gap-1 p-4 rounded-2xl"
            style={{ background: 'var(--danger)', color: '#fff' }}
          >
            <PhoneOff size={22} />
            <span className="text-xs">Disconnect</span>
          </motion.button>
        </div>
      )}

      {!isInCall && participants.length > 0 && (
        <p className="text-xs text-[var(--text-muted)]">
          {participants.length} already in call
        </p>
      )}
    </div>
  );
}
