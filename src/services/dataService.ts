import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { generateSafeId } from './crypto';
import { normalizeMessengerHandle, normalizePhoneToE164 } from './emergencyService';
import type {
  ContactRole,
  EmergencyAlertSummary,
  EmergencyContact,
  JourneyEventItem,
  JourneyFeedbackItem,
  JourneyRecord,
  SosLogItem,
  UserProfile,
} from '../types/sakhi';

const LOCAL_STORAGE_KEY = 'sakhi_local_workspace_v1';

interface LocalWorkspaceData {
  profile: UserProfile;
  contacts: EmergencyContact[];
  journeys: JourneyRecord[];
  feedback: JourneyFeedbackItem[];
  sosLogs: SosLogItem[];
  alerts?: EmergencyAlertSummary[];
  journeyEvents?: JourneyEventItem[];
}

const DEFAULT_LOCAL_PROFILE: UserProfile = {
  uid: 'local_preview_user',
  displayName: 'Ananya',
  email: 'preview@sakhi.local',
  phone: '',
  city: 'Bengaluru',
  pinHash: '',
  pinSalt: '',
  locationSharingConsent: true,
  audioEvidenceConsent: false,
  checkInIntervalMinutes: 5,
  gracePeriodSeconds: 30,
  testModeEnabled: true,
};

export function loadLocalWorkspace(): LocalWorkspaceData {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalWorkspaceData>;
      return {
        profile: { ...DEFAULT_LOCAL_PROFILE, ...(parsed.profile ?? {}) },
        contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
        journeys: Array.isArray(parsed.journeys) ? parsed.journeys : [],
        feedback: Array.isArray(parsed.feedback) ? parsed.feedback : [],
        sosLogs: Array.isArray(parsed.sosLogs) ? parsed.sosLogs : [],
        alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
        journeyEvents: Array.isArray(parsed.journeyEvents) ? parsed.journeyEvents : [],
      };
    }
  } catch {
    // Ignore corrupted storage
  }
  return {
    profile: DEFAULT_LOCAL_PROFILE,
    contacts: [
      {
        id: 'demo_contact_1',
        ownerId: 'local_preview_user',
        name: 'Meera (Sister · Demo)',
        relationship: 'Sister',
        phone: '+919876500001',
        contactRole: 'primary',
        isPrimary: true,
        isTestContact: true,
      },
    ],
    journeys: [],
    feedback: [],
    sosLogs: [],
    alerts: [],
    journeyEvents: [],
  };
}

export function saveLocalWorkspace(data: LocalWorkspaceData): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

// --- Firestore Cloud Operations ---
export async function ensureCloudUserProfile(params: {
  uid: string;
  displayName: string;
  email: string;
}): Promise<UserProfile> {
  const path = `users/${params.uid}`;
  try {
    const ref = doc(db, 'users', params.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const d = snap.data();
      return {
        uid: String(d.uid),
        displayName: String(d.displayName || params.displayName).slice(0, 80),
        email: String(d.email || params.email).slice(0, 120),
        phone: String(d.phone || '').slice(0, 20),
        city: String(d.city || 'Bengaluru').slice(0, 80),
        pinHash: String(d.pinHash || ''),
        pinSalt: String(d.pinSalt || ''),
        locationSharingConsent: Boolean(d.locationSharingConsent),
        audioEvidenceConsent: Boolean(d.audioEvidenceConsent),
        checkInIntervalMinutes: Number(d.checkInIntervalMinutes) || 5,
        gracePeriodSeconds: Number(d.gracePeriodSeconds) || 30,
        testModeEnabled: d.testModeEnabled !== undefined ? Boolean(d.testModeEnabled) : true,
      };
    }

    const newProfile = {
      uid: params.uid,
      displayName: (params.displayName || 'Sakhi Member').slice(0, 80),
      email: (params.email || 'user@sakhi.app').slice(0, 120),
      phone: '',
      city: 'Bengaluru',
      pinHash: '',
      pinSalt: '',
      locationSharingConsent: true,
      audioEvidenceConsent: false,
      checkInIntervalMinutes: 5,
      gracePeriodSeconds: 30,
      testModeEnabled: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, newProfile);
    return {
      uid: newProfile.uid,
      displayName: newProfile.displayName,
      email: newProfile.email,
      phone: newProfile.phone,
      city: newProfile.city,
      pinHash: newProfile.pinHash,
      pinSalt: newProfile.pinSalt,
      locationSharingConsent: newProfile.locationSharingConsent,
      audioEvidenceConsent: newProfile.audioEvidenceConsent,
      checkInIntervalMinutes: newProfile.checkInIntervalMinutes,
      gracePeriodSeconds: newProfile.gracePeriodSeconds,
      testModeEnabled: newProfile.testModeEnabled,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateCloudProfileDetails(
  uid: string,
  details: { displayName: string; phone: string; city: string }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: details.displayName.trim().slice(0, 80) || 'Sakhi Member',
      phone: details.phone.trim().slice(0, 20),
      city: details.city.trim().slice(0, 80),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateCloudProfilePin(
  uid: string,
  pinHash: string,
  pinSalt: string
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      pinHash: pinHash.slice(0, 128),
      pinSalt: pinSalt.slice(0, 64),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateCloudProfileSettings(
  uid: string,
  settings: {
    locationSharingConsent: boolean;
    audioEvidenceConsent: boolean;
    checkInIntervalMinutes: number;
    gracePeriodSeconds: number;
    testModeEnabled: boolean;
  }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      locationSharingConsent: settings.locationSharingConsent,
      audioEvidenceConsent: settings.audioEvidenceConsent,
      checkInIntervalMinutes: Math.max(1, Math.min(60, Math.round(settings.checkInIntervalMinutes))),
      gracePeriodSeconds: Math.max(10, Math.min(120, Math.round(settings.gracePeriodSeconds))),
      testModeEnabled: settings.testModeEnabled,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function mapJourneyDoc(id: string, data: Record<string, unknown>): JourneyRecord {
  const startedAtVal = data.startedAt as { toDate?: () => Date } | string | undefined;
  const startedAtIso =
    typeof startedAtVal === 'object' && startedAtVal?.toDate
      ? startedAtVal.toDate().toISOString()
      : typeof startedAtVal === 'string'
      ? startedAtVal
      : new Date().toISOString();

  return {
    id,
    ownerId: String(data.ownerId),
    originLabel: String(data.originLabel),
    destinationLabel: String(data.destinationLabel),
    originLat: Number(data.originLat),
    originLng: Number(data.originLng),
    destLat: Number(data.destLat),
    destLng: Number(data.destLng),
    travelMode: data.travelMode as JourneyRecord['travelMode'],
    selectedRouteId: String(data.selectedRouteId),
    routeClassification: data.routeClassification as JourneyRecord['routeClassification'],
    routeSafetyScore: Number(data.routeSafetyScore),
    distanceKm: Number(data.distanceKm),
    durationMin: Number(data.durationMin),
    status: data.status as JourneyRecord['status'],
    emergencyContactName: String(data.emergencyContactName || ''),
    emergencyContactPhone: String(data.emergencyContactPhone || ''),
    checkInsConfirmed: Number(data.checkInsConfirmed || 0),
    checkInsUnconfirmed: Number(data.checkInsUnconfirmed || 0),
    lastLat: Number(data.lastLat),
    lastLng: Number(data.lastLng),
    startedAtIso,
    routeCoordinates: [
      [Number(data.originLat), Number(data.originLng)],
      [Number(data.destLat), Number(data.destLng)],
    ],
    nearbyServices: [],
  };
}

export async function loadCloudCollections(uid: string): Promise<{
  contacts: EmergencyContact[];
  journeys: JourneyRecord[];
  feedback: JourneyFeedbackItem[];
  sosLogs: SosLogItem[];
  alerts: EmergencyAlertSummary[];
  journeyEvents: JourneyEventItem[];
}> {
  try {
    const legacyContactsQ = query(
      collection(db, 'users', uid, 'contacts'),
      where('ownerId', '==', uid),
      limit(20)
    );
    const topContactsQ = query(
      collection(db, 'emergencyContacts'),
      where('ownerId', '==', uid),
      limit(20)
    );
    const legacyJourneysQ = query(
      collection(db, 'users', uid, 'journeys'),
      where('ownerId', '==', uid),
      orderBy('startedAt', 'desc'),
      limit(20)
    );
    const topJourneysQ = query(
      collection(db, 'journeys'),
      where('ownerId', '==', uid),
      limit(20)
    );
    const feedbackQ = query(
      collection(db, 'users', uid, 'feedback'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(20)
    );
    const sosQ = query(
      collection(db, 'users', uid, 'sosLogs'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(20)
    );
    const alertsQ = query(
      collection(db, 'emergencyAlerts'),
      where('ownerId', '==', uid),
      limit(20)
    );
    const notifLogsQ = query(
      collection(db, 'notificationLogs'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const eventsQ = query(
      collection(db, 'journeyEvents'),
      where('ownerId', '==', uid),
      limit(30)
    );

    const [
      legacyContactsSnap,
      topContactsSnap,
      legacyJourneysSnap,
      topJourneysSnap,
      feedbackSnap,
      sosSnap,
      alertsSnap,
      notifLogsSnap,
      eventsSnap,
    ] = await Promise.all([
      getDocs(legacyContactsQ).catch((e) =>
        handleFirestoreError(e, OperationType.LIST, `users/${uid}/contacts`)
      ),
      getDocs(topContactsQ).catch(() => null),
      getDocs(legacyJourneysQ).catch((e) =>
        handleFirestoreError(e, OperationType.LIST, `users/${uid}/journeys`)
      ),
      getDocs(topJourneysQ).catch(() => null),
      getDocs(feedbackQ).catch((e) =>
        handleFirestoreError(e, OperationType.LIST, `users/${uid}/feedback`)
      ),
      getDocs(sosQ).catch((e) =>
        handleFirestoreError(e, OperationType.LIST, `users/${uid}/sosLogs`)
      ),
      getDocs(alertsQ).catch(() => null),
      getDocs(notifLogsQ).catch(() => null),
      getDocs(eventsQ).catch(() => null),
    ]);

    const contactMap = new Map<string, EmergencyContact>();
    for (const d of legacyContactsSnap.docs) {
      const data = d.data();
      const isPrimary = Boolean(data.isPrimary);
      contactMap.set(d.id, {
        id: d.id,
        ownerId: String(data.ownerId),
        name: String(data.name),
        relationship: String(data.relationship),
        phone: String(data.phone),
        contactRole: isPrimary ? 'primary' : 'other',
        isPrimary,
        isTestContact: false,
      });
    }
    if (topContactsSnap) {
      for (const d of topContactsSnap.docs) {
        const data = d.data();
        const isPrimary = Boolean(data.isPrimary);
        const role = (data.contactRole as ContactRole) || (isPrimary ? 'primary' : 'other');
        contactMap.set(d.id, {
          id: d.id,
          ownerId: String(data.ownerId),
          name: String(data.name),
          relationship: String(data.relationship),
          phone: String(data.phone),
          contactRole: role,
          isPrimary,
          isTestContact: Boolean(data.isTestContact),
          messengerHandle: (() => {
            const check = normalizeMessengerHandle(String(data.messengerHandle || ''));
            return check.valid && check.handle ? check.handle : undefined;
          })(),
        });
      }
    }
    const roleRank = { primary: 0, secondary: 1, other: 2 };
    const contacts = Array.from(contactMap.values()).sort(
      (a, b) => roleRank[a.contactRole || 'other'] - roleRank[b.contactRole || 'other']
    );

    const journeyMap = new Map<string, JourneyRecord>();
    for (const d of legacyJourneysSnap.docs) {
      journeyMap.set(d.id, mapJourneyDoc(d.id, d.data()));
    }
    if (topJourneysSnap) {
      for (const d of topJourneysSnap.docs) {
        journeyMap.set(d.id, mapJourneyDoc(d.id, d.data()));
      }
    }
    const journeys = Array.from(journeyMap.values()).sort((a, b) =>
      b.startedAtIso.localeCompare(a.startedAtIso)
    );

    const feedback: JourneyFeedbackItem[] = feedbackSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        journeyId: String(data.journeyId),
        overallRating: Number(data.overallRating),
        routeAccuracy: Number(data.routeAccuracy),
        streetLighting: Number(data.streetLighting),
        publicActivity: Number(data.publicActivity),
        uncomfortableExperience: Boolean(data.uncomfortableExperience),
        notes: String(data.notes || ''),
        routeAreaKey: String(data.routeAreaKey || ''),
        createdAtIso: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
      };
    });

    const sosLogs: SosLogItem[] = sosSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        journeyId: String(data.journeyId || ''),
        triggerSource: data.triggerSource,
        isSimulation: Boolean(data.isSimulation),
        lat: Number(data.lat),
        lng: Number(data.lng),
        deliveryStatus: data.deliveryStatus,
        summary: String(data.summary),
        createdAtIso: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
      };
    });

    const logsByAlert = new Map<string, EmergencyAlertSummary['contacts']>();
    if (notifLogsSnap) {
      for (const d of notifLogsSnap.docs) {
        const data = d.data();
        const alertId = String(data.alertId || '');
        const list = logsByAlert.get(alertId) || [];
        list.push({
          logId: d.id,
          contactId: String(data.contactId || ''),
          contactName: String(data.contactName || ''),
          contactRole: (data.contactRole as ContactRole) || 'other',
          phoneE164: String(data.phoneE164 || ''),
          channel: data.channel,
          provider: data.provider,
          providerMessageId: String(data.providerMessageId || ''),
          submissionStatus: data.submissionStatus,
          deliveryStatus: data.deliveryStatus,
          detailedStatus: String(data.detailedStatus || ''),
          errorMessage: String(data.errorMessage || ''),
          attemptCount: Number(data.attemptCount || 0),
          statusHistory: Array.isArray(data.statusHistory) ? data.statusHistory : [],
          updatedAtIso: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
        });
        logsByAlert.set(alertId, list);
      }
    }

    const alerts: EmergencyAlertSummary[] = alertsSnap
      ? alertsSnap.docs
          .map((d) => {
            const data = d.data();
            const createdAtIso = data.createdAt?.toDate
              ? data.createdAt.toDate().toISOString()
              : new Date().toISOString();
            const updatedAtIso = data.updatedAt?.toDate
              ? data.updatedAt.toDate().toISOString()
              : createdAtIso;
            const contactsForAlert = logsByAlert.get(d.id) || [];
            return {
              alertId: d.id,
              deduplicated: false,
              isSimulation: Boolean(data.isSimulation),
              alertStatus: data.status,
              triggerSource: data.triggerSource,
              journeyId: String(data.journeyId || ''),
              messageBody: String(data.messageBody || ''),
              locationUsed: {
                lat: Number(data.lat || 0),
                lng: Number(data.lng || 0),
                source: data.locationSource || 'unavailable',
                label: String(data.locationLabel || ''),
              },
              exotelConfigured: true,
              missingExotelConfig: [],
              fallbackRequired:
                !data.isSimulation &&
                contactsForAlert.some((c) => c.deliveryStatus === 'failed'),
              contacts: contactsForAlert,
              createdAtIso,
              updatedAtIso,
            };
          })
          .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
      : [];

    const journeyEvents: JourneyEventItem[] = eventsSnap
      ? eventsSnap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
              ownerId: String(data.ownerId),
              journeyId: String(data.journeyId || ''),
              eventType: data.eventType,
              lat: Number(data.lat || 0),
              lng: Number(data.lng || 0),
              alertId: String(data.alertId || ''),
              details: String(data.details || ''),
              createdAtIso: data.createdAt?.toDate
                ? data.createdAt.toDate().toISOString()
                : new Date().toISOString(),
            };
          })
          .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
      : [];

    return { contacts, journeys, feedback, sosLogs, alerts, journeyEvents };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}`);
  }
}

export async function saveCloudContact(
  uid: string,
  contact: Omit<EmergencyContact, 'id' | 'ownerId'>,
  existingId?: string
): Promise<EmergencyContact> {
  const id = existingId || generateSafeId('ct');
  const path = `emergencyContacts/${id}`;
  const phoneCheck = normalizePhoneToE164(contact.phone);
  if (!phoneCheck.valid || !phoneCheck.e164) {
    throw new Error(phoneCheck.reason || 'Please enter a valid E.164 phone number.');
  }

  const contactRole: ContactRole = contact.isPrimary
    ? 'primary'
    : contact.contactRole === 'secondary'
    ? 'secondary'
    : 'other';

  const messengerCheck = normalizeMessengerHandle(contact.messengerHandle || '');
  if (contact.messengerHandle?.trim() && !messengerCheck.valid) {
    throw new Error(messengerCheck.reason || 'Please enter a valid Messenger handle.');
  }
  const cleanMessengerHandle = messengerCheck.valid ? messengerCheck.handle : '';

  const clean = {
    ownerId: uid,
    name: contact.name.trim().slice(0, 80),
    relationship: contact.relationship.trim().slice(0, 40) || 'Trusted Contact',
    phone: phoneCheck.e164,
    contactRole,
    isPrimary: contactRole === 'primary',
    isTestContact: Boolean(contact.isTestContact),
    messengerHandle: cleanMessengerHandle,
  };

  try {
    await runTransaction(db, async (tx) => {
      const legacyRef = doc(db, 'users', uid, 'contacts', id);
      const topRef = doc(db, 'emergencyContacts', id);
      const [legacySnap, topSnap] = await Promise.all([tx.get(legacyRef), tx.get(topRef)]);

      if (legacySnap.exists()) {
        tx.update(legacyRef, {
          name: clean.name,
          relationship: clean.relationship,
          phone: clean.phone,
          isPrimary: clean.isPrimary,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(legacyRef, {
          ownerId: clean.ownerId,
          name: clean.name,
          relationship: clean.relationship,
          phone: clean.phone,
          isPrimary: clean.isPrimary,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (topSnap.exists()) {
        tx.update(topRef, {
          name: clean.name,
          relationship: clean.relationship,
          phone: clean.phone,
          contactRole: clean.contactRole,
          isPrimary: clean.isPrimary,
          isTestContact: clean.isTestContact,
          messengerHandle: clean.messengerHandle,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(topRef, {
          ...clean,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });

    return {
      id,
      ...clean,
      messengerHandle: cleanMessengerHandle || undefined,
    };
  } catch (error) {
    handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteCloudContact(uid: string, contactId: string): Promise<void> {
  const path = `emergencyContacts/${contactId}`;
  try {
    await Promise.all([
      deleteDoc(doc(db, 'users', uid, 'contacts', contactId)).catch(() => {}),
      deleteDoc(doc(db, 'emergencyContacts', contactId)).catch(() => {}),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createCloudJourney(
  uid: string,
  journey: Omit<JourneyRecord, 'id' | 'ownerId'>
): Promise<string> {
  const id = generateSafeId('jr');
  const path = `journeys/${id}`;
  const payload = {
    ownerId: uid,
    originLabel: journey.originLabel.slice(0, 160),
    destinationLabel: journey.destinationLabel.slice(0, 160),
    originLat: journey.originLat,
    originLng: journey.originLng,
    destLat: journey.destLat,
    destLng: journey.destLng,
    travelMode: journey.travelMode,
    selectedRouteId: journey.selectedRouteId.slice(0, 64),
    routeClassification: journey.routeClassification,
    routeSafetyScore: journey.routeSafetyScore,
    distanceKm: journey.distanceKm,
    durationMin: Math.max(1, Math.round(journey.durationMin)),
    status: 'active',
    emergencyContactName: journey.emergencyContactName.slice(0, 80),
    emergencyContactPhone: journey.emergencyContactPhone.slice(0, 20),
    checkInsConfirmed: journey.checkInsConfirmed,
    checkInsUnconfirmed: journey.checkInsUnconfirmed,
    lastLat: journey.lastLat,
    lastLng: journey.lastLng,
    startedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      tx.set(doc(db, 'users', uid, 'journeys', id), payload);
      tx.set(doc(db, 'journeys', id), payload);
      tx.set(doc(db, 'journeyEvents', generateSafeId('ev')), {
        ownerId: uid,
        journeyId: id,
        eventType: 'journey_started',
        lat: journey.lastLat,
        lng: journey.lastLng,
        alertId: '',
        details: `Started ${journey.travelMode} journey to ${journey.destinationLabel}`.slice(0, 300),
        createdAt: serverTimestamp(),
      });
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createCloudJourneyEvent(
  uid: string,
  event: Omit<JourneyEventItem, 'id' | 'ownerId' | 'createdAtIso'>
): Promise<string> {
  const id = generateSafeId('ev');
  const path = `journeyEvents/${id}`;
  try {
    await setDoc(doc(db, 'journeyEvents', id), {
      ownerId: uid,
      journeyId: event.journeyId.slice(0, 128),
      eventType: event.eventType,
      lat: event.lat,
      lng: event.lng,
      alertId: event.alertId.slice(0, 128),
      details: event.details.slice(0, 300) || event.eventType,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudJourneyProgress(
  uid: string,
  journeyId: string,
  patch: {
    lastLat: number;
    lastLng: number;
    checkInsConfirmed: number;
    checkInsUnconfirmed: number;
  }
): Promise<void> {
  const path = `users/${uid}/journeys/${journeyId}`;
  const updatePayload = {
    lastLat: patch.lastLat,
    lastLng: patch.lastLng,
    checkInsConfirmed: patch.checkInsConfirmed,
    checkInsUnconfirmed: patch.checkInsUnconfirmed,
    updatedAt: serverTimestamp(),
  };
  try {
    await Promise.all([
      updateDoc(doc(db, 'users', uid, 'journeys', journeyId), updatePayload).catch(() => {}),
      updateDoc(doc(db, 'journeys', journeyId), updatePayload).catch(() => {}),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateCloudJourneyRoute(
  uid: string,
  journeyId: string,
  patch: {
    selectedRouteId: string;
    routeClassification: 'GREEN' | 'ORANGE' | 'RED';
    routeSafetyScore: number;
    distanceKm: number;
    durationMin: number;
  }
): Promise<void> {
  const path = `users/${uid}/journeys/${journeyId}`;
  const updatePayload = {
    selectedRouteId: patch.selectedRouteId.slice(0, 64),
    routeClassification: patch.routeClassification,
    routeSafetyScore: patch.routeSafetyScore,
    distanceKm: patch.distanceKm,
    durationMin: Math.max(1, Math.round(patch.durationMin)),
    updatedAt: serverTimestamp(),
  };
  try {
    await Promise.all([
      updateDoc(doc(db, 'users', uid, 'journeys', journeyId), updatePayload).catch(() => {}),
      updateDoc(doc(db, 'journeys', journeyId), updatePayload).catch(() => {}),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function finalizeCloudJourney(
  uid: string,
  journeyId: string,
  status: 'completed' | 'sos_triggered' | 'cancelled',
  lastLat: number,
  lastLng: number
): Promise<void> {
  const path = `users/${uid}/journeys/${journeyId}`;
  const updatePayload = {
    status,
    lastLat,
    lastLng,
    updatedAt: serverTimestamp(),
  };
  try {
    await Promise.all([
      updateDoc(doc(db, 'users', uid, 'journeys', journeyId), updatePayload).catch(() => {}),
      updateDoc(doc(db, 'journeys', journeyId), updatePayload).catch(() => {}),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createCloudFeedback(
  uid: string,
  fb: Omit<JourneyFeedbackItem, 'id' | 'createdAtIso'>
): Promise<string> {
  const id = generateSafeId('fb');
  const path = `users/${uid}/feedback/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'feedback', id), {
      ownerId: uid,
      journeyId: fb.journeyId,
      overallRating: fb.overallRating,
      routeAccuracy: fb.routeAccuracy,
      streetLighting: fb.streetLighting,
      publicActivity: fb.publicActivity,
      uncomfortableExperience: fb.uncomfortableExperience,
      notes: fb.notes.slice(0, 500),
      routeAreaKey: fb.routeAreaKey.slice(0, 120),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createCloudSosLog(
  uid: string,
  log: Omit<SosLogItem, 'id' | 'createdAtIso'>
): Promise<string> {
  const id = generateSafeId('sos');
  const path = `users/${uid}/sosLogs/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'sosLogs', id), {
      ownerId: uid,
      journeyId: log.journeyId.slice(0, 128),
      triggerSource: log.triggerSource,
      isSimulation: log.isSimulation,
      lat: log.lat,
      lng: log.lng,
      deliveryStatus: log.deliveryStatus,
      summary: log.summary.slice(0, 300),
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
