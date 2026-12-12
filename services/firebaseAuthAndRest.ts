import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseAppletConfig {
  const cfgPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
  const raw = fs.readFileSync(cfgPath, 'utf8');
  return JSON.parse(raw) as FirebaseAppletConfig;
}

const firebaseConfig = loadFirebaseConfig();
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId || '(default)';

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  idToken: string;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let certCache: CertCache = { certs: {}, expiresAtMs: 0 };

async function getFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && Object.keys(certCache.certs).length > 0 && now < certCache.expiresAtMs) {
    return certCache.certs;
  }

  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public certificates (HTTP ${res.status}).`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  const certs = (await res.json()) as Record<string, string>;
  certCache = {
    certs,
    expiresAtMs: now + Math.max(60, maxAgeSec) * 1000,
  };
  return certs;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing Firebase authentication token.');
  }
  const parts = idToken.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8')) as {
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Firebase token signing algorithm.');
  }

  const expectedIss = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.iss !== expectedIss) {
    throw new Error('Invalid Firebase token issuer.');
  }
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Invalid Firebase token audience.');
  }
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length > 128) {
    throw new Error('Invalid Firebase token subject.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase authentication token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Invalid Firebase token issued-at timestamp.');
  }

  let certs = await getFirebasePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await getFirebasePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw new Error('Unable to match Firebase signing certificate key ID.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = decodeBase64Url(sigB64);
  if (!verifier.verify(pem, signature)) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : 'SAKHI Member',
    idToken: idToken.trim(),
  };
}

// --- Firestore REST API Helpers (Executes under caller's Firebase ID token & firestore.rules) ---

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields: Record<string, FirestoreValue> } };

export function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val) return null;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) return (val.arrayValue.values || []).map((v) => fromFirestoreValue(v));
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function fromFirestoreDoc(doc: {
  name?: string;
  fields?: Record<string, FirestoreValue>;
}): { id: string; data: Record<string, unknown> } {
  const fullName = doc.name || '';
  const id = fullName.split('/').pop() || '';
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    data[k] = fromFirestoreValue(v);
  }
  return { id, data };
}

function getFirestoreDbRoot(): string {
  return `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
}

export async function firestoreGetDocument(
  collectionPath: string,
  docId: string,
  idToken: string
): Promise<{ exists: boolean; id: string; data?: Record<string, unknown>; status: number }> {
  const url = `https://firestore.googleapis.com/v1/${getFirestoreDbRoot()}/${collectionPath}/${encodeURIComponent(docId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  });

  if (res.status === 404) {
    return { exists: false, id: docId, status: 404 };
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore GET ${collectionPath}/${docId} failed (${res.status}): ${txt.slice(0, 180)}`);
  }
  const json = (await res.json()) as { name?: string; fields?: Record<string, FirestoreValue> };
  const parsed = fromFirestoreDoc(json);
  return { exists: true, id: parsed.id || docId, data: parsed.data, status: 200 };
}

export async function firestoreQueryOwnedDocs(params: {
  parentSubpath?: string;
  collectionId: string;
  ownerId: string;
  idToken: string;
  limitCount?: number;
}): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const parent = params.parentSubpath
    ? `${getFirestoreDbRoot()}/${params.parentSubpath}`
    : getFirestoreDbRoot();
  const url = `https://firestore.googleapis.com/v1/${parent}:runQuery`;

  const body = {
    structuredQuery: {
      from: [{ collectionId: params.collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'ownerId' },
          op: 'EQUAL',
          value: { stringValue: params.ownerId },
        },
      },
      limit: params.limitCount ?? 30,
    },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firestore runQuery ${params.collectionId} failed (${res.status}): ${txt.slice(0, 180)}`);
  }

  const rows = (await res.json()) as Array<{
    document?: { name?: string; fields?: Record<string, FirestoreValue> };
  }>;

  return rows
    .filter((r) => Boolean(r.document))
    .map((r) => fromFirestoreDoc(r.document!));
}

export async function firestoreQueryAlertLogs(params: {
  alertId: string;
  ownerId: string;
  idToken: string;
}): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const url = `https://firestore.googleapis.com/v1/${getFirestoreDbRoot()}:runQuery`;
  const body = {
    structuredQuery: {
      from: [{ collectionId: 'notificationLogs' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            {
              fieldFilter: {
                field: { fieldPath: 'ownerId' },
                op: 'EQUAL',
                value: { stringValue: params.ownerId },
              },
            },
            {
              fieldFilter: {
                field: { fieldPath: 'alertId' },
                op: 'EQUAL',
                value: { stringValue: params.alertId },
              },
            },
          ],
        },
      },
      limit: 20,
    },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    return [];
  }

  const rows = (await res.json()) as Array<{
    document?: { name?: string; fields?: Record<string, FirestoreValue> };
  }>;

  return rows
    .filter((r) => Boolean(r.document))
    .map((r) => fromFirestoreDoc(r.document!));
}

export interface CommitWriteItem {
  collectionPath: string;
  docId: string;
  fields: Record<string, unknown>;
  serverTimestampFields?: string[];
  updateMaskFields?: string[];
  existsPrecondition?: boolean;
}

export async function firestoreCommitWrites(
  items: CommitWriteItem[],
  idToken: string
): Promise<{ ok: boolean; alreadyExistsConflict?: boolean; error?: string }> {
  if (items.length === 0) return { ok: true };

  const dbRoot = getFirestoreDbRoot();
  const writes: Array<Record<string, unknown>> = [];

  for (const item of items) {
    const docName = `${dbRoot}/${item.collectionPath}/${item.docId}`;
    const fsFields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(item.fields)) {
      if (v !== undefined) fsFields[k] = toFirestoreValue(v);
    }

    const writeObj: Record<string, unknown> = {
      update: {
        name: docName,
        fields: fsFields,
      },
    };

    if (item.updateMaskFields && item.updateMaskFields.length > 0) {
      writeObj.updateMask = { fieldPaths: item.updateMaskFields };
    }
    if (typeof item.existsPrecondition === 'boolean') {
      writeObj.currentDocument = { exists: item.existsPrecondition };
    }
    if (item.serverTimestampFields && item.serverTimestampFields.length > 0) {
      writeObj.updateTransforms = item.serverTimestampFields.map((fp) => ({
        fieldPath: fp,
        setToServerValue: 'REQUEST_TIME',
      }));
    }

    writes.push(writeObj);
  }

  const url = `https://firestore.googleapis.com/v1/${dbRoot}:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });

  if (res.ok) {
    return { ok: true };
  }

  const errText = await res.text().catch(() => '');
  const isConflict = res.status === 409 || errText.includes('ALREADY_EXISTS') || errText.includes('FAILED_PRECONDITION');
  return {
    ok: false,
    alreadyExistsConflict: isConflict,
    error: `Firestore commit failed (${res.status}): ${errText.slice(0, 240)}`,
  };
}
