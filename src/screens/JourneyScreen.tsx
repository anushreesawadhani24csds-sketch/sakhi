import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MapPin,
  Navigation,
  Clock,
  ShieldCheck,
  AlertOctagon,
  Share2,
  CheckCircle2,
  ChevronRight,
  Footprints,
  TrainFront,
  CarTaxiFront,
  Car,
  Wifi,
  WifiOff,
  Compass,
  Info,
  RefreshCw,
} from 'lucide-react';
import type {
  EmergencyAlertSummary,
  EmergencyContact,
  EvaluatedRoute,
  JourneyFeedbackItem,
  JourneyRecord,
  LocationState,
  NearbyService,
  ResolvedPlace,
  TravelMode,
} from '../types/sakhi';
import {
  DEFAULT_KARNATAKA_CENTER,
  evaluateRoutes,
  haversineKm,
  PRESET_LANDMARKS,
  reverseGeocode,
} from '../services/geoService';
import { buildMapsUrl, buildSmsHref, formatDeliveryStatusLabel } from '../services/emergencyService';
import { MapCanvas } from '../components/MapCanvas';
import { LocationAutocomplete } from '../components/LocationAutocomplete';
import { SafetyClassificationLabel } from '../components/SafetyClassificationLabel';
import { PinModal } from '../components/PinModal';

interface JourneyScreenProps {
  userName: string;
  location: LocationState;
  isOnline: boolean;
  contacts: EmergencyContact[];
  hasJourneyPin: boolean;
  locationSharingConsent: boolean;
  checkInIntervalMinutes: number;
  activeJourney: JourneyRecord | null;
  latestAlert?: EmergencyAlertSummary | null;
  completedJourneyForFeedback: JourneyRecord | null;
  existingFeedback: JourneyFeedbackItem[];
  onRequestGps: () => void;
  onSimulateLocationStep: (lat: number, lng: number) => void;
  onCreatePin: (pin: string) => Promise<void>;
  onVerifyPin: (pin: string) => Promise<boolean>;
  onStartJourney: (params: {
    origin: { lat: number; lng: number; label: string };
    destination: { lat: number; lng: number; label: string };
    travelMode: TravelMode;
    route: EvaluatedRoute;
    nearbyServices: NearbyService[];
    contact: EmergencyContact | null;
  }) => Promise<void>;
  onRerouteActiveJourney: (service: NearbyService) => Promise<void>;
  onCompleteJourney: () => Promise<void>;
  onTriggerSafetyCheckNow: () => void;
  onSubmitFeedback: (fb: Omit<JourneyFeedbackItem, 'id' | 'createdAtIso'>) => Promise<void>;
  onDismissFeedback: () => void;
  onOpenSos: () => void;
}

const TRAVEL_MODES: Array<{ id: TravelMode; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'cab', label: 'Cab / Auto', icon: CarTaxiFront },
  { id: 'transit', label: 'Metro / Bus', icon: TrainFront },
  { id: 'walking', label: 'Walking', icon: Footprints },
  { id: 'driving', label: 'Personal Car', icon: Car },
];

export const JourneyScreen: React.FC<JourneyScreenProps> = ({
  userName,
  location,
  isOnline,
  contacts,
  hasJourneyPin,
  locationSharingConsent,
  checkInIntervalMinutes,
  activeJourney,
  latestAlert,
  completedJourneyForFeedback,
  existingFeedback,
  onRequestGps,
  onSimulateLocationStep,
  onCreatePin,
  onVerifyPin,
  onStartJourney,
  onRerouteActiveJourney,
  onCompleteJourney,
  onTriggerSafetyCheckNow,
  onSubmitFeedback,
  onDismissFeedback,
  onOpenSos,
}) => {
  // Setup state (origin only pre-fills on initial load if real browser GPS permission was granted)
  const [origin, setOrigin] = useState<ResolvedPlace | null>(() =>
    location.permission === 'granted' && location.lat !== null && location.lng !== null
      ? { lat: location.lat, lng: location.lng, label: location.label }
      : null
  );
  const originSourceRef = useRef<'none' | 'gps_auto' | 'gps_manual' | 'manual'>(
    location.permission === 'granted' && location.lat !== null && location.lng !== null
      ? 'gps_auto'
      : 'none'
  );
  const [destination, setDestination] = useState<ResolvedPlace | null>(null);
  const [originUnresolved, setOriginUnresolved] = useState(false);
  const [destUnresolved, setDestUnresolved] = useState(false);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [mapPickTarget, setMapPickTarget] = useState<'origin' | 'destination'>('destination');
  const [travelMode, setTravelMode] = useState<TravelMode>('cab');
  const [selectedContactId, setSelectedContactId] = useState<string>(
    contacts.find((c) => c.isPrimary)?.id || contacts[0]?.id || ''
  );

  // Evaluated routes
  const [evaluating, setEvaluating] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [evaluatedRoutes, setEvaluatedRoutes] = useState<EvaluatedRoute[]>([]);
  const [nearbyServices, setNearbyServices] = useState<NearbyService[]>([]);
  const [routeDisclaimer, setRouteDisclaimer] = useState<string>('');
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const lastEvaluatedRef = useRef<{
    oLat: number;
    oLng: number;
    dLat: number;
    dLng: number;
    mode: TravelMode;
  } | null>(null);

  // PIN modals
  const [pinModalMode, setPinModalMode] = useState<'create' | 'verify' | null>(null);
  const [shareMessage, setShareMessage] = useState<string | null>(null);

  // Feedback form state
  const [overallRating, setOverallRating] = useState(5);
  const [routeAccuracy, setRouteAccuracy] = useState(5);
  const [streetLighting, setStreetLighting] = useState(4);
  const [publicActivity, setPublicActivity] = useState(4);
  const [uncomfortable, setUncomfortable] = useState(false);
  const [notes, setNotes] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackDone, setFeedbackDone] = useState(false);

  useEffect(() => {
    if (!selectedContactId && contacts.length > 0) {
      setSelectedContactId(contacts.find((c) => c.isPrimary)?.id || contacts[0].id);
    }
  }, [contacts, selectedContactId]);

  // Only populate GPS automatically if user has not manually chosen/edited/cleared origin, OR explicitly tapped "Use Current Location"
  useEffect(() => {
    if (originSourceRef.current === 'manual') return;

    if (location.permission === 'granted' && location.lat !== null && location.lng !== null) {
      if (originSourceRef.current === 'none' && !origin && !originUnresolved) {
        originSourceRef.current = 'gps_auto';
        setOrigin({ lat: location.lat, lng: location.lng, label: location.label });
        setGpsNotice(null);
      } else if (originSourceRef.current === 'gps_manual') {
        originSourceRef.current = 'gps_auto';
        setOrigin({ lat: location.lat, lng: location.lng, label: location.label });
        setOriginUnresolved(false);
        setGpsNotice(null);
      }
      return;
    }

    if (originSourceRef.current === 'gps_manual') {
      if (location.permission === 'denied') {
        setGpsNotice(
          'Location permission is denied in your browser. Allow location access in browser settings or enter any starting location below.'
        );
      } else if (location.permission === 'unavailable') {
        setGpsNotice(
          location.errorMessage ||
            'Browser GPS is unavailable right now. Enter any starting location below or tap the map.'
        );
      }
    }
  }, [origin, originUnresolved, location.permission, location.lat, location.lng, location.label, location.errorMessage]);

  const useCurrentLocationAsOrigin = () => {
    setGpsNotice(null);
    setRouteError(null);
    if (location.permission === 'granted' && location.lat !== null && location.lng !== null) {
      originSourceRef.current = 'gps_auto';
      setOrigin({
        lat: location.lat,
        lng: location.lng,
        label: location.label,
      });
      setOriginUnresolved(false);
      return;
    }
    originSourceRef.current = 'gps_manual';
    onRequestGps();
    if (location.permission === 'denied') {
      setGpsNotice(
        'Location permission is denied in your browser. Allow location access or search any starting location below.'
      );
    } else if (location.permission === 'unavailable') {
      setGpsNotice('Browser GPS is unavailable right now. Search any starting location or tap the map.');
    } else {
      setGpsNotice('Requesting your current browser GPS coordinates...');
    }
  };

  const handleMapClick = async (lat: number, lng: number) => {
    if (activeJourney) return;
    const rev = await reverseGeocode(lat, lng);
    if (mapPickTarget === 'origin') {
      originSourceRef.current = 'manual';
      setOrigin({ lat, lng, label: rev.label });
      setOriginUnresolved(false);
      setGpsNotice(null);
      setRouteError(null);
    } else {
      setDestination({ lat, lng, label: rev.label });
      setDestUnresolved(false);
      setRouteError(null);
    }
  };

  // Compute feedback delta from past user feedback
  const feedbackAdjustment = useMemo(() => {
    if (existingFeedback.length === 0) return 0;
    const avg = existingFeedback.reduce((sum, f) => sum + (f.overallRating - 3) * 2.5, 0) / existingFeedback.length;
    return Math.round(avg);
  }, [existingFeedback]);

  const runEvaluateRoutes = useCallback(
    async (
      targetOrigin: ResolvedPlace | null,
      targetDestination: ResolvedPlace | null,
      targetMode: TravelMode
    ) => {
      if (!targetOrigin || originUnresolved) {
        setRouteError(
          'Please select a valid starting location from search suggestions, Use Current Location, or by tapping the map.'
        );
        return;
      }
      if (!targetDestination || destUnresolved) {
        setRouteError(
          'Please select a valid destination from autocomplete suggestions, quick landmarks, or by tapping the map.'
        );
        return;
      }
      if (
        haversineKm(targetOrigin.lat, targetOrigin.lng, targetDestination.lat, targetDestination.lng) < 0.03
      ) {
        setEvaluatedRoutes([]);
        setNearbyServices([]);
        setSelectedRouteId(null);
        setRouteDisclaimer('');
        lastEvaluatedRef.current = null;
        setRouteError('Starting location and destination are the same place. Choose two distinct locations.');
        return;
      }

      setRouteError(null);
      setEvaluating(true);
      try {
        const res = await evaluateRoutes({
          origin: { lat: targetOrigin.lat, lng: targetOrigin.lng },
          destination: { lat: targetDestination.lat, lng: targetDestination.lng },
          travelMode: targetMode,
          feedbackAdjustment,
        });
        lastEvaluatedRef.current = {
          oLat: targetOrigin.lat,
          oLng: targetOrigin.lng,
          dLat: targetDestination.lat,
          dLng: targetDestination.lng,
          mode: targetMode,
        };
        setEvaluatedRoutes(res.routes);
        setNearbyServices(res.nearbyServices);
        setRouteDisclaimer(res.disclaimer);
        setSelectedRouteId(res.routes[0]?.id || null);
        if (res.routes.length === 0) {
          setRouteError(res.disclaimer || 'No route found between these two locations.');
        }
      } catch (err) {
        setEvaluatedRoutes([]);
        setSelectedRouteId(null);
        setRouteError(err instanceof Error ? err.message : 'Unable to evaluate routes.');
      } finally {
        setEvaluating(false);
      }
    },
    [originUnresolved, destUnresolved, feedbackAdjustment]
  );

  const handleEvaluateRoutes = async () => {
    await runEvaluateRoutes(origin, destination, travelMode);
  };

  // If user edits origin, destination, or travelMode AFTER routes were evaluated, automatically recalculate or clear stale routes
  useEffect(() => {
    const prev = lastEvaluatedRef.current;
    if (!prev) return;
    if (!origin || !destination || originUnresolved || destUnresolved) {
      setEvaluatedRoutes([]);
      setSelectedRouteId(null);
      return;
    }
    const changed =
      Math.abs(origin.lat - prev.oLat) > 0.0002 ||
      Math.abs(origin.lng - prev.oLng) > 0.0002 ||
      Math.abs(destination.lat - prev.dLat) > 0.0002 ||
      Math.abs(destination.lng - prev.dLng) > 0.0002 ||
      travelMode !== prev.mode;

    if (changed) {
      void runEvaluateRoutes(origin, destination, travelMode);
    }
  }, [origin, destination, travelMode, originUnresolved, destUnresolved, runEvaluateRoutes]);

  const selectedRoute = useMemo(
    () => evaluatedRoutes.find((r) => r.id === selectedRouteId) || null,
    [evaluatedRoutes, selectedRouteId]
  );

  const selectedContact = useMemo(
    () => contacts.find((c) => c.id === selectedContactId) || null,
    [contacts, selectedContactId]
  );

  const handleBeginJourneyClick = () => {
    if (!destination || !selectedRoute) return;
    if (!hasJourneyPin) {
      setPinModalMode('create');
      return;
    }
    setPinModalMode('verify');
  };

  const handlePinVerified = async (pin: string) => {
    const ok = await onVerifyPin(pin);
    if (!ok) return false;
    setPinModalMode(null);
    if (origin && destination && selectedRoute) {
      await onStartJourney({
        origin,
        destination,
        travelMode,
        route: selectedRoute,
        nearbyServices,
        contact: selectedContact,
      });
    }
    return true;
  };

  const handleShareLiveLocation = async () => {
    if (!activeJourney) return;
    if (!locationSharingConsent) {
      setShareMessage('Live location sharing is disabled in your Profile Privacy Settings.');
      return;
    }
    const hasCoords = location.lat !== null && location.lng !== null;
    const shareLat = hasCoords ? location.lat! : activeJourney.lastLat ?? activeJourney.originLat;
    const shareLng = hasCoords ? location.lng! : activeJourney.lastLng ?? activeJourney.originLng;
    const mapsUrl = buildMapsUrl(shareLat, shareLng);
    const shareText = hasCoords
      ? `${userName} is sharing a SAKHI Safe Journey from ${activeJourney.originLabel} to ${activeJourney.destinationLabel}. Live GPS position: ${mapsUrl}`
      : `${userName} is sharing a SAKHI Safe Journey from ${activeJourney.originLabel} to ${activeJourney.destinationLabel}. (Browser GPS unavailable; shared route start/last point: ${mapsUrl})`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: 'SAKHI Live Journey Location',
          text: shareText,
          url: mapsUrl,
        });
        setShareMessage('Opened system share sheet with your journey location link.');
        return;
      } catch {
        // Fallback to SMS or clipboard
      }
    }

    if (activeJourney.emergencyContactPhone) {
      window.location.href = buildSmsHref(activeJourney.emergencyContactPhone, shareText);
      setShareMessage(`Opened SMS composer to share journey status with ${activeJourney.emergencyContactName}.`);
    } else if (navigator.clipboard) {
      await navigator.clipboard.writeText(shareText);
      setShareMessage('Journey location link copied to clipboard.');
    }
  };

  // --- STAGE 4: JOURNEY COMPLETED & FEEDBACK ---
  if (completedJourneyForFeedback && !activeJourney) {
    const handleFeedbackSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setSubmittingFeedback(true);
      try {
        await onSubmitFeedback({
          journeyId: completedJourneyForFeedback.id,
          overallRating,
          routeAccuracy,
          streetLighting,
          publicActivity,
          uncomfortableExperience: uncomfortable,
          notes: notes.trim(),
          routeAreaKey: `${completedJourneyForFeedback.originLabel.slice(0, 40)}->${completedJourneyForFeedback.destinationLabel.slice(0, 40)}`,
        });
        setFeedbackDone(true);
      } finally {
        setSubmittingFeedback(false);
      }
    };

    return (
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#C9DFD1] shadow-sm space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[#C9DFD1] text-[#234E3A] flex items-center justify-center">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-semibold text-[#514650]">Journey Completed</h1>
              <p className="text-xs text-[#817780]">
                Active monitoring, periodic checks, and location sharing have been stopped.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#FFF8F2] rounded-2xl p-4 text-xs">
            <div>
              <div className="text-[#817780]">Distance</div>
              <div className="text-base font-semibold text-[#514650] tabular-nums">
                {completedJourneyForFeedback.distanceKm} km
              </div>
            </div>
            <div>
              <div className="text-[#817780]">Est. Duration</div>
              <div className="text-base font-semibold text-[#514650] tabular-nums">
                {completedJourneyForFeedback.durationMin} min
              </div>
            </div>
            <div>
              <div className="text-[#817780]">Route Level</div>
              <div className="text-base font-semibold text-[#514650]">
                {completedJourneyForFeedback.routeClassification}
              </div>
            </div>
            <div>
              <div className="text-[#817780]">Checks Confirmed</div>
              <div className="text-base font-semibold text-[#514650] tabular-nums">
                {completedJourneyForFeedback.checkInsConfirmed}
              </div>
            </div>
          </div>

          {!feedbackDone ? (
            <form onSubmit={handleFeedbackSubmit} className="space-y-4 pt-2 border-t border-[#F3F1F3]">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#514650]">HOW WAS YOUR JOURNEY?</h2>
                <p className="text-xs text-[#817780] mt-1">
                  Your feedback refines future route recommendations. Subjective feedback is never presented as verified crime data.
                </p>
              </div>

              {[
                { label: 'Overall Safety Experience', value: overallRating, set: setOverallRating },
                { label: 'Route Accuracy', value: routeAccuracy, set: setRouteAccuracy },
                { label: 'Street Lighting', value: streetLighting, set: setStreetLighting },
                { label: 'Public Activity & Presence', value: publicActivity, set: setPublicActivity },
              ].map((metric) => (
                <div key={metric.label} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-1">
                  <span className="text-sm text-[#514650]">{metric.label}</span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((num) => (
                      <button
                        key={num}
                        type="button"
                        onClick={() => metric.set(num)}
                        className={`w-9 h-9 rounded-xl text-xs font-semibold tabular-nums transition-colors ${
                          metric.value >= num
                            ? 'bg-[#514650] text-white'
                            : 'bg-[#F3F1F3] text-[#817780] hover:bg-[#F8DDE5]'
                        }`}
                      >
                        {num}
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              <label className="flex items-center justify-between gap-3 rounded-2xl bg-[#FFF8F2] p-3.5 cursor-pointer">
                <span className="text-sm text-[#514650]">Did you experience anything uncomfortable?</span>
                <input
                  type="checkbox"
                  checked={uncomfortable}
                  onChange={(e) => setUncomfortable(e.target.checked)}
                  className="w-5 h-5 accent-[#E85D68]"
                />
              </label>

              <div>
                <label className="block text-xs font-medium text-[#514650] mb-1.5">
                  Optional Notes (lighting, road closures, helpful spots)
                </label>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Share observations to help tune your future routes..."
                  className="w-full rounded-2xl border border-[#E9A9BC]/40 bg-[#FFF8F2] p-3 text-sm text-[#514650] focus:outline-none focus:ring-2 focus:ring-[#BBA7DE]"
                />
              </div>

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={onDismissFeedback}
                  className="min-h-[48px] px-5 rounded-2xl border border-[#E9A9BC]/50 text-sm font-medium text-[#514650]"
                >
                  Skip
                </button>
                <button
                  type="submit"
                  disabled={submittingFeedback}
                  className="flex-1 min-h-[48px] px-6 rounded-2xl bg-[#514650] text-white text-sm font-medium hover:opacity-95 disabled:opacity-50"
                >
                  {submittingFeedback ? 'Saving Feedback...' : 'Submit Journey Feedback'}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4 pt-2">
              <p className="text-sm text-[#2F7A57] font-medium">
                Thank you. Your feedback has been saved to improve future route evaluations.
              </p>
              <button
                type="button"
                onClick={onDismissFeedback}
                className="min-h-[48px] px-6 rounded-2xl bg-[#514650] text-white text-sm font-medium"
              >
                Plan Another Safe Journey
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // --- STAGE 3: ACTIVE JOURNEY MONITORING ---
  if (activeJourney) {
    const activeLat = location.lat ?? activeJourney.lastLat ?? activeJourney.originLat;
    const activeLng = location.lng ?? activeJourney.lastLng ?? activeJourney.originLng;
    const remainingKm = Math.max(
      0,
      Number(
        haversineKm(activeLat, activeLng, activeJourney.destLat, activeJourney.destLng).toFixed(2)
      )
    );
    const totalDist = Math.max(0.2, activeJourney.distanceKm);
    const progressPct = Math.min(98, Math.max(8, Math.round(((totalDist - remainingKm) / totalDist) * 100)));

    const stepAlongRoute = () => {
      const coords = activeJourney.routeCoordinates;
      if (coords.length >= 2) {
        const nextIdx = Math.min(coords.length - 1, Math.max(1, Math.floor((progressPct / 100) * coords.length) + 1));
        const pt = coords[nextIdx] || [activeJourney.destLat, activeJourney.destLng];
        onSimulateLocationStep(pt[0], pt[1]);
      } else {
        onSimulateLocationStep(
          (activeLat + activeJourney.destLat) / 2,
          (activeLng + activeJourney.destLng) / 2
        );
      }
    };

    const activeRouteAsEvaluated: EvaluatedRoute = {
      id: activeJourney.selectedRouteId,
      name: 'Selected Safe Route',
      classification: activeJourney.routeClassification,
      safetyScore: activeJourney.routeSafetyScore,
      distanceKm: activeJourney.distanceKm,
      durationMin: activeJourney.durationMin,
      coordinates: activeJourney.routeCoordinates,
      nearbyPoliceCount: activeJourney.nearbyServices.filter((s) => s.type === 'police').length,
      nearbyHospitalCount: activeJourney.nearbyServices.filter((s) => s.type === 'hospital').length,
      dataFreshness: 'Active monitoring',
      safetyServiceSource: 'Google Places markers',
      factors: [],
    };

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white rounded-3xl p-5 border border-[#F8DDE5]">
          <div>
            <div className="flex items-center gap-2 text-xs text-[#817780]">
              <span>Active Journey Monitoring</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-[#514650] font-medium">
                {isOnline ? <Wifi className="w-3.5 h-3.5 text-[#2F7A57]" /> : <WifiOff className="w-3.5 h-3.5 text-[#E85D68]" />}
                {isOnline ? 'Online' : 'Offline'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{location.isSimulated ? 'Simulated GPS step' : `GPS ${location.permission}`}</span>
            </div>
            <h1 className="font-display text-2xl font-semibold text-[#514650] mt-1">
              Heading to {activeJourney.destinationLabel}
            </h1>
          </div>

          <button
            type="button"
            onClick={onOpenSos}
            className="min-h-[48px] px-6 rounded-2xl bg-[#E85D68] text-white text-sm font-semibold inline-flex items-center gap-2 shadow-sm hover:brightness-95"
          >
            <AlertOctagon className="w-4 h-4" />
            SOS Emergency
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 space-y-4">
            <MapCanvas
              center={[activeLat, activeLng]}
              userPosition={location.lat !== null && location.lng !== null ? [location.lat, location.lng] : null}
              origin={{ lat: activeJourney.originLat, lng: activeJourney.originLng, label: activeJourney.originLabel }}
              destination={{ lat: activeJourney.destLat, lng: activeJourney.destLng, label: activeJourney.destinationLabel }}
              routes={[activeRouteAsEvaluated]}
              selectedRouteId={activeJourney.selectedRouteId}
              nearbyServices={activeJourney.nearbyServices}
              onSelectService={onRerouteActiveJourney}
              heightClass="h-80 sm:h-96"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#817780]">
              <span>Tap any police or hospital marker on the map to reroute to safety.</span>
              <button
                type="button"
                onClick={stepAlongRoute}
                className="px-3 py-1.5 rounded-xl bg-[#F3F1F3] text-[#514650] font-medium hover:bg-[#F8DDE5]"
              >
                Simulate Movement Step (DEMO)
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white rounded-3xl p-5 border border-[#F3F1F3] space-y-4">
              <SafetyClassificationLabel
                classification={activeJourney.routeClassification}
                score={activeJourney.routeSafetyScore}
              />

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-[#817780] tabular-nums">
                  <span>Progress ({progressPct}%)</span>
                  <span>{remainingKm} km remaining</span>
                </div>
                <div className="h-2.5 rounded-full bg-[#F3F1F3] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#BBA7DE] transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs bg-[#FFF8F2] rounded-2xl p-3.5">
                <div>
                  <div className="text-[#817780]">Estimated Duration</div>
                  <div className="text-sm font-semibold text-[#514650] tabular-nums">
                    {activeJourney.durationMin} min
                  </div>
                </div>
                <div>
                  <div className="text-[#817780]">Safety Check Cadence</div>
                  <div className="text-sm font-semibold text-[#514650] tabular-nums">
                    Every {checkInIntervalMinutes} min
                  </div>
                </div>
                <div>
                  <div className="text-[#817780]">Trusted Contact</div>
                  <div className="text-sm font-semibold text-[#514650] truncate">
                    {activeJourney.emergencyContactName || 'None selected'}
                  </div>
                </div>
                <div>
                  <div className="text-[#817780]">Check-ins</div>
                  <div className="text-sm font-semibold text-[#514650] tabular-nums">
                    {activeJourney.checkInsConfirmed} safe · {activeJourney.checkInsUnconfirmed} missed
                  </div>
                </div>
              </div>

              {latestAlert && latestAlert.journeyId === activeJourney.id && (
                <div className="rounded-2xl bg-[#F8DDE5]/65 border border-[#E85D68]/30 p-3 text-xs space-y-1">
                  <div className="font-semibold text-[#514650]">
                    Latest Alert: {formatDeliveryStatusLabel(latestAlert.alertStatus)}
                  </div>
                  <div className="text-[11px] text-[#817780]">
                    {latestAlert.contacts.length} contact(s) notified · Tap SOS Emergency to view live statuses or call.
                  </div>
                </div>
              )}

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleShareLiveLocation}
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-[#DCCEF2] text-[#514650] text-sm font-medium inline-flex items-center justify-center gap-2 hover:brightness-95"
                >
                  <Share2 className="w-4 h-4" />
                  Share Live Location Link
                </button>

                <button
                  type="button"
                  onClick={onTriggerSafetyCheckNow}
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-[#F8DDE5] text-[#514650] text-sm font-medium inline-flex items-center justify-center gap-2 hover:brightness-95"
                >
                  <Clock className="w-4 h-4" />
                  Test Periodic Safety Check ("ARE YOU SAFE?")
                </button>

                <button
                  type="button"
                  onClick={onCompleteJourney}
                  className="w-full min-h-[48px] px-4 rounded-2xl bg-[#514650] text-white text-sm font-medium inline-flex items-center justify-center gap-2 hover:opacity-95"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  End Journey — Reached Safely
                </button>
              </div>

              {shareMessage && (
                <p className="text-xs text-[#2F7A57] bg-[#C9DFD1]/40 rounded-xl p-2.5">{shareMessage}</p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // --- STAGE 1 & 2: JOURNEY SETUP + ROUTE EVALUATION ---
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#514650]">
          Plan a Safe Journey
        </h1>
        <p className="text-sm text-[#817780] mt-1">
          Compare transparent route safety indicators, pick a trusted contact, and unlock monitoring with your Journey PIN.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Setup Form Column */}
        <div className="lg:col-span-5 min-w-0 bg-white rounded-3xl p-4 sm:p-6 border border-[#F8DDE5] shadow-xs space-y-5">
          {/* Origin */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#514650]">Starting Location</label>
              <button
                type="button"
                onClick={useCurrentLocationAsOrigin}
                className="min-h-[36px] px-2.5 py-1 rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] text-xs font-medium text-[#514650] inline-flex items-center gap-1.5 hover:border-[#E9A9BC]"
              >
                <Compass className="w-3.5 h-3.5 text-[#2F7A57]" />
                Use Current Location
              </button>
            </div>
            {origin && (
              <div className="text-xs text-[#514650] bg-[#FFF8F2] rounded-xl px-3 py-2 flex items-center gap-2">
                <MapPin className="w-3.5 h-3.5 text-[#2F7A57] shrink-0" />
                <span className="truncate">{origin.label}</span>
              </div>
            )}
            {gpsNotice && (
              <p className="text-[11px] text-[#9F2D37] bg-[#F8DDE5]/45 rounded-xl px-3 py-1.5">{gpsNotice}</p>
            )}
            <LocationAutocomplete
              value={origin}
              onSelect={(place) => {
                originSourceRef.current = 'manual';
                setOrigin(place);
                setOriginUnresolved(false);
                setGpsNotice(null);
                setRouteError(null);
              }}
              onUnresolvedInputChange={(unresolved) => {
                if (unresolved) originSourceRef.current = 'manual';
                setOriginUnresolved(unresolved);
              }}
              userCoords={
                location.lat !== null && location.lng !== null
                  ? { lat: location.lat, lng: location.lng }
                  : null
              }
              ariaLabel="Search starting location"
              placeholder="Enter any starting address, landmark, or city..."
            />
          </div>

          {/* Destination */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#514650]">Destination</label>
              <div className="flex items-center gap-1 p-0.5 bg-[#F3F1F3] rounded-lg text-[11px]">
                <button
                  type="button"
                  onClick={() => setMapPickTarget('origin')}
                  className={`px-2 py-1 rounded-md ${mapPickTarget === 'origin' ? 'bg-white text-[#514650] font-medium' : 'text-[#817780]'}`}
                >
                  Tap Map: Start
                </button>
                <button
                  type="button"
                  onClick={() => setMapPickTarget('destination')}
                  className={`px-2 py-1 rounded-md ${mapPickTarget === 'destination' ? 'bg-white text-[#514650] font-medium' : 'text-[#817780]'}`}
                >
                  Tap Map: Dest
                </button>
              </div>
            </div>

            {destination && (
              <div className="text-xs text-[#514650] bg-[#DCCEF2]/35 rounded-xl px-3 py-2 flex items-center gap-2">
                <Navigation className="w-3.5 h-3.5 text-[#514650] shrink-0" />
                <span className="truncate font-medium">{destination.label}</span>
              </div>
            )}

            <LocationAutocomplete
              value={destination}
              onSelect={(place) => {
                setDestination(place);
                setDestUnresolved(false);
                setRouteError(null);
              }}
              onUnresolvedInputChange={setDestUnresolved}
              userCoords={
                location.lat !== null && location.lng !== null
                  ? { lat: location.lat, lng: location.lng }
                  : null
              }
              borderAccentClass="border-[#E9A9BC]/50"
              ariaLabel="Search destination"
              placeholder="Enter destination (Karnataka, India, or worldwide)..."
            />

            {/* Quick Karnataka Landmark Presets */}
            <div className="pt-1">
              <p className="text-[11px] text-[#817780] mb-1.5">
                Quick Karnataka landmarks (or tap anywhere on the map):
              </p>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_LANDMARKS.slice(0, 4).map((lm) => (
                  <button
                    key={lm.id}
                    type="button"
                    onClick={() => {
                      setDestination({ lat: lm.lat, lng: lm.lng, label: lm.label });
                      setDestUnresolved(false);
                      setRouteError(null);
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-[#F3F1F3] text-[11px] text-[#514650] hover:bg-[#F8DDE5] transition-colors"
                  >
                    {lm.label.split(',')[0]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Travel Mode */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-[#514650]">Travel Mode</label>
            <div className="grid grid-cols-2 gap-2">
              {TRAVEL_MODES.map((m) => {
                const Icon = m.icon;
                const active = travelMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setTravelMode(m.id)}
                    className={`min-h-[44px] px-3 rounded-2xl text-xs font-medium flex items-center gap-2 border transition-colors ${
                      active
                        ? 'bg-[#514650] text-white border-[#514650]'
                        : 'bg-[#FFF8F2] text-[#514650] border-[#F3F1F3] hover:border-[#E9A9BC]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{m.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Emergency Contact */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#514650]">Emergency Contact for This Trip</label>
            <select
              value={selectedContactId}
              onChange={(e) => setSelectedContactId(e.target.value)}
              className="w-full h-11 px-3 rounded-2xl border border-[#F3F1F3] bg-[#FFF8F2] text-sm text-[#514650]"
            >
              {contacts.length === 0 && <option value="">No saved contact (add in Profile/Safety)</option>}
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.isPrimary ? 'Primary' : c.contactRole || c.relationship}) · {c.phone}
                </option>
              ))}
            </select>
          </div>

          {routeError && (
            <p className="text-xs text-[#C83E4A] bg-[#F8DDE5]/60 rounded-xl px-3 py-2">{routeError}</p>
          )}

          <button
            type="button"
            onClick={handleEvaluateRoutes}
            disabled={evaluating}
            className="w-full min-h-[48px] rounded-2xl bg-[#514650] text-white text-sm font-medium inline-flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-50"
          >
            {evaluating ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Evaluating Route Safety...
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                Find & Score Safe Routes
              </>
            )}
          </button>
        </div>

        {/* Map & Route Alternatives Column */}
        <div className="lg:col-span-7 min-w-0 space-y-4">
          <MapCanvas
            center={[
              origin?.lat ?? destination?.lat ?? location.lat ?? DEFAULT_KARNATAKA_CENTER.lat,
              origin?.lng ?? destination?.lng ?? location.lng ?? DEFAULT_KARNATAKA_CENTER.lng,
            ]}
            userPosition={location.lat !== null && location.lng !== null ? [location.lat, location.lng] : null}
            origin={origin}
            destination={destination}
            routes={evaluatedRoutes}
            selectedRouteId={selectedRouteId}
            nearbyServices={nearbyServices}
            onMapClick={handleMapClick}
            caption={
              location.lat === null && !origin && !destination
                ? 'Google Maps · Bengaluru, Karnataka preview · Search or tap map'
                : undefined
            }
            heightClass="h-72 sm:h-80"
          />

          {evaluatedRoutes.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-[#514650]">
                  Evaluated Route Options
                </h2>
                <span className="text-xs text-[#817780]">
                  {evaluatedRoutes.length === 1
                    ? '1 route returned'
                    : `${evaluatedRoutes.length} routes analyzed`}
                </span>
              </div>

              {evaluatedRoutes.map((route) => {
                const isSelected = route.id === selectedRouteId;
                return (
                  <div
                    key={route.id}
                    onClick={() => setSelectedRouteId(route.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') setSelectedRouteId(route.id);
                    }}
                    className={`rounded-3xl p-5 bg-white border transition-all cursor-pointer space-y-3 ${
                      isSelected ? 'border-[#514650] shadow-sm' : 'border-[#F3F1F3] hover:border-[#E9A9BC]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <SafetyClassificationLabel
                          classification={route.classification}
                          score={route.safetyScore}
                        />
                        <h3 className="text-base font-semibold text-[#514650]">{route.name}</h3>
                      </div>
                      <div className="text-right text-xs text-[#817780] tabular-nums">
                        <div className="text-sm font-semibold text-[#514650]">{route.durationMin} min</div>
                        <div>{route.distanceKm} km</div>
                      </div>
                    </div>

                    <div className="text-[11px] text-[#817780]">
                      {route.dataFreshness} · {route.safetyServiceSource}
                    </div>

                    {/* Factor Breakdown */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-[#F3F1F3]">
                      {route.factors.map((f) => (
                        <div key={f.label} className="bg-[#FFF8F2] rounded-xl p-2.5 text-xs space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[#514650] truncate">{f.label}</span>
                            <span className="tabular-nums font-semibold text-[#514650] shrink-0">
                              {f.score !== null ? `${f.score}/100` : 'Unavailable'}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#817780]">{f.detail}</div>
                          <div className="text-[10px] text-[#817780]">
                            Source:{' '}
                            {f.provenance === 'verified'
                              ? 'Verified Google Maps / Places'
                              : f.provenance === 'estimated'
                              ? 'Estimated Heuristic'
                              : f.provenance === 'user_feedback'
                              ? 'Your Past Feedback'
                              : 'Unavailable Dataset'}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}

              {routeDisclaimer && (
                <div className="rounded-2xl bg-[#FFF8F2] border border-[#DCCEF2] p-3.5 text-xs text-[#817780] flex items-start gap-2">
                  <Info className="w-4 h-4 text-[#BBA7DE] shrink-0 mt-0.5" />
                  <span>{routeDisclaimer}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleBeginJourneyClick}
                disabled={!selectedRoute}
                className="w-full min-h-[52px] rounded-2xl bg-[#514650] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm hover:opacity-95 disabled:opacity-50"
              >
                <ShieldCheck className="w-5 h-5" />
                {hasJourneyPin ? 'Verify Journey PIN & Start Monitoring' : 'Create Journey PIN & Start Monitoring'}
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      {pinModalMode && (
        <PinModal
          mode={pinModalMode}
          onClose={() => setPinModalMode(null)}
          onCreatePin={async (pin) => {
            await onCreatePin(pin);
            setPinModalMode('verify');
          }}
          onVerifyPin={handlePinVerified}
        />
      )}
    </div>
  );
};
