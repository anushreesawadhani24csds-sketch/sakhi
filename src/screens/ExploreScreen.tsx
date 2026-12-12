import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageCircleHeart,
  CarTaxiFront,
  Shield,
  Eye,
  PhoneIncoming,
  BookOpen,
  PhoneCall,
  ArrowLeft,
  Send,
  ExternalLink,
  AlertOctagon,
  CheckCircle2,
  Radar,
  PhoneOff,
  RotateCcw,
  Trash2,
  MapPin,
  Compass,
  RefreshCw,
  Navigation,
  Cross,
  Pill,
  TrainFront,
  Building2,
  Star,
  Camera,
  CameraOff,
  SwitchCamera,
  Volume2,
  VolumeX,
  X,
  Info,
} from 'lucide-react';
import type {
  ExploreSubView,
  JourneyRecord,
  LocationState,
  NearbyService,
  NearbyServiceCategory,
  ResolvedPlace,
} from '../types/sakhi';
import {
  INDIA_HELPLINES,
  buildDirectionsUrl,
  buildMapsUrl,
  buildOlaDeepLink,
  buildTelHref,
  buildUberDeepLink,
} from '../services/emergencyService';
import {
  DEFAULT_KARNATAKA_CENTER,
  PRESET_LANDMARKS,
  fetchNearbyServices,
  type NearbyFilterType,
} from '../services/geoService';
import { LocationAutocomplete } from '../components/LocationAutocomplete';
import { MapCanvas } from '../components/MapCanvas';

interface ExploreScreenProps {
  subView: ExploreSubView;
  onChangeSubView: (view: ExploreSubView) => void;
  location: LocationState;
  activeJourney: JourneyRecord | null;
  onRequestGps?: () => void;
  onOpenSos: () => void;
}

interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  toolsUsed?: string[];
}

const CHAT_SESSION_KEY = 'sakhi_assistant_chat_v1';

const INITIAL_ASSISTANT_GREETING: ChatMessage = {
  role: 'model',
  text: 'Hi, I am SAKHI. Ask me about Safe Journey setup, route safety indicators, nearby police stations, hospitals, or safety precautions. Note: I provide guidance and live Google Maps lookups, and cannot trigger SOS, send SMS, or place calls automatically — tap SOS or call buttons directly when needed.',
};

const SUGGESTED_PROMPTS = [
  'How does Safe Journey work?',
  'What should I do if I feel unsafe while travelling?',
  'Find nearby hospitals.',
  'How do I use the SOS feature?',
  'What safety precautions should I follow while travelling alone?',
  'How can I share my live location?',
  'Explain the route safety indicators.',
];

const TOOL_LABEL_MAP: Record<string, string> = {
  get_user_location: 'Browser GPS Check',
  search_nearby_police_stations: 'Nearby Police (Google Places)',
  search_nearby_hospitals: 'Nearby Hospitals (Google Places)',
  calculate_route: 'Route Evaluation (Google Routes)',
  get_active_journey_status: 'Active Journey Context',
  explain_route_safety_indicators: 'Safety Scoring Breakdown',
};

const CATEGORY_TABS: Array<{ id: NearbyFilterType; label: string }> = [
  { id: 'all', label: 'All Safety Places' },
  { id: 'police', label: 'Police' },
  { id: 'hospital', label: 'Hospitals' },
  { id: 'pharmacy', label: 'Pharmacies' },
  { id: 'transit', label: 'Transit' },
  { id: 'public', label: 'Public Places' },
];

const QUICK_EXPLORE_CITIES: ResolvedPlace[] = [
  { lat: 12.9716, lng: 77.5946, label: 'Bengaluru, Karnataka' },
  { lat: 12.2958, lng: 76.6394, label: 'Mysuru, Karnataka' },
  { lat: 12.9141, lng: 74.856, label: 'Mangaluru, Karnataka' },
  { lat: 19.076, lng: 72.8777, label: 'Mumbai, Maharashtra' },
];

const CATEGORY_META: Record<
  NearbyServiceCategory,
  { label: string; tint: string; icon: React.ComponentType<{ className?: string }> }
> = {
  police: { label: 'Police Station', tint: 'bg-[#DCCEF2] text-[#514650]', icon: Shield },
  hospital: { label: 'Hospital / Medical', tint: 'bg-[#C9DFD1] text-[#234E3A]', icon: Cross },
  pharmacy: { label: 'Pharmacy', tint: 'bg-amber-100 text-amber-900', icon: Pill },
  transit: { label: 'Transit Hub', tint: 'bg-blue-100 text-blue-900', icon: TrainFront },
  public: { label: 'Public Place', tint: 'bg-[#F8DDE5] text-[#9F2D37]', icon: Building2 },
};

function loadSavedChatMessages(): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(CHAT_SESSION_KEY);
    if (!raw) return [INITIAL_ASSISTANT_GREETING];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return [INITIAL_ASSISTANT_GREETING];
    const valid = parsed.filter(
      (item): item is ChatMessage =>
        Boolean(item) &&
        typeof item === 'object' &&
        ((item as ChatMessage).role === 'user' || (item as ChatMessage).role === 'model') &&
        typeof (item as ChatMessage).text === 'string'
    );
    return valid.length > 0 ? valid.slice(-24) : [INITIAL_ASSISTANT_GREETING];
  } catch {
    return [INITIAL_ASSISTANT_GREETING];
  }
}

export const ExploreScreen: React.FC<ExploreScreenProps> = ({
  subView,
  onChangeSubView,
  location,
  activeJourney,
  onRequestGps,
  onOpenSos,
}) => {
  // --- Nearby Safety Discovery state ---
  const [exploreLocation, setExploreLocation] = useState<ResolvedPlace | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<NearbyFilterType>('all');
  const [nearbyPlaces, setNearbyPlaces] = useState<NearbyService[]>([]);
  const [placesSource, setPlacesSource] = useState<'google_places' | 'unavailable'>('google_places');
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [selectedPlace, setSelectedPlace] = useState<NearbyService | null>(null);
  const [gpsStatusBanner, setGpsStatusBanner] = useState<string | null>(null);
  const awaitingExploreGpsRef = useRef(false);

  const hasLiveGps =
    location.permission === 'granted' &&
    location.lat !== null &&
    location.lng !== null &&
    !(location.lat === 0 && location.lng === 0);

  const referenceLat =
    exploreLocation?.lat ?? (hasLiveGps ? location.lat! : DEFAULT_KARNATAKA_CENTER.lat);
  const referenceLng =
    exploreLocation?.lng ?? (hasLiveGps ? location.lng! : DEFAULT_KARNATAKA_CENTER.lng);

  // If user tapped "Use Current GPS" in Explore, update when GPS resolves or show error
  useEffect(() => {
    if (!awaitingExploreGpsRef.current) return;
    if (hasLiveGps) {
      awaitingExploreGpsRef.current = false;
      setExploreLocation(null);
      setGpsStatusBanner(null);
    } else if (location.permission === 'denied') {
      awaitingExploreGpsRef.current = false;
      setGpsStatusBanner(
        'Location permission is denied in your browser. Search any city or locality above to discover nearby safety places.'
      );
    } else if (location.permission === 'unavailable') {
      awaitingExploreGpsRef.current = false;
      setGpsStatusBanner(
        location.errorMessage ||
          'Browser GPS is unavailable right now. Search any city or locality above.'
      );
    }
  }, [hasLiveGps, location.permission, location.errorMessage]);

  const loadNearbyDiscovery = useCallback(async () => {
    if (subView !== 'menu') return;
    setPlacesLoading(true);
    setPlacesError(null);
    try {
      const res = await fetchNearbyServices(referenceLat, referenceLng, categoryFilter);
      setNearbyPlaces(res.services);
      setPlacesSource(res.source);
      setSelectedPlace((prev) =>
        prev ? res.services.find((s) => s.id === prev.id) || null : null
      );
    } catch (err) {
      setNearbyPlaces([]);
      setPlacesSource('unavailable');
      setPlacesError(
        err instanceof Error ? err.message : 'Unable to fetch nearby safety places.'
      );
    } finally {
      setPlacesLoading(false);
    }
  }, [subView, referenceLat, referenceLng, categoryFilter]);

  useEffect(() => {
    void loadNearbyDiscovery();
  }, [loadNearbyDiscovery]);

  const handleUseCurrentGpsExplore = () => {
    setGpsStatusBanner(null);
    setExploreLocation(null);
    if (hasLiveGps) {
      return;
    }
    awaitingExploreGpsRef.current = true;
    onRequestGps?.();
    if (location.permission === 'denied') {
      setGpsStatusBanner(
        'Location permission is denied. Allow location access or enter any city or address above.'
      );
    } else if (location.permission === 'unavailable') {
      setGpsStatusBanner('GPS unavailable right now. Enter any city or address above.');
    } else {
      setGpsStatusBanner('Requesting browser GPS coordinates...');
    }
  };

  // --- AI Assistant state (persisted in sessionStorage across tab switches) ---
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(loadSavedChatMessages);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const chatInFlightRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(CHAT_SESSION_KEY, JSON.stringify(chatMessages.slice(-24)));
    } catch {
      // Ignore storage quota errors
    }
  }, [chatMessages]);

  useEffect(() => {
    if (subView === 'assistant') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [subView, chatMessages, chatLoading]);

  // --- Cab Booking state ---
  const [cabPickup, setCabPickup] = useState<ResolvedPlace | null>(() =>
    hasLiveGps ? { lat: location.lat!, lng: location.lng!, label: location.label } : null
  );
  const [cabDrop, setCabDrop] = useState<ResolvedPlace | null>(null);
  const cabPickupEditedRef = useRef(false);

  useEffect(() => {
    if (!cabPickupEditedRef.current && !cabPickup && hasLiveGps) {
      setCabPickup({ lat: location.lat!, lng: location.lng!, label: location.label });
    }
  }, [cabPickup, hasLiveGps, location.lat, location.lng, location.label]);

  // --- Camera & Privacy Check state ---
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraFacingMode, setCameraFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraStarting, setCameraStarting] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  const [sensorStatus, setSensorStatus] = useState<'idle' | 'unsupported' | 'active'>('idle');
  const [magReading, setMagReading] = useState<number | null>(null);
  const magSensorRef = useRef<{ stop?: () => void } | null>(null);
  const [checkedRoomItems, setCheckedRoomItems] = useState<string[]>([]);

  const stopCameraStream = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      });
      mediaStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setCameraStarting(false);
  }, []);

  const stopMagnetometer = useCallback(() => {
    try {
      magSensorRef.current?.stop?.();
    } catch {
      // Ignore stop error
    }
    magSensorRef.current = null;
    setSensorStatus('idle');
  }, []);

  const startCameraInspection = useCallback(
    async (facing: 'environment' | 'user') => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Live camera access is not supported in this browser or context (requires HTTPS).');
        return;
      }
      stopCameraStream();
      setCameraStarting(true);
      setCameraError(null);
      try {
        // Video-only camera inspection; never request audio and never record or upload frames
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing } },
          audio: false,
        });
        mediaStreamRef.current = stream;
        setCameraActive(true);
        setCameraFacingMode(facing);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/denied|permission|notallowed/i.test(msg)) {
          setCameraError(
            'Camera permission was denied. Allow camera permission in browser settings if you want live optical inspection, or use the manual physical checklist below.'
          );
        } else if (/notfound|device|overconstrained/i.test(msg)) {
          setCameraError(
            'Requested camera is unavailable on this device. Try switching camera or use the manual physical checklist below.'
          );
        } else {
          setCameraError('Unable to access device camera right now. Use the manual physical checklist below.');
        }
        setCameraActive(false);
      } finally {
        setCameraStarting(false);
      }
    },
    [stopCameraStream]
  );

  // Bind active MediaStream to <video> element once rendered
  useEffect(() => {
    if (cameraActive && videoRef.current && mediaStreamRef.current) {
      videoRef.current.srcObject = mediaStreamRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [cameraActive]);

  // Guaranteed cleanup of camera & magnetometer when leaving spy-camera subview or unmounting
  useEffect(() => {
    if (subView !== 'spy-camera') {
      stopCameraStream();
      stopMagnetometer();
    }
  }, [subView, stopCameraStream, stopMagnetometer]);

  useEffect(() => {
    return () => {
      stopCameraStream();
      stopMagnetometer();
    };
  }, [stopCameraStream, stopMagnetometer]);

  const toggleMagnetometerCheck = () => {
    if (sensorStatus === 'active') {
      stopMagnetometer();
      return;
    }
    const MagCtor = (
      window as unknown as {
        Magnetometer?: new (opts: { frequency: number }) => {
          x: number;
          y: number;
          z: number;
          addEventListener: (ev: string, cb: () => void) => void;
          start: () => void;
          stop?: () => void;
        };
      }
    ).Magnetometer;

    if (!MagCtor) {
      setSensorStatus('unsupported');
      return;
    }
    try {
      const sensor = new MagCtor({ frequency: 5 });
      sensor.addEventListener('reading', () => {
        const mag = Math.sqrt((sensor.x || 0) ** 2 + (sensor.y || 0) ** 2 + (sensor.z || 0) ** 2);
        setMagReading(Number(mag.toFixed(1)));
      });
      sensor.addEventListener('error', () => {
        magSensorRef.current = null;
        setSensorStatus('unsupported');
      });
      sensor.start();
      magSensorRef.current = sensor;
      setSensorStatus('active');
    } catch {
      setSensorStatus('unsupported');
    }
  };

  // --- Fake Incoming Call Audio & Timer State ---
  const [callerName, setCallerName] = useState('Mom');
  const [callDelaySeconds, setCallDelaySeconds] = useState<number>(0);
  const [maxRingSeconds, setMaxRingSeconds] = useState<number>(30);
  const [fakeCallState, setFakeCallState] = useState<'idle' | 'scheduled' | 'ringing' | 'connected'>('idle');
  const [scheduledSecondsLeft, setScheduledSecondsLeft] = useState(0);
  const [ringSecondsLeft, setRingSecondsLeft] = useState(0);
  const [callSeconds, setCallSeconds] = useState(0);
  const [audioStatus, setAudioStatus] = useState<'idle' | 'playing' | 'blocked' | 'unsupported'>('idle');
  const [isPreviewingRingtone, setIsPreviewingRingtone] = useState(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const ringPatternTimerRef = useRef<number | null>(null);
  const activeOscillatorsRef = useRef<OscillatorNode[]>([]);
  const scheduleTimerRef = useRef<number | null>(null);
  const scheduleTickRef = useRef<number | null>(null);
  const ringExpiryTimerRef = useRef<number | null>(null);
  const ringTickRef = useRef<number | null>(null);

  const getAudioContextCtor = (): typeof AudioContext | null => {
    if (typeof window === 'undefined') return null;
    return (
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
      null
    );
  };

  const stopRingtoneAudio = useCallback(() => {
    if (ringPatternTimerRef.current !== null) {
      window.clearInterval(ringPatternTimerRef.current);
      ringPatternTimerRef.current = null;
    }
    activeOscillatorsRef.current.forEach((osc) => {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Ignore already stopped oscillators
      }
    });
    activeOscillatorsRef.current = [];
    setIsPreviewingRingtone(false);
    setAudioStatus((prev) => (prev === 'unsupported' ? prev : 'idle'));
  }, []);

  const clearFakeCallTimers = useCallback(() => {
    if (scheduleTimerRef.current !== null) {
      window.clearTimeout(scheduleTimerRef.current);
      scheduleTimerRef.current = null;
    }
    if (scheduleTickRef.current !== null) {
      window.clearInterval(scheduleTickRef.current);
      scheduleTickRef.current = null;
    }
    if (ringExpiryTimerRef.current !== null) {
      window.clearTimeout(ringExpiryTimerRef.current);
      ringExpiryTimerRef.current = null;
    }
    if (ringTickRef.current !== null) {
      window.clearInterval(ringTickRef.current);
      ringTickRef.current = null;
    }
  }, []);

  const unlockAudioContextSync = (): AudioContext | null => {
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) {
      setAudioStatus('unsupported');
      return null;
    }
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  };

  const playRingBurst = useCallback((ctx: AudioContext) => {
    try {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      if (ctx.state !== 'running') {
        setAudioStatus('blocked');
        return;
      }
      setAudioStatus('playing');
      const now = ctx.currentTime;
      const freqs = [440, 480];
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.0001, now);
      // Clean two-pulse ring burst inside 1.3s window
      masterGain.gain.exponentialRampToValueAtTime(0.14, now + 0.04);
      masterGain.gain.setValueAtTime(0.14, now + 0.42);
      masterGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);

      masterGain.gain.setValueAtTime(0.0001, now + 0.62);
      masterGain.gain.exponentialRampToValueAtTime(0.14, now + 0.66);
      masterGain.gain.setValueAtTime(0.14, now + 1.12);
      masterGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.2);
      masterGain.connect(ctx.destination);

      freqs.forEach((freq) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        osc.connect(masterGain);
        osc.start(now);
        osc.stop(now + 1.25);
        activeOscillatorsRef.current.push(osc);
        osc.onended = () => {
          activeOscillatorsRef.current = activeOscillatorsRef.current.filter((o) => o !== osc);
        };
      });
    } catch {
      setAudioStatus('blocked');
    }
  }, []);

  const startRepeatingRingtone = useCallback(async (): Promise<boolean> => {
    stopRingtoneAudio();
    const ctx = unlockAudioContextSync();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Handled below
      }
    }
    if (ctx.state !== 'running') {
      setAudioStatus('blocked');
      return false;
    }
    playRingBurst(ctx);
    ringPatternTimerRef.current = window.setInterval(() => {
      if (audioCtxRef.current) {
        playRingBurst(audioCtxRef.current);
      }
    }, 2400);
    return true;
  }, [playRingBurst, stopRingtoneAudio]);

  const enterRingingState = useCallback(
    (durationSec: number) => {
      clearFakeCallTimers();
      setFakeCallState('ringing');
      setRingSecondsLeft(durationSec);
      void startRepeatingRingtone();

      ringTickRef.current = window.setInterval(() => {
        setRingSecondsLeft((s) => (s > 1 ? s - 1 : 0));
      }, 1000);

      ringExpiryTimerRef.current = window.setTimeout(() => {
        clearFakeCallTimers();
        stopRingtoneAudio();
        setFakeCallState('idle');
      }, durationSec * 1000);
    },
    [clearFakeCallTimers, startRepeatingRingtone, stopRingtoneAudio]
  );

  const handleStartFakeCall = (overrideDelaySec?: number) => {
    // Prevent duplicate overlapping call timers or ringtones
    clearFakeCallTimers();
    stopRingtoneAudio();
    // Must unlock AudioContext synchronously inside user click handler
    unlockAudioContextSync();

    const effectiveDelay = overrideDelaySec !== undefined ? overrideDelaySec : callDelaySeconds;
    if (effectiveDelay > 0) {
      setFakeCallState('scheduled');
      setScheduledSecondsLeft(effectiveDelay);
      scheduleTickRef.current = window.setInterval(() => {
        setScheduledSecondsLeft((s) => (s > 1 ? s - 1 : 0));
      }, 1000);
      scheduleTimerRef.current = window.setTimeout(() => {
        enterRingingState(maxRingSeconds);
      }, effectiveDelay * 1000);
    } else {
      enterRingingState(maxRingSeconds);
    }
  };

  const handleAnswerFakeCall = () => {
    clearFakeCallTimers();
    stopRingtoneAudio();
    setFakeCallState('connected');
  };

  const handleEndFakeCall = useCallback(() => {
    clearFakeCallTimers();
    stopRingtoneAudio();
    setFakeCallState('idle');
    setScheduledSecondsLeft(0);
    setRingSecondsLeft(0);
  }, [clearFakeCallTimers, stopRingtoneAudio]);

  const handleTogglePreviewRingtone = async () => {
    if (isPreviewingRingtone) {
      stopRingtoneAudio();
      return;
    }
    unlockAudioContextSync();
    const ok = await startRepeatingRingtone();
    if (ok) setIsPreviewingRingtone(true);
  };

  useEffect(() => {
    if (fakeCallState !== 'connected') {
      setCallSeconds(0);
      return;
    }
    const timer = window.setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [fakeCallState]);

  useEffect(() => {
    if (subView !== 'fake-call') {
      handleEndFakeCall();
    }
  }, [subView, handleEndFakeCall]);

  useEffect(() => {
    return () => {
      clearFakeCallTimers();
      stopRingtoneAudio();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [clearFakeCallTimers, stopRingtoneAudio]);

  // --- Assistant Submit ---
  const sendAssistantMessage = async (text: string, isRetry = false) => {
    const trimmed = text.trim();
    if (!trimmed || chatInFlightRef.current || chatLoading) return;
    chatInFlightRef.current = true;
    setChatError(null);
    setLastFailedMessage(null);

    const historyBeforeTurn = isRetry
      ? chatMessages.slice(0, -1).map((m) => ({ role: m.role, text: m.text }))
      : chatMessages.map((m) => ({ role: m.role, text: m.text }));

    const nextMessages = isRetry
      ? chatMessages
      : [...chatMessages, { role: 'user' as const, text: trimmed }];

    if (!isRetry) {
      setChatMessages(nextMessages);
      setChatInput('');
    }
    setChatLoading(true);

    try {
      const res = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          history: historyBeforeTurn,
          context: {
            location: {
              permission: location.permission,
              lat: hasLiveGps ? location.lat : null,
              lng: hasLiveGps ? location.lng : null,
              label: location.label,
            },
            activeJourney: activeJourney
              ? {
                  active: true,
                  originLabel: activeJourney.originLabel,
                  destinationLabel: activeJourney.destinationLabel,
                  travelMode: activeJourney.travelMode,
                  routeClassification: activeJourney.routeClassification,
                  routeSafetyScore: activeJourney.routeSafetyScore,
                  distanceKm: activeJourney.distanceKm,
                  durationMin: activeJourney.durationMin,
                  checkInsConfirmed: activeJourney.checkInsConfirmed,
                  checkInsUnconfirmed: activeJourney.checkInsUnconfirmed,
                  emergencyContactName: activeJourney.emergencyContactName,
                }
              : { active: false },
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        toolsUsed?: string[];
        error?: string;
      };
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'AI Safety Assistant could not respond.');
      }
      setChatMessages([
        ...nextMessages,
        {
          role: 'model',
          text: data.reply,
          toolsUsed: Array.isArray(data.toolsUsed) ? data.toolsUsed : undefined,
        },
      ]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to reach AI Safety Assistant.');
      setLastFailedMessage(trimmed);
    } finally {
      chatInFlightRef.current = false;
      setChatLoading(false);
    }
  };

  const handleClearChat = () => {
    setChatMessages([INITIAL_ASSISTANT_GREETING]);
    setChatError(null);
    setLastFailedMessage(null);
    setChatInput('');
    try {
      sessionStorage.removeItem(CHAT_SESSION_KEY);
    } catch {
      // Ignore
    }
  };

  // --- SUBVIEW WRAPPER ---
  if (subView !== 'menu') {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onChangeSubView('menu')}
            className="min-h-[44px] px-3.5 rounded-2xl bg-white border border-[#F3F1F3] text-sm font-medium text-[#514650] inline-flex items-center gap-2 hover:bg-[#FFF8F2]"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Explore
          </button>

          <button
            type="button"
            onClick={onOpenSos}
            className="min-h-[44px] px-4 rounded-2xl bg-[#E85D68] text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <AlertOctagon className="w-4 h-4" />
            SOS
          </button>
        </div>

        {/* 1. AI SAFETY ASSISTANT */}
        {subView === 'assistant' && (
          <div className="bg-white rounded-3xl border border-[#DCCEF2] overflow-hidden flex flex-col max-w-3xl mx-auto">
            <div className="p-4 sm:p-5 bg-[#FFF8F2] border-b border-[#F3F1F3] flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 className="font-display text-xl sm:text-2xl font-semibold text-[#514650]">
                  AI Safety Assistant
                </h1>
                <p className="text-xs text-[#817780] mt-0.5">
                  Powered by Gemini with live Google Maps & Places lookup. Cannot auto-trigger SOS, SMS, or calls — tap buttons directly.
                </p>
              </div>
              <button
                type="button"
                onClick={handleClearChat}
                className="min-h-[38px] px-3 rounded-xl bg-white border border-[#F3F1F3] text-xs font-medium text-[#514650] inline-flex items-center gap-1.5 hover:bg-[#F8DDE5]/40 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear Chat
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3 h-[46dvh] min-h-[260px] max-h-[440px] overflow-y-auto overscroll-contain">
              {chatMessages.map((m, idx) => {
                const mentionsUrgentHelp =
                  m.role === 'model' &&
                  idx > 0 &&
                  /\b112\b|\b1091\b|\bSOS\b/i.test(m.text);
                return (
                  <div
                    key={idx}
                    className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'} gap-1.5`}
                  >
                    <div
                      className={`max-w-[88%] sm:max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                        m.role === 'user'
                          ? 'bg-[#514650] text-white'
                          : 'bg-[#FFF8F2] border border-[#F8DDE5] text-[#514650]'
                      }`}
                    >
                      {m.text}
                    </div>
                    {m.toolsUsed && m.toolsUsed.length > 0 && (
                      <div className="text-[10px] text-[#817780] px-1">
                        Live data checked:{' '}
                        {Array.from(new Set(m.toolsUsed))
                          .map((t) => TOOL_LABEL_MAP[t] || t)
                          .join(' · ')}
                      </div>
                    )}
                    {mentionsUrgentHelp && (
                      <button
                        type="button"
                        onClick={onOpenSos}
                        className="px-3.5 py-1.5 rounded-xl bg-[#E85D68] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs hover:brightness-95"
                      >
                        <AlertOctagon className="w-3.5 h-3.5" />
                        Open Emergency SOS
                      </button>
                    )}
                  </div>
                );
              })}
              {chatLoading && (
                <div className="flex items-center gap-2 text-xs text-[#817780] px-2">
                  <span className="inline-flex gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#BBA7DE] animate-bounce" />
                    <span className="w-1.5 h-1.5 rounded-full bg-[#E9A9BC] animate-bounce [animation-delay:150ms]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-[#C9DFD1] animate-bounce [animation-delay:300ms]" />
                  </span>
                  <span>SAKHI is checking safety guidance...</span>
                </div>
              )}
              {chatError && (
                <div className="rounded-xl bg-[#F8DDE5] p-3 text-xs text-[#9F2D37] flex flex-wrap items-center justify-between gap-2">
                  <span className="break-words">{chatError}</span>
                  {lastFailedMessage && (
                    <button
                      type="button"
                      onClick={() => void sendAssistantMessage(lastFailedMessage, true)}
                      className="px-3 py-1.5 rounded-lg bg-white text-[#514650] font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Retry
                    </button>
                  )}
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <div className="px-4 sm:px-5 pb-3 flex flex-wrap gap-1.5">
              {SUGGESTED_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={chatLoading}
                  onClick={() => void sendAssistantMessage(p)}
                  className="px-3 py-1.5 rounded-xl bg-[#F3F1F3] text-[11px] text-[#514650] hover:bg-[#DCCEF2]/50 text-left disabled:opacity-50"
                >
                  {p}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendAssistantMessage(chatInput);
              }}
              className="p-3.5 sm:p-4 border-t border-[#F3F1F3] flex gap-2"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Ask a travel, route, or safety question..."
                maxLength={1500}
                className="flex-1 min-w-0 h-12 px-4 rounded-2xl bg-[#FFF8F2] border border-[#F3F1F3] text-base sm:text-sm text-[#514650] focus:outline-none focus:ring-2 focus:ring-[#BBA7DE]"
              />
              <button
                type="submit"
                disabled={chatLoading || !chatInput.trim()}
                className="min-h-[48px] px-4 sm:px-5 rounded-2xl bg-[#514650] text-white text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
              >
                <Send className="w-4 h-4" />
                Send
              </button>
            </form>
          </div>
        )}

        {/* 2. CAB BOOKING HANDOFF */}
        {subView === 'cab-booking' && (
          <div className="max-w-2xl mx-auto bg-white rounded-3xl p-5 sm:p-6 border border-[#F8DDE5] space-y-5">
            <div>
              <h1 className="font-display text-2xl font-semibold text-[#514650]">Cab Booking Handoff</h1>
              <p className="text-sm text-[#817780] mt-1">
                Pick pickup and dropoff coordinates and hand off directly to official Uber or Ola apps. SAKHI never fabricates driver details or booking confirmations.
              </p>
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[#514650]">Pickup Location</label>
                {cabPickup && (
                  <div className="text-xs text-[#514650] bg-[#FFF8F2] rounded-xl px-3 py-1.5 flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-[#2F7A57] shrink-0" />
                    <span className="truncate">{cabPickup.label}</span>
                  </div>
                )}
                <LocationAutocomplete
                  value={cabPickup}
                  onSelect={(place) => {
                    cabPickupEditedRef.current = true;
                    setCabPickup(place);
                  }}
                  onUnresolvedInputChange={(unresolved) => {
                    if (unresolved) cabPickupEditedRef.current = true;
                  }}
                  userCoords={hasLiveGps ? { lat: location.lat!, lng: location.lng! } : null}
                  ariaLabel="Search cab pickup location"
                  placeholder="Enter any pickup address or landmark..."
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[#514650]">Drop Destination</label>
                {cabDrop && (
                  <div className="text-xs text-[#514650] bg-[#DCCEF2]/35 rounded-xl px-3 py-1.5 flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-[#514650] shrink-0" />
                    <span className="truncate">{cabDrop.label}</span>
                  </div>
                )}
                <LocationAutocomplete
                  value={cabDrop}
                  onSelect={(place) => setCabDrop(place)}
                  userCoords={hasLiveGps ? { lat: location.lat!, lng: location.lng! } : null}
                  borderAccentClass="border-[#E9A9BC]/50"
                  ariaLabel="Search cab drop destination"
                  placeholder="Enter any drop destination..."
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {PRESET_LANDMARKS.slice(0, 4).map((lm) => (
                    <button
                      key={lm.id}
                      type="button"
                      onClick={() => setCabDrop({ lat: lm.lat, lng: lm.lng, label: lm.label })}
                      className="px-2.5 py-1.5 rounded-xl bg-[#F3F1F3] text-[11px] text-[#514650] hover:bg-[#F8DDE5]"
                    >
                      {lm.label.split(',')[0]}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {cabPickup && cabDrop ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                <a
                  href={buildUberDeepLink(cabPickup.lat, cabPickup.lng, cabDrop.lat, cabDrop.lng, cabDrop.label)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[52px] px-5 rounded-2xl bg-[#514650] text-white text-sm font-medium inline-flex items-center justify-between hover:opacity-95"
                >
                  <span>Continue in Uber</span>
                  <ExternalLink className="w-4 h-4" />
                </a>
                <a
                  href={buildOlaDeepLink(cabPickup.lat, cabPickup.lng, cabDrop.lat, cabDrop.lng)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[52px] px-5 rounded-2xl bg-[#C9DFD1] text-[#234E3A] text-sm font-semibold inline-flex items-center justify-between hover:brightness-95"
                >
                  <span>Continue in Ola</span>
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>
            ) : (
              <div className="rounded-2xl bg-[#FFF8F2] border border-[#E9A9BC]/40 p-3.5 text-xs text-[#817780]">
                Select both a pickup location and a drop destination from suggestions above to generate official Uber and Ola ride links.
              </div>
            )}

            <div className="rounded-2xl bg-[#FFF8F2] p-4 text-xs text-[#817780] space-y-1">
              <div className="font-semibold text-[#514650]">Ride Safety Reminder</div>
              <p>
                Once your driver is assigned inside Uber or Ola, verify the license plate, turn on SAKHI Safe Journey monitoring, and share your trip status with your emergency contact.
              </p>
            </div>
          </div>
        )}

        {/* 3. SELF-DEFENCE LEARNING CENTRE */}
        {subView === 'self-defence' && (
          <div className="space-y-5">
            <div className="bg-white rounded-3xl overflow-hidden border border-[#F8DDE5] grid grid-cols-1 lg:grid-cols-12 items-stretch">
              <div className="lg:col-span-7 p-6 sm:p-8 space-y-3 flex flex-col justify-center">
                <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#514650]">
                  Self-Defence & Situational Awareness
                </h1>
                <p className="text-sm text-[#817780] leading-relaxed">
                  Practical escape-first habits, boundary setting, and verified educational resources focused on avoidance, distance, and getting to safety.
                </p>
              </div>
              <div className="lg:col-span-5 min-h-[180px] bg-[#F8DDE5]">
                <img
                  src="/src/assets/images/sakhi_explore_selfdefence_1796891055377.jpg"
                  alt="Calm sunlit studio for movement and personal safety training"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[
                {
                  title: '01. Situational Awareness (Color Code)',
                  body: 'Scan exits whenever entering transit, elevators, or cafés. Keep one ear free if wearing headphones, and keep your phone accessible rather than buried in a bag.',
                },
                {
                  title: '02. Voice & Boundary Setting',
                  body: 'A loud, clear, firm command ("Step back!" or "I do not know you!") draws public attention and breaks an aggressor’s assumption of quiet compliance.',
                },
                {
                  title: '03. Wrist & Grab Escape Principle',
                  body: 'Rotate toward the thumb—the weakest point of any grip—and pull sharply backward toward your own center while stepping into open space to run toward lit crowds.',
                },
                {
                  title: '04. Everyday Carry & Distance',
                  body: 'The primary goal of self-defence is creating enough time and space to escape to a public storefront, police post, or help desk—never staying to fight.',
                },
              ].map((card) => (
                <div key={card.title} className="bg-white rounded-2xl p-5 border border-[#F3F1F3] space-y-2">
                  <h2 className="text-base font-semibold text-[#514650]">{card.title}</h2>
                  <p className="text-sm text-[#817780] leading-relaxed">{card.body}</p>
                </div>
              ))}
            </div>

            <div className="bg-white rounded-2xl p-5 border border-[#F3F1F3] space-y-3">
              <h3 className="text-sm font-semibold text-[#514650]">Verified Educational Resources</h3>
              <div className="flex flex-wrap gap-3 text-xs">
                <a
                  href="https://www.unwomen.org/en/what-we-do/ending-violence-against-women/creating-safe-public-spaces"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2.5 rounded-xl bg-[#FFF8F2] border border-[#E9A9BC]/40 text-[#514650] font-medium inline-flex items-center gap-1.5"
                >
                  UN Women: Safe Cities & Public Spaces
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <a
                  href="https://www.youtube.com/results?search_query=basic+womens+self+defense+wrist+grab+escape+tutorial"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2.5 rounded-xl bg-[#FFF8F2] border border-[#E9A9BC]/40 text-[#514650] font-medium inline-flex items-center gap-1.5"
                >
                  Browse Escape-First Self-Defence Tutorials
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          </div>
        )}

        {/* 4. CAMERA & PRIVACY CHECK */}
        {subView === 'spy-camera' && (
          <div className="space-y-5 max-w-3xl mx-auto">
            <div className="bg-white rounded-3xl overflow-hidden border border-[#DCCEF2] grid grid-cols-1 md:grid-cols-12 items-stretch">
              <div className="md:col-span-7 p-5 sm:p-6 space-y-2.5 flex flex-col justify-center">
                <h1 className="font-display text-2xl font-semibold text-[#514650]">
                  Camera & Privacy Check
                </h1>
                <p className="text-xs text-[#817780] leading-relaxed">
                  Honest visual inspection aid for hotel rooms, rentals, and changing spaces. No browser tool or phone sensor can guarantee a room is clear of hidden cameras — always combine physical checks with visual inspection.
                </p>
              </div>
              <div className="md:col-span-5 min-h-[150px] bg-[#DCCEF2]">
                <img
                  src="/src/assets/images/sakhi_explore_spycam_1796891056941.jpg"
                  alt="Calm hotel bedroom interior"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
              </div>
            </div>

            {/* Video-Only Live Camera Inspection Mode */}
            <div className="bg-white rounded-3xl p-5 border border-[#F8DDE5] space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0 flex-1">
                  <h2 className="text-base font-semibold text-[#514650]">
                    Optional Live Camera Inspection (Video-Only)
                  </h2>
                  <p className="text-xs text-[#817780] leading-relaxed">
                    Uses your device camera strictly on-screen (no audio, zero recording, zero cloud upload) to help inspect high vents, fixtures, or dim corners for faint lens reflections or IR dots. Note: many phone rear cameras have built-in IR filters, so front/rear checks cannot guarantee IR visibility.
                  </p>
                </div>
              </div>

              {!cameraActive ? (
                <button
                  type="button"
                  disabled={cameraStarting}
                  onClick={() => void startCameraInspection(cameraFacingMode)}
                  className="w-full sm:w-auto min-h-[46px] px-5 rounded-2xl bg-[#514650] text-white text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-50"
                >
                  <Camera className="w-4 h-4" />
                  {cameraStarting ? 'Opening Camera...' : 'Start Video Inspection Camera'}
                </button>
              ) : (
                <div className="space-y-3">
                  <div className="relative rounded-2xl overflow-hidden bg-black aspect-video max-h-80 w-full flex items-center justify-center">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex items-center justify-center"
                    >
                      <div className="w-24 h-24 rounded-2xl border-2 border-white/75 shadow-sm" />
                    </div>
                    <div className="pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded-lg bg-black/65 text-white text-[11px] font-medium">
                      Live Inspection ({cameraFacingMode === 'environment' ? 'Rear' : 'Front'}) · No Recording
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        void startCameraInspection(
                          cameraFacingMode === 'environment' ? 'user' : 'environment'
                        )
                      }
                      className="min-h-[42px] px-4 rounded-xl bg-[#DCCEF2] text-[#514650] text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <SwitchCamera className="w-4 h-4" />
                      Switch to {cameraFacingMode === 'environment' ? 'Front' : 'Rear'} Camera
                    </button>
                    <button
                      type="button"
                      onClick={stopCameraStream}
                      className="min-h-[42px] px-4 rounded-xl bg-[#E85D68] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <CameraOff className="w-4 h-4" />
                      Stop Camera
                    </button>
                  </div>
                </div>
              )}

              {cameraError && (
                <div className="rounded-2xl bg-[#F8DDE5]/65 p-3 text-xs text-[#9F2D37]">
                  {cameraError}
                </div>
              )}
            </div>

            {/* Optional Hardware Magnetometer Check */}
            <div className="bg-white rounded-3xl p-5 border border-[#F3F1F3] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-semibold text-[#514650]">Optional Magnetic Field Indicator</h2>
                  <p className="text-xs text-[#817780]">
                    Indicative sensor reading only. Normal electrical wiring, speakers, and door locks cause magnetic spikes, and cameras without strong magnets show normal readings — never rely on this to verify safety.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={toggleMagnetometerCheck}
                  className={`min-h-[42px] px-4 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 shrink-0 ${
                    sensorStatus === 'active'
                      ? 'bg-[#E85D68] text-white'
                      : 'bg-[#514650] text-white'
                  }`}
                >
                  <Radar className="w-4 h-4" />
                  {sensorStatus === 'active' ? 'Stop Sensor' : 'Test Browser Sensor'}
                </button>
              </div>

              {sensorStatus === 'unsupported' && (
                <p className="text-xs text-[#817780] bg-[#FFF8F2] rounded-xl p-3">
                  Your browser or device does not support the Web Magnetometer API. Use the physical inspection checklist below.
                </p>
              )}
              {sensorStatus === 'active' && (
                <div className="rounded-xl bg-[#FFF8F2] p-3 text-sm text-[#514650] tabular-nums">
                  Indicative reading: <strong>{magReading ?? '...'} µT</strong> (ambient Earth field is typically 25–65 µT; wiring and electronics vary widely).
                </div>
              )}
            </div>

            {/* Manual Room Inspection Checklist */}
            <div className="bg-white rounded-3xl p-5 border border-[#F3F1F3] space-y-3">
              <h2 className="text-base font-semibold text-[#514650]">Manual Physical Inspection Guide</h2>
              {[
                'Inspect smoke detectors, wall clocks, hooks, and USB chargers aimed toward beds, showers, or dressing areas.',
                'Turn off room lights, close curtains, and use your phone flashlight at an angle to look for circular blue/violet glass lens reflections.',
                'Test wall mirrors with your fingertip: on a standard two-layer mirror there is a small gap between your finger and its reflection; a flush contact can indicate a two-way mirror.',
                'Unplug unfamiliar clocks, power strips, or smart speakers and check unfamiliar vents or tiny pinhole openings.',
              ].map((step) => {
                const checked = checkedRoomItems.includes(step);
                return (
                  <label
                    key={step}
                    className="flex items-start gap-3 p-3 rounded-2xl bg-[#FFF8F2] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setCheckedRoomItems((prev) =>
                          checked ? prev.filter((i) => i !== step) : [...prev, step]
                        )
                      }
                      className="mt-1 w-4 h-4 accent-[#514650] shrink-0"
                    />
                    <span className="text-sm text-[#514650]">{step}</span>
                  </label>
                );
              })}
              {checkedRoomItems.length > 0 && (
                <p className="text-xs text-[#817780] bg-[#F3F1F3] rounded-xl p-3">
                  {checkedRoomItems.length}/4 manual checks reviewed. Visual and physical inspections reduce risk, though no checklist guarantees complete privacy — if anything looks suspicious, leave and contact management or 112.
                </p>
              )}
            </div>
          </div>
        )}

        {/* 5. FAKE INCOMING CALL SIMULATION */}
        {subView === 'fake-call' && (
          <div className="max-w-md mx-auto bg-white rounded-3xl p-5 sm:p-6 border border-[#F8DDE5] space-y-5">
            <div className="space-y-1">
              <div className="inline-block px-2.5 py-0.5 rounded-lg bg-[#DCCEF2] text-[#514650] text-[10px] font-semibold tracking-wide">
                SIMULATED INCOMING CALL
              </div>
              <h1 className="font-display text-2xl font-semibold text-[#514650]">
                Fake Incoming Call
              </h1>
              <p className="text-xs text-[#817780] leading-relaxed">
                Plays a synthesized ringtone directly in your browser to help you step away from uncomfortable situations. No real cellular call occurs.
              </p>
            </div>

            {fakeCallState === 'idle' || fakeCallState === 'scheduled' ? (
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#514650] mb-1">
                    Displayed Caller Name
                  </label>
                  <input
                    type="text"
                    value={callerName}
                    onChange={(e) => setCallerName(e.target.value)}
                    maxLength={40}
                    className="w-full h-11 px-3 rounded-2xl bg-[#FFF8F2] border border-[#F3F1F3] text-base sm:text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#514650] mb-1">
                      Delay Before Ring
                    </label>
                    <select
                      value={callDelaySeconds}
                      onChange={(e) => setCallDelaySeconds(Number(e.target.value))}
                      className="w-full h-11 px-3 rounded-2xl bg-[#FFF8F2] border border-[#F3F1F3] text-xs font-medium text-[#514650]"
                    >
                      <option value={0}>Ring Immediately (0s)</option>
                      <option value={5}>In 5 seconds</option>
                      <option value={10}>In 10 seconds</option>
                      <option value={30}>In 30 seconds</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#514650] mb-1">
                      Max Ring Duration
                    </label>
                    <select
                      value={maxRingSeconds}
                      onChange={(e) => setMaxRingSeconds(Number(e.target.value))}
                      className="w-full h-11 px-3 rounded-2xl bg-[#FFF8F2] border border-[#F3F1F3] text-xs font-medium text-[#514650]"
                    >
                      <option value={15}>15 seconds</option>
                      <option value={30}>30 seconds</option>
                      <option value={45}>45 seconds</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#FFF8F2] px-3.5 py-2.5 border border-[#F3F1F3]">
                  <span className="text-xs text-[#817780]">
                    {isPreviewingRingtone
                      ? 'Playing preview ringtone...'
                      : audioStatus === 'blocked'
                      ? 'Audio blocked by browser — tap Preview'
                      : 'Test synthesized ringtone volume'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleTogglePreviewRingtone()}
                    className="min-h-[36px] px-3 rounded-xl bg-white border border-[#E9A9BC]/60 text-xs font-semibold text-[#514650] inline-flex items-center gap-1.5"
                  >
                    {isPreviewingRingtone ? (
                      <>
                        <VolumeX className="w-3.5 h-3.5 text-[#E85D68]" />
                        Stop Preview
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5 text-[#514650]" />
                        Preview Ringtone
                      </>
                    )}
                  </button>
                </div>

                {fakeCallState === 'scheduled' ? (
                  <div className="rounded-2xl bg-[#DCCEF2]/45 border border-[#BBA7DE] p-4 space-y-3">
                    <div className="text-xs font-semibold text-[#514650] tabular-nums">
                      Simulated call from {callerName || 'Mom'} ringing in {scheduledSecondsLeft}s...
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleStartFakeCall(0)}
                        className="flex-1 min-h-[42px] rounded-xl bg-[#514650] text-white text-xs font-semibold"
                      >
                        Ring Now
                      </button>
                      <button
                        type="button"
                        onClick={handleEndFakeCall}
                        className="px-4 min-h-[42px] rounded-xl bg-white border border-[#E9A9BC] text-[#514650] text-xs font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => handleStartFakeCall(0)}
                      className="min-h-[48px] rounded-2xl bg-[#514650] text-white text-sm font-medium"
                    >
                      Ring Now
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStartFakeCall(callDelaySeconds || 5)}
                      className="min-h-[48px] rounded-2xl bg-[#DCCEF2] text-[#514650] text-sm font-medium"
                    >
                      Start ({callDelaySeconds || 5}s Delay)
                    </button>
                  </div>
                )}

                <p className="text-[11px] text-[#817780] leading-relaxed">
                  Browser limitation: ringtone audio only plays while this browser tab stays open in the foreground and your device is not muted or locked.
                </p>
              </div>
            ) : (
              <div className="rounded-3xl bg-[#514650] text-white p-6 text-center space-y-5">
                <div className="text-xs opacity-85 tabular-nums">
                  {fakeCallState === 'ringing'
                    ? `SIMULATED INCOMING CALL · Stops in ${ringSecondsLeft}s`
                    : `SIMULATED CALL CONNECTED · ${Math.floor(callSeconds / 60)}:${String(
                        callSeconds % 60
                      ).padStart(2, '0')}`}
                </div>

                <div className="space-y-1">
                  <div className="w-16 h-16 rounded-full bg-[#F8DDE5] text-[#514650] font-display text-2xl font-semibold flex items-center justify-center mx-auto">
                    {callerName.slice(0, 1).toUpperCase() || 'M'}
                  </div>
                  <div className="text-2xl font-semibold pt-2">{callerName || 'Mom'}</div>
                  <div className="text-xs opacity-75">Simulated Caller · Browser Audio</div>
                </div>

                {fakeCallState === 'ringing' && (
                  <div className="flex flex-col items-center gap-2">
                    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 text-[11px]">
                      {audioStatus === 'playing' ? (
                        <>
                          <Volume2 className="w-3.5 h-3.5 text-[#C9DFD1]" />
                          <span>Ringtone playing</span>
                        </>
                      ) : audioStatus === 'blocked' ? (
                        <>
                          <VolumeX className="w-3.5 h-3.5 text-[#F8DDE5]" />
                          <span>Audio blocked by browser</span>
                        </>
                      ) : audioStatus === 'unsupported' ? (
                        <span>Web Audio unavailable in browser</span>
                      ) : (
                        <span>Ringtone active</span>
                      )}
                    </div>

                    {audioStatus === 'blocked' && (
                      <button
                        type="button"
                        onClick={() => void startRepeatingRingtone()}
                        className="px-3.5 py-1.5 rounded-xl bg-white text-[#514650] text-xs font-semibold"
                      >
                        Tap to Unmute / Play Sound
                      </button>
                    )}
                  </div>
                )}

                <div className="flex justify-center gap-4 pt-2">
                  {fakeCallState === 'ringing' && (
                    <button
                      type="button"
                      onClick={handleAnswerFakeCall}
                      className="min-h-[52px] px-6 rounded-full bg-[#C9DFD1] text-[#234E3A] text-sm font-semibold inline-flex items-center gap-2"
                    >
                      <PhoneCall className="w-4 h-4" />
                      Answer
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleEndFakeCall}
                    className="min-h-[52px] px-6 rounded-full bg-[#E85D68] text-white text-sm font-semibold inline-flex items-center gap-2"
                  >
                    <PhoneOff className="w-4 h-4" />
                    {fakeCallState === 'ringing' ? 'Decline' : 'End'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 6. HELPLINES & ARTICLES */}
        {(subView === 'helplines' || subView === 'articles') && (
          <div className="max-w-3xl mx-auto space-y-4">
            <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#F3F1F3] space-y-4">
              <h1 className="font-display text-2xl font-semibold text-[#514650]">
                {subView === 'helplines' ? 'Emergency Helpline Directory (India)' : 'Safety Awareness Guides'}
              </h1>
              {subView === 'helplines' ? (
                <div className="divide-y divide-[#F3F1F3]">
                  {INDIA_HELPLINES.map((h) => (
                    <div key={h.id} className="py-3.5 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#514650]">{h.name}</div>
                        <div className="text-xs text-[#817780]">{h.region} · {h.description}</div>
                      </div>
                      <a
                        href={buildTelHref(h.number)}
                        className="min-h-[42px] px-4 rounded-xl bg-[#F8DDE5] text-[#514650] text-sm font-semibold tabular-nums inline-flex items-center gap-1.5 shrink-0"
                      >
                        <PhoneCall className="w-4 h-4 text-[#E85D68]" />
                        {h.number}
                      </a>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-4">
                  {[
                    {
                      title: 'Solo Late-Evening Commute Checklist',
                      summary:
                        'Wait in well-lit staffed areas, share your live route before boarding, sit near exits or other commuters, and keep periodic safety checks enabled.',
                    },
                    {
                      title: 'Digital Safety & Location Sharing Hygiene',
                      summary:
                        'Only share live location with verified emergency contacts, avoid posting real-time venue check-ins publicly until after you leave, and use a unique Journey PIN.',
                    },
                    {
                      title: 'What Browser Web Apps Can & Cannot Do',
                      summary:
                        'For full background GPS tracking, automatic SMS dispatch, and background audio recording, a native mobile app is required. In browser mode, SAKHI opens native SMS/WhatsApp/dialer handoffs and keeps foreground tracking active while open.',
                    },
                  ].map((art) => (
                    <div key={art.title} className="rounded-2xl bg-[#FFF8F2] p-4 space-y-1.5">
                      <div className="flex items-center gap-2 text-sm font-semibold text-[#514650]">
                        <CheckCircle2 className="w-4 h-4 text-[#2F7A57] shrink-0" />
                        <span>{art.title}</span>
                      </div>
                      <p className="text-sm text-[#817780] leading-relaxed">{art.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // --- EXPLORE MENU & LIVE NEARBY SAFETY DISCOVERY ---
  const exploreCards: Array<{
    id: ExploreSubView;
    title: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
    tint: string;
  }> = [
    {
      id: 'assistant',
      title: 'AI Safety Assistant',
      subtitle: 'Gemini travel guidance & live Google Maps service lookups.',
      icon: MessageCircleHeart,
      tint: 'bg-[#DCCEF2]',
    },
    {
      id: 'cab-booking',
      title: 'Cab Booking Handoff',
      subtitle: 'Pre-fill Uber or Ola pickup & dropoff via official deep links.',
      icon: CarTaxiFront,
      tint: 'bg-[#C9DFD1]',
    },
    {
      id: 'spy-camera',
      title: 'Camera & Privacy Check',
      subtitle: 'Video-only room inspection camera, sensor indicator & checklist.',
      icon: Eye,
      tint: 'bg-[#DCCEF2]',
    },
    {
      id: 'fake-call',
      title: 'Fake Incoming Call',
      subtitle: 'Simulated caller screen with synthesized browser ringtone.',
      icon: PhoneIncoming,
      tint: 'bg-[#F8DDE5]',
    },
    {
      id: 'self-defence',
      title: 'Self-Defence Learning',
      subtitle: 'Escape-first awareness, boundaries, and verified guides.',
      icon: Shield,
      tint: 'bg-[#F8DDE5]',
    },
    {
      id: 'helplines',
      title: 'Emergency Helplines',
      subtitle: 'Verified India 112, 1091, 181, and medical dial shortcuts.',
      icon: PhoneCall,
      tint: 'bg-[#C9DFD1]',
    },
    {
      id: 'articles',
      title: 'Safety Guides & Privacy',
      subtitle: 'Practical travel tips & transparent web-app scope notes.',
      icon: BookOpen,
      tint: 'bg-[#F3F1F3]',
    },
  ];

  const referenceLabel = exploreLocation
    ? exploreLocation.label
    : hasLiveGps
    ? location.label
    : `${DEFAULT_KARNATAKA_CENTER.label} (preview — search any area above)`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#514650]">
          Explore Safety Places & Tools
        </h1>
        <p className="text-sm text-[#817780] mt-1">
          Discover nearby police stations, hospitals, pharmacies, transit hubs, and calm support tools anywhere.
        </p>
      </div>

      {/* Live Nearby Safety Places Discovery */}
      <section className="bg-white rounded-3xl p-4 sm:p-6 border border-[#F8DDE5] space-y-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-display text-xl font-semibold text-[#514650]">
              Nearby Safety Places Discovery
            </h2>
            <p className="text-xs text-[#817780] truncate">
              Searching near: <span className="text-[#514650] font-medium">{referenceLabel}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadNearbyDiscovery()}
            aria-label="Refresh nearby places"
            className="min-h-[38px] px-3 rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] text-xs font-medium text-[#514650] inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${placesLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* Manual Search Bar + Optional Current GPS */}
        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
          <div className="flex-1 min-w-0">
            <LocationAutocomplete
              value={exploreLocation}
              onSelect={(place) => {
                awaitingExploreGpsRef.current = false;
                setGpsStatusBanner(null);
                setExploreLocation(place);
              }}
              userCoords={hasLiveGps ? { lat: location.lat!, lng: location.lng! } : null}
              ariaLabel="Search any locality, city, or address to discover nearby safety places"
              placeholder="Search any area (e.g., Indiranagar, Mysuru, Mumbai, London)..."
            />
          </div>
          <button
            type="button"
            onClick={handleUseCurrentGpsExplore}
            className="min-h-[44px] px-4 rounded-2xl bg-[#FFF8F2] border border-[#F3F1F3] text-xs font-medium text-[#514650] inline-flex items-center justify-center gap-1.5 hover:border-[#E9A9BC] shrink-0"
          >
            <Compass className="w-4 h-4 text-[#2F7A57]" />
            {hasLiveGps ? 'Use Current GPS' : 'Retry Browser GPS'}
          </button>
        </div>

        {/* Quick Location Shortcuts */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[#817780] mr-1">Quick explore:</span>
          {QUICK_EXPLORE_CITIES.map((city) => (
            <button
              key={city.label}
              type="button"
              onClick={() => {
                setGpsStatusBanner(null);
                setExploreLocation(city);
              }}
              className="px-2.5 py-1 rounded-xl bg-[#F3F1F3] text-[11px] text-[#514650] hover:bg-[#F8DDE5]"
            >
              {city.label.split(',')[0]}
            </button>
          ))}
        </div>

        {gpsStatusBanner && (
          <div className="rounded-2xl bg-[#FFF8F2] border border-[#E9A9BC] p-3 text-xs text-[#514650] flex items-start gap-2">
            <Info className="w-4 h-4 text-[#E85D68] shrink-0 mt-0.5" />
            <span>{gpsStatusBanner}</span>
          </div>
        )}

        {/* Category Tabs */}
        <div className="flex flex-wrap gap-1.5">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`min-h-[36px] px-3 rounded-xl text-xs font-medium transition-colors ${
                categoryFilter === tab.id
                  ? 'bg-[#514650] text-white'
                  : 'bg-[#FFF8F2] border border-[#F3F1F3] text-[#514650] hover:border-[#E9A9BC]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 min-w-0">
            <MapCanvas
              center={[referenceLat, referenceLng]}
              userPosition={hasLiveGps ? [location.lat!, location.lng!] : null}
              origin={exploreLocation}
              nearbyServices={nearbyPlaces}
              onSelectService={(svc) => setSelectedPlace(svc)}
              caption={
                exploreLocation
                  ? `Google Places · ${exploreLocation.label.split(',')[0]}`
                  : hasLiveGps
                  ? 'Google Places · Around your current GPS'
                  : 'Google Places · Bengaluru preview (search any location above)'
              }
              heightClass="h-64 sm:h-80"
            />
          </div>

          <div className="lg:col-span-5 min-w-0 space-y-2.5 max-h-80 overflow-y-auto pr-0.5">
            {placesLoading ? (
              <div className="rounded-2xl bg-[#FFF8F2] p-4 text-xs text-[#817780]">
                Searching live Google Places near {exploreLocation?.label.split(',')[0] || 'selected area'}...
              </div>
            ) : placesError ? (
              <div className="rounded-2xl bg-[#F8DDE5]/60 p-4 text-xs text-[#9F2D37] space-y-2">
                <p>{placesError}</p>
                <button
                  type="button"
                  onClick={() => void loadNearbyDiscovery()}
                  className="px-3 py-1.5 rounded-xl bg-white text-[#514650] font-semibold inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  Retry Search
                </button>
              </div>
            ) : nearbyPlaces.length === 0 ? (
              <div className="rounded-2xl bg-[#FFF8F2] p-4 text-xs text-[#817780]">
                {placesSource === 'unavailable'
                  ? 'Google Places lookup is unavailable right now. Dial 112 in emergencies.'
                  : 'No matching places found within 15 km for this category. Try "All Safety Places" or search another area.'}
              </div>
            ) : (
              nearbyPlaces.map((svc) => {
                const meta = CATEGORY_META[svc.type] || CATEGORY_META.public;
                const Icon = meta.icon;
                const isSelected = selectedPlace?.id === svc.id;
                return (
                  <div
                    key={svc.id}
                    className={`rounded-2xl p-3.5 border transition-colors space-y-2 ${
                      isSelected
                        ? 'bg-white border-[#514650] shadow-xs'
                        : 'bg-[#FFF8F2] border-[#F3F1F3]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedPlace(svc)}
                      className="w-full text-left flex items-start justify-between gap-2"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${meta.tint}`}>
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#514650] leading-snug truncate">
                            {svc.name}
                          </div>
                          <div className="text-[11px] text-[#817780] line-clamp-2">{svc.address}</div>
                          <div className="text-[10px] text-[#817780] mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span>{svc.primaryTypeDisplayName || meta.label}</span>
                            {typeof svc.rating === 'number' && (
                              <span className="inline-flex items-center gap-0.5 text-[#514650] font-medium">
                                · <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-500" />
                                {svc.rating.toFixed(1)}
                                {typeof svc.userRatingCount === 'number' ? ` (${svc.userRatingCount})` : ''}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-[#514650] tabular-nums shrink-0">
                        {svc.distanceKm} km
                      </span>
                    </button>

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <a
                        href={svc.directionsUri || buildDirectionsUrl(svc.lat, svc.lng, svc.name)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 rounded-xl bg-white border border-[#E9A9BC]/50 text-[11px] font-medium text-[#514650] inline-flex items-center gap-1"
                      >
                        <Navigation className="w-3 h-3" />
                        Directions
                      </a>
                      {svc.phone && (
                        <a
                          href={buildTelHref(svc.phone)}
                          className="px-2.5 py-1.5 rounded-xl bg-[#F8DDE5] text-[11px] font-semibold text-[#514650] inline-flex items-center gap-1"
                        >
                          <PhoneCall className="w-3 h-3 text-[#E85D68]" />
                          Call
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectedPlace(svc)}
                        className="px-2.5 py-1.5 rounded-xl bg-[#F3F1F3] text-[11px] font-medium text-[#514650]"
                      >
                        Details
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Selected Place Details Card */}
        {selectedPlace && (
          <div className="rounded-2xl bg-[#FFF8F2] border border-[#DCCEF2] p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-[#817780]">
                  {selectedPlace.primaryTypeDisplayName ||
                    CATEGORY_META[selectedPlace.type]?.label ||
                    'Safety Place'}
                  {selectedPlace.businessStatus
                    ? ` · ${selectedPlace.businessStatus.replace(/_/g, ' ').toLowerCase()}`
                    : ''}
                </div>
                <h3 className="text-base font-semibold text-[#514650] mt-0.5">{selectedPlace.name}</h3>
                <p className="text-xs text-[#817780] mt-0.5">{selectedPlace.address}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPlace(null)}
                aria-label="Close place details"
                className="min-w-[36px] min-h-[36px] rounded-xl bg-white border border-[#F3F1F3] flex items-center justify-center text-[#817780] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[#514650]">
              <span className="tabular-nums">
                Distance from search point: <strong>{selectedPlace.distanceKm} km</strong>
              </span>
              {typeof selectedPlace.rating === 'number' && (
                <span className="inline-flex items-center gap-1">
                  <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-500" />
                  <strong>{selectedPlace.rating.toFixed(1)}</strong>
                  {typeof selectedPlace.userRatingCount === 'number'
                    ? ` (${selectedPlace.userRatingCount} reviews)`
                    : ''}
                </span>
              )}
              {selectedPlace.phone ? (
                <span className="tabular-nums">Phone: {selectedPlace.phone}</span>
              ) : (
                <span className="text-[#817780]">Verified phone number unavailable in Google Places</span>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <a
                href={
                  selectedPlace.directionsUri ||
                  buildDirectionsUrl(selectedPlace.lat, selectedPlace.lng, selectedPlace.name)
                }
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[40px] px-4 rounded-xl bg-[#514650] text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Navigation className="w-3.5 h-3.5" />
                Get Directions
              </a>
              <a
                href={
                  selectedPlace.googleMapsUri ||
                  buildMapsUrl(selectedPlace.lat, selectedPlace.lng)
                }
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[40px] px-4 rounded-xl bg-white border border-[#E9A9BC] text-[#514650] text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open in Google Maps
              </a>
              {selectedPlace.phone && (
                <a
                  href={buildTelHref(selectedPlace.phone)}
                  className="min-h-[40px] px-4 rounded-xl bg-[#F8DDE5] text-[#514650] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <PhoneCall className="w-3.5 h-3.5 text-[#E85D68]" />
                  Call {selectedPlace.phone}
                </a>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Safety Tools & Support Grid */}
      <div className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-[#514650]">Safety Tools & Preparedness</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {exploreCards.map((card) => {
            const Icon = card.icon;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onChangeSubView(card.id)}
                className="text-left bg-white rounded-3xl p-5 border border-[#F3F1F3] hover:border-[#E9A9BC] transition-colors flex flex-col justify-between gap-4 shadow-xs"
              >
                <div className={`w-11 h-11 rounded-2xl ${card.tint} text-[#514650] flex items-center justify-center`}>
                  <Icon className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-[#514650]">{card.title}</h3>
                  <p className="text-xs text-[#817780] leading-relaxed">{card.subtitle}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
