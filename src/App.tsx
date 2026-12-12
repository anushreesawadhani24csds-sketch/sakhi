import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Home,
  Compass,
  Navigation,
  Shield,
  User,
  AlertOctagon,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, signOut, type User as FirebaseUser } from 'firebase/auth';
import { APIProvider } from '@vis.gl/react-google-maps';
import { auth, googleProvider } from './services/firebase';
import { createPinHash, generateSafeId, verifyPinHash } from './services/crypto';
import {
  createCloudFeedback,
  createCloudJourney,
  createCloudJourneyEvent,
  createCloudSosLog,
  deleteCloudContact,
  ensureCloudUserProfile,
  finalizeCloudJourney,
  loadCloudCollections,
  loadLocalWorkspace,
  saveCloudContact,
  saveLocalWorkspace,
  updateCloudJourneyProgress,
  updateCloudJourneyRoute,
  updateCloudProfileDetails,
  updateCloudProfilePin,
  updateCloudProfileSettings,
} from './services/dataService';
import {
  buildEmergencyMessage,
  fetchEmergencyAlertStatus,
  fetchEmergencyGatewayConfig,
  normalizePhoneToE164,
  retryEmergencyAlert,
  triggerServerEmergencyAlert,
} from './services/emergencyService';
import { reverseGeocode } from './services/geoService';
import type {
  AppTab,
  EmergencyAlertSummary,
  EmergencyContact,
  EvaluatedRoute,
  ExploreSubView,
  JourneyFeedbackItem,
  JourneyRecord,
  LocationState,
  NearbyService,
  SosLogItem,
  TravelMode,
  UserProfile,
} from './types/sakhi';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HomeScreen } from './screens/HomeScreen';
import { ExploreScreen } from './screens/ExploreScreen';
import { JourneyScreen } from './screens/JourneyScreen';
import { SafetyScreen } from './screens/SafetyScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { SafetyCheckModal } from './components/SafetyCheckModal';
import { SosModal } from './components/SosModal';

const INITIAL_LOCATION_STATE: LocationState = {
  lat: null,
  lng: null,
  label: 'Detecting your GPS location...',
  permission: 'loading',
  isSimulated: false,
  updatedAtIso: new Date().toISOString(),
};

function SakhiAppShell() {
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [exploreSubView, setExploreSubView] = useState<ExploreSubView>('menu');

  // Auth & Data State
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const initialLocal = useMemo(() => loadLocalWorkspace(), []);
  const [profile, setProfile] = useState<UserProfile>(initialLocal.profile);
  const [contacts, setContacts] = useState<EmergencyContact[]>(initialLocal.contacts);
  const [journeys, setJourneys] = useState<JourneyRecord[]>(initialLocal.journeys);
  const [feedbackList, setFeedbackList] = useState<JourneyFeedbackItem[]>(initialLocal.feedback);
  const [sosLogs, setSosLogs] = useState<SosLogItem[]>(initialLocal.sosLogs);
  const [emergencyAlerts, setEmergencyAlerts] = useState<EmergencyAlertSummary[]>(
    initialLocal.alerts || []
  );

  // Active Journey & Safety Modals
  const [activeJourney, setActiveJourney] = useState<JourneyRecord | null>(null);
  const [completedJourneyForFeedback, setCompletedJourneyForFeedback] = useState<JourneyRecord | null>(null);
  const [showSafetyCheckModal, setShowSafetyCheckModal] = useState(false);
  const [sosModalSource, setSosModalSource] = useState<'manual_sos' | 'missed_checkin' | 'test_mode' | null>(null);
  const [activeSosAlert, setActiveSosAlert] = useState<EmergencyAlertSummary | null>(null);

  // Connectivity, Quota, Gateway & GPS State
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [exotelConfigured, setExotelConfigured] = useState<boolean>(false);
  const [location, setLocation] = useState<LocationState>(INITIAL_LOCATION_STATE);
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const watchIdRef = useRef<number | null>(null);
  const escalatedCheckCycleRef = useRef<string | null>(null);

  // Persist local workspace whenever running in local preview mode
  useEffect(() => {
    if (!firebaseUser) {
      saveLocalWorkspace({
        profile,
        contacts,
        journeys,
        feedback: feedbackList,
        sosLogs,
        alerts: emergencyAlerts,
      });
    }
  }, [firebaseUser, profile, contacts, journeys, feedbackList, sosLogs, emergencyAlerts]);

  // Check safe SMS gateway readiness on load
  useEffect(() => {
    void fetchEmergencyGatewayConfig().then((cfg) => {
      setExotelConfigured(cfg.exotelConfigured);
    });
  }, []);

  // Lock body scroll when global emergency/safety check modals are open
  useEffect(() => {
    const hasGlobalModal = Boolean(sosModalSource || (showSafetyCheckModal && activeJourney));
    if (!hasGlobalModal) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [sosModalSource, showSafetyCheckModal, activeJourney]);

  // Listen for online / offline & Google Maps quota exhaustion
  useEffect(() => {
    const onUp = () => setIsOnline(true);
    const onDown = () => setIsOnline(false);
    const onQuota = () => setQuotaExceeded(true);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
      window.removeEventListener('gmp-quota-exceeded', onQuota);
    };
  }, []);

  // Auth readiness & Cloud Hydration
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        try {
          const cloudProfile = await ensureCloudUserProfile({
            uid: user.uid,
            displayName: user.displayName || 'Sakhi Member',
            email: user.email || 'user@sakhi.app',
          });
          setProfile(cloudProfile);
          const cols = await loadCloudCollections(user.uid);
          setContacts(cols.contacts);
          setJourneys(cols.journeys);
          setFeedbackList(cols.feedback);
          setSosLogs(cols.sosLogs);
          setEmergencyAlerts(cols.alerts);
          const resumed = cols.journeys.find((j) => j.status === 'active') || null;
          setActiveJourney(resumed);
        } catch (err) {
          console.error('Cloud hydration error:', err);
        }
      } else {
        const local = loadLocalWorkspace();
        setProfile(local.profile);
        setContacts(local.contacts);
        setJourneys(local.journeys);
        setFeedbackList(local.feedback);
        setSosLogs(local.sosLogs);
        setEmergencyAlerts(local.alerts || []);
      }
    });
    return unsub;
  }, []);

  // Geolocation Request / Watch
  const requestGps = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocation({
        lat: null,
        lng: null,
        label: 'GPS is not supported in this browser. Search any Karnataka location manually.',
        permission: 'unavailable',
        isSimulated: false,
        updatedAtIso: new Date().toISOString(),
        errorMessage: 'Geolocation API is unavailable in this browser.',
      });
      return;
    }

    setLocation((prev) => ({
      ...prev,
      permission: 'loading',
      label: 'Detecting your GPS location...',
      errorMessage: undefined,
    }));

    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        const rev = await reverseGeocode(latitude, longitude);
        setLocation({
          lat: latitude,
          lng: longitude,
          label: rev.label,
          permission: 'granted',
          isSimulated: false,
          updatedAtIso: new Date().toISOString(),
        });
      },
      (err) => {
        const denied = err.code === err.PERMISSION_DENIED;
        setLocation({
          lat: null,
          lng: null,
          label: denied
            ? 'Location permission denied. Search any Karnataka place manually.'
            : 'GPS signal unavailable. Search any Karnataka place manually.',
          permission: denied ? 'denied' : 'unavailable',
          isSimulated: false,
          updatedAtIso: new Date().toISOString(),
          errorMessage: err.message,
        });
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }, []);

  useEffect(() => {
    requestGps();
  }, [requestGps]);

  // Watch position while active journey is running
  useEffect(() => {
    if (!activeJourney || !navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        setLocation((prev) => ({
          ...prev,
          lat: latitude,
          lng: longitude,
          permission: 'granted',
          isSimulated: false,
          updatedAtIso: new Date().toISOString(),
        }));
      },
      () => {
        // Keep last known location without failing
      },
      { enableHighAccuracy: true, maximumAge: 10000 }
    );
    watchIdRef.current = id;
    return () => {
      navigator.geolocation.clearWatch(id);
      watchIdRef.current = null;
    };
  }, [activeJourney?.id]);

  // Periodic "ARE YOU SAFE?" timer during active journey
  useEffect(() => {
    if (!activeJourney) {
      setShowSafetyCheckModal(false);
      return;
    }
    const intervalMs = Math.max(1, profile.checkInIntervalMinutes) * 60 * 1000;
    const timer = window.setInterval(() => {
      setShowSafetyCheckModal(true);
      if (firebaseUser) {
        const lat = location.lat ?? activeJourney.lastLat ?? activeJourney.originLat;
        const lng = location.lng ?? activeJourney.lastLng ?? activeJourney.originLng;
        void createCloudJourneyEvent(firebaseUser.uid, {
          journeyId: activeJourney.id,
          eventType: 'checkin_prompted',
          lat,
          lng,
          alertId: '',
          details: 'Periodic safety check-in modal opened.',
        }).catch(() => {});
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [activeJourney?.id, profile.checkInIntervalMinutes, firebaseUser]);

  // Handlers
  const handleSignInGoogle = async () => {
    await signInWithPopup(auth, googleProvider);
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setActiveJourney(null);
  };

  const handleUpdateProfileDetails = async (details: { displayName: string; phone: string; city: string }) => {
    setProfile((prev) => ({ ...prev, ...details }));
    if (firebaseUser) {
      await updateCloudProfileDetails(firebaseUser.uid, details);
    }
  };

  const handleUpdateSettings = async (settings: {
    locationSharingConsent: boolean;
    audioEvidenceConsent: boolean;
    checkInIntervalMinutes: number;
    gracePeriodSeconds: number;
    testModeEnabled: boolean;
  }) => {
    setProfile((prev) => ({ ...prev, ...settings }));
    if (firebaseUser) {
      await updateCloudProfileSettings(firebaseUser.uid, settings);
    }
  };

  const handleCreateOrChangePin = async (pin: string) => {
    const { pinHash, pinSalt } = await createPinHash(pin);
    setProfile((prev) => ({ ...prev, pinHash, pinSalt }));
    if (firebaseUser) {
      await updateCloudProfilePin(firebaseUser.uid, pinHash, pinSalt);
    }
  };

  const handleVerifyPin = async (pin: string): Promise<boolean> => {
    return verifyPinHash(pin, profile.pinHash, profile.pinSalt);
  };

  const handleSaveContact = async (
    contactData: Omit<EmergencyContact, 'id' | 'ownerId'>,
    existingId?: string
  ) => {
    const phoneCheck = normalizePhoneToE164(contactData.phone);
    if (!phoneCheck.valid || !phoneCheck.e164) {
      throw new Error(phoneCheck.reason || 'Please enter a valid E.164 phone number.');
    }
    const normalizedContact = {
      ...contactData,
      phone: phoneCheck.e164,
      contactRole: contactData.isPrimary ? 'primary' : contactData.contactRole || 'other',
    };

    if (firebaseUser) {
      if (normalizedContact.isPrimary) {
        await Promise.all(
          contacts
            .filter((c) => c.isPrimary && c.id !== existingId)
            .map((c) =>
              saveCloudContact(
                firebaseUser.uid,
                {
                  ...c,
                  isPrimary: false,
                  contactRole: c.contactRole === 'primary' ? 'secondary' : c.contactRole || 'other',
                },
                c.id
              )
            )
        );
      }
      const saved = await saveCloudContact(firebaseUser.uid, normalizedContact, existingId);
      setContacts((prev) => {
        const cleaned = prev.map((c) =>
          normalizedContact.isPrimary
            ? {
                ...c,
                isPrimary: false,
                contactRole: c.contactRole === 'primary' ? ('secondary' as const) : c.contactRole,
              }
            : c
        );
        if (existingId) {
          return cleaned.map((c) => (c.id === existingId ? saved : c));
        }
        return [...cleaned, saved];
      });
    } else {
      const id = existingId || generateSafeId('ct');
      const saved: EmergencyContact = { id, ownerId: profile.uid, ...normalizedContact };
      setContacts((prev) => {
        const cleaned = prev.map((c) =>
          normalizedContact.isPrimary
            ? {
                ...c,
                isPrimary: false,
                contactRole: c.contactRole === 'primary' ? ('secondary' as const) : c.contactRole,
              }
            : c
        );
        if (existingId) {
          return cleaned.map((c) => (c.id === existingId ? saved : c));
        }
        return [...cleaned, saved];
      });
    }
  };

  const handleDeleteContact = async (id: string) => {
    if (firebaseUser) {
      await deleteCloudContact(firebaseUser.uid, id);
    }
    setContacts((prev) => prev.filter((c) => c.id !== id));
  };

  const handleSetPrimaryContact = async (id: string) => {
    const target = contacts.find((c) => c.id === id);
    if (!target) return;
    await handleSaveContact({ ...target, isPrimary: true, contactRole: 'primary' }, id);
  };

  const handleLogSos = useCallback(
    async (entry: Omit<SosLogItem, 'id' | 'createdAtIso'>) => {
      let id = generateSafeId('sos');
      if (firebaseUser) {
        id = await createCloudSosLog(firebaseUser.uid, entry);
      }
      const item: SosLogItem = {
        id,
        ...entry,
        createdAtIso: new Date().toISOString(),
      };
      setSosLogs((prev) => [item, ...prev]);
    },
    [firebaseUser]
  );

  // Central Emergency Communication Workflow (Manual SOS + Automatic Escalation + Test Mode)
  const dispatchEmergencyWorkflow = useCallback(
    async (
      source: 'manual_sos' | 'missed_checkin' | 'test_mode',
      options?: {
        idempotencyKey?: string;
        escalationKey?: string;
        selectedContactIds?: string[];
        customMessage?: string;
      }
    ): Promise<EmergencyAlertSummary> => {
      const idempotencyKey = options?.idempotencyKey || generateSafeId('idem');
      const isSimulation = profile.testModeEnabled || source === 'test_mode';
      const effectiveSource = profile.testModeEnabled ? 'test_mode' : source;
      const hasRealCoords =
        typeof location.lat === 'number' &&
        typeof location.lng === 'number' &&
        !(location.lat === 0 && location.lng === 0);
      const hasJourneyFallbackCoords =
        typeof activeJourney?.lastLat === 'number' &&
        typeof activeJourney?.lastLng === 'number' &&
        !(activeJourney.lastLat === 0 && activeJourney.lastLng === 0);
      const lat = hasRealCoords ? location.lat! : hasJourneyFallbackCoords ? activeJourney!.lastLat : 0;
      const lng = hasRealCoords ? location.lng! : hasJourneyFallbackCoords ? activeJourney!.lastLng : 0;
      const locSource = hasRealCoords
        ? 'gps'
        : hasJourneyFallbackCoords
        ? 'last_known'
        : 'unavailable';

      const selectedIdSet =
        options?.selectedContactIds && options.selectedContactIds.length > 0
          ? new Set(options.selectedContactIds)
          : null;
      const targetContacts = selectedIdSet
        ? contacts.filter((c) => selectedIdSet.has(c.id))
        : contacts;

      // When signed in and online, dispatch through authenticated Express Emergency API -> Firestore + Exotel
      if (firebaseUser && isOnline) {
        const idToken = await firebaseUser.getIdToken();
        const alertRes = await triggerServerEmergencyAlert({
          idToken,
          idempotencyKey,
          escalationKey: options?.escalationKey,
          triggerSource: effectiveSource,
          journeyId: activeJourney?.id || '',
          isSimulation,
          userName: profile.displayName,
          selectedContactIds: options?.selectedContactIds,
          customMessage: options?.customMessage,
          location: {
            lat: locSource === 'unavailable' ? null : lat,
            lng: locSource === 'unavailable' ? null : lng,
            label: location.label,
            source: locSource,
          },
        });
        setEmergencyAlerts((prev) => [
          alertRes,
          ...prev.filter((a) => a.alertId !== alertRes.alertId),
        ]);
        setActiveSosAlert(alertRes);
        await handleLogSos({
          journeyId: activeJourney?.id || '',
          triggerSource: effectiveSource,
          isSimulation: alertRes.isSimulation,
          lat,
          lng,
          deliveryStatus: alertRes.isSimulation
            ? 'simulated'
            : alertRes.fallbackRequired
            ? 'queued_offline'
            : 'handoff_opened',
          summary: `${
            alertRes.isSimulation ? 'Safe Test Simulation' : 'Emergency Alert'
          } (${alertRes.alertId}): ${alertRes.contacts.length} contact(s), status ${alertRes.alertStatus}.`,
        }).catch(() => {});
        return alertRes;
      }

      // Honest offline or local-preview fallback summary (never claims SMS was delivered!)
      const nowIso = new Date().toISOString();
      const alertId = generateSafeId('al_local');
      const reason =
        effectiveSource === 'missed_checkin'
          ? 'Unconfirmed periodic safety check (grace timer expired)'
          : isSimulation
          ? 'SAFE TEST MODE simulation'
          : 'Manual Emergency SOS activated';
      const messageBody =
        options?.customMessage?.trim() ||
        buildEmergencyMessage({
          userName: profile.displayName,
          lat: locSource === 'unavailable' ? null : lat,
          lng: locSource === 'unavailable' ? null : lng,
          timestampIso: nowIso,
          originLabel: activeJourney?.originLabel,
          destinationLabel: activeJourney?.destinationLabel,
          travelMode: activeJourney?.travelMode,
          reason,
        });

      const localReason = isSimulation
        ? 'Prepared safely in Test Mode (local preview)'
        : !isOnline
        ? 'Offline: automated SMS gateway unreachable — use native SMS fallback or phone dialler.'
        : 'Sign in with Google in Profile to send via server Exotel gateway — use WhatsApp, Messenger, SMS, or dialler.';

      const localContacts = targetContacts.map((c) => ({
        logId: generateSafeId('nl'),
        contactId: c.id,
        contactName: c.name,
        contactRole: (c.isPrimary ? 'primary' : c.contactRole || 'other') as 'primary' | 'secondary' | 'other',
        phoneE164: c.phone,
        channel: (isSimulation ? 'simulated' : 'native_sms_fallback') as 'simulated' | 'native_sms_fallback',
        provider: (isSimulation ? 'sakhi_simulator' : 'device_handoff') as 'sakhi_simulator' | 'device_handoff',
        providerMessageId: '',
        submissionStatus: (isSimulation ? 'simulated' : 'failed') as 'simulated' | 'failed',
        deliveryStatus: (isSimulation ? 'simulated' : 'failed') as 'simulated' | 'failed',
        detailedStatus: isSimulation ? 'SAFE_TEST_LOCAL' : 'OFFLINE_OR_UNAUTHENTICATED',
        errorMessage: isSimulation ? '' : localReason,
        attemptCount: 1,
        statusHistory: [
          {
            status: isSimulation ? 'simulated' : 'failed',
            detail: localReason,
            source: (isSimulation ? 'simulator' : 'fallback') as 'simulator' | 'fallback',
            timestampIso: nowIso,
          },
        ],
        updatedAtIso: nowIso,
      }));

      const fallbackAlert: EmergencyAlertSummary = {
        alertId,
        deduplicated: false,
        isSimulation,
        alertStatus: isSimulation ? 'simulated' : 'failed',
        triggerSource: effectiveSource,
        journeyId: activeJourney?.id || '',
        messageBody,
        locationUsed: {
          lat,
          lng,
          source: locSource,
          label: location.label,
        },
        exotelConfigured,
        missingExotelConfig: [],
        fallbackRequired: !isSimulation,
        contacts: localContacts,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      };

      setEmergencyAlerts((prev) => [fallbackAlert, ...prev]);
      setActiveSosAlert(fallbackAlert);
      await handleLogSos({
        journeyId: activeJourney?.id || '',
        triggerSource: effectiveSource,
        isSimulation,
        lat,
        lng,
        deliveryStatus: isSimulation ? 'simulated' : 'queued_offline',
        summary: localReason.slice(0, 300),
      }).catch(() => {});

      return fallbackAlert;
    },
    [profile, location, activeJourney, firebaseUser, isOnline, contacts, exotelConfigured, handleLogSos]
  );

  const handleRefreshAlertStatus = useCallback(
    async (alertId: string): Promise<EmergencyAlertSummary | null> => {
      if (!firebaseUser || !isOnline) return null;
      try {
        const idToken = await firebaseUser.getIdToken();
        const updated = await fetchEmergencyAlertStatus(alertId, idToken, true);
        setEmergencyAlerts((prev) =>
          prev.map((a) => (a.alertId === updated.alertId ? updated : a))
        );
        setActiveSosAlert((prev) => (prev?.alertId === updated.alertId ? updated : prev));
        return updated;
      } catch {
        return null;
      }
    },
    [firebaseUser, isOnline]
  );

  const handleRetryFailedAlert = useCallback(
    async (alertId: string): Promise<EmergencyAlertSummary | null> => {
      if (!firebaseUser || !isOnline) return null;
      try {
        const idToken = await firebaseUser.getIdToken();
        const updated = await retryEmergencyAlert(alertId, idToken);
        setEmergencyAlerts((prev) =>
          prev.map((a) => (a.alertId === updated.alertId ? updated : a))
        );
        setActiveSosAlert((prev) => (prev?.alertId === updated.alertId ? updated : prev));
        return updated;
      } catch {
        return null;
      }
    },
    [firebaseUser, isOnline]
  );

  const handleStartJourney = async (params: {
    origin: { lat: number; lng: number; label: string };
    destination: { lat: number; lng: number; label: string };
    travelMode: TravelMode;
    route: EvaluatedRoute;
    nearbyServices: NearbyService[];
    contact: EmergencyContact | null;
  }) => {
    const initialLat = location.lat ?? params.origin.lat;
    const initialLng = location.lng ?? params.origin.lng;

    const baseRecord: Omit<JourneyRecord, 'id' | 'ownerId'> = {
      originLabel: params.origin.label,
      destinationLabel: params.destination.label,
      originLat: params.origin.lat,
      originLng: params.origin.lng,
      destLat: params.destination.lat,
      destLng: params.destination.lng,
      travelMode: params.travelMode,
      selectedRouteId: params.route.id,
      routeClassification: params.route.classification,
      routeSafetyScore: params.route.safetyScore,
      distanceKm: params.route.distanceKm,
      durationMin: params.route.durationMin,
      status: 'active',
      emergencyContactName: params.contact?.name || '',
      emergencyContactPhone: params.contact?.phone || '',
      checkInsConfirmed: 0,
      checkInsUnconfirmed: 0,
      lastLat: initialLat,
      lastLng: initialLng,
      startedAtIso: new Date().toISOString(),
      routeCoordinates: params.route.coordinates,
      nearbyServices: params.nearbyServices,
    };

    let id = generateSafeId('jr');
    if (firebaseUser) {
      id = await createCloudJourney(firebaseUser.uid, baseRecord);
    }
    const created: JourneyRecord = {
      id,
      ownerId: firebaseUser ? firebaseUser.uid : profile.uid,
      ...baseRecord,
    };
    escalatedCheckCycleRef.current = null;
    setActiveJourney(created);
    setJourneys((prev) => [created, ...prev]);
    setCompletedJourneyForFeedback(null);
  };

  const handleRerouteActiveJourney = async (service: NearbyService) => {
    if (!activeJourney) return;
    const startLat = location.lat ?? activeJourney.lastLat ?? activeJourney.originLat;
    const startLng = location.lng ?? activeJourney.lastLng ?? activeJourney.originLng;
    const updated: JourneyRecord = {
      ...activeJourney,
      destinationLabel: service.name,
      destLat: service.lat,
      destLng: service.lng,
      routeClassification: 'GREEN',
      routeSafetyScore: 86,
      distanceKm: service.distanceKm,
      durationMin: Math.max(2, Math.round(service.distanceKm * 4)),
      routeCoordinates: [
        [startLat, startLng],
        [service.lat, service.lng],
      ],
    };
    setActiveJourney(updated);
    setActiveTab('journey');
    if (firebaseUser) {
      await updateCloudJourneyRoute(firebaseUser.uid, activeJourney.id, {
        selectedRouteId: 'reroute_safe_service',
        routeClassification: 'GREEN',
        routeSafetyScore: 86,
        distanceKm: service.distanceKm,
        durationMin: updated.durationMin,
      });
      await createCloudJourneyEvent(firebaseUser.uid, {
        journeyId: activeJourney.id,
        eventType: 'journey_rerouted',
        lat: startLat,
        lng: startLng,
        alertId: '',
        details: `Rerouted safely to ${service.name}`.slice(0, 300),
      }).catch(() => {});
    }
  };

  const handleCompleteJourney = async () => {
    if (!activeJourney) return;
    const finalLat = location.lat ?? activeJourney.lastLat ?? activeJourney.originLat;
    const finalLng = location.lng ?? activeJourney.lastLng ?? activeJourney.originLng;
    const finished: JourneyRecord = {
      ...activeJourney,
      status: 'completed',
      lastLat: finalLat,
      lastLng: finalLng,
    };
    if (firebaseUser) {
      await finalizeCloudJourney(firebaseUser.uid, activeJourney.id, 'completed', finalLat, finalLng);
      await createCloudJourneyEvent(firebaseUser.uid, {
        journeyId: activeJourney.id,
        eventType: 'journey_completed',
        lat: finalLat,
        lng: finalLng,
        alertId: '',
        details: 'Journey marked completed safely.',
      }).catch(() => {});
    }
    setActiveJourney(null);
    setShowSafetyCheckModal(false);
    setCompletedJourneyForFeedback(finished);
    setJourneys((prev) => prev.map((j) => (j.id === finished.id ? finished : j)));
  };

  const handleConfirmSafeCheck = async () => {
    setShowSafetyCheckModal(false);
    if (!activeJourney) return;
    const nextConfirmed = activeJourney.checkInsConfirmed + 1;
    const curLat = location.lat ?? activeJourney.lastLat ?? activeJourney.originLat;
    const curLng = location.lng ?? activeJourney.lastLng ?? activeJourney.originLng;
    const updated = {
      ...activeJourney,
      checkInsConfirmed: nextConfirmed,
      lastLat: curLat,
      lastLng: curLng,
    };
    setActiveJourney(updated);
    if (firebaseUser) {
      await updateCloudJourneyProgress(firebaseUser.uid, activeJourney.id, {
        lastLat: curLat,
        lastLng: curLng,
        checkInsConfirmed: nextConfirmed,
        checkInsUnconfirmed: activeJourney.checkInsUnconfirmed,
      });
      await createCloudJourneyEvent(firebaseUser.uid, {
        journeyId: activeJourney.id,
        eventType: 'checkin_confirmed',
        lat: curLat,
        lng: curLng,
        alertId: '',
        details: `Safety check-in #${nextConfirmed} confirmed by user.`,
      }).catch(() => {});
    }
  };

  const handleMissedSafetyCheckEscalation = async () => {
    setShowSafetyCheckModal(false);
    const nextUnconfirmed = activeJourney ? activeJourney.checkInsUnconfirmed + 1 : 1;
    const escKey = activeJourney ? `esc_${activeJourney.id}_${nextUnconfirmed}` : `esc_standalone_${Date.now()}`;

    // Prevent duplicate escalation for the same missed check-in cycle
    if (escalatedCheckCycleRef.current === escKey) {
      setSosModalSource(profile.testModeEnabled ? 'test_mode' : 'missed_checkin');
      return;
    }
    escalatedCheckCycleRef.current = escKey;

    if (activeJourney) {
      const curLat = location.lat ?? activeJourney.lastLat ?? activeJourney.originLat;
      const curLng = location.lng ?? activeJourney.lastLng ?? activeJourney.originLng;
      setActiveJourney({
        ...activeJourney,
        checkInsUnconfirmed: nextUnconfirmed,
        lastLat: curLat,
        lastLng: curLng,
      });
      if (firebaseUser) {
        await updateCloudJourneyProgress(firebaseUser.uid, activeJourney.id, {
          lastLat: curLat,
          lastLng: curLng,
          checkInsConfirmed: activeJourney.checkInsConfirmed,
          checkInsUnconfirmed: nextUnconfirmed,
        }).catch(() => {});
        await createCloudJourneyEvent(firebaseUser.uid, {
          journeyId: activeJourney.id,
          eventType: 'checkin_missed',
          lat: curLat,
          lng: curLng,
          alertId: '',
          details: `Unconfirmed periodic safety check #${nextUnconfirmed}; auto-escalation triggered.`,
        }).catch(() => {});
      }
    }

    const triggerSrc = profile.testModeEnabled ? 'test_mode' : 'missed_checkin';
    setSosModalSource(triggerSrc);
    try {
      await dispatchEmergencyWorkflow(triggerSrc, {
        idempotencyKey: `idem_${escKey}`,
        escalationKey: escKey,
      });
    } catch {
      // SosModal still opens with native fallback & calling ready
    }
  };

  const handleSubmitFeedback = async (fb: Omit<JourneyFeedbackItem, 'id' | 'createdAtIso'>) => {
    let id = generateSafeId('fb');
    if (firebaseUser) {
      id = await createCloudFeedback(firebaseUser.uid, fb);
    }
    const saved: JourneyFeedbackItem = {
      id,
      ...fb,
      createdAtIso: new Date().toISOString(),
    };
    setFeedbackList((prev) => [saved, ...prev]);
  };

  const handleSimulateLocationStep = (lat: number, lng: number) => {
    setLocation((prev) => ({
      ...prev,
      lat,
      lng,
      label: `Simulated Route Step (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      isSimulated: true,
      updatedAtIso: new Date().toISOString(),
    }));
  };

  const openManualSosModal = () => {
    // Manual SOS never waits for check-in timers and never requires PIN
    setActiveSosAlert(null);
    setSosModalSource(profile.testModeEnabled ? 'test_mode' : 'manual_sos');
  };

  const primaryContact = useMemo(
    () => contacts.find((c) => c.isPrimary) || contacts[0] || null,
    [contacts]
  );

  const navItems: Array<{ id: AppTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'explore', label: 'Explore', icon: Compass },
    { id: 'journey', label: 'Journey', icon: Navigation },
    { id: 'safety', label: 'Safety', icon: Shield },
    { id: 'profile', label: 'Profile', icon: User },
  ];

  if (!authReady) {
    return (
      <div className="min-h-dvh bg-[#FFF8F2] flex items-center justify-center p-6 text-sm text-[#817780]">
        Preparing SAKHI...
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-[#FFF8F2] text-[#514650] flex flex-col">
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Compact 3-Zone Top Header */}
      <header className="sticky top-0 z-30 h-14 pt-[env(safe-area-inset-top)] bg-white/95 backdrop-blur-md border-b border-[#F8DDE5]">
        <div className="max-w-6xl mx-auto h-full px-3.5 sm:px-6 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="font-display text-xl font-bold tracking-tight text-[#514650] whitespace-nowrap shrink-0"
          >
            SAKHI
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#817780]">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  if (item.id === 'explore') setExploreSubView('menu');
                }}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors ${
                  activeTab === item.id
                    ? 'text-[#514650] border-b-2 border-[#E9A9BC]'
                    : 'hover:text-[#514650]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={openManualSosModal}
              className="min-h-[38px] px-4 rounded-xl bg-[#E85D68] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:brightness-95"
            >
              <AlertOctagon className="w-3.5 h-3.5" />
              SOS
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Canvas */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-3.5 sm:px-6 pt-5 sm:pt-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-10">
        {activeTab === 'home' && (
          <HomeScreen
            userName={profile.displayName}
            location={location}
            isOnline={isOnline}
            activeJourney={activeJourney}
            contacts={contacts}
            hasJourneyPin={Boolean(profile.pinHash)}
            onRequestGps={requestGps}
            onNavigateTab={setActiveTab}
            onOpenExploreView={(view) => {
              setExploreSubView(view);
              setActiveTab('explore');
            }}
            onOpenSos={openManualSosModal}
          />
        )}

        {activeTab === 'explore' && (
          <ExploreScreen
            subView={exploreSubView}
            onChangeSubView={setExploreSubView}
            location={location}
            activeJourney={activeJourney}
            onRequestGps={requestGps}
            onOpenSos={openManualSosModal}
          />
        )}

        {activeTab === 'journey' && (
          <JourneyScreen
            userName={profile.displayName}
            location={location}
            isOnline={isOnline}
            contacts={contacts}
            hasJourneyPin={Boolean(profile.pinHash)}
            locationSharingConsent={profile.locationSharingConsent}
            checkInIntervalMinutes={profile.checkInIntervalMinutes}
            activeJourney={activeJourney}
            latestAlert={emergencyAlerts[0] || null}
            completedJourneyForFeedback={completedJourneyForFeedback}
            existingFeedback={feedbackList}
            onRequestGps={requestGps}
            onSimulateLocationStep={handleSimulateLocationStep}
            onCreatePin={handleCreateOrChangePin}
            onVerifyPin={handleVerifyPin}
            onStartJourney={handleStartJourney}
            onRerouteActiveJourney={handleRerouteActiveJourney}
            onCompleteJourney={handleCompleteJourney}
            onTriggerSafetyCheckNow={() => setShowSafetyCheckModal(true)}
            onSubmitFeedback={handleSubmitFeedback}
            onDismissFeedback={() => setCompletedJourneyForFeedback(null)}
            onOpenSos={openManualSosModal}
          />
        )}

        {activeTab === 'safety' && (
          <SafetyScreen
            location={location}
            contacts={contacts}
            sosLogs={sosLogs}
            emergencyAlerts={emergencyAlerts}
            activeJourney={activeJourney}
            testModeEnabled={profile.testModeEnabled}
            onRequestGps={requestGps}
            onSaveContact={handleSaveContact}
            onDeleteContact={handleDeleteContact}
            onSetPrimaryContact={handleSetPrimaryContact}
            onRerouteToService={handleRerouteActiveJourney}
            onOpenSos={openManualSosModal}
          />
        )}

        {activeTab === 'profile' && (
          <ProfileScreen
            profile={profile}
            isCloudAuthenticated={Boolean(firebaseUser)}
            location={location}
            journeys={journeys}
            onSignInGoogle={handleSignInGoogle}
            onSignOut={handleSignOut}
            onUpdateProfileDetails={handleUpdateProfileDetails}
            onUpdateSettings={handleUpdateSettings}
            onCreateOrChangePin={handleCreateOrChangePin}
            onRequestGps={requestGps}
          />
        )}
      </main>

      {/* Mobile 5-Tab Bottom Navigation Bar */}
      <nav
        aria-label="Primary Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-[calc(4rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] bg-white/95 backdrop-blur-md border-t border-[#F8DDE5] grid grid-cols-5 items-center"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveTab(item.id);
                if (item.id === 'explore') setExploreSubView('menu');
              }}
              className={`h-full flex flex-col items-center justify-center gap-0.5 transition-colors ${
                isActive ? 'text-[#514650] font-semibold' : 'text-[#817780]'
              }`}
            >
              <Icon className={`w-5 h-5 ${isActive ? 'text-[#E85D68]' : ''}`} />
              <span className="text-[10px] leading-none">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Periodic Safety Check Modal */}
      {showSafetyCheckModal && activeJourney && (
        <SafetyCheckModal
          gracePeriodSeconds={profile.gracePeriodSeconds}
          onConfirmSafe={handleConfirmSafeCheck}
          onNeedHelpNow={() => {
            setShowSafetyCheckModal(false);
            openManualSosModal();
          }}
          onGraceEscalation={handleMissedSafetyCheckEscalation}
        />
      )}

      {/* Persistent Emergency SOS Modal */}
      {sosModalSource && (
        <SosModal
          userName={profile.displayName}
          location={location}
          activeJourney={activeJourney}
          contacts={contacts}
          primaryContact={primaryContact}
          testModeEnabled={profile.testModeEnabled}
          audioConsent={profile.audioEvidenceConsent}
          isOnline={isOnline}
          isCloudAuthenticated={Boolean(firebaseUser)}
          exotelConfigured={exotelConfigured}
          triggerSource={sosModalSource}
          initialAlert={activeSosAlert}
          onDispatchEmergencyAlert={(src, opts) => dispatchEmergencyWorkflow(src, opts)}
          onRefreshAlertStatus={handleRefreshAlertStatus}
          onRetryFailedAlert={handleRetryFailedAlert}
          onLogSos={handleLogSos}
          onViewNearbyServices={() => {
            setExploreSubView('menu');
            setActiveTab('explore');
          }}
          onClose={() => {
            setSosModalSource(null);
            setActiveSosAlert(null);
          }}
        />
      )}
    </div>
  );
}

export default function App() {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  return (
    <ErrorBoundary>
      <APIProvider
        apiKey={apiKey}
        language="en"
        region="IN"
        libraries={['places', 'routes']}
      >
        <SakhiAppShell />
      </APIProvider>
    </ErrorBoundary>
  );
}
