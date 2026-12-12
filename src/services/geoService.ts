import type {
  EvaluatedRoute,
  GeoSuggestion,
  NearbyService,
  NearbyServiceCategory,
  ResolvedPlace,
  RouteFactor,
  TravelMode,
} from '../types/sakhi';
import { buildDirectionsUrl, buildMapsUrl } from './emergencyService';

export type NearbyFilterType = 'all' | NearbyServiceCategory;

export const DEFAULT_KARNATAKA_CENTER = {
  lat: 12.9716,
  lng: 77.5946,
  label: 'Bengaluru, Karnataka',
};

// Karnataka bounding box used to bias searches toward Karnataka while still allowing explicit out-of-state searches
export const KARNATAKA_BIAS_BOUNDS = {
  south: 11.55,
  west: 74.05,
  north: 18.48,
  east: 78.59,
};

export interface PresetLandmark {
  id: string;
  label: string;
  city: string;
  lat: number;
  lng: number;
}

export const PRESET_LANDMARKS: PresetLandmark[] = [
  { id: 'ka_rnsit', label: 'RNS Institute of Technology, Bengaluru', city: 'Bengaluru', lat: 12.9022, lng: 77.5186 },
  { id: 'ka_mg', label: 'MG Road, Bengaluru', city: 'Bengaluru', lat: 12.9756, lng: 77.6066 },
  { id: 'ka_mys', label: 'Mysuru Palace, Mysuru', city: 'Mysuru', lat: 12.3052, lng: 76.6552 },
  { id: 'ka_mgl', label: 'Mangaluru Central Railway Station, Mangaluru', city: 'Mangaluru', lat: 12.8648, lng: 74.8424 },
  { id: 'ka_rrn', label: 'RR Nagar, Bengaluru', city: 'Bengaluru', lat: 12.9149, lng: 77.5206 },
  { id: 'ka_lal', label: 'Lalbagh Botanical Garden, Bengaluru', city: 'Bengaluru', lat: 12.9507, lng: 77.5848 },
];

export function dispatchQuotaEventIfNeeded(status?: number, codeOrMessage?: string): void {
  const txt = (codeOrMessage || '').toUpperCase();
  if (
    status === 429 ||
    txt.includes('RESOURCE_EXHAUSTED') ||
    txt.includes('OVER_QUERY_LIMIT') ||
    txt.includes('QUOTA')
  ) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  }
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function searchLocations(
  query: string,
  signal?: AbortSignal
): Promise<{ results: GeoSuggestion[]; source: string; error?: string }> {
  const res = await fetch(`/api/geo/search?q=${encodeURIComponent(query)}`, { signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    dispatchQuotaEventIfNeeded(res.status, data.code || data.error);
    throw new Error(data.error || 'Location search failed');
  }
  return data;
}

export async function fetchAutocompleteProxy(
  input: string,
  sessionToken?: string,
  origin?: { lat: number; lng: number } | null,
  signal?: AbortSignal
): Promise<{ suggestions: GeoSuggestion[]; source: string }> {
  const res = await fetch('/api/places/autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input, sessionToken, origin: origin || undefined }),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    dispatchQuotaEventIfNeeded(res.status, data.code || data.error);
    throw new Error(data.error || 'Autocomplete request failed');
  }
  return data;
}

export async function fetchPlaceDetailsProxy(
  placeId: string,
  sessionToken?: string
): Promise<ResolvedPlace> {
  const params = new URLSearchParams({ placeId });
  if (sessionToken) params.set('sessionToken', sessionToken);
  const res = await fetch(`/api/places/details?${params.toString()}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.place) {
    dispatchQuotaEventIfNeeded(res.status, data.code || data.error);
    throw new Error(data.error || 'Could not resolve place coordinates');
  }
  return data.place as ResolvedPlace;
}

export async function reverseGeocode(lat: number, lng: number): Promise<{ label: string; source: string }> {
  const res = await fetch(`/api/geo/reverse?lat=${lat}&lng=${lng}`);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    dispatchQuotaEventIfNeeded(res.status, data?.code);
    return { label: `Selected Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`, source: 'coordinates_only' };
  }
  return data || { label: `Selected Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`, source: 'coordinates_only' };
}

const JS_FALLBACK_TYPE_MAP: Record<NearbyServiceCategory, string[]> = {
  police: ['police'],
  hospital: ['hospital'],
  pharmacy: ['pharmacy'],
  transit: ['train_station', 'bus_station', 'subway_station', 'transit_station'],
  public: ['shopping_mall', 'library', 'park', 'community_center'],
};

const CATEGORY_FALLBACK_LABEL: Record<NearbyServiceCategory, string> = {
  police: 'Police Station',
  hospital: 'Hospital',
  pharmacy: 'Pharmacy',
  transit: 'Transit Hub',
  public: 'Public Place',
};

// Client-side JS SDK fallback for Nearby Search (used only if server key is browser-referrer-restricted)
async function fetchNearbyPlacesBrowserFallback(
  lat: number,
  lng: number,
  filterType: NearbyFilterType
): Promise<{ services: NearbyService[]; source: 'google_places' | 'unavailable' }> {
  if (typeof google === 'undefined' || !google.maps?.importLibrary) {
    return { services: [], source: 'unavailable' };
  }
  const placesLib = (await google.maps.importLibrary('places')) as google.maps.PlacesLibrary;
  const categoriesToSearch: NearbyServiceCategory[] =
    filterType === 'all' ? ['police', 'hospital', 'pharmacy', 'transit'] : [filterType];

  const queryOne = async (category: NearbyServiceCategory, radius: number): Promise<NearbyService[]> => {
    try {
      const { places } = await placesLib.Place.searchNearby({
        fields: [
          'id',
          'displayName',
          'formattedAddress',
          'location',
          'nationalPhoneNumber',
          'businessStatus',
          'googleMapsURI',
          'rating',
          'userRatingCount',
          'primaryTypeDisplayName',
        ],
        locationRestriction: {
          center: { lat, lng },
          radius,
        },
        includedPrimaryTypes: JS_FALLBACK_TYPE_MAP[category],
        maxResultCount: 10,
        rankPreference: placesLib.SearchNearbyRankPreference.DISTANCE,
        language: 'en',
      });
      return (places ?? [])
        .filter((p) => p.location)
        .map((p, idx) => {
          const pLat = p.location!.lat();
          const pLng = p.location!.lng();
          const name = p.displayName || CATEGORY_FALLBACK_LABEL[category];
          return {
            id: p.id || `js_${category}_${idx}`,
            name,
            type: category,
            lat: pLat,
            lng: pLng,
            distanceKm: Number(haversineKm(lat, lng, pLat, pLng).toFixed(2)),
            address: p.formattedAddress || 'Address unavailable in Google Places',
            phone: p.nationalPhoneNumber || undefined,
            businessStatus: p.businessStatus ? String(p.businessStatus) : undefined,
            googleMapsUri: p.googleMapsURI || buildMapsUrl(pLat, pLng),
            directionsUri: buildDirectionsUrl(pLat, pLng, name),
            rating: typeof p.rating === 'number' ? p.rating : undefined,
            userRatingCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : undefined,
            primaryTypeDisplayName: p.primaryTypeDisplayName || undefined,
            source: 'google_places' as const,
          };
        });
    } catch (err) {
      dispatchQuotaEventIfNeeded(undefined, err instanceof Error ? err.message : String(err));
      return [];
    }
  };

  let results = (await Promise.all(categoriesToSearch.map((c) => queryOne(c, 5000)))).flat();
  if (results.length === 0) {
    results = (await Promise.all(categoriesToSearch.map((c) => queryOne(c, 15000)))).flat();
  }

  const deduped = Array.from(new Map(results.map((r) => [r.id, r])).values())
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 20);

  return { services: deduped, source: deduped.length > 0 ? 'google_places' : 'unavailable' };
}

export async function fetchNearbyServices(
  lat: number,
  lng: number,
  type: NearbyFilterType = 'all'
): Promise<{
  services: NearbyService[];
  source: 'google_places' | 'unavailable';
  error?: string;
}> {
  const res = await fetch(`/api/services/nearby?lat=${lat}&lng=${lng}&type=${type}`);
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    return { services: data.services ?? [], source: data.source || 'google_places' };
  }

  dispatchQuotaEventIfNeeded(res.status, data.code || data.error);

  // If server-side REST call failed due to HTTP referrer restriction (403) or missing server key (503), try JS SDK
  if (res.status === 403 || res.status === 503) {
    const jsRes = await fetchNearbyPlacesBrowserFallback(lat, lng, type);
    if (jsRes.services.length > 0) {
      return jsRes;
    }
  }

  throw new Error(data.error || 'Could not load nearby safety services');
}

// Client-side Google Routes JS SDK fallback (used only if server key is browser-referrer-restricted)
async function evaluateRoutesBrowserFallback(params: {
  origin: { lat: number; lng: number };
  destination: { lat: number; lng: number };
  travelMode: TravelMode;
  feedbackAdjustment: number;
}): Promise<{ routes: EvaluatedRoute[]; nearbyServices: NearbyService[]; disclaimer: string }> {
  if (typeof google === 'undefined' || !google.maps?.importLibrary) {
    throw new Error('Google Maps Routes library is not ready yet.');
  }
  const routesLib = (await google.maps.importLibrary('routes')) as google.maps.RoutesLibrary;
  const gMode: google.maps.TravelModeString =
    params.travelMode === 'walking'
      ? 'WALKING'
      : params.travelMode === 'transit'
      ? 'TRANSIT'
      : 'DRIVING';

  const request: google.maps.routes.ComputeRoutesRequest = {
    origin: { lat: params.origin.lat, lng: params.origin.lng },
    destination: { lat: params.destination.lat, lng: params.destination.lng },
    travelMode: gMode,
    computeAlternativeRoutes: gMode === 'DRIVING',
    fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
  };

  const { routes } = await routesLib.Route.computeRoutes(request);
  if (!routes || routes.length === 0) {
    return {
      routes: [],
      nearbyServices: [],
      disclaimer: 'Google Routes returned no routes between these locations.',
    };
  }

  const midLat = (params.origin.lat + params.destination.lat) / 2;
  const midLng = (params.origin.lng + params.destination.lng) / 2;
  const nearbyData = await fetchNearbyPlacesBrowserFallback(midLat, midLng, 'all');

  const evaluated: EvaluatedRoute[] = routes.slice(0, 3).map((r, idx) => {
    const pathPts = (r.path ?? []).map((p): [number, number] => {
      const anyP = p as unknown as { lat: number | (() => number); lng: number | (() => number) };
      return [
        typeof anyP.lat === 'function' ? anyP.lat() : Number(anyP.lat),
        typeof anyP.lng === 'function' ? anyP.lng() : Number(anyP.lng),
      ];
    });
    const coords: [number, number][] =
      pathPts.length >= 2
        ? pathPts
        : [
            [params.origin.lat, params.origin.lng],
            [params.destination.lat, params.destination.lng],
          ];
    const distKm = Number(((r.distanceMeters ?? 0) / 1000).toFixed(2));
    const durMin = Math.max(1, Math.round((r.durationMillis ?? 60000) / 60000));

    const sampleStep = Math.max(1, Math.floor(coords.length / 10));
    const samplePoints = coords.filter((_, i) => i % sampleStep === 0);
    const policeNearRoute = nearbyData.services.filter(
      (s) => s.type === 'police' && samplePoints.some(([pLat, pLng]) => haversineKm(pLat, pLng, s.lat, s.lng) <= 2.2)
    ).length;
    const hospitalsNearRoute = nearbyData.services.filter(
      (s) => s.type === 'hospital' && samplePoints.some(([pLat, pLng]) => haversineKm(pLat, pLng, s.lat, s.lng) <= 2.2)
    ).length;

    const emergencyScore =
      nearbyData.source === 'google_places'
        ? Math.min(96, 40 + policeNearRoute * 16 + hospitalsNearRoute * 9)
        : 50;
    const istHour = new Date().getHours();
    const isNight = istHour >= 20 || istHour < 6;
    const visibilityScore = isNight ? 56 : 78;
    const fbDelta = Math.max(-10, Math.min(10, params.feedbackAdjustment || 0));
    const safetyScore = Math.round(Math.max(22, Math.min(95, emergencyScore * 0.65 + visibilityScore * 0.35 + fbDelta)));
    const classification = safetyScore >= 72 ? 'GREEN' : safetyScore >= 50 ? 'ORANGE' : 'RED';

    const factors: RouteFactor[] = [
      {
        label: 'Police & Medical Proximity',
        score: nearbyData.source === 'google_places' ? emergencyScore : null,
        provenance: nearbyData.source === 'google_places' ? 'verified' : 'unavailable',
        detail:
          nearbyData.source === 'google_places'
            ? `${policeNearRoute} police stations · ${hospitalsNearRoute} hospitals within 2.2 km of route`
            : 'Nearby Google Places service lookup unavailable',
      },
      {
        label: 'Time-of-Day Visibility Context',
        score: visibilityScore,
        provenance: 'estimated',
        detail: isNight ? 'Nighttime visibility heuristic' : 'Daytime visibility & activity estimate',
      },
      {
        label: 'Karnataka Crime, Streetlight & Crowd Data',
        score: null,
        provenance: 'unavailable',
        detail:
          'Unavailable: verified Karnataka crime logs, municipal street-lighting telemetry, and live crowd feeds are not connected.',
      },
    ];

    return {
      id: `jsroute_${idx + 1}`,
      name: idx === 0 ? 'Primary Google Route' : `Alternative Corridor ${idx}`,
      classification,
      safetyScore,
      distanceKm: distKm,
      durationMin: durMin,
      coordinates: coords,
      nearbyPoliceCount: policeNearRoute,
      nearbyHospitalCount: hospitalsNearRoute,
      dataFreshness: 'Live Google Routes JS SDK',
      safetyServiceSource:
        nearbyData.source === 'google_places' ? 'Live Google Places (New)' : 'Nearby places unavailable',
      factors,
    };
  });

  evaluated.sort((a, b) => b.safetyScore - a.safetyScore);
  return {
    routes: evaluated,
    nearbyServices: nearbyData.services,
    disclaimer:
      'Distance and travel duration come directly from Google Routes. Safety scores combine verified nearby Google Places police/hospital counts and time-of-day heuristics. Verified Karnataka crime statistics, street-lighting, and crowd feeds are unavailable.',
  };
}

export async function evaluateRoutes(params: {
  origin: { lat: number; lng: number };
  destination: { lat: number; lng: number };
  travelMode: TravelMode;
  feedbackAdjustment: number;
}): Promise<{ routes: EvaluatedRoute[]; nearbyServices: NearbyService[]; disclaimer: string }> {
  const res = await fetch('/api/routes/evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    return data;
  }

  dispatchQuotaEventIfNeeded(res.status, data.code || data.error);

  if (res.status === 403 || res.status === 503) {
    try {
      return await evaluateRoutesBrowserFallback(params);
    } catch (err) {
      dispatchQuotaEventIfNeeded(undefined, err instanceof Error ? err.message : String(err));
      throw new Error(err instanceof Error ? err.message : data.error || 'Could not evaluate routes.');
    }
  }

  throw new Error(data.error || 'Could not evaluate routes.');
}
