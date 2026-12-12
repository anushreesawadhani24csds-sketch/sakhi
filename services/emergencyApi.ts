import crypto from 'node:crypto';
import express from 'express';
import {
  buildEmergencySmsBody,
  getDeliveryStatus,
  getExotelConfig,
  maskPhoneNumber,
  processDeliveryCallback,
  sendEmergencySMS,
  validatePhoneNumber,
} from './smsService.ts';
import {
  firestoreCommitWrites,
  firestoreGetDocument,
  firestoreQueryAlertLogs,
  firestoreQueryOwnedDocs,
  verifyFirebaseIdToken,
  type CommitWriteItem,
  type VerifiedFirebaseUser,
} from './firebaseAuthAndRest.ts';
import {
  checkEmergencyRateLimit,
  computeAggregateAlertStatus,
  findAlertByEscalationKey,
  findAlertByIdempotency,
  getLedgerAlert,
  updateLedgerContactStatus,
  upsertLedgerAlert,
  type LedgerAlertRecord,
  type LedgerContactNotification,
} from './emergencyLedger.ts';

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function isValidCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

type DocLookupResult = Awaited<ReturnType<typeof firestoreGetDocument>>;

function emptyDocResult(id: string): DocLookupResult {
  return { exists: false, id, status: 404 };
}

function timingSafeMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function makeDeterministicAlertId(uid: string, idempotencyKey: string): string {
  const digest = crypto.createHash('sha256').update(`${uid}:${idempotencyKey}`).digest('hex').slice(0, 24);
  return `al_${digest}`;
}

function makeDeterministicLogId(alertId: string, contactKey: string): string {
  const digest = crypto.createHash('sha256').update(`${alertId}:${contactKey}`).digest('hex').slice(0, 20);
  return `nl_${digest}`;
}

function makeSafeEventId(prefix = 'ev'): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

interface NormalizedContact {
  id: string;
  name: string;
  relationship: string;
  phoneRaw: string;
  phoneE164: string | null;
  phoneError?: string;
  contactRole: 'primary' | 'secondary' | 'other';
  isPrimary: boolean;
  isTestContact: boolean;
}

function normalizeAndSortContacts(
  topDocs: Array<{ id: string; data: Record<string, unknown> }>,
  legacyDocs: Array<{ id: string; data: Record<string, unknown> }>
): NormalizedContact[] {
  const byId = new Map<string, NormalizedContact>();

  const ingest = (doc: { id: string; data: Record<string, unknown> }, preferOverwrite: boolean) => {
    if (!preferOverwrite && byId.has(doc.id)) return;
    const rawPhone = String(doc.data.phone || '').trim();
    const check = validatePhoneNumber(rawPhone);
    const isPrimary = Boolean(doc.data.isPrimary);
    const rawRole = String(doc.data.contactRole || '').trim();
    const contactRole: 'primary' | 'secondary' | 'other' =
      rawRole === 'primary' || isPrimary
        ? 'primary'
        : rawRole === 'secondary'
        ? 'secondary'
        : 'other';

    byId.set(doc.id, {
      id: doc.id,
      name: String(doc.data.name || 'Emergency Contact').slice(0, 80),
      relationship: String(doc.data.relationship || 'Trusted Contact').slice(0, 40),
      phoneRaw: rawPhone,
      phoneE164: check.e164,
      phoneError: check.reason,
      contactRole,
      isPrimary,
      isTestContact: Boolean(doc.data.isTestContact),
    });
  };

  for (const d of legacyDocs) ingest(d, false);
  for (const d of topDocs) ingest(d, true);

  const roleOrder = { primary: 0, secondary: 1, other: 2 };
  return Array.from(byId.values())
    .sort((a, b) => roleOrder[a.contactRole] - roleOrder[b.contactRole])
    .slice(0, 10);
}

export interface EmergencyApiDeps {
  verifyToken?: (token: string) => Promise<VerifiedFirebaseUser>;
  getDoc?: typeof firestoreGetDocument;
  queryOwned?: typeof firestoreQueryOwnedDocs;
  queryAlertLogs?: typeof firestoreQueryAlertLogs;
  commitWrites?: typeof firestoreCommitWrites;
  sendSms?: typeof sendEmergencySMS;
  pollSmsStatus?: typeof getDeliveryStatus;
}

export function createEmergencyRouter(deps: EmergencyApiDeps = {}) {
  const router = express.Router();

  const verifyTokenFn = deps.verifyToken || verifyFirebaseIdToken;
  const getDocFn = deps.getDoc || firestoreGetDocument;
  const queryOwnedFn = deps.queryOwned || firestoreQueryOwnedDocs;
  const queryAlertLogsFn = deps.queryAlertLogs || firestoreQueryAlertLogs;
  const commitWritesFn = deps.commitWrites || firestoreCommitWrites;
  const sendSmsFn = deps.sendSms || sendEmergencySMS;
  const pollSmsStatusFn = deps.pollSmsStatus || getDeliveryStatus;

  async function authenticateRequest(
    req: express.Request,
    res: express.Response
  ): Promise<VerifiedFirebaseUser | null> {
    const authHeader = req.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match?.[1]) {
      res.status(401).json({ error: 'Authentication required. Sign in to trigger cloud emergency alerts.' });
      return null;
    }
    try {
      const user = await verifyTokenFn(match[1]);
      if (!user.emailVerified) {
        res.status(403).json({ error: 'Verified account email is required for emergency alerts.' });
        return null;
      }
      return user;
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid or expired Firebase authentication token.',
      });
      return null;
    }
  }

  function isProductionRuntime(): boolean {
    return process.env.NODE_ENV === 'production';
  }

  function resolveCallbackUrl(req: express.Request): string {
    const cfg = getExotelConfig();
    // Never register a webhook callback URL unless EXOTEL_CALLBACK_SECRET is configured to authenticate it.
    if (!cfg.callbackSecret) return '';
    if (cfg.statusCallbackUrl) {
      if (isProductionRuntime() && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(cfg.statusCallbackUrl)) {
        return '';
      }
      return cfg.statusCallbackUrl;
    }

    const envAppUrl = (process.env.APP_URL || '').trim();
    const validEnvBase =
      envAppUrl && !envAppUrl.includes('MY_APP_URL') && /^https?:\/\//i.test(envAppUrl)
        ? envAppUrl.replace(/\/+$/, '')
        : '';

    const host = (req.get('host') || '').trim();
    const reqBase =
      host && (!isProductionRuntime() || !/^(localhost|127\.0\.0\.1)(:|$)/i.test(host))
        ? `${req.protocol}://${host}`.replace(/\/+$/, '')
        : '';

    const base = validEnvBase || reqBase;
    if (!base || !/^https?:\/\//i.test(base)) return '';
    if (isProductionRuntime() && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base)) {
      return '';
    }
    return `${base}/api/emergency/provider-callback?token=${encodeURIComponent(cfg.callbackSecret)}`;
  }

  async function loadAlertFromFirestore(
    alertId: string,
    user: VerifiedFirebaseUser
  ): Promise<
    | { status: 'ok'; alert: LedgerAlertRecord }
    | { status: 'not_found' }
    | { status: 'forbidden' }
  > {
    const fsAlert = await getDocFn('emergencyAlerts', alertId, user.idToken).catch(() =>
      emptyDocResult(alertId)
    );
    if (!fsAlert.exists || !fsAlert.data) {
      return { status: 'not_found' };
    }
    if (String(fsAlert.data.ownerId || '') !== user.uid) {
      return { status: 'forbidden' };
    }
    const logs = await queryAlertLogsFn({ alertId, ownerId: user.uid, idToken: user.idToken });
    const hydrated: LedgerAlertRecord = {
      alertId,
      ownerId: user.uid,
      idempotencyKey: String(fsAlert.data.idempotencyKey || ''),
      escalationKey: fsAlert.data.escalationKey ? String(fsAlert.data.escalationKey) : undefined,
      journeyId: String(fsAlert.data.journeyId || ''),
      triggerSource: (fsAlert.data.triggerSource as LedgerAlertRecord['triggerSource']) || 'manual_sos',
      isSimulation: Boolean(fsAlert.data.isSimulation),
      status: (fsAlert.data.status as LedgerAlertRecord['status']) || 'created',
      userName: String(fsAlert.data.userName || user.name),
      lat: Number(fsAlert.data.lat || 0),
      lng: Number(fsAlert.data.lng || 0),
      locationSource:
        (fsAlert.data.locationSource as LedgerAlertRecord['locationSource']) || 'unavailable',
      locationLabel: String(fsAlert.data.locationLabel || ''),
      originLabel: String(fsAlert.data.originLabel || ''),
      destinationLabel: String(fsAlert.data.destinationLabel || ''),
      travelMode: String(fsAlert.data.travelMode || ''),
      messageBody: String(fsAlert.data.messageBody || ''),
      contacts: logs.map((l) => ({
        logId: l.id,
        contactId: String(l.data.contactId || ''),
        contactName: String(l.data.contactName || ''),
        contactRole: (l.data.contactRole as LedgerContactNotification['contactRole']) || 'other',
        phoneE164: String(l.data.phoneE164 || ''),
        channel: (l.data.channel as LedgerContactNotification['channel']) || 'exotel_sms',
        provider: (l.data.provider as LedgerContactNotification['provider']) || 'exotel',
        providerMessageId: String(l.data.providerMessageId || ''),
        submissionStatus:
          (l.data.submissionStatus as LedgerContactNotification['submissionStatus']) || 'pending',
        deliveryStatus:
          (l.data.deliveryStatus as LedgerContactNotification['deliveryStatus']) || 'unknown',
        detailedStatus: String(l.data.detailedStatus || ''),
        errorMessage: String(l.data.errorMessage || ''),
        attemptCount: Number(l.data.attemptCount || 0),
        statusHistory: Array.isArray(l.data.statusHistory)
          ? (l.data.statusHistory as LedgerContactNotification['statusHistory'])
          : [],
        updatedAtIso: String(l.data.updatedAt || new Date().toISOString()),
      })),
      createdAtIso: String(fsAlert.data.createdAt || new Date().toISOString()),
      updatedAtIso: String(fsAlert.data.updatedAt || new Date().toISOString()),
    };
    upsertLedgerAlert(hydrated);
    return { status: 'ok', alert: hydrated };
  }

  function formatAlertResponse(alert: LedgerAlertRecord, deduplicated: boolean) {
    const cfg = getExotelConfig();
    return {
      alertId: alert.alertId,
      deduplicated,
      isSimulation: alert.isSimulation,
      alertStatus: alert.status,
      triggerSource: alert.triggerSource,
      journeyId: alert.journeyId,
      messageBody: alert.messageBody,
      locationUsed: {
        lat: alert.lat,
        lng: alert.lng,
        source: alert.locationSource,
        label: alert.locationLabel,
      },
      exotelConfigured: cfg.configured,
      missingExotelConfig: cfg.missingFields,
      fallbackRequired:
        !alert.isSimulation &&
        (alert.contacts.length === 0 || alert.contacts.some((c) => c.deliveryStatus === 'failed')),
      contacts: alert.contacts.map((c) => ({
        logId: c.logId,
        contactId: c.contactId,
        contactName: c.contactName,
        contactRole: c.contactRole,
        phoneE164: c.phoneE164,
        channel: c.channel,
        provider: c.provider,
        providerMessageId: c.providerMessageId,
        submissionStatus: c.submissionStatus,
        deliveryStatus: c.deliveryStatus,
        detailedStatus: c.detailedStatus,
        errorMessage: c.errorMessage,
        attemptCount: c.attemptCount,
        statusHistory: c.statusHistory,
        updatedAtIso: c.updatedAtIso,
      })),
      createdAtIso: alert.createdAtIso,
      updatedAtIso: alert.updatedAtIso,
    };
  }

  async function syncLedgerToFirestore(alert: LedgerAlertRecord, idToken: string): Promise<void> {
    const writes: CommitWriteItem[] = [
      {
        collectionPath: 'emergencyAlerts',
        docId: alert.alertId,
        fields: {
          status: alert.status,
          contactCount: alert.contacts.length,
        },
        updateMaskFields: ['status', 'contactCount'],
        serverTimestampFields: ['updatedAt'],
      },
      ...alert.contacts.map((c) => ({
        collectionPath: 'notificationLogs',
        docId: c.logId,
        fields: {
          providerMessageId: c.providerMessageId,
          submissionStatus: c.submissionStatus,
          deliveryStatus: c.deliveryStatus,
          detailedStatus: c.detailedStatus,
          errorMessage: c.errorMessage,
          attemptCount: c.attemptCount,
          statusHistory: c.statusHistory,
        },
        updateMaskFields: [
          'providerMessageId',
          'submissionStatus',
          'deliveryStatus',
          'detailedStatus',
          'errorMessage',
          'attemptCount',
          'statusHistory',
        ],
        serverTimestampFields: ['updatedAt'],
      })),
    ];

    await commitWritesFn(writes, idToken);
  }

  // Safe configuration readiness check (never exposes secrets)
  router.get('/config', (_req, res) => {
    const cfg = getExotelConfig();
    return res.json({
      exotelConfigured: cfg.configured,
      missingFields: cfg.missingFields,
      hasCallbackSecret: Boolean(cfg.callbackSecret),
      callbackAuthEnforced: true,
      storageMode: 'firestore_authoritative',
    });
  });

  // POST /api/emergency/trigger
  router.post('/trigger', async (req, res) => {
    const user = await authenticateRequest(req, res);
    if (!user) return;

    try {
      const body = (req.body ?? {}) as {
        idempotencyKey?: unknown;
        escalationKey?: unknown;
        triggerSource?: unknown;
        journeyId?: unknown;
        isSimulation?: unknown;
        userName?: unknown;
        selectedContactIds?: unknown;
        customMessage?: unknown;
        location?: { lat?: unknown; lng?: unknown; label?: unknown; source?: unknown } | null;
      };

      const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
      if (!VALID_ID_RE.test(idempotencyKey) || idempotencyKey.length < 8) {
        return res.status(400).json({ error: 'Valid idempotencyKey (8-128 safe chars) is required.' });
      }

      const triggerSource =
        body.triggerSource === 'manual_sos' ||
        body.triggerSource === 'missed_checkin' ||
        body.triggerSource === 'test_mode'
          ? body.triggerSource
          : null;
      if (!triggerSource) {
        return res.status(400).json({ error: 'triggerSource must be manual_sos, missed_checkin, or test_mode.' });
      }

      const journeyId = typeof body.journeyId === 'string' ? body.journeyId.trim() : '';
      if (journeyId !== '' && !VALID_ID_RE.test(journeyId)) {
        return res.status(400).json({ error: 'Invalid journeyId format.' });
      }

      const escalationKey = typeof body.escalationKey === 'string' ? body.escalationKey.trim() : '';
      if (escalationKey !== '' && !VALID_ID_RE.test(escalationKey)) {
        return res.status(400).json({ error: 'Invalid escalationKey format.' });
      }

      let selectedContactIdsFilter: Set<string> | null = null;
      if (body.selectedContactIds !== undefined) {
        if (!Array.isArray(body.selectedContactIds)) {
          return res.status(400).json({ error: 'selectedContactIds must be an array of contact IDs.' });
        }
        const validIds = body.selectedContactIds
          .filter((item): item is string => typeof item === 'string' && VALID_ID_RE.test(item.trim()))
          .map((item) => item.trim())
          .slice(0, 10);
        if (validIds.length > 0) {
          selectedContactIdsFilter = new Set(validIds);
        }
      }

      // 1. Check idempotency and escalation deduplication BEFORE rate limit / SMS dispatch
      const existingIdem = findAlertByIdempotency(user.uid, idempotencyKey);
      if (existingIdem) {
        return res.status(200).json(formatAlertResponse(existingIdem, true));
      }
      if (escalationKey) {
        const existingEsc = findAlertByEscalationKey(user.uid, escalationKey);
        if (existingEsc) {
          return res.status(200).json(formatAlertResponse(existingEsc, true));
        }
      }

      const alertId = makeDeterministicAlertId(
        user.uid,
        escalationKey ? `esc:${escalationKey}` : idempotencyKey
      );

      // Check authoritative Firestore store before creating a new alert (works across Cloud Run instances)
      const existingFs = await loadAlertFromFirestore(alertId, user);
      if (existingFs.status === 'forbidden') {
        return res.status(403).json({ error: 'Forbidden emergency alert access.' });
      }
      if (existingFs.status === 'ok') {
        return res.status(200).json(formatAlertResponse(existingFs.alert, true));
      }

      // 2. Rate limiting for new alert creations
      const rl = checkEmergencyRateLimit(user.uid);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec || 30));
        return res.status(429).json({
          error: `Too many emergency trigger requests. Please wait ${rl.retryAfterSec || 30}s or dial 112/1091 directly.`,
        });
      }

      // 3. Verify journey ownership if journeyId provided
      let journeyData: Record<string, unknown> | null = null;
      if (journeyId) {
        const topJourney = await getDocFn('journeys', journeyId, user.idToken).catch(() =>
          emptyDocResult(journeyId)
        );
        if (topJourney.exists && topJourney.data) {
          if (String(topJourney.data.ownerId || '') !== user.uid) {
            return res.status(403).json({ error: 'Journey does not belong to the authenticated user.' });
          }
          journeyData = topJourney.data;
        } else {
          const legacyJourney = await getDocFn(`users/${user.uid}/journeys`, journeyId, user.idToken).catch(() =>
            emptyDocResult(journeyId)
          );
          if (!legacyJourney.exists || !legacyJourney.data) {
            return res.status(404).json({ error: 'Referenced journey record was not found.' });
          }
          if (String(legacyJourney.data.ownerId || '') !== user.uid) {
            return res.status(403).json({ error: 'Journey does not belong to the authenticated user.' });
          }
          journeyData = legacyJourney.data;
        }
      }

      // 4. Retrieve user's profile and registered emergency contacts from Firestore
      const [userProfileRes, topContactsDocs, legacyContactsDocs] = await Promise.all([
        getDocFn('users', user.uid, user.idToken).catch(() => emptyDocResult(user.uid)),
        queryOwnedFn({ collectionId: 'emergencyContacts', ownerId: user.uid, idToken: user.idToken }).catch(() => []),
        queryOwnedFn({
          parentSubpath: `users/${user.uid}`,
          collectionId: 'contacts',
          ownerId: user.uid,
          idToken: user.idToken,
        }).catch(() => []),
      ]);

      const allContacts = normalizeAndSortContacts(topContactsDocs, legacyContactsDocs);
      const contacts = selectedContactIdsFilter
        ? allContacts.filter((c) => selectedContactIdsFilter!.has(c.id))
        : allContacts;
      if (selectedContactIdsFilter && allContacts.length > 0 && contacts.length === 0) {
        return res.status(400).json({ error: 'None of the selected emergency contacts matched your saved contacts.' });
      }
      const profileTestMode = Boolean(userProfileRes.data?.testModeEnabled);
      const isSimulation =
        triggerSource === 'test_mode' ||
        Boolean(body.isSimulation) ||
        (body.isSimulation === undefined && profileTestMode);

      const safeUserName = String(
        (typeof body.userName === 'string' && body.userName.trim()) ||
          userProfileRes.data?.displayName ||
          user.name ||
          'SAKHI Member'
      ).slice(0, 80);

      // 5. Resolve latest honest location
      let lat = 0;
      let lng = 0;
      let locationSource: LedgerAlertRecord['locationSource'] = 'unavailable';
      let locationLabel = 'GPS unavailable';

      if (body.location && isValidCoord(body.location.lat, body.location.lng) && !(body.location.lat === 0 && body.location.lng === 0)) {
        lat = Number(body.location.lat);
        lng = Number(body.location.lng);
        locationSource =
          body.location.source === 'last_known' ? 'last_known' : 'gps';
        locationLabel =
          typeof body.location.label === 'string' && body.location.label.trim()
            ? body.location.label.trim().slice(0, 200)
            : `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      } else if (journeyData && isValidCoord(journeyData.lastLat, journeyData.lastLng) && !(journeyData.lastLat === 0 && journeyData.lastLng === 0)) {
        lat = Number(journeyData.lastLat);
        lng = Number(journeyData.lastLng);
        locationSource = 'last_known';
        locationLabel = `Last journey point (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
      } else if (journeyData && isValidCoord(journeyData.originLat, journeyData.originLng)) {
        lat = Number(journeyData.originLat);
        lng = Number(journeyData.originLng);
        locationSource = 'journey_origin';
        locationLabel = String(journeyData.originLabel || 'Journey origin').slice(0, 200);
      }

      const originLabel = String(journeyData?.originLabel || '').slice(0, 160);
      const destinationLabel = String(journeyData?.destinationLabel || '').slice(0, 160);
      const travelMode = String(journeyData?.travelMode || '').slice(0, 32);
      const nowIso = new Date().toISOString();

      const reasonText =
        triggerSource === 'missed_checkin'
          ? 'Unconfirmed periodic safety check (grace timer expired)'
          : isSimulation
          ? 'SAFE TEST MODE emergency simulation'
          : 'Manual Emergency SOS activated';

      const sanitizedCustomMessage =
        typeof body.customMessage === 'string'
          ? body.customMessage.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, 900)
          : '';

      const messageBody =
        sanitizedCustomMessage ||
        buildEmergencySmsBody({
          userName: safeUserName,
          reason: reasonText,
          lat: locationSource === 'unavailable' ? null : lat,
          lng: locationSource === 'unavailable' ? null : lng,
          timestampIso: nowIso,
          originLabel,
          destinationLabel,
          travelMode,
        });

      // 6. Prepare initial pending notification logs and atomic Firestore commit
      const initialContacts: LedgerContactNotification[] = contacts.map((c) => {
        const logId = makeDeterministicLogId(alertId, c.id);
        return {
          logId,
          contactId: c.id,
          contactName: c.name,
          contactRole: c.contactRole,
          phoneE164: c.phoneE164 || c.phoneRaw.slice(0, 20),
          channel: isSimulation ? 'simulated' : 'exotel_sms',
          provider: isSimulation ? 'sakhi_simulator' : 'exotel',
          providerMessageId: '',
          submissionStatus: isSimulation ? 'simulated' : 'pending',
          deliveryStatus: isSimulation ? 'simulated' : 'pending',
          detailedStatus: isSimulation ? 'SAFE_TEST_MODE_QUEUED' : 'CREATED_QUEUED',
          errorMessage: '',
          attemptCount: 0,
          statusHistory: [
            {
              status: isSimulation ? 'simulated' : 'pending',
              detail: isSimulation ? 'Prepared safely in Test Mode' : 'Emergency alert created',
              source: 'trigger',
              timestampIso: nowIso,
            },
          ],
          updatedAtIso: nowIso,
        };
      });

      const eventId = makeSafeEventId('ev');
      const atomicWrites: CommitWriteItem[] = [
        {
          collectionPath: 'emergencyAlerts',
          docId: alertId,
          existsPrecondition: false,
          fields: {
            ownerId: user.uid,
            journeyId,
            idempotencyKey,
            triggerSource,
            isSimulation,
            status: isSimulation ? 'simulated' : 'created',
            userName: safeUserName,
            lat,
            lng,
            locationSource,
            locationLabel,
            originLabel,
            destinationLabel,
            travelMode,
            messageBody,
            contactCount: initialContacts.length,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
        },
        ...initialContacts.map((c) => ({
          collectionPath: 'notificationLogs',
          docId: c.logId,
          existsPrecondition: false,
          fields: {
            ownerId: user.uid,
            alertId,
            journeyId,
            contactId: c.contactId,
            contactName: c.contactName,
            contactRole: c.contactRole,
            phoneE164: c.phoneE164,
            channel: c.channel,
            provider: c.provider,
            providerMessageId: '',
            submissionStatus: c.submissionStatus,
            deliveryStatus: c.deliveryStatus,
            detailedStatus: c.detailedStatus,
            errorMessage: '',
            attemptCount: 0,
            statusHistory: c.statusHistory,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
        })),
        {
          collectionPath: 'journeyEvents',
          docId: eventId,
          existsPrecondition: false,
          fields: {
            ownerId: user.uid,
            journeyId,
            eventType: triggerSource === 'missed_checkin' ? 'auto_escalation' : 'manual_sos',
            lat,
            lng,
            alertId,
            details: `${reasonText}${isSimulation ? ' (Test Mode)' : ''} · ${initialContacts.length} contact(s)`.slice(0, 300),
          },
          serverTimestampFields: ['createdAt'],
        },
      ];

      const commitRes = await commitWritesFn(atomicWrites, user.idToken);
      if (!commitRes.ok) {
        if (commitRes.alreadyExistsConflict) {
          const replay = findAlertByIdempotency(user.uid, idempotencyKey);
          if (replay) return res.status(200).json(formatAlertResponse(replay, true));
          const fsReplay = await loadAlertFromFirestore(alertId, user);
          if (fsReplay.status === 'ok') {
            return res.status(200).json(formatAlertResponse(fsReplay.alert, true));
          }
        }
        return res.status(502).json({
          error: commitRes.error || 'Failed to persist emergency alert record to Firestore.',
        });
      }

      // 7. Dispatch SMS independently per contact
      const callbackUrl = resolveCallbackUrl(req);
      const dispatchedContacts = await Promise.all(
        initialContacts.map(async (c, index): Promise<LedgerContactNotification> => {
          const sourceContact = contacts[index];
          const smsRes = await sendSmsFn({
            toPhone: sourceContact.phoneE164 || sourceContact.phoneRaw,
            body: messageBody,
            customField: `${alertId}:${c.logId}`,
            statusCallbackUrl: callbackUrl || undefined,
            isSimulation,
          });

          const stepIso = new Date().toISOString();
          console.info(
            `[SAKHI Emergency] alert=${alertId} role=${c.contactRole} to=${maskPhoneNumber(
              c.phoneE164
            )} submission=${smsRes.submissionStatus} delivery=${smsRes.deliveryStatus}`
          );

          const nextHistory = [
            ...c.statusHistory.slice(-13),
            {
              status: smsRes.deliveryStatus,
              detail: smsRes.errorMessage || smsRes.detailedStatus,
              source: (isSimulation ? 'simulator' : 'trigger') as 'simulator' | 'trigger',
              timestampIso: stepIso,
            },
          ];

          return {
            ...c,
            phoneE164: smsRes.toE164 || c.phoneE164,
            channel: smsRes.channel,
            provider: smsRes.provider,
            providerMessageId: smsRes.providerMessageId,
            submissionStatus: smsRes.submissionStatus,
            deliveryStatus: smsRes.deliveryStatus,
            detailedStatus: smsRes.detailedStatus.slice(0, 160),
            errorMessage: smsRes.errorMessage.slice(0, 300),
            attemptCount: smsRes.attemptCount,
            statusHistory: nextHistory,
            updatedAtIso: stepIso,
          };
        })
      );

      const finalAlert: LedgerAlertRecord = {
        alertId,
        ownerId: user.uid,
        idempotencyKey,
        escalationKey: escalationKey || undefined,
        journeyId,
        triggerSource,
        isSimulation,
        status: computeAggregateAlertStatus(dispatchedContacts, isSimulation),
        userName: safeUserName,
        lat,
        lng,
        locationSource,
        locationLabel,
        originLabel,
        destinationLabel,
        travelMode,
        messageBody,
        contacts: dispatchedContacts,
        createdAtIso: nowIso,
        updatedAtIso: new Date().toISOString(),
      };

      upsertLedgerAlert(finalAlert);

      // Sync final submission statuses back to Firestore
      await syncLedgerToFirestore(finalAlert, user.idToken).catch((err) => {
        console.error('Non-fatal Firestore sync after SMS dispatch:', err);
      });

      return res.status(201).json(formatAlertResponse(finalAlert, false));
    } catch (err) {
      console.error('Emergency trigger error:', err);
      return res.status(500).json({
        error: 'Emergency trigger encountered an unexpected error. Use phone dialler (112 / 1091) or native SMS fallback immediately.',
      });
    }
  });

  // POST /api/emergency/:alertId/retry (Controlled retry only for failed contacts)
  router.post('/:alertId/retry', async (req, res) => {
    const user = await authenticateRequest(req, res);
    if (!user) return;

    const alertId = typeof req.params.alertId === 'string' ? req.params.alertId.trim() : '';
    if (!VALID_ID_RE.test(alertId)) {
      return res.status(400).json({ error: 'Invalid alertId.' });
    }

    let alert = getLedgerAlert(alertId);
    if (!alert) {
      const loaded = await loadAlertFromFirestore(alertId, user);
      if (loaded.status === 'forbidden') {
        return res.status(403).json({ error: 'Forbidden emergency alert access.' });
      }
      if (loaded.status === 'not_found') {
        return res.status(404).json({ error: 'Emergency alert not found.' });
      }
      alert = loaded.alert;
    }
    if (alert.ownerId !== user.uid) {
      return res.status(403).json({ error: 'Forbidden emergency alert access.' });
    }
    if (alert.isSimulation) {
      return res.status(200).json(formatAlertResponse(alert, true));
    }

    const rl = checkEmergencyRateLimit(user.uid);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec || 30));
      return res.status(429).json({ error: 'Retry rate limit reached. Please wait briefly or use native SMS.' });
    }

    const callbackUrl = resolveCallbackUrl(req);
    let retriedAny = false;

    const updatedContacts = await Promise.all(
      alert.contacts.map(async (c): Promise<LedgerContactNotification> => {
        // Check prior status before retrying: never resend submitted, pending, or delivered SMS
        if (c.deliveryStatus !== 'failed' || c.attemptCount >= 3) {
          return c;
        }
        retriedAny = true;
        const smsRes = await sendSmsFn({
          toPhone: c.phoneE164,
          body: alert.messageBody,
          customField: `${alert.alertId}:${c.logId}`,
          statusCallbackUrl: callbackUrl || undefined,
          isSimulation: false,
        });
        const stepIso = new Date().toISOString();
        return {
          ...c,
          providerMessageId: smsRes.providerMessageId || c.providerMessageId,
          submissionStatus: smsRes.submissionStatus,
          deliveryStatus: smsRes.deliveryStatus,
          detailedStatus: smsRes.detailedStatus.slice(0, 160),
          errorMessage: smsRes.errorMessage.slice(0, 300),
          attemptCount: c.attemptCount + smsRes.attemptCount,
          statusHistory: [
            ...c.statusHistory.slice(-14),
            {
              status: smsRes.deliveryStatus,
              detail: smsRes.errorMessage || `Retry: ${smsRes.detailedStatus}`,
              source: 'trigger',
              timestampIso: stepIso,
            },
          ],
          updatedAtIso: stepIso,
        };
      })
    );

    if (retriedAny) {
      alert.contacts = updatedContacts;
      alert.status = computeAggregateAlertStatus(updatedContacts, alert.isSimulation);
      alert.updatedAtIso = new Date().toISOString();
      upsertLedgerAlert(alert);
      await syncLedgerToFirestore(alert, user.idToken).catch(() => {});
    }

    return res.status(200).json(formatAlertResponse(alert, !retriedAny));
  });

  // GET /api/emergency/:alertId/status
  router.get('/:alertId/status', async (req, res) => {
    const user = await authenticateRequest(req, res);
    if (!user) return;

    const alertId = typeof req.params.alertId === 'string' ? req.params.alertId.trim() : '';
    if (!VALID_ID_RE.test(alertId)) {
      return res.status(400).json({ error: 'Invalid alertId.' });
    }

    let alert = getLedgerAlert(alertId);

    if (!alert) {
      const loaded = await loadAlertFromFirestore(alertId, user);
      if (loaded.status === 'forbidden') {
        return res.status(403).json({ error: 'Forbidden emergency alert access.' });
      }
      if (loaded.status === 'not_found') {
        return res.status(404).json({ error: 'Emergency alert not found.' });
      }
      alert = loaded.alert;
    }

    if (alert.ownerId !== user.uid) {
      return res.status(403).json({ error: 'Forbidden emergency alert access.' });
    }

    const shouldRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    let updatedFromProvider = false;
    if (shouldRefresh && !alert.isSimulation) {
      for (const c of alert.contacts) {
        if (
          c.provider === 'exotel' &&
          c.providerMessageId &&
          (c.deliveryStatus === 'pending' || c.deliveryStatus === 'submitted')
        ) {
          const polled = await pollSmsStatusFn(c.providerMessageId);
          if (polled.ok && polled.deliveryStatus !== 'unknown') {
            const resUpdate = updateLedgerContactStatus({
              providerMessageId: c.providerMessageId,
              deliveryStatus: polled.deliveryStatus,
              detailedStatus: polled.detailedStatus,
              source: 'exotel_poll',
            });
            if (resUpdate.updated) updatedFromProvider = true;
          }
        }
      }
      alert = getLedgerAlert(alertId) || alert;
    }

    if (updatedFromProvider || shouldRefresh) {
      await syncLedgerToFirestore(alert, user.idToken).catch(() => {});
    }

    return res.json(formatAlertResponse(alert, false));
  });

  // POST /api/emergency/provider-callback (Exotel StatusCallback webhook)
  // Security boundary:
  // 1) Requires configured EXOTEL_CALLBACK_SECRET verified in constant time (?token= or x-exotel-callback-token).
  // 2) Never holds Firestore Admin credentials and never writes directly to Firestore; arbitrary users' Firestore
  //    documents cannot be modified here. Authoritative Firestore updates occur only under the owner's verified ID token.
  router.post('/provider-callback', (req, res) => {
    const cfg = getExotelConfig();
    if (!cfg.callbackSecret) {
      return res.status(503).json({
        error: 'Provider callback authentication is not configured (EXOTEL_CALLBACK_SECRET missing).',
      });
    }

    const providedToken = String(
      req.query.token || req.get('x-exotel-callback-token') || ''
    ).trim();
    if (!providedToken || !timingSafeMatch(cfg.callbackSecret, providedToken)) {
      return res.status(401).json({ error: 'Unauthorized provider callback token.' });
    }

    const parsed = processDeliveryCallback((req.body ?? {}) as Record<string, unknown>);
    if (!parsed.valid) {
      return res.status(400).json({ error: 'Invalid callback payload: missing SmsSid.' });
    }

    const updated = updateLedgerContactStatus({
      providerMessageId: parsed.providerMessageId,
      deliveryStatus: parsed.deliveryStatus,
      detailedStatus: parsed.detailedStatus,
      source: 'exotel_callback',
      expectedCustomField: parsed.customField || undefined,
      errorMessage:
        parsed.deliveryStatus === 'failed'
          ? `Provider reported failure (${parsed.detailedStatus})`
          : '',
    });

    if (updated.mismatch) {
      return res.status(403).json({ error: 'Callback CustomField does not match recorded alert log.' });
    }
    if (!updated.updated) {
      return res.status(404).json({ error: 'Unknown providerMessageId; callback rejected.' });
    }

    return res.status(200).json({
      ok: true,
      alertId: updated.alert?.alertId,
      providerMessageId: parsed.providerMessageId,
      deliveryStatus: parsed.deliveryStatus,
      detailedStatus: parsed.detailedStatus,
    });
  });

  return router;
}
