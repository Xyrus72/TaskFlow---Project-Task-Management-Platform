import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Mic, MicOff, Phone, PhoneIncoming, PhoneOff, Video, VideoOff } from 'lucide-react';
import { Avatar, Button } from './components';
import { toast } from './store';

/* ==========================================================================
   1-to-1 WebRTC calling over the existing Socket.IO connection.
   Supports audio-only and video calls, mute/unmute, camera toggle, and hangup.
   ========================================================================== */

const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

let activeSocket = null;
let pc = null;
let localStream = null;
let remoteStream = null;
let pendingCandidates = [];

function cleanupMedia() {
  if (pc) {
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.close();
    pc = null;
  }
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
  remoteStream = null;
  pendingCandidates = [];
}

function createPeerConnection(callId, peerId) {
  const conn = new RTCPeerConnection(RTC_CONFIG);
  remoteStream = new MediaStream();

  conn.onicecandidate = (e) => {
    if (e.candidate && activeSocket?.connected) {
      activeSocket.emit('call:signal', { callId, toUserId: peerId, data: { type: 'candidate', candidate: e.candidate } });
    }
  };

  conn.ontrack = (e) => {
    e.streams[0]?.getTracks().forEach((track) => {
      if (!remoteStream.getTracks().some((t) => t.id === track.id)) remoteStream.addTrack(track);
    });
    useCall.setState({ remoteStreamVersion: useCall.getState().remoteStreamVersion + 1 });
  };

  conn.onconnectionstatechange = () => {
    const st = conn.connectionState;
    if (st === 'connected') {
      useCall.setState((s) => (s.status === 'connecting' || s.status === 'calling'
        ? { status: 'connected', startedAt: s.startedAt || Date.now() }
        : s));
    } else if (st === 'failed' || st === 'closed') {
      useCall.getState().reset('Call disconnected');
    }
  };

  if (localStream) {
    localStream.getTracks().forEach((track) => conn.addTrack(track, localStream));
  }
  pc = conn;
  return conn;
}

async function flushCandidates() {
  if (!pc?.remoteDescription) return;
  for (const c of pendingCandidates) {
    try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch { /* ignore late candidate */ }
  }
  pendingCandidates = [];
}

export const useCall = create((set, get) => ({
  status: 'idle', // 'idle' | 'calling' | 'incoming' | 'connecting' | 'connected'
  callId: null,
  peer: null, // { id, name }
  mode: 'audio', // 'audio' | 'video'
  muted: false,
  cameraOff: false,
  startedAt: null,
  localStreamVersion: 0,
  remoteStreamVersion: 0,

  reset(notice) {
    cleanupMedia();
    set({
      status: 'idle',
      callId: null,
      peer: null,
      mode: 'audio',
      muted: false,
      cameraOff: false,
      startedAt: null,
      localStreamVersion: get().localStreamVersion + 1,
      remoteStreamVersion: get().remoteStreamVersion + 1,
    });
    if (notice) toast(notice, 'info');
  },

  async startCall(peer, mode = 'audio') {
    if (!activeSocket?.connected) { toast('Not connected to server', 'error'); return; }
    if (get().status !== 'idle') { toast('You are already in a call', 'error'); return; }
    if (!navigator.mediaDevices?.getUserMedia) { toast('Calling is not supported in this browser', 'error'); return; }

    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: mode === 'video' });
    } catch {
      toast(mode === 'video' ? 'Camera or microphone permission denied' : 'Microphone permission denied', 'error');
      return;
    }

    set({
      status: 'calling',
      peer: { id: peer.id, name: peer.name },
      mode,
      muted: false,
      cameraOff: false,
      startedAt: null,
      localStreamVersion: get().localStreamVersion + 1,
    });

    try {
      const res = await activeSocket.timeout(10000).emitWithAck('call:invite', { toUserId: peer.id, mode });
      if (res?.error) throw new Error(res.error);
      set({ callId: res.callId });
    } catch (e) {
      get().reset();
      toast(e.message || 'Could not start call', 'error');
    }
  },

  async acceptCall() {
    const { status, callId, peer, mode } = get();
    if (status !== 'incoming' || !callId || !peer) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('Calling is not supported in this browser', 'error');
      get().rejectCall();
      return;
    }

    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: mode === 'video' });
    } catch {
      toast(mode === 'video' ? 'Camera or microphone permission denied' : 'Microphone permission denied', 'error');
      get().rejectCall();
      return;
    }

    createPeerConnection(callId, peer.id);
    set({
      status: 'connecting',
      muted: false,
      cameraOff: false,
      localStreamVersion: get().localStreamVersion + 1,
    });
    activeSocket?.emit('call:accept', { callId, toUserId: peer.id });
  },

  rejectCall() {
    const { callId, peer } = get();
    if (callId && peer) activeSocket?.emit('call:reject', { callId, toUserId: peer.id, reason: 'declined' });
    get().reset();
  },

  endCall() {
    const { callId, peer } = get();
    if (callId && peer) activeSocket?.emit('call:end', { callId, toUserId: peer.id });
    get().reset('Call ended');
  },

  toggleMute() {
    if (!localStream) return;
    const next = !get().muted;
    localStream.getAudioTracks().forEach((t) => { t.enabled = !next; });
    set({ muted: next });
  },

  toggleCamera() {
    if (!localStream) return;
    const next = !get().cameraOff;
    localStream.getVideoTracks().forEach((t) => { t.enabled = !next; });
    set({ cameraOff: next });
  },
}));

export function attachCallSocket(socket) {
  activeSocket = socket;
  if (!socket) return;

  socket.on('call:incoming', ({ callId, from, mode }) => {
    const s = useCall.getState();
    if (s.status !== 'idle') {
      socket.emit('call:reject', { callId, toUserId: from.id, reason: 'busy' });
      return;
    }
    useCall.setState({ status: 'incoming', callId, peer: from, mode: mode || 'audio', startedAt: null });
  });

  socket.on('call:accepted', async ({ callId }) => {
    const s = useCall.getState();
    if (s.status !== 'calling' || s.callId !== callId || !s.peer) return;
    useCall.setState({ status: 'connecting' });
    try {
      const conn = createPeerConnection(callId, s.peer.id);
      const offer = await conn.createOffer();
      await conn.setLocalDescription(offer);
      socket.emit('call:signal', { callId, toUserId: s.peer.id, data: { type: 'offer', sdp: offer } });
    } catch {
      useCall.getState().endCall();
    }
  });

  socket.on('call:rejected', ({ callId, reason }) => {
    const s = useCall.getState();
    if (s.callId !== callId) return;
    useCall.getState().reset(reason === 'busy' ? `${s.peer?.name || 'User'} is on another call` : `${s.peer?.name || 'User'} declined the call`);
  });

  socket.on('call:ended', ({ callId }) => {
    const s = useCall.getState();
    if (s.callId !== callId) return;
    useCall.getState().reset('Call ended');
  });

  socket.on('call:signal', async ({ callId, fromUserId, data }) => {
    const s = useCall.getState();
    if (s.callId !== callId || !data) return;
    try {
      if (data.type === 'offer') {
        const conn = pc || createPeerConnection(callId, fromUserId);
        await conn.setRemoteDescription(new RTCSessionDescription(data.sdp));
        await flushCandidates();
        const answer = await conn.createAnswer();
        await conn.setLocalDescription(answer);
        socket.emit('call:signal', { callId, toUserId: fromUserId, data: { type: 'answer', sdp: answer } });
      } else if (data.type === 'answer' && pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        await flushCandidates();
      } else if (data.type === 'candidate' && data.candidate) {
        if (pc?.remoteDescription) await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
        else pendingCandidates.push(data.candidate);
      }
    } catch {
      useCall.getState().reset('Call connection failed');
    }
  });
}

export function detachCallSocket() {
  activeSocket = null;
  if (useCall.getState().status !== 'idle') useCall.getState().reset();
}

function fmtTimer(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export function CallOverlay() {
  const { status, peer, mode, muted, cameraOff, startedAt, localStreamVersion, remoteStreamVersion,
    acceptCall, rejectCall, endCall, toggleMute, toggleCamera } = useCall();
  const [elapsed, setElapsed] = useState(0);
  const localVideoRef = useRef(null);
  const remoteMediaRef = useRef(null);

  useEffect(() => {
    if (!startedAt) { setElapsed(0); return undefined; }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  useEffect(() => {
    if (localVideoRef.current && localStream) localVideoRef.current.srcObject = localStream;
  }, [localStreamVersion, status, mode]);

  useEffect(() => {
    if (remoteMediaRef.current && remoteStream) remoteMediaRef.current.srcObject = remoteStream;
  }, [remoteStreamVersion, status, mode]);

  if (status === 'idle' || !peer) return null;

  const isVideo = mode === 'video';
  const statusLabel = status === 'incoming'
    ? `Incoming ${isVideo ? 'video' : 'voice'} call…`
    : status === 'calling'
      ? 'Ringing…'
      : status === 'connecting'
        ? 'Connecting…'
        : fmtTimer(elapsed);

  return (
    <div className={`call-overlay ${isVideo && status !== 'incoming' ? 'is-video' : ''}`} role="dialog" aria-label="Call">
      <div className="call-header">
        <Avatar name={peer.name} size="md" />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong truncate">{peer.name}</div>
          <div className="text-xs muted">{statusLabel}</div>
        </div>
      </div>

      {isVideo && status !== 'incoming' ? (
        <div className="call-videos">
          <video ref={remoteMediaRef} className="call-remote-video" autoPlay playsInline />
          <video ref={localVideoRef} className="call-local-video" autoPlay playsInline muted />
        </div>
      ) : (
        <audio ref={remoteMediaRef} autoPlay playsInline />
      )}

      <div className="call-actions">
        {status === 'incoming' ? (
          <>
            <Button variant="primary" size="sm" icon={PhoneIncoming} onClick={acceptCall}>Accept</Button>
            <Button variant="danger" size="sm" icon={PhoneOff} onClick={rejectCall}>Decline</Button>
          </>
        ) : (
          <>
            <Button variant={muted ? 'danger' : 'ghost'} size="sm" icon={muted ? MicOff : Mic} onClick={toggleMute}
              title={muted ? 'Unmute' : 'Mute'} aria-label={muted ? 'Unmute' : 'Mute'} />
            {isVideo && (
              <Button variant={cameraOff ? 'danger' : 'ghost'} size="sm" icon={cameraOff ? VideoOff : Video} onClick={toggleCamera}
                title={cameraOff ? 'Turn camera on' : 'Turn camera off'} aria-label={cameraOff ? 'Turn camera on' : 'Turn camera off'} />
            )}
            <Button variant="danger" size="sm" icon={PhoneOff} onClick={endCall}>End</Button>
          </>
        )}
      </div>
    </div>
  );
}

export function CallButtons({ user, size = 'sm' }) {
  const status = useCall((s) => s.status);
  const startCall = useCall((s) => s.startCall);
  const busy = status !== 'idle';
  return (
    <span className="row" style={{ gap: 2 }}>
      <Button variant="ghost" size={size} icon={Phone} disabled={busy}
        onClick={() => startCall(user, 'audio')}
        aria-label={`Voice call ${user.name}`} title={`Voice call ${user.name}`} />
      <Button variant="ghost" size={size} icon={Video} disabled={busy}
        onClick={() => startCall(user, 'video')}
        aria-label={`Video call ${user.name}`} title={`Video call ${user.name}`} />
    </span>
  );
}
