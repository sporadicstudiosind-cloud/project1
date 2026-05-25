import { useCallback, useEffect, useRef, useState } from 'react';
import {
  joinVoiceChannel,
  leaveVoiceChannel,
  subscribeToVoiceParticipants,
  sendSignal,
  subscribeToSignals,
} from '../services/firestore.service';
import { useAuth } from './useAuth';

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export function useWebRTC(channelId) {
  const { user } = useAuth();
  const [participants,  setParticipants]  = useState([]);
  const [localStream,   setLocalStream]   = useState(null);
  const [remoteStreams,  setRemoteStreams]  = useState({}); // uid → MediaStream
  const [isMuted,       setIsMuted]       = useState(false);
  const [isInCall,      setIsInCall]      = useState(false);

  const peersRef     = useRef({}); // uid → RTCPeerConnection
  const signalUnsubRef = useRef(null);
  const partUnsubRef   = useRef(null);

  const createPeer = useCallback((remoteUid, stream) => {
    const pc = new RTCPeerConnection(ICE_SERVERS);

    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        sendSignal(channelId, {
          type: 'ice-candidate',
          from: user.uid,
          to:   remoteUid,
          data: e.candidate.toJSON(),
        }).catch(() => {});
      }
    };

    pc.ontrack = (e) => {
      const [remoteStream] = e.streams;
      setRemoteStreams((prev) => ({ ...prev, [remoteUid]: remoteStream }));
    };

    pc.onconnectionstatechange = () => {
      if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) {
        setRemoteStreams((prev) => {
          const next = { ...prev };
          delete next[remoteUid];
          return next;
        });
      }
    };

    return pc;
  }, [channelId, user?.uid]);

  const joinCall = useCallback(async () => {
    if (!user || !channelId || isInCall) return;

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    setLocalStream(stream);
    setIsInCall(true);

    await joinVoiceChannel(channelId, user.uid);

    // Subscribe to incoming signals directed at this user
    signalUnsubRef.current = subscribeToSignals(channelId, user.uid, async (signal) => {
      const { type, from, data } = signal;

      if (type === 'offer') {
        if (!peersRef.current[from]) {
          peersRef.current[from] = createPeer(from, stream);
        }
        const pc = peersRef.current[from];
        await pc.setRemoteDescription(new RTCSessionDescription(data));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await sendSignal(channelId, { type: 'answer', from: user.uid, to: from, data: answer });
      }

      if (type === 'answer') {
        const pc = peersRef.current[from];
        if (pc) await pc.setRemoteDescription(new RTCSessionDescription(data));
      }

      if (type === 'ice-candidate') {
        const pc = peersRef.current[from];
        if (pc) await pc.addIceCandidate(new RTCIceCandidate(data)).catch(() => {});
      }
    });

    // Subscribe to participant list so we can initiate offers to newcomers
    partUnsubRef.current = subscribeToVoiceParticipants(channelId, async (parts) => {
      setParticipants(parts);
      for (const part of parts) {
        if (part.uid === user.uid) continue;
        if (peersRef.current[part.uid]) continue; // already connected

        const pc = createPeer(part.uid, stream);
        peersRef.current[part.uid] = pc;

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await sendSignal(channelId, { type: 'offer', from: user.uid, to: part.uid, data: offer });
      }
      // Clean up peers that left
      const activeUids = new Set(parts.map((p) => p.uid));
      Object.keys(peersRef.current).forEach((uid) => {
        if (!activeUids.has(uid)) {
          peersRef.current[uid].close();
          delete peersRef.current[uid];
          setRemoteStreams((prev) => { const n = { ...prev }; delete n[uid]; return n; });
        }
      });
    });
  }, [channelId, user, isInCall, createPeer]);

  const leaveCall = useCallback(async () => {
    if (signalUnsubRef.current) { signalUnsubRef.current(); signalUnsubRef.current = null; }
    if (partUnsubRef.current)   { partUnsubRef.current();   partUnsubRef.current   = null; }

    Object.values(peersRef.current).forEach((pc) => pc.close());
    peersRef.current = {};

    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      setLocalStream(null);
    }
    setRemoteStreams({});
    setIsInCall(false);
    setParticipants([]);

    if (user && channelId) {
      await leaveVoiceChannel(channelId, user.uid).catch(() => {});
    }
  }, [channelId, user, localStream]);

  // Auto-leave on unmount
  useEffect(() => {
    return () => { if (isInCall) leaveCall(); };
  }, [isInCall, leaveCall]);

  const toggleMute = useCallback(() => {
    if (!localStream) return;
    localStream.getAudioTracks().forEach((t) => {
      t.enabled = !t.enabled;
    });
    setIsMuted((m) => !m);
  }, [localStream]);

  return {
    isInCall,
    localStream,
    remoteStreams,
    participants,
    isMuted,
    joinCall,
    leaveCall,
    toggleMute,
  };
}
