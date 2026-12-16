import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { t } from "@/i18n";
import { api } from "@/lib/api";
import { WS_EVENT_TYPES, type RTCSignalRelay, type WsEnvelope } from "@/lib/realtime-types";

export interface VoiceState {
  joined: boolean;
  muted: boolean;
  deafened: boolean;
  busy: boolean;
  error: string | null;
}

export interface ScreenShareState {
  sharing: boolean;
  stream: MediaStream | null;
  busy: boolean;
  error: string | null;
}

export interface MediaMeshContextValue {
  myUserId: string;
  voice: VoiceState;
  joinVoice: () => Promise<void>;
  leaveVoice: () => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  activateAudio: () => void;
  audioBlocked: boolean;
  screen: ScreenShareState;
  beginScreenShare: () => Promise<MediaStream | null>;
  endScreenShare: () => void;
  /** Latest remote stream per peer user id (audio + optional screen video). */
  remoteStreams: Record<string, MediaStream>;
  /** Users currently detected as speaking (local + remote VAD). */
  speaking: Record<string, true>;
}

const MediaMeshContext = createContext<MediaMeshContextValue | null>(null);

export function useMediaMesh(): MediaMeshContextValue {
  const ctx = useContext(MediaMeshContext);
  if (!ctx) throw new Error("useMediaMesh must be used inside MediaMeshProvider");
  return ctx;
}

interface MediaMeshProviderProps {
  myUserId: string;
  online: Record<string, true>;
  sendSignal: (toUserId: string, signal: unknown) => void;
  subscribe: (fn: (env: WsEnvelope) => void) => () => void;
  children: ReactNode;
}

type SignalMessage =
  | { ns?: "media"; type: "offer"; sdp: RTCSessionDescriptionInit }
  | { ns?: "media"; type: "answer"; sdp: RTCSessionDescriptionInit }
  | { ns?: "media"; type: "candidate"; candidate: RTCIceCandidateInit }
  | { ns?: "media"; type: "bye" };

const VAD_INTERVAL_MS = 250;
const VAD_THRESHOLD = 0.03;

/**
 * Full-mesh WebRTC provider for room voice and screen sharing.
 *
 * Signaling rides on the room WebSocket (`rtc.signal` relayed point-to-point by
 * the server). Whenever local media changes (join/leave voice, start/stop
 * screen share), the initiator re-offers to every online member; passive
 * members answer receive-only without needing microphone permission.
 */
export function MediaMeshProvider({
  myUserId,
  online,
  sendSignal,
  subscribe,
  children,
}: MediaMeshProviderProps) {
  const [voice, setVoice] = useState<VoiceState>({
    joined: false,
    muted: true,
    deafened: false,
    busy: false,
    error: null,
  });
  const [screen, setScreen] = useState<ScreenShareState>({
    sharing: false,
    stream: null,
    busy: false,
    error: null,
  });
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [speaking, setSpeaking] = useState<Record<string, true>>({});
  const [audioBlocked, setAudioBlocked] = useState(false);

  const iceServersRef = useRef<RTCIceServer[]>([]);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteStreamsRef = useRef<Record<string, MediaStream>>({});
  const remoteAudioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const pendingCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const localMicRef = useRef<MediaStream | null>(null);
  const localScreenRef = useRef<MediaStream | null>(null);
  const qualityDowngradedRef = useRef(false);

  const onlineRef = useRef(online);
  onlineRef.current = online;
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const myIdRef = useRef(myUserId);
  myIdRef.current = myUserId;
  const sendSignalRef = useRef(sendSignal);
  sendSignalRef.current = sendSignal;
  const deafenedRef = useRef(voice.deafened);
  deafenedRef.current = voice.deafened;

  const audioCtxRef = useRef<AudioContext | null>(null);
  const localAnalyserRef = useRef<AnalyserNode | null>(null);
  const remoteAnalysersRef = useRef<Map<string, AnalyserNode>>(new Map());

  // ---- ICE configuration (STUN/TURN with short-lived credentials) ----
  useEffect(() => {
    let cancelled = false;
    api.rtc
      .ice()
      .then((cfg) => {
        if (cancelled) return;
        iceServersRef.current = cfg.iceServers.map((srv) => ({
          urls: srv.urls,
          ...(srv.username ? { username: srv.username } : {}),
          ...(srv.credential ? { credential: srv.credential } : {}),
        }));
      })
      .catch(() => {
        // Fall back to host candidates only; LAN/direct connections still work.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ---- Audio graph (VAD for local + remote streams) ----
  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (!audioCtxRef.current) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        audioCtxRef.current = new Ctor();
      } catch {
        return null;
      }
    }
    if (audioCtxRef.current.state === "suspended") {
      void audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const attachLocalAnalyser = useCallback(
    (mic: MediaStream) => {
      const ctx = ensureAudioContext();
      if (!ctx) return;
      try {
        const source = ctx.createMediaStreamSource(mic);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        localAnalyserRef.current = analyser;
      } catch {
        // ignore
      }
    },
    [ensureAudioContext],
  );

  const attachRemoteAnalyser = useCallback(
    (peerId: string, track: MediaStreamTrack) => {
      const ctx = ensureAudioContext();
      if (!ctx) return;
      try {
        const source = ctx.createMediaStreamSource(new MediaStream([track]));
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        remoteAnalysersRef.current.set(peerId, analyser);
      } catch {
        // ignore
      }
    },
    [ensureAudioContext],
  );

  // ---- Remote audio playback elements ----
  const ensureRemoteAudio = useCallback((peerId: string, stream: MediaStream) => {
    let el = remoteAudioElsRef.current.get(peerId);
    if (!el) {
      el = document.createElement("audio");
      el.autoplay = true;
      el.setAttribute("data-stf-remote-audio", peerId);
      el.style.display = "none";
      document.body.appendChild(el);
      remoteAudioElsRef.current.set(peerId, el);
    }
    if (el.srcObject !== stream) el.srcObject = stream;
    el.muted = deafenedRef.current;
    const played = el.play();
    if (played && typeof played.catch === "function") {
      played.catch(() => setAudioBlocked(true));
    }
  }, []);

  // ---- Peer connection management ----
  const closePeer = useCallback((peerId: string, notify: boolean) => {
    if (notify) {
      try {
        sendSignalRef.current(peerId, { ns: "media", type: "bye" } satisfies SignalMessage);
      } catch {
        // ignore
      }
    }
    const pc = peersRef.current.get(peerId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
      peersRef.current.delete(peerId);
    }
    pendingCandidatesRef.current.delete(peerId);
    remoteAnalysersRef.current.delete(peerId);
    const audioEl = remoteAudioElsRef.current.get(peerId);
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl.remove();
      remoteAudioElsRef.current.delete(peerId);
    }
    if (remoteStreamsRef.current[peerId]) {
      const next = { ...remoteStreamsRef.current };
      delete next[peerId];
      remoteStreamsRef.current = next;
      setRemoteStreams(next);
    }
  }, []);

  const closeAllPeers = useCallback(
    (notify: boolean) => {
      for (const peerId of [...peersRef.current.keys()]) {
        closePeer(peerId, notify);
      }
    },
    [closePeer],
  );

  const addLocalTracks = useCallback((pc: RTCPeerConnection) => {
    const add = (stream: MediaStream | null) => {
      if (!stream) return;
      for (const track of stream.getTracks()) {
        if (track.readyState === "live") {
          pc.addTrack(track, stream);
        }
      }
    };
    add(localMicRef.current);
    add(localScreenRef.current);
  }, []);

  const createPeer = useCallback(
    (peerId: string): RTCPeerConnection => {
      closePeer(peerId, false);
      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      peersRef.current.set(peerId, pc);

      const stream = new MediaStream();
      pc.ontrack = (event) => {
        if (!stream.getTracks().includes(event.track)) {
          stream.addTrack(event.track);
        }
        if (!remoteStreamsRef.current[peerId]) {
          remoteStreamsRef.current = { ...remoteStreamsRef.current, [peerId]: stream };
        }
        // Always publish a fresh record so views react to newly added tracks.
        setRemoteStreams({ ...remoteStreamsRef.current });
        ensureRemoteAudio(peerId, stream);
        if (event.track.kind === "audio") {
          attachRemoteAnalyser(peerId, event.track);
        }
      };
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendSignalRef.current(peerId, {
            ns: "media",
            type: "candidate",
            candidate: event.candidate.toJSON(),
          } satisfies SignalMessage);
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") {
          closePeer(peerId, false);
        }
      };
      return pc;
    },
    [attachRemoteAnalyser, closePeer, ensureRemoteAudio],
  );

  const flushCandidates = useCallback(async (peerId: string, pc: RTCPeerConnection) => {
    const list = pendingCandidatesRef.current.get(peerId);
    if (!list || list.length === 0) return;
    pendingCandidatesRef.current.delete(peerId);
    for (const candidate of list) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // ignore stale candidates
      }
    }
  }, []);

  const offerToAll = useCallback(async () => {
    const targets = Object.keys(onlineRef.current).filter((id) => id !== myIdRef.current);
    for (const peerId of targets) {
      try {
        const pc = createPeer(peerId);
        addLocalTracks(pc);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const local = pc.localDescription;
        if (!local) {
          closePeer(peerId, false);
          continue;
        }
        sendSignalRef.current(peerId, {
          ns: "media",
          type: "offer",
          sdp: { type: local.type, sdp: local.sdp },
        } satisfies SignalMessage);
      } catch {
        closePeer(peerId, false);
      }
    }
  }, [addLocalTracks, closePeer, createPeer]);

  const handleSignal = useCallback(
    async (fromUserId: string, raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const signal = raw as Partial<SignalMessage>;
      if (signal.type === "bye") {
        closePeer(fromUserId, false);
        return;
      }
      if (signal.type === "offer" && "sdp" in signal && signal.sdp) {
        try {
          const pc = createPeer(fromUserId);
          addLocalTracks(pc);
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          await flushCandidates(fromUserId, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          const local = pc.localDescription;
          if (local) {
            sendSignalRef.current(fromUserId, {
              ns: "media",
              type: "answer",
              sdp: { type: local.type, sdp: local.sdp },
            } satisfies SignalMessage);
          }
        } catch {
          closePeer(fromUserId, false);
        }
        return;
      }
      if (signal.type === "answer" && "sdp" in signal && signal.sdp) {
        const pc = peersRef.current.get(fromUserId);
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          await flushCandidates(fromUserId, pc);
        } catch {
          // ignore
        }
        return;
      }
      if (signal.type === "candidate" && "candidate" in signal && signal.candidate) {
        const candidate = signal.candidate;
        const pc = peersRef.current.get(fromUserId);
        if (!pc || !pc.remoteDescription) {
          const list = pendingCandidatesRef.current.get(fromUserId) ?? [];
          list.push(candidate);
          pendingCandidatesRef.current.set(fromUserId, list);
          return;
        }
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          // ignore
        }
      }
    },
    [addLocalTracks, closePeer, createPeer, flushCandidates],
  );

  // ---- Signaling subscription ----
  useEffect(() => {
    return subscribe((env) => {
      if (env.type !== WS_EVENT_TYPES.rtcSignal || !env.payload) return;
      const payload = env.payload as Partial<RTCSignalRelay>;
      if (!payload.fromUserId || payload.fromUserId === myIdRef.current) return;
      const ns = (payload.signal as { ns?: string } | null)?.ns;
      if (ns && ns !== "media") return;
      void handleSignal(payload.fromUserId, payload.signal);
    });
  }, [handleSignal, subscribe]);

  // ---- Drop peers that left the room ----
  const onlineKey = Object.keys(online).sort().join(",");
  useEffect(() => {
    for (const peerId of [...peersRef.current.keys()]) {
      if (!online[peerId]) closePeer(peerId, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlineKey, closePeer]);

  // ---- Voice channel ----
  const joinVoice = useCallback(async () => {
    if (voiceRef.current.joined || voiceRef.current.busy) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoice((v) => ({ ...v, error: t("voice.error.generic") }));
      return;
    }
    setVoice((v) => ({ ...v, busy: true, error: null }));
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
      localMicRef.current = mic;
      // Always-on voice channel, joined muted by default.
      for (const track of mic.getAudioTracks()) track.enabled = false;
      const next: VoiceState = {
        joined: true,
        muted: true,
        deafened: false,
        busy: false,
        error: null,
      };
      voiceRef.current = next;
      deafenedRef.current = false;
      setVoice(next);
      ensureAudioContext();
      attachLocalAnalyser(mic);
      await offerToAll();
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      const message =
        name === "NotAllowedError" || name === "SecurityError"
          ? t("voice.error.permission")
          : name === "NotFoundError" || name === "DevicesNotFoundError"
            ? t("voice.error.notfound")
            : t("voice.error.generic");
      setVoice((v) => ({ ...v, busy: false, error: message }));
    }
  }, [attachLocalAnalyser, ensureAudioContext, offerToAll]);

  const leaveVoice = useCallback(() => {
    const mic = localMicRef.current;
    if (mic) {
      for (const track of mic.getTracks()) track.stop();
      localMicRef.current = null;
    }
    localAnalyserRef.current = null;
    setSpeaking((prev) => {
      if (!prev[myIdRef.current]) return prev;
      const next = { ...prev };
      delete next[myIdRef.current];
      return next;
    });
    const next: VoiceState = {
      joined: false,
      muted: true,
      deafened: false,
      busy: false,
      error: null,
    };
    voiceRef.current = next;
    setVoice(next);
    if (localScreenRef.current) {
      void offerToAll();
    } else {
      closeAllPeers(true);
    }
  }, [closeAllPeers, offerToAll]);

  const toggleMute = useCallback(() => {
    const current = voiceRef.current;
    if (!current.joined) return;
    const muted = !current.muted;
    const mic = localMicRef.current;
    if (mic) {
      for (const track of mic.getAudioTracks()) track.enabled = !muted;
    }
    const next = { ...current, muted };
    voiceRef.current = next;
    setVoice(next);
  }, []);

  const toggleDeafen = useCallback(() => {
    const current = voiceRef.current;
    const deafened = !current.deafened;
    deafenedRef.current = deafened;
    const next = { ...current, deafened };
    voiceRef.current = next;
    setVoice(next);
    for (const el of remoteAudioElsRef.current.values()) {
      el.muted = deafened;
      if (!deafened) {
        const played = el.play();
        if (played && typeof played.catch === "function") played.catch(() => {});
      }
    }
  }, []);

  const activateAudio = useCallback(() => {
    void audioCtxRef.current?.resume().catch(() => {});
    for (const el of remoteAudioElsRef.current.values()) {
      const played = el.play();
      if (played && typeof played.catch === "function") played.catch(() => {});
    }
    setAudioBlocked(false);
  }, []);

  // ---- Screen sharing ----
  const endScreenShare = useCallback(() => {
    const stream = localScreenRef.current;
    if (!stream) return;
    for (const track of stream.getTracks()) track.stop();
    localScreenRef.current = null;
    qualityDowngradedRef.current = false;
    const next: ScreenShareState = { sharing: false, stream: null, busy: false, error: null };
    screenRef.current = next;
    setScreen(next);
    if (localMicRef.current) {
      void offerToAll();
    } else {
      closeAllPeers(true);
    }
  }, [closeAllPeers, offerToAll]);
  const endScreenShareRef = useRef(endScreenShare);
  endScreenShareRef.current = endScreenShare;

  const beginScreenShare = useCallback(async (): Promise<MediaStream | null> => {
    if (localScreenRef.current) return localScreenRef.current;
    if (screenRef.current.busy) return null;
    const busyState: ScreenShareState = { ...screenRef.current, busy: true, error: null };
    screenRef.current = busyState;
    setScreen(busyState);
    try {
      const md = navigator.mediaDevices;
      if (!md || typeof md.getDisplayMedia !== "function") {
        const err = new Error("unsupported");
        err.name = "NotSupportedError";
        throw err;
      }
      const stream = await md.getDisplayMedia({
        video: {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: true,
      });
      localScreenRef.current = stream;
      qualityDowngradedRef.current = false;
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => endScreenShareRef.current();
      }
      const next: ScreenShareState = { sharing: true, stream, busy: false, error: null };
      screenRef.current = next;
      setScreen(next);
      ensureAudioContext();
      await offerToAll();
      return stream;
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      const message =
        name === "NotAllowedError" || name === "AbortError"
          ? t("screen.error.cancelled")
          : name === "NotSupportedError" || name === "TypeError"
            ? t("screen.error.unsupported")
            : t("screen.error.generic");
      const next: ScreenShareState = { sharing: false, stream: null, busy: false, error: message };
      screenRef.current = next;
      setScreen(next);
      return null;
    }
  }, [ensureAudioContext, offerToAll]);

  // Auto-downgrade to 720p/15fps when the uplink is estimated to be low.
  useEffect(() => {
    if (!screen.sharing) return;
    const timer = window.setInterval(() => {
      if (qualityDowngradedRef.current) return;
      const pc = peersRef.current.values().next().value as RTCPeerConnection | undefined;
      if (!pc) return;
      void pc
        .getStats()
        .then((stats) => {
          let limited = false;
          stats.forEach((report) => {
            const r = report as unknown as {
              type?: string;
              kind?: string;
              availableOutgoingBitrate?: number;
            };
            if (
              r.type === "outbound-rtp" &&
              r.kind === "video" &&
              typeof r.availableOutgoingBitrate === "number" &&
              r.availableOutgoingBitrate > 0 &&
              r.availableOutgoingBitrate < 1_200_000
            ) {
              limited = true;
            }
          });
          if (!limited) return;
          const track = localScreenRef.current?.getVideoTracks()[0];
          if (!track) return;
          qualityDowngradedRef.current = true;
          void track
            .applyConstraints({
              width: { ideal: 1280 },
              height: { ideal: 720 },
              frameRate: { ideal: 15, max: 15 },
            })
            .catch(() => {});
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [screen.sharing]);

  // ---- Voice activity detection loop ----
  useEffect(() => {
    const samples = new Uint8Array(512);
    const level = (analyser: AnalyserNode | null): number => {
      if (!analyser) return 0;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) {
        const v = (samples[i] - 128) / 128;
        sum += v * v;
      }
      return Math.sqrt(sum / samples.length);
    };
    const id = window.setInterval(() => {
      setSpeaking((prev) => {
        const next: Record<string, true> = {};
        if (
          voiceRef.current.joined &&
          !voiceRef.current.muted &&
          level(localAnalyserRef.current) > VAD_THRESHOLD
        ) {
          next[myIdRef.current] = true;
        }
        if (!deafenedRef.current) {
          for (const [peerId, analyser] of remoteAnalysersRef.current) {
            if (level(analyser) > VAD_THRESHOLD) next[peerId] = true;
          }
        }
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k])) {
          return prev;
        }
        return next;
      });
    }, VAD_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, []);

  // ---- Teardown on unmount ----
  useEffect(
    () => () => {
      closeAllPeers(false);
      localMicRef.current?.getTracks().forEach((track) => track.stop());
      localScreenRef.current?.getTracks().forEach((track) => track.stop());
      localMicRef.current = null;
      localScreenRef.current = null;
      for (const el of remoteAudioElsRef.current.values()) el.remove();
      remoteAudioElsRef.current.clear();
      void audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
    },
    [closeAllPeers],
  );

  const value: MediaMeshContextValue = {
    myUserId,
    voice,
    joinVoice,
    leaveVoice,
    toggleMute,
    toggleDeafen,
    activateAudio,
    audioBlocked,
    screen,
    beginScreenShare,
    endScreenShare,
    remoteStreams,
    speaking,
  };

  return <MediaMeshContext.Provider value={value}>{children}</MediaMeshContext.Provider>;
}
