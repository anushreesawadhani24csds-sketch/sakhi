import type { EmergencyAlertSummary } from '../types/sakhi';

export interface HelplineEntry {
  id: string;
  name: string;
  number: string;
  region: string;
  description: string;
  category: 'national' | 'women' | 'medical' | 'cyber';
}

export const INDIA_HELPLINES: HelplineEntry[] = [
  {
    id: 'hl_112',
    name: 'National Emergency Response',
    number: '112',
    region: 'All India (24/7)',
    description: 'Single unified emergency number for Police, Fire, and Medical dispatch.',
    category: 'national',
  },
  {
    id: 'hl_1091',
    name: 'Women Helpline (Police)',
    number: '1091',
    region: 'All India (24/7)',
    description: 'Dedicated police helpline for women in distress or facing harassment.',
    category: 'women',
  },
  {
    id: 'hl_181',
    name: 'Women Helpline (Domestic & Crisis)',
    number: '181',
    region: 'All India (24/7)',
    description: 'Support, rescue coordination, shelter referral, and crisis counseling.',
    category: 'women',
  },
  {
    id: 'hl_100',
    name: 'Police Control Room',
    number: '100',
    region: 'All India',
    description: 'Direct local police dispatch.',
    category: 'national',
  },
  {
    id: 'hl_108',
    name: 'Emergency Ambulance',
    number: '108',
    region: 'All India',
    description: 'Emergency medical response and hospital transport.',
    category: 'medical',
  },
  {
    id: 'hl_1930',
    name: 'Cyber Crime Helpline',
    number: '1930',
    region: 'All India',
    description: 'Report online harassment, financial fraud, or digital stalking.',
    category: 'cyber',
  },
];

const EMERGENCY_SHORTCODES = new Set(['112', '100', '101', '102', '108', '1091', '181', '1930', '911', '999']);

export function normalizePhoneToE164(
  rawPhone: string,
  defaultCountryCode = '+91'
): { valid: boolean; e164: string | null; reason?: string } {
  const trimmed = rawPhone.trim();
  if (!trimmed) {
    return { valid: false, e164: null, reason: 'Please enter a phone number.' };
  }

  let compact = trimmed.replace(/[\s\-().]/g, '');
  if (compact.startsWith('00')) {
    compact = `+${compact.slice(2)}`;
  }

  const digits = compact.replace(/\D/g, '');
  if (EMERGENCY_SHORTCODES.has(digits)) {
    return {
      valid: false,
      e164: null,
      reason: `Helpline ${digits} cannot be saved as a personal SMS contact. Use the Helplines dialler instead.`,
    };
  }

  if (compact.startsWith('+')) {
    if (/^\+[1-9]\d{7,14}$/.test(compact)) {
      return { valid: true, e164: compact };
    }
    return {
      valid: false,
      e164: null,
      reason: 'Use valid E.164 format (e.g., +919876543210).',
    };
  }

  if (/^[6-9]\d{9}$/.test(digits) && defaultCountryCode === '+91') {
    return { valid: true, e164: `+91${digits}` };
  }
  if (/^0[6-9]\d{9}$/.test(digits) && defaultCountryCode === '+91') {
    return { valid: true, e164: `+91${digits.slice(1)}` };
  }
  if (/^91[6-9]\d{9}$/.test(digits)) {
    return { valid: true, e164: `+${digits}` };
  }
  if (/^[1-9]\d{7,14}$/.test(digits)) {
    return { valid: true, e164: `+${digits}` };
  }

  return {
    valid: false,
    e164: null,
    reason: 'Enter a 10-digit Indian mobile number or international E.164 number (+countrycode...).',
  };
}

export interface EmergencyAlertPayload {
  userName: string;
  lat: number | null;
  lng: number | null;
  timestampIso: string;
  originLabel?: string;
  destinationLabel?: string;
  travelMode?: string;
  reason: string;
}

export function buildMapsUrl(lat: number, lng: number): string {
  return `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export function buildDirectionsUrl(lat: number, lng: number, destinationName?: string): string {
  const params = new URLSearchParams({
    api: '1',
    destination: `${lat.toFixed(6)},${lng.toFixed(6)}`,
  });
  if (destinationName && destinationName.trim()) {
    params.set('destination_place_id', '');
    params.delete('destination_place_id');
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export function buildEmergencyMessage(payload: EmergencyAlertPayload): string {
  const hasCoords =
    typeof payload.lat === 'number' &&
    typeof payload.lng === 'number' &&
    !(payload.lat === 0 && payload.lng === 0);
  const mapsUrl = hasCoords
    ? buildMapsUrl(payload.lat!, payload.lng!)
    : 'GPS unavailable (location permission denied or disabled)';
  const journeyPart =
    payload.originLabel && payload.destinationLabel
      ? `Journey: ${payload.originLabel} to ${payload.destinationLabel} (${payload.travelMode || 'travel'}).`
      : 'No active route set.';
  return [
    `SAKHI EMERGENCY ALERT`,
    `Name: ${payload.userName}`,
    `Reason: ${payload.reason}`,
    `Time: ${new Date(payload.timestampIso).toLocaleString()}`,
    `Location: ${hasCoords ? `${payload.lat!.toFixed(5)}, ${payload.lng!.toFixed(5)}` : 'Unavailable'}`,
    `Map: ${mapsUrl}`,
    journeyPart,
  ].join('\n');
}

export function buildSmsHref(phone: string, body: string): string {
  const cleanPhone = phone.replace(/[^\d+]/g, '');
  return `sms:${cleanPhone}?body=${encodeURIComponent(body)}`;
}

export function buildTelHref(phone: string): string {
  const cleanPhone = phone.replace(/[^\d+]/g, '');
  return `tel:${cleanPhone}`;
}

export function buildWhatsAppHref(phone: string, body: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(body)}`;
}

export function normalizeMessengerHandle(raw: string): {
  valid: boolean;
  handle: string;
  reason?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, handle: '' };

  let candidate = trimmed;
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase();
      if (host === 'm.me' || host.endsWith('.m.me') || host.includes('messenger.com')) {
        const seg = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/').pop() || '';
        candidate = seg;
      } else {
        return {
          valid: false,
          handle: '',
          reason: 'Enter a Messenger username (e.g., priya.sharma) or an m.me/<username> link.',
        };
      }
    } catch {
      return {
        valid: false,
        handle: '',
        reason: 'Invalid Messenger link format.',
      };
    }
  }

  candidate = candidate.replace(/^@+/, '').trim();
  if (/^\+?\d{7,15}$/.test(candidate)) {
    return {
      valid: false,
      handle: '',
      reason: 'A phone number alone cannot open Messenger. Enter their Facebook/Messenger username or m.me ID.',
    };
  }
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(candidate)) {
    return {
      valid: false,
      handle: '',
      reason: 'Messenger username/ID must be 3–64 characters using letters, numbers, dots, underscores, or hyphens.',
    };
  }
  return { valid: true, handle: candidate };
}

export function buildMessengerHref(rawHandle?: string): string | null {
  if (!rawHandle) return null;
  const check = normalizeMessengerHandle(rawHandle);
  if (!check.valid || !check.handle) return null;
  return `https://m.me/${encodeURIComponent(check.handle)}`;
}

export function formatDeliveryStatusLabel(status: string): string {
  switch (status) {
    case 'created':
      return 'Alert created';
    case 'pending':
      return 'SMS request queued';
    case 'submitted':
      return 'SMS request submitted';
    case 'delivered':
      return 'SMS delivered';
    case 'failed':
      return 'SMS failed';
    case 'partially_failed':
      return 'Some SMS failed';
    case 'simulated':
      return 'Safe Test simulation';
    case 'handoff_opened':
      return 'Device SMS/dialler opened';
    default:
      return 'SMS status unavailable';
  }
}

export async function fetchEmergencyGatewayConfig(): Promise<{
  exotelConfigured: boolean;
  missingFields: string[];
}> {
  try {
    const res = await fetch('/api/emergency/config');
    if (!res.ok) return { exotelConfigured: false, missingFields: [] };
    return (await res.json()) as { exotelConfigured: boolean; missingFields: string[] };
  } catch {
    return { exotelConfigured: false, missingFields: [] };
  }
}

export async function triggerServerEmergencyAlert(params: {
  idToken: string;
  idempotencyKey: string;
  escalationKey?: string;
  triggerSource: 'manual_sos' | 'missed_checkin' | 'test_mode';
  journeyId?: string;
  isSimulation: boolean;
  userName: string;
  selectedContactIds?: string[];
  customMessage?: string;
  location: {
    lat: number | null;
    lng: number | null;
    label?: string;
    source?: 'gps' | 'last_known' | 'unavailable';
  };
}): Promise<EmergencyAlertSummary> {
  const res = await fetch('/api/emergency/trigger', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      idempotencyKey: params.idempotencyKey,
      escalationKey: params.escalationKey,
      triggerSource: params.triggerSource,
      journeyId: params.journeyId || '',
      isSimulation: params.isSimulation,
      userName: params.userName,
      selectedContactIds: params.selectedContactIds,
      customMessage: params.customMessage,
      location: params.location,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as EmergencyAlertSummary & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Emergency alert service returned HTTP ${res.status}.`);
  }
  return data;
}

export async function fetchEmergencyAlertStatus(
  alertId: string,
  idToken: string,
  refresh = false
): Promise<EmergencyAlertSummary> {
  const res = await fetch(
    `/api/emergency/${encodeURIComponent(alertId)}/status${refresh ? '?refresh=1' : ''}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );
  const data = (await res.json().catch(() => ({}))) as EmergencyAlertSummary & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Unable to check alert status (HTTP ${res.status}).`);
  }
  return data;
}

export async function retryEmergencyAlert(
  alertId: string,
  idToken: string
): Promise<EmergencyAlertSummary> {
  const res = await fetch(`/api/emergency/${encodeURIComponent(alertId)}/retry`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
  });
  const data = (await res.json().catch(() => ({}))) as EmergencyAlertSummary & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Retry failed (HTTP ${res.status}).`);
  }
  return data;
}

export function buildUberDeepLink(
  pickupLat: number,
  pickupLng: number,
  dropLat: number,
  dropLng: number,
  dropLabel: string
): string {
  const params = new URLSearchParams({
    action: 'setPickup',
    'pickup[latitude]': String(pickupLat),
    'pickup[longitude]': String(pickupLng),
    'dropoff[latitude]': String(dropLat),
    'dropoff[longitude]': String(dropLng),
    'dropoff[nickname]': dropLabel.slice(0, 60),
  });
  return `https://m.uber.com/ul/?${params.toString()}`;
}

export function buildOlaDeepLink(
  pickupLat: number,
  pickupLng: number,
  dropLat: number,
  dropLng: number
): string {
  const params = new URLSearchParams({
    lat: String(pickupLat),
    lng: String(pickupLng),
    drop_lat: String(dropLat),
    drop_lng: String(dropLng),
    landing_page: 'bk',
  });
  return `https://book.olacabs.com/?${params.toString()}`;
}
