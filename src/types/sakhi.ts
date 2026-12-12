export type AppTab = 'home' | 'explore' | 'journey' | 'safety' | 'profile';

export type ExploreSubView =
  | 'menu'
  | 'self-defence'
  | 'spy-camera'
  | 'assistant'
  | 'cab-booking'
  | 'fake-call'
  | 'helplines'
  | 'articles';

export type TravelMode = 'walking' | 'transit' | 'cab' | 'driving';

export type RouteClassification = 'GREEN' | 'ORANGE' | 'RED';

export type DataProvenance = 'verified' | 'estimated' | 'unavailable' | 'user_feedback';

export type ContactRole = 'primary' | 'secondary' | 'other';

export type NotificationSubmissionStatus =
  | 'pending'
  | 'submitted'
  | 'failed'
  | 'simulated'
  | 'handoff_opened';

export type NotificationDeliveryStatus =
  | 'pending'
  | 'submitted'
  | 'delivered'
  | 'failed'
  | 'unknown'
  | 'simulated';

export interface NotificationStatusHistoryEntry {
  status: string;
  detail: string;
  source: 'trigger' | 'exotel_callback' | 'exotel_poll' | 'simulator' | 'fallback';
  timestampIso: string;
}

export interface ContactNotificationStatus {
  logId: string;
  contactId: string;
  contactName: string;
  contactRole: ContactRole;
  phoneE164: string;
  channel: 'exotel_sms' | 'simulated' | 'native_sms_fallback' | 'native_tel';
  provider: 'exotel' | 'sakhi_simulator' | 'device_handoff';
  providerMessageId: string;
  submissionStatus: NotificationSubmissionStatus;
  deliveryStatus: NotificationDeliveryStatus;
  detailedStatus: string;
  errorMessage: string;
  attemptCount: number;
  statusHistory: NotificationStatusHistoryEntry[];
  updatedAtIso: string;
}

export interface EmergencyAlertSummary {
  alertId: string;
  deduplicated: boolean;
  isSimulation: boolean;
  alertStatus: 'created' | 'dispatching' | 'submitted' | 'partially_failed' | 'delivered' | 'failed' | 'simulated';
  triggerSource: 'manual_sos' | 'missed_checkin' | 'test_mode';
  journeyId: string;
  messageBody: string;
  locationUsed: {
    lat: number;
    lng: number;
    source: 'gps' | 'last_known' | 'journey_origin' | 'unavailable';
    label: string;
  };
  exotelConfigured: boolean;
  missingExotelConfig: string[];
  fallbackRequired: boolean;
  contacts: ContactNotificationStatus[];
  createdAtIso: string;
  updatedAtIso: string;
}

export interface JourneyEventItem {
  id: string;
  ownerId: string;
  journeyId: string;
  eventType:
    | 'journey_started'
    | 'checkin_prompted'
    | 'checkin_confirmed'
    | 'checkin_missed'
    | 'auto_escalation'
    | 'manual_sos'
    | 'journey_rerouted'
    | 'journey_completed';
  lat: number;
  lng: number;
  alertId: string;
  details: string;
  createdAtIso: string;
}

export interface RouteFactor {
  label: string;
  score: number | null;
  provenance: DataProvenance;
  detail: string;
}

export interface EvaluatedRoute {
  id: string;
  name: string;
  classification: RouteClassification;
  safetyScore: number;
  distanceKm: number;
  durationMin: number;
  coordinates: [number, number][];
  nearbyPoliceCount: number;
  nearbyHospitalCount: number;
  dataFreshness: string;
  safetyServiceSource: string;
  routeLabels?: string[];
  factors: RouteFactor[];
}

export type NearbyServiceCategory = 'police' | 'hospital' | 'pharmacy' | 'transit' | 'public';

export interface NearbyService {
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

export interface EmergencyContact {
  id: string;
  ownerId: string;
  name: string;
  relationship: string;
  phone: string;
  messengerHandle?: string;
  contactRole?: ContactRole;
  isPrimary: boolean;
  isTestContact?: boolean;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  phone: string;
  city: string;
  pinHash: string;
  pinSalt: string;
  locationSharingConsent: boolean;
  audioEvidenceConsent: boolean;
  checkInIntervalMinutes: number;
  gracePeriodSeconds: number;
  testModeEnabled: boolean;
}

export interface JourneyRecord {
  id: string;
  ownerId: string;
  originLabel: string;
  destinationLabel: string;
  originLat: number;
  originLng: number;
  destLat: number;
  destLng: number;
  travelMode: TravelMode;
  selectedRouteId: string;
  routeClassification: RouteClassification;
  routeSafetyScore: number;
  distanceKm: number;
  durationMin: number;
  status: 'active' | 'completed' | 'sos_triggered' | 'cancelled';
  emergencyContactName: string;
  emergencyContactPhone: string;
  checkInsConfirmed: number;
  checkInsUnconfirmed: number;
  lastLat: number;
  lastLng: number;
  startedAtIso: string;
  routeCoordinates: [number, number][];
  nearbyServices: NearbyService[];
}

export interface JourneyFeedbackItem {
  id: string;
  journeyId: string;
  overallRating: number;
  routeAccuracy: number;
  streetLighting: number;
  publicActivity: number;
  uncomfortableExperience: boolean;
  notes: string;
  routeAreaKey: string;
  createdAtIso: string;
}

export interface SosLogItem {
  id: string;
  journeyId: string;
  triggerSource: 'manual_sos' | 'missed_checkin' | 'test_mode';
  isSimulation: boolean;
  lat: number;
  lng: number;
  deliveryStatus: 'simulated' | 'handoff_opened' | 'queued_offline' | 'cancelled';
  summary: string;
  createdAtIso: string;
}

export interface GeoSuggestion {
  id: string;
  placeId?: string;
  label: string;
  secondaryText?: string;
  lat?: number;
  lng?: number;
  category: string;
  source: string;
}

export interface ResolvedPlace {
  placeId?: string;
  lat: number;
  lng: number;
  label: string;
}

export interface LocationState {
  lat: number | null;
  lng: number | null;
  label: string;
  permission: 'loading' | 'granted' | 'denied' | 'unavailable' | 'prompt';
  isSimulated: boolean;
  isLastKnown?: boolean;
  updatedAtIso: string;
  errorMessage?: string;
}
