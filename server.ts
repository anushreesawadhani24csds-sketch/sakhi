import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, type FunctionDeclaration } from '@google/genai';
import { createEmergencyRouter } from './services/emergencyApi.ts';
import { getExotelConfig } from './services/smsService.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Cloud Run terminates TLS at Google Front End and forwards X-Forwarded-Proto / X-Forwarded-For
app.set('trust proxy', 1);

const PORT = Number(process.env.PORT) || 3000;
const DIST_PATH = path.resolve(__dirname, 'dist');
const INDEX_HTML_PATH = path.join(DIST_PATH, 'index.html');
const IS_EXPLICIT_DEV =
  process.env.NODE_ENV === 'development' || process.env.npm_lifecycle_event === 'dev';
const IS_PRODUCTION =
  process.env.NODE_ENV === 'production' || (!IS_EXPLICIT_DEV && fs.existsSync(INDEX_HTML_PATH));

function resolveGeminiModels(): { primary: string; fallback: string } {
  const raw = (process.env.GEMINI_MODEL || '').trim();
  const isValidModelName =
    /^gemini-[a-z0-9._-]+$/i.test(raw) &&
    !/^gemini-(1\.|2\.0|pro$|pro-vision)/i.test(raw);
  const primary = isValidModelName ? raw : 'gemini-3.5-flash-lite';
  const fallback = primary === 'gemini-3.5-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite';
  return { primary, fallback };
}

const { primary: GEMINI_MODEL, fallback: GEMINI_FALLBACK_MODEL } = resolveGeminiModels();

// Karnataka bounding box for locationBias (prioritizes Karnataka without blocking explicit out-of-state queries)
const KARNATAKA_RECTANGLE = {
  low: { latitude: 11.55, longitude: 74.05 },
  high: { latitude: 18.48, longitude: 78.59 },
};

const GMP_SOLUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));
app.use('/api/emergency', createEmergencyRouter());

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getMapsApiKey(): string {
  return (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
}

function getPublicAppUrl(): string {
  const raw = (process.env.APP_URL || '').trim();
  if (!raw || raw.includes('MY_APP_URL') || !/^https?:\/\//i.test(raw)) {
    return '';
  }
  return raw.replace(/\/+$/, '');
}

function getMapsReferer(req?: express.Request): string {
  const reqOrigin = req?.get('origin') || req?.get('referer');
  if (reqOrigin) return reqOrigin;

  const publicUrl = getPublicAppUrl();
  if (publicUrl) return `${publicUrl}/`;

  const host = (req?.get('host') || '').trim();
  if (host && (!IS_PRODUCTION || !/^(localhost|127\.0\.0\.1)(:|$)/i.test(host))) {
    return `${req?.protocol || 'https'}://${host}/`;
  }

  return IS_PRODUCTION ? '' : `http://localhost:${PORT}/`;
}

// Haversine helper (km)
function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isValidCoord(lat: unknown, lng: unknown): lat is number {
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

// Standard Google Encoded Polyline Algorithm decoder -> [lat, lng][]
function decodePolyline(encoded: string): [number, number][] {
  const points: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface GoogleErrorInfo {
  status: number;
  isQuota: boolean;
  message: string;
}

function parseGoogleError(status: number, bodyText: string): GoogleErrorInfo {
  let msg = `Google Maps request failed (HTTP ${status}).`;
  let isQuota = status === 429;
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string; status?: string } };
    if (parsed.error?.message) msg = parsed.error.message;
    if (parsed.error?.status === 'RESOURCE_EXHAUSTED') isQuota = true;
  } catch {
    // keep default
  }
  return { status, isQuota, message: msg };
}

function getCurrentIstHour(): number {
  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      hour12: false,
    }).format(new Date());
    const h = Number(formatted);
    return Number.isFinite(h) ? h : new Date().getHours();
  } catch {
    return new Date().getHours();
  }
}

interface GeoSearchResult {
  id: string;
  placeId?: string;
  label: string;
  secondaryText?: string;
  lat?: number;
  lng?: number;
  category: string;
  source: string;
}

type NearbyServiceCategory = 'police' | 'hospital' | 'pharmacy' | 'transit' | 'public';

interface NearbyServiceItem {
  id: string;
  name: string;
  type: NearbyServiceCategory;
  lat: number;
  lng: number;
  distanceKm: number;
  address: string;
  phone?: string;
  businessStatus?: string;
  googleMapsUri?: string;
  directionsUri?: string;
  rating?: number;
  userRatingCount?: number;
  primaryTypeDisplayName?: string;
  source: 'google_places' | 'unavailable';
}

interface RouteFactorItem {
  label: string;
  score: number | null;
  provenance: 'verified' | 'estimated' | 'unavailable' | 'user_feedback';
  detail: string;
}

interface EvaluatedRouteItem {
  id: string;
  name: string;
  classification: 'GREEN' | 'ORANGE' | 'RED';
  safetyScore: number;
  distanceKm: number;
  durationMin: number;
  coordinates: [number, number][];
  nearbyPoliceCount: number;
  nearbyHospitalCount: number;
  dataFreshness: string;
  safetyServiceSource: string;
  routeLabels?: string[];
  factors: RouteFactorItem[];
}

// --- Core Google Maps Platform Service Helpers (shared by REST endpoints and Gemini tools) ---

async function googlePlacesTextSearch(
  query: string,
  referer: string,
  maxResultCount = 6
): Promise<{ results: GeoSearchResult[]; error?: GoogleErrorInfo }> {
  const apiKey = getMapsApiKey();
  if (!apiKey) {
    return {
      results: [],
      error: { status: 503, isQuota: false, message: 'Google Maps API key is not configured on the server.' },
    };
  }

  const response = await fetchWithTimeout('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.location,places.primaryType',
      Referer: referer,
    },
    body: JSON.stringify({
      textQuery: query,
      languageCode: 'en',
      pageSize: maxResultCount,
      locationBias: { rectangle: KARNATAKA_RECTANGLE },
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    return { results: [], error: parseGoogleError(response.status, errText) };
  }

  const data = (await response.json()) as {
    places?: Array<{
      id?: string;
      displayName?: { text?: string };
      formattedAddress?: string;
      location?: { latitude?: number; longitude?: number };
      primaryType?: string;
    }>;
  };

  const results: GeoSearchResult[] = (data.places ?? [])
    .filter((p) => isValidCoord(p.location?.latitude, p.location?.longitude))
    .map((p, idx) => {
      const name = p.displayName?.text?.trim() || '';
      const addr = p.formattedAddress?.trim() || '';
      const label = name && addr && !addr.toLowerCase().startsWith(name.toLowerCase()) ? `${name}, ${addr}` : addr || name;
      return {
        id: p.id || `gp_${idx}`,
        placeId: p.id,
        label,
        secondaryText: addr,
        lat: p.location!.latitude!,
        lng: p.location!.longitude!,
        category: p.primaryType || 'place',
        source: 'google_places',
      };
    });

  return { results };
}

const NEARBY_CATEGORY_TYPES: Record<NearbyServiceCategory, string[]> = {
  police: ['police'],
  hospital: ['hospital'],
  pharmacy: ['pharmacy'],
  transit: ['transit_station', 'bus_station', 'train_station', 'subway_station'],
  public: ['shopping_mall', 'department_store', 'park', 'library', 'university'],
};

const NEARBY_CATEGORY_FALLBACK_LABEL: Record<NearbyServiceCategory, string> = {
  police: 'Police Station',
  hospital: 'Hospital',
  pharmacy: 'Pharmacy',
  transit: 'Transit Station',
  public: 'Public Place',
};

function classifyNearbyCategory(
  primaryType: string | undefined,
  types: string[] | undefined,
  fallback: NearbyServiceCategory
): NearbyServiceCategory {
  const candidates = [primaryType, ...(types ?? [])].filter((v): v is string => Boolean(v));
  for (const t of candidates) {
    if (NEARBY_CATEGORY_TYPES.police.includes(t)) return 'police';
    if (NEARBY_CATEGORY_TYPES.hospital.includes(t)) return 'hospital';
    if (NEARBY_CATEGORY_TYPES.pharmacy.includes(t)) return 'pharmacy';
    if (NEARBY_CATEGORY_TYPES.transit.includes(t)) return 'transit';
    if (NEARBY_CATEGORY_TYPES.public.includes(t)) return 'public';
  }
  return fallback;
}

async function googlePlacesNearbyServices(
  lat: number,
  lng: number,
  filterType: 'all' | 'core' | NearbyServiceCategory,
  referer: string,
  radiusMeters = 5000
): Promise<{ services: NearbyServiceItem[]; source: 'google_places' | 'unavailable'; error?: GoogleErrorInfo }> {
  const apiKey = getMapsApiKey();
  if (!apiKey) {
    return {
      services: [],
      source: 'unavailable',
      error: { status: 503, isQuota: false, message: 'Google Maps API key is not configured.' },
    };
  }

  const fetchIncludedTypes = async (
    includedPrimaryTypes: string[],
    fallbackCategory: NearbyServiceCategory,
    radius: number,
    maxResultCount: number
  ): Promise<{ items: NearbyServiceItem[]; error?: GoogleErrorInfo }> => {
    const res = await fetchWithTimeout('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.formattedAddress,places.location,places.types,places.primaryType,places.primaryTypeDisplayName,places.nationalPhoneNumber,places.internationalPhoneNumber,places.businessStatus,places.googleMapsUri,places.rating,places.userRatingCount',
        Referer: referer,
      },
      body: JSON.stringify({
        includedPrimaryTypes,
        maxResultCount,
        rankPreference: 'DISTANCE',
        languageCode: 'en',
        locationRestriction: {
          circle: {
            center: { latitude: lat, longitude: lng },
            radius,
          },
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { items: [], error: parseGoogleError(res.status, errText) };
    }

    const payload = (await res.json()) as {
      places?: Array<{
        id?: string;
        displayName?: { text?: string };
        formattedAddress?: string;
        location?: { latitude?: number; longitude?: number };
        types?: string[];
        primaryType?: string;
        primaryTypeDisplayName?: { text?: string };
        nationalPhoneNumber?: string;
        internationalPhoneNumber?: string;
        businessStatus?: string;
        googleMapsUri?: string;
        rating?: number;
        userRatingCount?: number;
      }>;
    };

    const items: NearbyServiceItem[] = (payload.places ?? [])
      .filter((p) => isValidCoord(p.location?.latitude, p.location?.longitude))
      .map((p, idx) => {
        const pLat = p.location!.latitude!;
        const pLng = p.location!.longitude!;
        const category = classifyNearbyCategory(p.primaryType, p.types, fallbackCategory);
        const placeId = p.id || `gp_${category}_${idx}`;
        const directionsUri = p.id
          ? `https://www.google.com/maps/dir/?api=1&destination=${pLat.toFixed(6)},${pLng.toFixed(6)}&destination_place_id=${encodeURIComponent(p.id)}`
          : `https://www.google.com/maps/dir/?api=1&destination=${pLat.toFixed(6)},${pLng.toFixed(6)}`;
        return {
          id: placeId,
          name: p.displayName?.text?.trim() || NEARBY_CATEGORY_FALLBACK_LABEL[category],
          type: category,
          lat: pLat,
          lng: pLng,
          distanceKm: Number(haversineKm(lat, lng, pLat, pLng).toFixed(2)),
          address: p.formattedAddress?.trim() || 'Address unavailable in Google Places',
          phone: p.nationalPhoneNumber || p.internationalPhoneNumber || undefined,
          businessStatus: p.businessStatus,
          googleMapsUri:
            p.googleMapsUri || `https://www.google.com/maps/search/?api=1&query=${pLat.toFixed(6)},${pLng.toFixed(6)}`,
          directionsUri,
          rating: typeof p.rating === 'number' ? p.rating : undefined,
          userRatingCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : undefined,
          primaryTypeDisplayName: p.primaryTypeDisplayName?.text?.trim() || undefined,
          source: 'google_places',
        };
      });

    return { items };
  };

  const runBatch = async (radius: number): Promise<{ items: NearbyServiceItem[]; error?: GoogleErrorInfo }> => {
    if (filterType === 'all') {
      const allPrimaryTypes = Array.from(
        new Set([
          ...NEARBY_CATEGORY_TYPES.police,
          ...NEARBY_CATEGORY_TYPES.hospital,
          ...NEARBY_CATEGORY_TYPES.pharmacy,
          ...NEARBY_CATEGORY_TYPES.transit,
          ...NEARBY_CATEGORY_TYPES.public,
        ])
      );
      return fetchIncludedTypes(allPrimaryTypes, 'public', radius, 20);
    }
    if (filterType === 'core') {
      return fetchIncludedTypes(
        [...NEARBY_CATEGORY_TYPES.police, ...NEARBY_CATEGORY_TYPES.hospital],
        'police',
        radius,
        14
      );
    }
    return fetchIncludedTypes(NEARBY_CATEGORY_TYPES[filterType], filterType, radius, 14);
  };

  let response = await runBatch(radiusMeters);
  if (response.items.length === 0 && !response.error && radiusMeters < 15000) {
    response = await runBatch(15000);
  }

  if (response.items.length === 0 && response.error) {
    return { services: [], source: 'unavailable', error: response.error };
  }

  const maxResults = filterType === 'all' ? 20 : 14;
  const deduped = Array.from(new Map(response.items.map((item) => [item.id, item])).values())
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, maxResults);

  return { services: deduped, source: 'google_places' };
}

async function googleComputeAndEvaluateRoutes(params: {
  origin: { lat: number; lng: number };
  destination: { lat: number; lng: number };
  travelMode: string;
  feedbackAdjustment: number;
  referer: string;
}): Promise<{
  routes: EvaluatedRouteItem[];
  nearbyServices: NearbyServiceItem[];
  disclaimer: string;
  error?: GoogleErrorInfo;
}> {
  const apiKey = getMapsApiKey();
  if (!apiKey) {
    return {
      routes: [],
      nearbyServices: [],
      disclaimer: 'Google Maps API key is missing.',
      error: { status: 503, isQuota: false, message: 'Google Maps API key is not configured on the server.' },
    };
  }

  const validMode = ['walking', 'transit', 'cab', 'driving'].includes(params.travelMode)
    ? params.travelMode
    : 'cab';
  const googleTravelMode =
    validMode === 'walking' ? 'WALK' : validMode === 'transit' ? 'TRANSIT' : 'DRIVE';

  const requestBody: Record<string, unknown> = {
    origin: {
      location: { latLng: { latitude: params.origin.lat, longitude: params.origin.lng } },
    },
    destination: {
      location: { latLng: { latitude: params.destination.lat, longitude: params.destination.lng } },
    },
    travelMode: googleTravelMode,
    languageCode: 'en',
    units: 'METRIC',
  };

  if (googleTravelMode === 'DRIVE') {
    requestBody.routingPreference = 'TRAFFIC_AWARE';
    requestBody.computeAlternativeRoutes = true;
  }

  const midLat = (params.origin.lat + params.destination.lat) / 2;
  const midLng = (params.origin.lng + params.destination.lng) / 2;
  const straightDistKm = haversineKm(
    params.origin.lat,
    params.origin.lng,
    params.destination.lat,
    params.destination.lng
  );
  const corridorRadius = Math.min(25000, Math.max(4500, Math.round(straightDistKm * 550)));

  const [routesRes, nearbyData] = await Promise.all([
    fetchWithTimeout('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
        'X-Goog-FieldMask':
          'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.routeLabels,routes.legs.steps.navigationInstruction,routes.legs.steps.distanceMeters',
        Referer: params.referer,
      },
      body: JSON.stringify(requestBody),
    }),
    googlePlacesNearbyServices(midLat, midLng, 'core', params.referer, corridorRadius),
  ]);

  if (!routesRes.ok) {
    const errText = await routesRes.text().catch(() => '');
    return {
      routes: [],
      nearbyServices: nearbyData.services,
      disclaimer: '',
      error: parseGoogleError(routesRes.status, errText),
    };
  }

  const routesJson = (await routesRes.json()) as {
    routes?: Array<{
      distanceMeters?: number;
      duration?: string;
      polyline?: { encodedPolyline?: string };
      routeLabels?: string[];
      legs?: Array<{
        steps?: Array<{
          distanceMeters?: number;
          navigationInstruction?: { instructions?: string; maneuver?: string };
        }>;
      }>;
    }>;
  };

  const apiRoutes = (routesJson.routes ?? []).slice(0, 3);
  if (apiRoutes.length === 0) {
    return {
      routes: [],
      nearbyServices: nearbyData.services,
      disclaimer: 'Google Routes API returned no drivable/walkable routes between these points.',
    };
  }

  const istHour = getCurrentIstHour();
  const isNight = istHour >= 20 || istHour < 6;
  const fbDelta =
    typeof params.feedbackAdjustment === 'number'
      ? Math.max(-10, Math.min(10, params.feedbackAdjustment))
      : 0;

  const evaluatedRoutes: EvaluatedRouteItem[] = apiRoutes.map((r, idx) => {
    const encoded = r.polyline?.encodedPolyline || '';
    const coords: [number, number][] = encoded
      ? decodePolyline(encoded)
      : [
          [params.origin.lat, params.origin.lng],
          [params.destination.lat, params.destination.lng],
        ];

    const distanceMeters = r.distanceMeters ?? Math.round(straightDistKm * 1000);
    const distanceKm = Number((distanceMeters / 1000).toFixed(2));
    const durationSec = r.duration ? Number(r.duration.replace('s', '')) : 0;
    const durationMin = Math.max(1, Math.round(durationSec / 60));

    const steps = r.legs?.flatMap((l) => l.steps ?? []) ?? [];
    const maneuverCount = steps.length;
    const arterialKeywords = /(road|rd|highway|nh|sh|outer ring|ring road|main|avenue|cross|flyover|bypass|bridge|circle|junction)/i;
    const majorRoadDist = steps
      .filter((s) => arterialKeywords.test(s.navigationInstruction?.instructions || ''))
      .reduce((sum, s) => sum + (s.distanceMeters || 0), 0);
    const majorRoadRatio = Math.min(1, majorRoadDist / Math.max(distanceMeters, 1));

    const sampleStep = Math.max(1, Math.floor(coords.length / 10));
    const samplePoints = coords.filter((_, i) => i % sampleStep === 0);
    const policeNearRoute = nearbyData.services.filter(
      (s) =>
        s.type === 'police' &&
        samplePoints.some(([pLat, pLng]) => haversineKm(pLat, pLng, s.lat, s.lng) <= 2.2)
    ).length;
    const hospitalsNearRoute = nearbyData.services.filter(
      (s) =>
        s.type === 'hospital' &&
        samplePoints.some(([pLat, pLng]) => haversineKm(pLat, pLng, s.lat, s.lng) <= 2.2)
    ).length;

    const emergencyProximityScore =
      nearbyData.source === 'google_places'
        ? Math.min(96, 40 + policeNearRoute * 16 + hospitalsNearRoute * 9)
        : 50;

    const roadStructureScore = Math.round(
      Math.max(32, Math.min(95, 48 + majorRoadRatio * 34 + Math.max(0, 14 - maneuverCount * 0.45)))
    );

    const visibilityScore = Math.round(
      Math.max(28, Math.min(92, 68 + majorRoadRatio * 18 - (isNight ? 16 : 0)))
    );

    const rawScore =
      emergencyProximityScore * 0.42 +
      roadStructureScore * 0.35 +
      visibilityScore * 0.23 +
      fbDelta;

    const safetyScore = Math.round(Math.max(22, Math.min(95, rawScore)));
    const classification: 'GREEN' | 'ORANGE' | 'RED' =
      safetyScore >= 72 ? 'GREEN' : safetyScore >= 50 ? 'ORANGE' : 'RED';

    const labels = r.routeLabels ?? [];
    const routeName =
      idx === 0 || labels.includes('DEFAULT_ROUTE')
        ? 'Primary Google Route'
        : `Alternative Corridor ${idx}`;

    const factors: RouteFactorItem[] = [
      {
        label: 'Police & Medical Proximity',
        score: nearbyData.source === 'google_places' ? emergencyProximityScore : null,
        provenance: nearbyData.source === 'google_places' ? 'verified' : 'unavailable',
        detail:
          nearbyData.source === 'google_places'
            ? `${policeNearRoute} police stations · ${hospitalsNearRoute} hospitals within 2.2 km of route`
            : 'Nearby Google Places service lookup unavailable for this check',
      },
      {
        label: 'Road Structure & Arterial Steps',
        score: roadStructureScore,
        provenance: 'verified',
        detail: `${Math.round(majorRoadRatio * 100)}% major/named corridors across ${maneuverCount} navigation steps`,
      },
      {
        label: 'Time-of-Day Visibility Context',
        score: visibilityScore,
        provenance: 'estimated',
        detail: isNight
          ? `Nighttime IST (${istHour}:00) heuristic favoring arterial roads`
          : `Daytime IST (${istHour}:00) commercial/commute activity estimate`,
      },
      {
        label: 'Karnataka Crime, Streetlight & Crowd Data',
        score: null,
        provenance: 'unavailable',
        detail:
          'Unavailable: verified Karnataka crime logs, municipal street-lighting telemetry, and live crowd feeds are not connected.',
      },
    ];

    if (fbDelta !== 0) {
      factors.push({
        label: 'Your Past Journey Feedback',
        score: Math.max(0, Math.min(100, 65 + fbDelta * 3)),
        provenance: 'user_feedback',
        detail: `Adjusted by ${fbDelta > 0 ? `+${fbDelta}` : fbDelta} pts from your saved SAKHI trip ratings`,
      });
    }

    return {
      id: `groute_${idx + 1}`,
      name: routeName,
      classification,
      safetyScore,
      distanceKm,
      durationMin,
      coordinates: coords,
      nearbyPoliceCount: policeNearRoute,
      nearbyHospitalCount: hospitalsNearRoute,
      dataFreshness: 'Live Google Routes API',
      safetyServiceSource:
        nearbyData.source === 'google_places'
          ? 'Live Google Places (New)'
          : 'Nearby places unavailable',
      routeLabels: labels,
      factors,
    };
  });

  evaluatedRoutes.sort((a, b) => b.safetyScore - a.safetyScore);

  return {
    routes: evaluatedRoutes,
    nearbyServices: nearbyData.services,
    disclaimer:
      'Distance and travel duration come directly from Google Routes API. Safety scores combine verified nearby Google Places police/hospital counts, route road structure, and time-of-day heuristics. Verified Karnataka crime statistics, street-lighting, and live crowd feeds are unavailable—always stay alert.',
  };
}

// --- API Endpoints ---

app.get('/api/health', (_req, res) => {
  const exotelCfg = getExotelConfig();
  return res.json({
    ok: true,
    status: 'ok',
    service: 'sakhi',
    environment: IS_PRODUCTION ? 'production' : 'development',
    exotelConfigured: exotelCfg.configured,
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    hasMapsKey: Boolean(getMapsApiKey()),
    geminiModel: GEMINI_MODEL,
    timestampIso: new Date().toISOString(),
  });
});

// 1. Places API (New) Autocomplete proxy (Karnataka-biased, allows global search when specified)
app.post('/api/places/autocomplete', async (req, res) => {
  try {
    const { input, sessionToken, origin } = req.body ?? {};
    const q = typeof input === 'string' ? input.trim() : '';
    if (q.length < 2 || q.length > 140) {
      return res.status(400).json({ error: 'Search query must be 2 to 140 characters.' });
    }

    const apiKey = getMapsApiKey();
    if (!apiKey) {
      return res.status(503).json({
        error: 'Google Maps API key is not configured on the server.',
        suggestions: [],
      });
    }

    const body: Record<string, unknown> = {
      input: q,
      languageCode: 'en',
      locationBias: { rectangle: KARNATAKA_RECTANGLE },
    };
    if (typeof sessionToken === 'string' && sessionToken.trim()) {
      body.sessionToken = sessionToken.trim();
    }
    if (origin && isValidCoord(origin.lat, origin.lng)) {
      body.origin = { latitude: origin.lat, longitude: origin.lng };
    }

    const response = await fetchWithTimeout('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
        'X-Goog-FieldMask':
          'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types',
        Referer: getMapsReferer(req),
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      const parsed = parseGoogleError(response.status, errText);
      return res.status(parsed.isQuota ? 429 : response.status).json({
        error: parsed.message,
        code: parsed.isQuota ? 'RESOURCE_EXHAUSTED' : 'PLACES_ERROR',
        suggestions: [],
      });
    }

    const data = (await response.json()) as {
      suggestions?: Array<{
        placePrediction?: {
          placeId?: string;
          text?: { text?: string };
          structuredFormat?: {
            mainText?: { text?: string };
            secondaryText?: { text?: string };
          };
          types?: string[];
        };
      }>;
    };

    const suggestions: GeoSearchResult[] = (data.suggestions ?? [])
      .map((s, idx): GeoSearchResult | null => {
        const pred = s.placePrediction;
        if (!pred?.placeId || !pred.text?.text) return null;
        return {
          id: pred.placeId || `ac_${idx}`,
          placeId: pred.placeId,
          label: pred.text.text,
          secondaryText: pred.structuredFormat?.secondaryText?.text,
          category: pred.types?.[0] || 'place',
          source: 'google_places',
        };
      })
      .filter((x): x is GeoSearchResult => x !== null);

    return res.json({ suggestions, source: 'google_places' });
  } catch (err) {
    console.error('Places autocomplete error:', err);
    return res.status(500).json({ error: 'Unable to fetch place suggestions right now.', suggestions: [] });
  }
});

// 2. Places API (New) Place Details proxy
app.get('/api/places/details', async (req, res) => {
  try {
    const placeId = typeof req.query.placeId === 'string' ? req.query.placeId.trim() : '';
    const sessionToken = typeof req.query.sessionToken === 'string' ? req.query.sessionToken.trim() : '';
    if (!placeId) {
      return res.status(400).json({ error: 'placeId query parameter is required.' });
    }

    const apiKey = getMapsApiKey();
    if (!apiKey) {
      return res.status(503).json({ error: 'Google Maps API key is not configured on the server.' });
    }

    const url = new URL(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`);
    if (sessionToken) url.searchParams.set('sessionToken', sessionToken);
    url.searchParams.set('languageCode', 'en');

    const response = await fetchWithTimeout(url.toString(), {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
        'X-Goog-FieldMask': 'id,displayName,formattedAddress,location',
        Referer: getMapsReferer(req),
      },
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      const parsed = parseGoogleError(response.status, errText);
      return res.status(parsed.isQuota ? 429 : response.status).json({
        error: parsed.message,
        code: parsed.isQuota ? 'RESOURCE_EXHAUSTED' : 'PLACES_DETAILS_ERROR',
      });
    }

    const p = (await response.json()) as {
      id?: string;
      displayName?: { text?: string };
      formattedAddress?: string;
      location?: { latitude?: number; longitude?: number };
    };

    if (!isValidCoord(p.location?.latitude, p.location?.longitude)) {
      return res.status(404).json({ error: 'Selected place has no geographic coordinates.' });
    }

    const name = p.displayName?.text?.trim() || '';
    const addr = p.formattedAddress?.trim() || '';
    const label = name && addr && !addr.toLowerCase().startsWith(name.toLowerCase()) ? `${name}, ${addr}` : addr || name;

    return res.json({
      place: {
        placeId: p.id || placeId,
        label,
        lat: p.location.latitude,
        lng: p.location.longitude,
      },
      source: 'google_places',
    });
  } catch (err) {
    console.error('Place details error:', err);
    return res.status(500).json({ error: 'Unable to fetch place details right now.' });
  }
});

// 3. Text Search endpoint (Karnataka-biased via Places API New)
app.get('/api/geo/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 140) {
    return res.status(400).json({ error: 'Search query must be 2 to 140 characters.' });
  }

  try {
    const { results, error } = await googlePlacesTextSearch(q, getMapsReferer(req), 6);
    if (error) {
      return res.status(error.isQuota ? 429 : error.status).json({
        results: [],
        source: 'unavailable',
        code: error.isQuota ? 'RESOURCE_EXHAUSTED' : 'SEARCH_ERROR',
        error: error.message,
      });
    }
    return res.json({ results, source: 'google_places' });
  } catch (err) {
    console.error('Geo text search error:', err);
    return res.status(500).json({ results: [], source: 'unavailable', error: 'Location search failed.' });
  }
});

// 4. Reverse Geocoding (Google Geocoding REST API v4 with v3 fallback)
app.get('/api/geo/reverse', async (req, res) => {
  const rawLat = typeof req.query.lat === 'string' ? req.query.lat.trim() : '';
  const rawLng = typeof req.query.lng === 'string' ? req.query.lng.trim() : '';
  const lat = rawLat ? Number(rawLat) : NaN;
  const lng = rawLng ? Number(rawLng) : NaN;
  if (!isValidCoord(lat, lng)) {
    return res.status(400).json({ error: 'Invalid coordinates.' });
  }

  const apiKey = getMapsApiKey();
  if (!apiKey) {
    return res.json({
      label: `Coordinates (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      source: 'coordinates_only',
    });
  }

  const referer = getMapsReferer(req);

  // Primary: Geocoding API v4
  try {
    const url = new URL('https://geocode.googleapis.com/v4/geocode/location');
    url.searchParams.set('location.latitude', String(lat));
    url.searchParams.set('location.longitude', String(lng));
    url.searchParams.set('languageCode', 'en');
    url.searchParams.set('regionCode', 'IN');

    const response = await fetchWithTimeout(url.toString(), {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'results.placeId,results.formattedAddress',
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
        Referer: referer,
      },
    });

    if (response.ok) {
      const data = (await response.json()) as {
        results?: Array<{ formattedAddress?: string }>;
      };
      const label = data.results?.[0]?.formattedAddress?.trim();
      if (label) {
        return res.json({ label, source: 'google_geocoding' });
      }
    } else if (response.status === 429) {
      return res.status(429).json({
        label: `Coordinates (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
        source: 'coordinates_only',
        code: 'RESOURCE_EXHAUSTED',
      });
    }
  } catch {
    // Fall through to standard Geocoding REST API
  }

  // Fallback within Google Maps Platform: Geocoding API v3 REST
  try {
    const v3Url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&language=en&region=IN&key=${encodeURIComponent(apiKey)}`;
    const response = await fetchWithTimeout(v3Url, { headers: { Referer: referer } });
    if (response.ok) {
      const data = (await response.json()) as {
        status?: string;
        results?: Array<{ formatted_address?: string }>;
      };
      if (data.status === 'OVER_QUERY_LIMIT') {
        return res.status(429).json({
          label: `Coordinates (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
          source: 'coordinates_only',
          code: 'RESOURCE_EXHAUSTED',
        });
      }
      const label = data.results?.[0]?.formatted_address?.trim();
      if (label) {
        return res.json({ label, source: 'google_geocoding' });
      }
    }
  } catch {
    // Fall through to coordinates label
  }

  return res.json({
    label: `Selected Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
    source: 'coordinates_only',
  });
});

// 5. Nearby Safety Services endpoint (Google Places API New)
app.get('/api/services/nearby', async (req, res) => {
  const rawLat = typeof req.query.lat === 'string' ? req.query.lat.trim() : '';
  const rawLng = typeof req.query.lng === 'string' ? req.query.lng.trim() : '';
  const lat = rawLat ? Number(rawLat) : NaN;
  const lng = rawLng ? Number(rawLng) : NaN;
  const rawType = typeof req.query.type === 'string' ? req.query.type : 'all';
  const filterType: 'all' | 'core' | NearbyServiceCategory =
    rawType === 'police' ||
    rawType === 'hospital' ||
    rawType === 'pharmacy' ||
    rawType === 'transit' ||
    rawType === 'public' ||
    rawType === 'core'
      ? rawType
      : 'all';

  if (!isValidCoord(lat, lng)) {
    return res.status(400).json({ error: 'Valid lat and lng query parameters are required.' });
  }

  try {
    const result = await googlePlacesNearbyServices(lat, lng, filterType, getMapsReferer(req), 5000);
    if (result.error) {
      return res.status(result.error.isQuota ? 429 : result.error.status).json({
        services: [],
        source: 'unavailable',
        code: result.error.isQuota ? 'RESOURCE_EXHAUSTED' : 'NEARBY_ERROR',
        error: result.error.message,
      });
    }
    return res.json({ services: result.services, source: result.source });
  } catch (err) {
    console.error('Nearby services error:', err);
    return res.status(500).json({ services: [], source: 'unavailable', error: 'Unable to fetch nearby services.' });
  }
});

// 6. Route Evaluation endpoint (Google Routes API + Google Places New)
app.post('/api/routes/evaluate', async (req, res) => {
  try {
    const { origin, destination, travelMode, feedbackAdjustment } = req.body ?? {};
    if (
      !origin ||
      !destination ||
      !isValidCoord(origin.lat, origin.lng) ||
      !isValidCoord(destination.lat, destination.lng)
    ) {
      return res.status(400).json({ error: 'Valid origin and destination coordinates are required.' });
    }

    const evaluated = await googleComputeAndEvaluateRoutes({
      origin: { lat: origin.lat, lng: origin.lng },
      destination: { lat: destination.lat, lng: destination.lng },
      travelMode: typeof travelMode === 'string' ? travelMode : 'cab',
      feedbackAdjustment: typeof feedbackAdjustment === 'number' ? feedbackAdjustment : 0,
      referer: getMapsReferer(req),
    });

    if (evaluated.error) {
      return res.status(evaluated.error.isQuota ? 429 : evaluated.error.status).json({
        error: evaluated.error.message,
        code: evaluated.error.isQuota ? 'RESOURCE_EXHAUSTED' : 'ROUTES_ERROR',
      });
    }

    return res.json({
      routes: evaluated.routes,
      nearbyServices: evaluated.nearbyServices,
      disclaimer: evaluated.disclaimer,
    });
  } catch (err) {
    console.error('Route evaluation error:', err);
    return res.status(500).json({ error: 'Unable to evaluate routes right now.' });
  }
});

// 7. Real Gemini AI Safety Assistant with Controlled Function Calling Tools
const assistantToolDeclarations: FunctionDeclaration[] = [
  {
    name: 'get_user_location',
    description:
      'Retrieve the user’s current browser GPS location if permission was granted in SAKHI. Never invents coordinates if permission was denied or unavailable.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'search_nearby_police_stations',
    description:
      'Search for real nearby police stations in Karnataka/India using Google Places API (New). Pass locationQuery (such as a city, area, or landmark like "RR Nagar, Bengaluru" or "Mysuru Palace") OR lat/lng coordinates.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        locationQuery: {
          type: Type.STRING,
          description: 'Area, landmark, or city in Karnataka/India to search around.',
        },
        lat: { type: Type.NUMBER, description: 'Latitude if known.' },
        lng: { type: Type.NUMBER, description: 'Longitude if known.' },
      },
    },
  },
  {
    name: 'search_nearby_hospitals',
    description:
      'Search for real nearby hospitals and emergency medical centers in Karnataka/India using Google Places API (New). Pass locationQuery OR lat/lng coordinates.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        locationQuery: {
          type: Type.STRING,
          description: 'Area, landmark, or city in Karnataka/India to search around.',
        },
        lat: { type: Type.NUMBER, description: 'Latitude if known.' },
        lng: { type: Type.NUMBER, description: 'Longitude if known.' },
      },
    },
  },
  {
    name: 'calculate_route',
    description:
      'Calculate real route distance, travel time, and SAKHI route safety classification between an origin and destination in Karnataka/India using Google Routes API.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        origin: {
          type: Type.STRING,
          description: 'Starting location name/address (e.g. "RNS Institute of Technology, Bengaluru").',
        },
        destination: {
          type: Type.STRING,
          description: 'Destination name/address (e.g. "MG Road, Bengaluru").',
        },
        travelMode: {
          type: Type.STRING,
          description: 'One of: cab, driving, walking, transit.',
        },
      },
      required: ['origin', 'destination'],
    },
  },
  {
    name: 'get_active_journey_status',
    description:
      'Read the user’s active Safe Journey state in SAKHI (origin, destination, route safety classification, check-ins confirmed, and selected emergency contact).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'explain_route_safety_indicators',
    description:
      'Explain how SAKHI calculates GREEN, ORANGE, and RED route safety classifications and which datasets are live vs unavailable.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];

interface AssistantRequestContext {
  activeJourney?: {
    active?: boolean;
    originLabel?: string;
    destinationLabel?: string;
    travelMode?: string;
    routeClassification?: string;
    routeSafetyScore?: number;
    distanceKm?: number;
    durationMin?: number;
    checkInsConfirmed?: number;
    checkInsUnconfirmed?: number;
    emergencyContactName?: string;
  } | null;
  location?: {
    permission?: string;
    lat?: number | null;
    lng?: number | null;
    label?: string;
  } | null;
}

async function executeAssistantTool(
  name: string,
  args: Record<string, unknown>,
  ctx: AssistantRequestContext,
  referer: string
): Promise<Record<string, unknown>> {
  if (name === 'get_user_location') {
    const loc = ctx.location;
    if (
      loc &&
      loc.permission === 'granted' &&
      typeof loc.lat === 'number' &&
      typeof loc.lng === 'number' &&
      isValidCoord(loc.lat, loc.lng)
    ) {
      return {
        available: true,
        permission: 'granted',
        lat: loc.lat,
        lng: loc.lng,
        label: loc.label || `${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}`,
      };
    }
    return {
      available: false,
      permission: loc?.permission || 'denied_or_unavailable',
      message:
        'Live GPS location is not available because browser location permission is not granted. Do not guess coordinates; ask the user which Karnataka locality or landmark they are near.',
    };
  }

  if (name === 'get_active_journey_status') {
    const j = ctx.activeJourney;
    if (!j || !j.active) {
      return { active: false, message: 'No active Safe Journey is currently running.' };
    }
    return {
      active: true,
      originLabel: j.originLabel,
      destinationLabel: j.destinationLabel,
      travelMode: j.travelMode,
      routeClassification: j.routeClassification,
      routeSafetyScore: j.routeSafetyScore,
      distanceKm: j.distanceKm,
      durationMin: j.durationMin,
      checkInsConfirmed: j.checkInsConfirmed ?? 0,
      checkInsUnconfirmed: j.checkInsUnconfirmed ?? 0,
      emergencyContactName: j.emergencyContactName || 'None selected',
    };
  }

  if (name === 'explain_route_safety_indicators') {
    return {
      classifications: {
        GREEN: 'Score 72–100: Stronger arterial road coverage and higher nearby police/hospital proximity along the route.',
        ORANGE: 'Score 50–71: Moderate emergency access or more turns/time-of-day caution advised.',
        RED: 'Score 0–49: Lower observed emergency service density or complex/late-night corridor; prefer well-lit main roads or share live location.',
      },
      dataSources: {
        verified: [
          'Route distance, duration, and road geometry from Google Routes API',
          'Nearby police stations and hospitals within 2.2 km from Google Places API (New)',
        ],
        estimated: ['Time-of-day (IST) visibility heuristic combined with major-road ratio'],
        unavailable: [
          'Verified Karnataka police crime logs, municipal street-lighting feeds, and live pedestrian crowd density datasets are currently unavailable.',
        ],
      },
    };
  }

  if (name === 'search_nearby_police_stations' || name === 'search_nearby_hospitals') {
    const serviceType = name === 'search_nearby_police_stations' ? 'police' : 'hospital';
    let targetLat = typeof args.lat === 'number' ? args.lat : undefined;
    let targetLng = typeof args.lng === 'number' ? args.lng : undefined;
    let resolvedLabel = '';

    if (typeof args.locationQuery === 'string' && args.locationQuery.trim().length >= 2) {
      const search = await googlePlacesTextSearch(args.locationQuery.trim(), referer, 1);
      if (search.error) {
        return {
          available: false,
          error: search.error.message,
          note: 'Could not look up that location right now. Advise dialing 112 (Emergency), 1091 (Women Helpline), or 108 (Ambulance).',
        };
      }
      const first = search.results[0];
      if (!first || !isValidCoord(first.lat, first.lng)) {
        return {
          available: false,
          message: `No matching location found for "${args.locationQuery}". Ask the user for a clearer Karnataka landmark or city.`,
        };
      }
      targetLat = first.lat;
      targetLng = first.lng;
      resolvedLabel = first.label;
    } else if (!isValidCoord(targetLat, targetLng)) {
      if (
        ctx.location?.permission === 'granted' &&
        typeof ctx.location.lat === 'number' &&
        typeof ctx.location.lng === 'number' &&
        isValidCoord(ctx.location.lat, ctx.location.lng)
      ) {
        targetLat = ctx.location.lat;
        targetLng = ctx.location.lng;
        resolvedLabel = ctx.location.label || 'Current GPS location';
      } else {
        return {
          available: false,
          message:
            'User GPS location is unavailable or denied and no Karnataka area was specified. Ask the user which city or neighborhood in Karnataka (e.g., Bengaluru, Mysuru, Mangaluru) they are in.',
        };
      }
    }

    const nearby = await googlePlacesNearbyServices(targetLat!, targetLng!, serviceType, referer, 5000);
    if (nearby.error) {
      return {
        available: false,
        error: nearby.error.message,
        emergencyNumbers: serviceType === 'police' ? ['112', '1091', '100'] : ['112', '108'],
      };
    }

    return {
      available: true,
      searchedAround: resolvedLabel || `${targetLat!.toFixed(4)}, ${targetLng!.toFixed(4)}`,
      serviceType,
      count: nearby.services.length,
      results: nearby.services.slice(0, 5).map((s) => ({
        name: s.name,
        address: s.address,
        distanceKm: s.distanceKm,
        phone: s.phone || 'Phone unavailable in Google Places',
      })),
      note:
        nearby.services.length === 0
          ? `No ${serviceType} facilities returned within 15 km in Google Places. Suggest dialing 112.`
          : 'Only list names, addresses, and phone numbers returned above; never invent missing phone numbers.',
    };
  }

  if (name === 'calculate_route') {
    const originText = typeof args.origin === 'string' ? args.origin.trim() : '';
    const destText = typeof args.destination === 'string' ? args.destination.trim() : '';
    const travelMode = typeof args.travelMode === 'string' ? args.travelMode : 'cab';

    if (!originText || !destText) {
      return { available: false, error: 'Both origin and destination names are required.' };
    }

    const [originRes, destRes] = await Promise.all([
      googlePlacesTextSearch(originText, referer, 1),
      googlePlacesTextSearch(destText, referer, 1),
    ]);

    const oPlace = originRes.results[0];
    const dPlace = destRes.results[0];
    if (!oPlace || typeof oPlace.lat !== 'number' || typeof oPlace.lng !== 'number' || !isValidCoord(oPlace.lat, oPlace.lng)) {
      return { available: false, error: `Could not resolve origin "${originText}".` };
    }
    if (!dPlace || typeof dPlace.lat !== 'number' || typeof dPlace.lng !== 'number' || !isValidCoord(dPlace.lat, dPlace.lng)) {
      return { available: false, error: `Could not resolve destination "${destText}".` };
    }

    const evalRes = await googleComputeAndEvaluateRoutes({
      origin: { lat: oPlace.lat, lng: oPlace.lng },
      destination: { lat: dPlace.lat, lng: dPlace.lng },
      travelMode,
      feedbackAdjustment: 0,
      referer,
    });

    if (evalRes.error) {
      return { available: false, error: evalRes.error.message };
    }

    return {
      available: true,
      originResolved: oPlace.label,
      destinationResolved: dPlace.label,
      routesCount: evalRes.routes.length,
      routes: evalRes.routes.map((r) => ({
        name: r.name,
        classification: r.classification,
        safetyScore: r.safetyScore,
        distanceKm: r.distanceKm,
        durationMin: r.durationMin,
        nearbyPoliceCount: r.nearbyPoliceCount,
        nearbyHospitalCount: r.nearbyHospitalCount,
      })),
      disclaimer: evalRes.disclaimer,
    };
  }

  return { error: `Unknown tool: ${name}` };
}

app.post('/api/assistant/chat', async (req, res) => {
  try {
    const { message, history, context } = req.body ?? {};
    if (typeof message !== 'string' || message.trim().length === 0 || message.length > 1500) {
      return res.status(400).json({ error: 'Please enter a message between 1 and 1500 characters.' });
    }

    const ai = getGeminiClient();
    if (!ai) {
      return res.status(503).json({
        error: 'AI Safety Assistant is currently unavailable because GEMINI_API_KEY is not configured on the server.',
      });
    }

    const reqContext: AssistantRequestContext =
      context && typeof context === 'object' ? (context as AssistantRequestContext) : {};

    const rawHistory = Array.isArray(history)
      ? history
          .slice(-12)
          .filter(
            (item: unknown): item is { role: 'user' | 'model'; text: string } =>
              Boolean(item) &&
              typeof item === 'object' &&
              ((item as { role?: unknown }).role === 'user' || (item as { role?: unknown }).role === 'model') &&
              typeof (item as { text?: unknown }).text === 'string' &&
              (item as { text: string }).text.trim().length > 0 &&
              (item as { text: string }).text.length <= 2500
          )
      : [];

    // Gemini generateContent expects the conversation to start with a 'user' turn
    const firstUserIdx = rawHistory.findIndex((h) => h.role === 'user');
    const safeHistory = firstUserIdx >= 0 ? rawHistory.slice(firstUserIdx) : [];

    const activeJourneySummary = reqContext.activeJourney?.active
      ? `The user currently has an active Safe Journey from "${reqContext.activeJourney.originLabel}" to "${reqContext.activeJourney.destinationLabel}" (${reqContext.activeJourney.routeClassification || 'N/A'}).`
      : 'No active Safe Journey is running right now.';

    const locationSummary =
      reqContext.location?.permission === 'granted' &&
      isValidCoord(reqContext.location.lat, reqContext.location.lng)
        ? `User granted GPS permission near: ${reqContext.location.label || 'coordinates available'}.`
        : 'User GPS location is currently unavailable or permission was denied.';

    const systemInstruction = `You are SAKHI, a calm, empathetic, practical women's safety and travel assistant focused primarily on Karnataka, India (while still assisting accurately if the user searches any other Indian state or international city).
Current app context:
- ${activeJourneySummary}
- ${locationSummary}

Core rules you MUST strictly follow:
1. IMMEDIATE EMERGENCY & ACTION CONFIRMATION BOUNDARY: You CANNOT autonomously trigger SOS alerts, send SMS or WhatsApp messages, place phone calls, start audio recording, or open the device camera. If the user asks you to trigger SOS, contact someone, or expresses immediate danger, harassment, or urgent distress, IMMEDIATELY state clearly that your confirmation/tap is required, instruct them to tap the red SOS button in SAKHI and dial 112 (National Emergency) or 1091 (Women Police Helpline), and give calm actionable steps (move into a lit staffed shop or public space, keep exit paths clear).
2. NO FABRICATION: NEVER invent or guess police station names, hospital names, addresses, phone numbers, coordinates, or route distances. When the user asks for nearby police stations, nearby hospitals, routes, their current location, active journey status, or route safety indicator details, ALWAYS use the provided tools to fetch live results.
3. TRANSPARENCY ON TOOL LIMITATIONS: If GPS permission is denied/unavailable, honestly explain that location access is unavailable and ask which city, locality, or landmark they are near. If a phone number is missing from Google Places, say "Phone unavailable" rather than guessing.
4. SAKHI APP KNOWLEDGE: You know SAKHI's features: Safe Journey (manual origin search or optional GPS, global/Karnataka autocomplete, GREEN/ORANGE/RED route classifications, 4-digit Journey PIN required ONLY to start a journey—never delays ending a journey or SOS, periodic "ARE YOU SAFE?" check-ins with grace timer), Emergency SOS (editable message, contact selection, Exotel/Test Mode, WhatsApp/Messenger/SMS/Dialler handoffs, 112/1091/181/108), Explore Safety Discovery (nearby police, hospitals, pharmacies, transit, public places), Cab Booking Handoff (Uber/Ola deep links), Camera & Privacy Check (live local video preview without recording/uploading + checklist), and Fake Incoming Call (simulated).
5. TONE: Calm, supportive, clear, concise (bullet points when helpful, usually under 220 words unless explaining multiple places/routes).`;

    const contents: Array<Record<string, unknown>> = [
      ...safeHistory.map((h) => ({
        role: h.role,
        parts: [{ text: h.text.trim() }],
      })),
      {
        role: 'user',
        parts: [{ text: message.trim() }],
      },
    ];

    const referer = getMapsReferer(req);
    const toolsUsed: string[] = [];
    let finalReply = '';
    let activeModel = GEMINI_MODEL;

    const callModelWithTimeout = async (
      modelName: string,
      payloadContents: Array<Record<string, unknown>>
    ) => {
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('GEMINI_TIMEOUT: Request timed out after 20s.')), 20000);
      });
      const callPromise = ai.models.generateContent({
        model: modelName,
        contents: payloadContents as unknown as string,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: assistantToolDeclarations }],
        },
      });
      return Promise.race([callPromise, timeoutPromise]);
    };

    const generateWithFallback = async (payloadContents: Array<Record<string, unknown>>) => {
      try {
        return await callModelWithTimeout(activeModel, payloadContents);
      } catch (firstErr: unknown) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        const shouldTryFallback =
          msg.includes('503') ||
          msg.includes('429') ||
          msg.includes('404') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('GEMINI_TIMEOUT');
        if (shouldTryFallback && activeModel !== GEMINI_FALLBACK_MODEL) {
          activeModel = GEMINI_FALLBACK_MODEL;
          return await callModelWithTimeout(activeModel, payloadContents);
        }
        throw firstErr;
      }
    };

    for (let step = 0; step < 5; step++) {
      const response = await generateWithFallback(contents);

      const functionCalls = response.functionCalls;
      const modelContent = response.candidates?.[0]?.content;

      if (functionCalls && functionCalls.length > 0 && modelContent) {
        contents.push(modelContent as unknown as Record<string, unknown>);

        const responseParts: Array<Record<string, unknown>> = [];
        for (const call of functionCalls) {
          const toolName = call.name || '';
          if (toolName && !toolsUsed.includes(toolName)) {
            toolsUsed.push(toolName);
          }
          const rawArgs =
            call.args && typeof call.args === 'object' && !Array.isArray(call.args)
              ? (call.args as Record<string, unknown>)
              : {};
          const result = await executeAssistantTool(toolName, rawArgs, reqContext, referer);
          responseParts.push({
            functionResponse: {
              id: call.id,
              name: toolName,
              response: result,
            },
          });
        }

        contents.push({
          role: 'user',
          parts: responseParts,
        });
        continue;
      }

      finalReply = response.text?.trim() || '';
      break;
    }

    if (!finalReply) {
      return res.status(502).json({ error: 'The assistant returned an empty response. Please try again.' });
    }

    return res.json({
      reply: finalReply,
      toolsUsed,
      model: activeModel,
    });
  } catch (err: unknown) {
    console.error('Gemini assistant error:', err);
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('GEMINI_TIMEOUT')) {
      return res.status(504).json({
        error:
          'AI assistant request timed out. Please tap Retry, or use SOS / call 112 in an emergency.',
      });
    }
    if (msg.includes('401') || msg.includes('403') || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
      return res.status(503).json({
        error:
          'AI Safety Assistant configuration rejected by Gemini API (check GEMINI_API_KEY / permissions on the server). Emergency SOS and 112/1091 calling remain active.',
      });
    }
    if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('quota')) {
      return res.status(429).json({
        error:
          'AI assistant rate limit temporarily reached. Please wait a moment and retry, or use SOS / call 112 in an emergency.',
      });
    }
    if (msg.includes('503') || msg.includes('UNAVAILABLE')) {
      return res.status(503).json({
        error:
          'AI assistant is temporarily busy due to high demand. Please retry in a moment, or use SOS / call 112 in an emergency.',
      });
    }
    return res.status(500).json({
      error: 'Unable to reach the AI Safety Assistant right now. If you are in danger, use SOS or call 112 immediately.',
    });
  }
});

// Return JSON 404 for unknown /api/* routes instead of falling through to SPA HTML
app.use('/api', (_req, res) => {
  return res.status(404).json({ error: 'API endpoint not found.' });
});

// Vite dev middleware or static production serving (same Express origin serves both UI and /api/*)
async function startServer() {
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    if (!fs.existsSync(INDEX_HTML_PATH)) {
      console.warn('SAKHI production build dist/index.html not found; run "npm run build" before starting.');
    }
    app.use(express.static(DIST_PATH));
    app.get('*', (_req, res) => {
      if (!fs.existsSync(INDEX_HTML_PATH)) {
        return res
          .status(503)
          .type('text/plain')
          .send('SAKHI frontend build is missing. Run "npm run build" before starting.');
      }
      return res.sendFile(INDEX_HTML_PATH);
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`SAKHI server listening on http://0.0.0.0:${PORT} (${IS_PRODUCTION ? 'production' : 'development'})`);
  });

  server.on('error', (err) => {
    console.error('SAKHI server listen error:', err);
    process.exit(1);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}; closing SAKHI HTTP server gracefully.`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('SAKHI failed to start server:', err);
  process.exit(1);
});
