import crypto from 'node:crypto';

export type NotificationDeliveryStatus =
  | 'pending'
  | 'submitted'
  | 'delivered'
  | 'failed'
  | 'unknown'
  | 'simulated';

export type NotificationSubmissionStatus =
  | 'pending'
  | 'submitted'
  | 'failed'
  | 'simulated'
  | 'handoff_opened';

export interface PhoneValidationResult {
  valid: boolean;
  e164: string | null;
  reason?: string;
}

export interface ExotelConfigStatus {
  configured: boolean;
  missingFields: string[];
  accountSid: string;
  apiDomain: string;
  senderId: string;
  dltEntityId: string;
  dltTemplateId: string;
  apiKey: string;
  apiToken: string;
  callbackSecret: string;
  statusCallbackUrl: string;
}

export interface SendEmergencySmsInput {
  toPhone: string;
  body: string;
  customField?: string;
  statusCallbackUrl?: string;
  isSimulation?: boolean;
}

export interface SendEmergencySmsResult {
  ok: boolean;
  provider: 'exotel' | 'sakhi_simulator';
  channel: 'exotel_sms' | 'simulated';
  toE164: string | null;
  providerMessageId: string;
  submissionStatus: NotificationSubmissionStatus;
  deliveryStatus: NotificationDeliveryStatus;
  detailedStatus: string;
  errorCode?: string;
  errorMessage: string;
  attemptCount: number;
}

export interface DeliveryStatusQueryResult {
  ok: boolean;
  providerMessageId: string;
  deliveryStatus: NotificationDeliveryStatus;
  detailedStatus: string;
  detailedStatusCode?: number;
  smsUnits?: number;
  errorMessage?: string;
}

export interface ParsedProviderCallback {
  valid: boolean;
  providerMessageId: string;
  toPhone: string;
  rawStatus: string;
  deliveryStatus: NotificationDeliveryStatus;
  detailedStatus: string;
  detailedStatusCode?: number;
  customField: string;
}

const EMERGENCY_SHORTCODES = new Set(['112', '100', '101', '102', '108', '1091', '181', '1930', '911', '999']);

export function maskPhoneNumber(phone: string): string {
  const clean = phone.replace(/[^\d+]/g, '');
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 3)}${'*'.repeat(Math.max(2, clean.length - 7))}${clean.slice(-4)}`;
}

export function validatePhoneNumber(rawPhone: string, defaultCountryCode = '+91'): PhoneValidationResult {
  if (typeof rawPhone !== 'string') {
    return { valid: false, e164: null, reason: 'Phone number must be a string.' };
  }
  const trimmed = rawPhone.trim();
  if (!trimmed) {
    return { valid: false, e164: null, reason: 'Phone number is empty.' };
  }

  let compact = trimmed.replace(/[\s\-().]/g, '');
  if (compact.startsWith('00')) {
    compact = `+${compact.slice(2)}`;
  }

  const digitsOnly = compact.replace(/\D/g, '');
  if (EMERGENCY_SHORTCODES.has(digitsOnly)) {
    return {
      valid: false,
      e164: null,
      reason: `Emergency shortcode ${digitsOnly} cannot receive API SMS; use the phone dialler.`,
    };
  }

  if (compact.startsWith('+')) {
    if (/^\+[1-9]\d{7,14}$/.test(compact)) {
      return { valid: true, e164: compact };
    }
    return {
      valid: false,
      e164: null,
      reason: 'International phone number must follow E.164 format (e.g. +919876543210).',
    };
  }

  // Indian 10-digit mobile number normalization -> +91XXXXXXXXXX
  if (/^[6-9]\d{9}$/.test(digitsOnly) && defaultCountryCode === '+91') {
    return { valid: true, e164: `+91${digitsOnly}` };
  }

  // Indian 11-digit with leading 0 -> +91XXXXXXXXXX
  if (/^0[6-9]\d{9}$/.test(digitsOnly) && defaultCountryCode === '+91') {
    return { valid: true, e164: `+91${digitsOnly.slice(1)}` };
  }

  // Indian 12-digit 91XXXXXXXXXX -> +91XXXXXXXXXX
  if (/^91[6-9]\d{9}$/.test(digitsOnly)) {
    return { valid: true, e164: `+${digitsOnly}` };
  }

  if (/^[1-9]\d{7,14}$/.test(digitsOnly)) {
    return { valid: true, e164: `+${digitsOnly}` };
  }

  return {
    valid: false,
    e164: null,
    reason: 'Phone number could not be normalized to valid E.164 format.',
  };
}

export function buildEmergencySmsBody(params: {
  userName: string;
  reason: string;
  lat: number | null;
  lng: number | null;
  timestampIso: string;
  originLabel?: string;
  destinationLabel?: string;
  travelMode?: string;
}): string {
  const safeName = (params.userName || 'SAKHI User').trim().slice(0, 40);
  const safeReason = (params.reason || 'Emergency SOS').trim().slice(0, 80);
  const hasCoords =
    typeof params.lat === 'number' &&
    typeof params.lng === 'number' &&
    Number.isFinite(params.lat) &&
    Number.isFinite(params.lng) &&
    !(params.lat === 0 && params.lng === 0);

  const mapsLink = hasCoords
    ? `https://maps.google.com/?q=${params.lat!.toFixed(6)},${params.lng!.toFixed(6)}`
    : 'Location unavailable';

  const istTime = (() => {
    try {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(params.timestampIso));
    } catch {
      return params.timestampIso;
    }
  })();

  const journeyText =
    params.originLabel && params.destinationLabel
      ? `Route: ${params.originLabel.slice(0, 35)} to ${params.destinationLabel.slice(0, 35)} (${params.travelMode || 'travel'})`
      : 'No active route';

  const customTemplate = process.env.EXOTEL_DLT_MESSAGE_TEMPLATE?.trim();
  if (customTemplate) {
    return customTemplate
      .replace(/\{name\}/g, safeName)
      .replace(/\{reason\}/g, safeReason)
      .replace(/\{location\}/g, mapsLink)
      .replace(/\{journey\}/g, journeyText)
      .replace(/\{time\}/g, istTime)
      .slice(0, 900);
  }

  return [
    `SAKHI SOS ALERT: ${safeName} needs urgent help (${safeReason}).`,
    `Time: ${istTime}.`,
    `Location: ${mapsLink}.`,
    journeyText,
  ]
    .join(' ')
    .slice(0, 900);
}

export function getExotelConfig(): ExotelConfigStatus {
  const apiKey = (process.env.EXOTEL_API_KEY || '').trim();
  const apiToken = (process.env.EXOTEL_API_TOKEN || '').trim();
  const accountSid = (process.env.EXOTEL_ACCOUNT_SID || '').trim();
  const apiDomain = (process.env.EXOTEL_API_DOMAIN || 'api.exotel.com').trim();
  const senderId = (process.env.EXOTEL_SENDER_ID || '').trim();
  const dltEntityId = (process.env.EXOTEL_DLT_ENTITY_ID || '').trim();
  const dltTemplateId = (process.env.EXOTEL_DLT_TEMPLATE_ID || '').trim();
  const callbackSecret = (process.env.EXOTEL_CALLBACK_SECRET || '').trim();
  const statusCallbackUrl = (process.env.EXOTEL_STATUS_CALLBACK_URL || '').trim();

  const missingFields: string[] = [];
  if (!apiKey) missingFields.push('EXOTEL_API_KEY');
  if (!apiToken) missingFields.push('EXOTEL_API_TOKEN');
  if (!accountSid) missingFields.push('EXOTEL_ACCOUNT_SID');
  if (!senderId) missingFields.push('EXOTEL_SENDER_ID');
  if (!dltEntityId) missingFields.push('EXOTEL_DLT_ENTITY_ID');
  if (!dltTemplateId) missingFields.push('EXOTEL_DLT_TEMPLATE_ID');

  return {
    configured: missingFields.length === 0,
    missingFields,
    accountSid,
    apiDomain,
    senderId,
    dltEntityId,
    dltTemplateId,
    apiKey,
    apiToken,
    callbackSecret,
    statusCallbackUrl,
  };
}

function buildExotelBaseUrl(apiDomain: string): string {
  const clean = apiDomain.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const isLoopback = clean.startsWith('127.0.0.1') || clean.startsWith('localhost');
  if (isLoopback && process.env.NODE_ENV === 'production') {
    throw new Error('Loopback EXOTEL_API_DOMAIN is disallowed in production.');
  }
  return `${isLoopback ? 'http' : 'https'}://${clean}`;
}

export function mapExotelStatusToDelivery(
  rawStatus?: string | null,
  detailedStatus?: string | null,
  detailedStatusCode?: number | null
): NotificationDeliveryStatus {
  const norm = (rawStatus || '').trim().toLowerCase();
  const detailNorm = (detailedStatus || '').trim().toUpperCase();

  if (detailNorm === 'DELIVERED_TO_HANDSET' || detailedStatusCode === 20000 || norm === 'delivered') {
    return 'delivered';
  }
  if (norm === 'failed' || norm === 'failed-dnd' || norm === 'undelivered' || norm === 'rejected') {
    return 'failed';
  }
  if (norm === 'sent') {
    return 'submitted';
  }
  if (norm === 'queued' || norm === 'sending' || norm === 'pending' || detailNorm === 'PENDING_TO_OPERATOR') {
    return 'pending';
  }
  return 'unknown';
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function sendEmergencySMS(input: SendEmergencySmsInput): Promise<SendEmergencySmsResult> {
  const phoneCheck = validatePhoneNumber(input.toPhone);

  if (input.isSimulation) {
    const simId = `sim_${crypto.randomBytes(6).toString('hex')}`;
    return {
      ok: true,
      provider: 'sakhi_simulator',
      channel: 'simulated',
      toE164: phoneCheck.e164 || input.toPhone,
      providerMessageId: simId,
      submissionStatus: 'simulated',
      deliveryStatus: 'simulated',
      detailedStatus: 'SAFE_TEST_MODE_SIMULATION',
      errorMessage: '',
      attemptCount: 1,
    };
  }

  if (!phoneCheck.valid || !phoneCheck.e164) {
    return {
      ok: false,
      provider: 'exotel',
      channel: 'exotel_sms',
      toE164: null,
      providerMessageId: '',
      submissionStatus: 'failed',
      deliveryStatus: 'failed',
      detailedStatus: 'INVALID_E164_PHONE',
      errorCode: 'INVALID_PHONE',
      errorMessage: phoneCheck.reason || 'Invalid recipient phone number.',
      attemptCount: 0,
    };
  }

  const cfg = getExotelConfig();
  if (!cfg.configured) {
    return {
      ok: false,
      provider: 'exotel',
      channel: 'exotel_sms',
      toE164: phoneCheck.e164,
      providerMessageId: '',
      submissionStatus: 'failed',
      deliveryStatus: 'failed',
      detailedStatus: 'PROVIDER_NOT_CONFIGURED',
      errorCode: 'EXOTEL_NOT_CONFIGURED',
      errorMessage: `Exotel SMS gateway is not configured (${cfg.missingFields.join(', ')} missing). Use native device SMS fallback.`,
      attemptCount: 0,
    };
  }

  let baseUrl = '';
  try {
    baseUrl = buildExotelBaseUrl(cfg.apiDomain);
  } catch (err) {
    return {
      ok: false,
      provider: 'exotel',
      channel: 'exotel_sms',
      toE164: phoneCheck.e164,
      providerMessageId: '',
      submissionStatus: 'failed',
      deliveryStatus: 'failed',
      detailedStatus: 'INVALID_EXOTEL_DOMAIN',
      errorCode: 'INVALID_EXOTEL_DOMAIN',
      errorMessage: err instanceof Error ? err.message : 'Invalid EXOTEL_API_DOMAIN configuration.',
      attemptCount: 0,
    };
  }
  const endpoint = `${baseUrl}/v1/Accounts/${encodeURIComponent(cfg.accountSid)}/Sms/send.json`;
  const authHeader = `Basic ${Buffer.from(`${cfg.apiKey}:${cfg.apiToken}`).toString('base64')}`;

  const formParams = new URLSearchParams();
  formParams.set('From', cfg.senderId);
  formParams.set('To', phoneCheck.e164);
  formParams.set('Body', input.body.slice(0, 900));
  formParams.set('DltEntityId', cfg.dltEntityId);
  formParams.set('DltTemplateId', cfg.dltTemplateId);
  formParams.set('SmsType', 'transactional');
  if (input.customField) {
    formParams.set('CustomField', input.customField.slice(0, 128));
  }
  const callbackUrl = input.statusCallbackUrl || cfg.statusCallbackUrl;
  if (callbackUrl && /^https?:\/\//i.test(callbackUrl)) {
    formParams.set('StatusCallback', callbackUrl);
  }

  // Controlled retry only before provider acceptance (network error / 5xx).
  // Never resend if provider already accepted HTTP 2xx with a message SID.
  const maxAttempts = 2;
  let lastError = 'Unknown network error contacting Exotel.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formParams.toString(),
      });

      const rawText = await response.text().catch(() => '');

      if (response.ok) {
        let smsData: {
          SMSMessage?: {
            Sid?: string;
            Status?: string;
            DetailedStatus?: string;
            DetailedStatusCode?: number;
          };
        } = {};
        try {
          smsData = JSON.parse(rawText) as typeof smsData;
        } catch {
          smsData = {};
        }

        const msg = smsData.SMSMessage;
        const sid = msg?.Sid?.trim() || '';
        if (!sid) {
          return {
            ok: false,
            provider: 'exotel',
            channel: 'exotel_sms',
            toE164: phoneCheck.e164,
            providerMessageId: '',
            submissionStatus: 'failed',
            deliveryStatus: 'unknown',
            detailedStatus: 'MISSING_PROVIDER_SID',
            errorCode: 'EXOTEL_INVALID_RESPONSE',
            errorMessage: 'SMS gateway returned HTTP 200 without a message SID; delivery cannot be confirmed.',
            attemptCount: attempt,
          };
        }

        const deliveryStatus = mapExotelStatusToDelivery(
          msg?.Status,
          msg?.DetailedStatus,
          msg?.DetailedStatusCode ?? null
        );
        // HTTP 200 acceptance means request submitted/pending unless provider explicitly reported delivered/failed
        const normalizedDelivery: NotificationDeliveryStatus =
          deliveryStatus === 'unknown' ? 'submitted' : deliveryStatus;

        return {
          ok: normalizedDelivery !== 'failed',
          provider: 'exotel',
          channel: 'exotel_sms',
          toE164: phoneCheck.e164,
          providerMessageId: sid,
          submissionStatus: normalizedDelivery === 'failed' ? 'failed' : 'submitted',
          deliveryStatus: normalizedDelivery,
          detailedStatus: msg?.DetailedStatus || msg?.Status || 'SUBMITTED_TO_EXOTEL',
          errorMessage: normalizedDelivery === 'failed' ? `Provider reported ${msg?.DetailedStatus || msg?.Status}` : '',
          attemptCount: attempt,
        };
      }

      let providerMsg = `Exotel API error (HTTP ${response.status})`;
      try {
        const parsedErr = JSON.parse(rawText) as { RestException?: { Message?: string } };
        if (parsedErr.RestException?.Message) {
          providerMsg = `Exotel API (${response.status}): ${parsedErr.RestException.Message}`;
        }
      } catch {
        if (rawText) providerMsg = `${providerMsg}: ${rawText.slice(0, 140)}`;
      }
      lastError = providerMsg;

      // Do not retry 4xx client/DLT/auth errors
      if (response.status >= 400 && response.status < 500) {
        return {
          ok: false,
          provider: 'exotel',
          channel: 'exotel_sms',
          toE164: phoneCheck.e164,
          providerMessageId: '',
          submissionStatus: 'failed',
          deliveryStatus: 'failed',
          detailedStatus: `HTTP_${response.status}`,
          errorCode: `EXOTEL_HTTP_${response.status}`,
          errorMessage: providerMsg.slice(0, 280),
          attemptCount: attempt,
        };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error calling Exotel SMS API';
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  return {
    ok: false,
    provider: 'exotel',
    channel: 'exotel_sms',
    toE164: phoneCheck.e164,
    providerMessageId: '',
    submissionStatus: 'failed',
    deliveryStatus: 'failed',
    detailedStatus: 'DISPATCH_FAILED_AFTER_RETRY',
    errorCode: 'EXOTEL_NETWORK_OR_5XX',
    errorMessage: lastError.slice(0, 280),
    attemptCount: maxAttempts,
  };
}

export async function getDeliveryStatus(smsSid: string): Promise<DeliveryStatusQueryResult> {
  const cleanSid = (smsSid || '').trim();
  if (!cleanSid) {
    return {
      ok: false,
      providerMessageId: '',
      deliveryStatus: 'unknown',
      detailedStatus: 'MISSING_SMS_SID',
      errorMessage: 'No Exotel SMS SID recorded for this notification.',
    };
  }

  if (cleanSid.startsWith('sim_')) {
    return {
      ok: true,
      providerMessageId: cleanSid,
      deliveryStatus: 'simulated',
      detailedStatus: 'SAFE_TEST_MODE_SIMULATION',
    };
  }

  const cfg = getExotelConfig();
  if (!cfg.configured) {
    return {
      ok: false,
      providerMessageId: cleanSid,
      deliveryStatus: 'unknown',
      detailedStatus: 'PROVIDER_NOT_CONFIGURED',
      errorMessage: 'Exotel credentials are unavailable to query live delivery status.',
    };
  }

  let baseUrl = '';
  try {
    baseUrl = buildExotelBaseUrl(cfg.apiDomain);
  } catch (err) {
    return {
      ok: false,
      providerMessageId: cleanSid,
      deliveryStatus: 'unknown',
      detailedStatus: 'INVALID_EXOTEL_DOMAIN',
      errorMessage: err instanceof Error ? err.message : 'Invalid EXOTEL_API_DOMAIN configuration.',
    };
  }
  const endpoint = `${baseUrl}/v1/Accounts/${encodeURIComponent(cfg.accountSid)}/SMS/Messages/${encodeURIComponent(cleanSid)}.json`;
  const authHeader = `Basic ${Buffer.from(`${cfg.apiKey}:${cfg.apiToken}`).toString('base64')}`;

  try {
    const response = await fetchWithTimeout(endpoint, {
      method: 'GET',
      headers: { Authorization: authHeader },
    });

    if (!response.ok) {
      return {
        ok: false,
        providerMessageId: cleanSid,
        deliveryStatus: 'unknown',
        detailedStatus: `HTTP_${response.status}`,
        errorMessage: `Exotel status lookup returned HTTP ${response.status}.`,
      };
    }

    const payload = (await response.json()) as {
      SMSMessage?: {
        Status?: string;
        DetailedStatus?: string;
        DetailedStatusCode?: number;
        SmsUnits?: number;
      };
    };

    const msg = payload.SMSMessage;
    const deliveryStatus = mapExotelStatusToDelivery(
      msg?.Status,
      msg?.DetailedStatus,
      msg?.DetailedStatusCode ?? null
    );

    return {
      ok: true,
      providerMessageId: cleanSid,
      deliveryStatus,
      detailedStatus: msg?.DetailedStatus || msg?.Status || 'STATUS_RETRIEVED',
      detailedStatusCode: msg?.DetailedStatusCode,
      smsUnits: msg?.SmsUnits,
    };
  } catch (err) {
    return {
      ok: false,
      providerMessageId: cleanSid,
      deliveryStatus: 'unknown',
      detailedStatus: 'STATUS_LOOKUP_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Unable to reach Exotel status endpoint.',
    };
  }
}

export function processDeliveryCallback(rawPayload: Record<string, unknown>): ParsedProviderCallback {
  const sid = String(rawPayload.SmsSid || rawPayload.Sid || '').trim();
  const toPhone = String(rawPayload.To || '').trim();
  const rawStatus = String(rawPayload.Status || '').trim();
  const detailedStatus = String(rawPayload.DetailedStatus || rawStatus || '').trim();
  const detailedCodeRaw = Number(rawPayload.DetailedStatusCode);
  const detailedStatusCode = Number.isFinite(detailedCodeRaw) ? detailedCodeRaw : undefined;
  const customField = String(rawPayload.CustomField || '').trim();

  if (!sid) {
    return {
      valid: false,
      providerMessageId: '',
      toPhone,
      rawStatus,
      deliveryStatus: 'unknown',
      detailedStatus: 'MISSING_SMS_SID',
      customField,
    };
  }

  return {
    valid: true,
    providerMessageId: sid,
    toPhone,
    rawStatus,
    deliveryStatus: mapExotelStatusToDelivery(rawStatus, detailedStatus, detailedStatusCode ?? null),
    detailedStatus: detailedStatus || rawStatus || 'CALLBACK_RECEIVED',
    detailedStatusCode,
    customField,
  };
}
