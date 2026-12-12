import type { NotificationDeliveryStatus, NotificationSubmissionStatus } from './smsService.ts';

// Transient per-instance memory cache & short-lived webhook buffer only.
// Firestore (`emergencyAlerts`, `notificationLogs`, `journeyEvents`) is the authoritative durable store.
const MAX_TRANSIENT_ALERTS = 250;

export interface StatusHistoryEntry {
  status: string;
  detail: string;
  source: 'trigger' | 'exotel_callback' | 'exotel_poll' | 'simulator' | 'fallback';
  timestampIso: string;
}

export interface LedgerContactNotification {
  logId: string;
  contactId: string;
  contactName: string;
  contactRole: 'primary' | 'secondary' | 'other';
  phoneE164: string;
  channel: 'exotel_sms' | 'simulated' | 'native_sms_fallback' | 'native_tel';
  provider: 'exotel' | 'sakhi_simulator' | 'device_handoff';
  providerMessageId: string;
  submissionStatus: NotificationSubmissionStatus;
  deliveryStatus: NotificationDeliveryStatus;
  detailedStatus: string;
  errorMessage: string;
  attemptCount: number;
  statusHistory: StatusHistoryEntry[];
  updatedAtIso: string;
}

export interface LedgerAlertRecord {
  alertId: string;
  ownerId: string;
  idempotencyKey: string;
  escalationKey?: string;
  journeyId: string;
  triggerSource: 'manual_sos' | 'missed_checkin' | 'test_mode';
  isSimulation: boolean;
  status: 'created' | 'dispatching' | 'submitted' | 'partially_failed' | 'delivered' | 'failed' | 'simulated';
  userName: string;
  lat: number;
  lng: number;
  locationSource: 'gps' | 'last_known' | 'journey_origin' | 'unavailable';
  locationLabel: string;
  originLabel: string;
  destinationLabel: string;
  travelMode: string;
  messageBody: string;
  contacts: LedgerContactNotification[];
  createdAtIso: string;
  updatedAtIso: string;
}

interface TransientAlertCache {
  alerts: Record<string, LedgerAlertRecord>;
  idempotencyIndex: Record<string, string>;
  escalationIndex: Record<string, string>;
  sidIndex: Record<string, { alertId: string; logId: string }>;
}

const rateBuckets = new Map<string, number[]>();

let ledger: TransientAlertCache = {
  alerts: {},
  idempotencyIndex: {},
  escalationIndex: {},
  sidIndex: {},
};

function pruneTransientCache(): void {
  const alertEntries = Object.entries(ledger.alerts);
  if (alertEntries.length <= MAX_TRANSIENT_ALERTS) return;

  alertEntries.sort((a, b) => b[1].createdAtIso.localeCompare(a[1].createdAtIso));
  const kept = new Map(alertEntries.slice(0, MAX_TRANSIENT_ALERTS));
  ledger.alerts = Object.fromEntries(kept);
  for (const [k, aid] of Object.entries(ledger.idempotencyIndex)) {
    if (!kept.has(aid)) delete ledger.idempotencyIndex[k];
  }
  for (const [k, aid] of Object.entries(ledger.escalationIndex)) {
    if (!kept.has(aid)) delete ledger.escalationIndex[k];
  }
  for (const [sid, ref] of Object.entries(ledger.sidIndex)) {
    if (!kept.has(ref.alertId)) delete ledger.sidIndex[sid];
  }
}

export function clearTransientAlertCache(): void {
  ledger = {
    alerts: {},
    idempotencyIndex: {},
    escalationIndex: {},
    sidIndex: {},
  };
}

export function checkEmergencyRateLimit(uid: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const windowMs = 60_000;
  const maxPerMinute = 5;
  const existing = (rateBuckets.get(uid) || []).filter((ts) => now - ts < windowMs);
  if (existing.length >= maxPerMinute) {
    const oldest = existing[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    rateBuckets.set(uid, existing);
    return { allowed: false, retryAfterSec };
  }
  existing.push(now);
  rateBuckets.set(uid, existing);
  return { allowed: true };
}

export function findAlertByIdempotency(uid: string, idempotencyKey: string): LedgerAlertRecord | null {
  const alertId = ledger.idempotencyIndex[`${uid}:${idempotencyKey}`];
  if (!alertId) return null;
  return ledger.alerts[alertId] || null;
}

export function findAlertByEscalationKey(uid: string, escalationKey: string): LedgerAlertRecord | null {
  const alertId = ledger.escalationIndex[`${uid}:${escalationKey}`];
  if (!alertId) return null;
  return ledger.alerts[alertId] || null;
}

export function getLedgerAlert(alertId: string): LedgerAlertRecord | null {
  return ledger.alerts[alertId] || null;
}

export function computeAggregateAlertStatus(
  contacts: LedgerContactNotification[],
  isSimulation: boolean
): LedgerAlertRecord['status'] {
  if (isSimulation) return 'simulated';
  if (contacts.length === 0) return 'failed';

  const statuses = contacts.map((c) => c.deliveryStatus);
  if (statuses.every((s) => s === 'delivered')) return 'delivered';
  if (statuses.every((s) => s === 'failed')) return 'failed';
  if (statuses.some((s) => s === 'failed') && statuses.some((s) => s !== 'failed')) {
    return 'partially_failed';
  }
  if (statuses.some((s) => s === 'submitted' || s === 'pending' || s === 'delivered')) {
    return 'submitted';
  }
  return 'created';
}

export function upsertLedgerAlert(record: LedgerAlertRecord): void {
  ledger.alerts[record.alertId] = record;
  ledger.idempotencyIndex[`${record.ownerId}:${record.idempotencyKey}`] = record.alertId;
  if (record.escalationKey) {
    ledger.escalationIndex[`${record.ownerId}:${record.escalationKey}`] = record.alertId;
  }
  for (const c of record.contacts) {
    if (c.providerMessageId) {
      ledger.sidIndex[c.providerMessageId] = { alertId: record.alertId, logId: c.logId };
    }
  }
  pruneTransientCache();
}

export function updateLedgerContactStatus(params: {
  providerMessageId: string;
  deliveryStatus: NotificationDeliveryStatus;
  detailedStatus: string;
  source: StatusHistoryEntry['source'];
  errorMessage?: string;
  expectedCustomField?: string;
}): {
  updated: boolean;
  mismatch?: boolean;
  alert?: LedgerAlertRecord;
  contact?: LedgerContactNotification;
} {
  const ref = ledger.sidIndex[params.providerMessageId];
  if (!ref) return { updated: false };

  if (
    params.expectedCustomField &&
    params.expectedCustomField !== `${ref.alertId}:${ref.logId}`
  ) {
    return { updated: false, mismatch: true };
  }

  const alert = ledger.alerts[ref.alertId];
  if (!alert) return { updated: false };

  const contact = alert.contacts.find((c) => c.logId === ref.logId || c.providerMessageId === params.providerMessageId);
  if (!contact) return { updated: false };

  // Prevent stale out-of-order regression from 'delivered' back to 'pending'/'submitted'
  if (contact.deliveryStatus === 'delivered' && (params.deliveryStatus === 'pending' || params.deliveryStatus === 'submitted')) {
    return { updated: true, alert, contact };
  }

  const nowIso = new Date().toISOString();
  contact.deliveryStatus = params.deliveryStatus;
  contact.detailedStatus = params.detailedStatus.slice(0, 160);
  if (params.errorMessage !== undefined) {
    contact.errorMessage = params.errorMessage.slice(0, 300);
  }
  contact.updatedAtIso = nowIso;

  const lastHist = contact.statusHistory[contact.statusHistory.length - 1];
  if (!lastHist || lastHist.status !== params.deliveryStatus || lastHist.detail !== contact.detailedStatus) {
    contact.statusHistory = [
      ...contact.statusHistory.slice(-14),
      {
        status: params.deliveryStatus,
        detail: contact.detailedStatus,
        source: params.source,
        timestampIso: nowIso,
      },
    ];
  }

  alert.status = computeAggregateAlertStatus(alert.contacts, alert.isSimulation);
  alert.updatedAtIso = nowIso;
  pruneTransientCache();

  return { updated: true, alert, contact };
}
