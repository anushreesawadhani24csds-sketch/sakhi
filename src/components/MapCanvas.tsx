import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APILoadingStatus,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  Shield,
  Cross,
  MapPin,
  Navigation,
  PhoneCall,
  Pill,
  TrainFront,
  Building2,
  ExternalLink,
} from 'lucide-react';
import type { EvaluatedRoute, NearbyService, NearbyServiceCategory } from '../types/sakhi';
import { buildDirectionsUrl, buildMapsUrl, buildTelHref } from '../services/emergencyService';

const SERVICE_STYLE_MAP: Record<
  NearbyServiceCategory,
  { bg: string; label: string }
> = {
  police: { bg: 'bg-[#6B5B95] text-white', label: 'Police Station' },
  hospital: { bg: 'bg-[#2F7A57] text-white', label: 'Hospital / Medical' },
  pharmacy: { bg: 'bg-[#B45309] text-white', label: 'Pharmacy' },
  transit: { bg: 'bg-[#2563EB] text-white', label: 'Transit Hub' },
  public: { bg: 'bg-[#9D174D] text-white', label: 'Public Place' },
};

function renderServiceIcon(type: NearbyServiceCategory) {
  switch (type) {
    case 'police':
      return <Shield className="w-3.5 h-3.5" />;
    case 'hospital':
      return <Cross className="w-3.5 h-3.5" />;
    case 'pharmacy':
      return <Pill className="w-3.5 h-3.5" />;
    case 'transit':
      return <TrainFront className="w-3.5 h-3.5" />;
    case 'public':
      return <Building2 className="w-3.5 h-3.5" />;
  }
}

interface MapCanvasProps {
  center: [number, number];
  userPosition?: [number, number] | null;
  origin?: { lat: number; lng: number; label: string } | null;
  destination?: { lat: number; lng: number; label: string } | null;
  routes?: EvaluatedRoute[];
  selectedRouteId?: string | null;
  nearbyServices?: NearbyService[];
  onSelectService?: (service: NearbyService) => void;
  onMapClick?: (lat: number, lng: number) => void;
  heightClass?: string;
  caption?: string;
}

const ROUTE_COLORS: Record<string, string> = {
  GREEN: '#2F7A57',
  ORANGE: '#D97706',
  RED: '#E85D68',
};

interface RouteOverlayProps {
  routes: EvaluatedRoute[];
  selectedRouteId?: string | null;
  center: [number, number];
  userPosition?: [number, number] | null;
  origin?: { lat: number; lng: number; label: string } | null;
  destination?: { lat: number; lng: number; label: string } | null;
  nearbyServices: NearbyService[];
}

const RouteAndViewportController: React.FC<
  RouteOverlayProps & { containerRef: React.RefObject<HTMLDivElement | null> }
> = ({
  routes,
  selectedRouteId,
  center,
  userPosition,
  origin,
  destination,
  nearbyServices,
  containerRef,
}) => {
  const map = useMap();
  const polylinesRef = useRef<google.maps.Polyline[]>([]);

  // Trigger Google Map resize when container changes size (mobile rotation / tab switch / dynamic layout)
  useEffect(() => {
    const el = containerRef.current;
    if (!map || !el || typeof ResizeObserver === 'undefined' || typeof google === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (google.maps?.event) {
        google.maps.event.trigger(map, 'resize');
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [map, containerRef]);

  // Draw/update imperative Google Maps Polylines via useRef
  useEffect(() => {
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    if (!map || typeof google === 'undefined' || !google.maps?.Polyline) return;

    const created: google.maps.Polyline[] = [];
    // Draw unselected routes first so selected route renders cleanly on top
    const ordered = [...routes].sort((a, b) =>
      a.id === selectedRouteId ? 1 : b.id === selectedRouteId ? -1 : 0
    );

    ordered.forEach((route) => {
      if (!route.coordinates || route.coordinates.length < 2) return;
      const isSelected = route.id === selectedRouteId;
      const color = ROUTE_COLORS[route.classification] || '#817780';

      const path = route.coordinates.map(([lat, lng]) => ({ lat, lng }));
      const polyline = new google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor: color,
        strokeOpacity: isSelected ? 0.95 : 0.45,
        strokeWeight: isSelected ? 6 : 3.5,
        zIndex: isSelected ? 20 : 10,
        map,
      });
      created.push(polyline);
    });

    polylinesRef.current = created;

    return () => {
      created.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, [map, routes, selectedRouteId]);

  const viewportKey = useMemo(() => {
    const oKey = origin ? `${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}` : '';
    const dKey = destination ? `${destination.lat.toFixed(4)},${destination.lng.toFixed(4)}` : '';
    const uKey = userPosition ? `${userPosition[0].toFixed(4)},${userPosition[1].toFixed(4)}` : '';
    const rKey = routes.map((r) => `${r.id}:${r.coordinates.length}`).join('|');
    const sKey = nearbyServices.slice(0, 4).map((s) => s.id).join(',');
    return `${center[0].toFixed(4)},${center[1].toFixed(4)}|${oKey}|${dKey}|${uKey}|${rKey}|${selectedRouteId || ''}|${sKey}`;
  }, [center, origin, destination, userPosition, routes, selectedRouteId, nearbyServices]);

  useEffect(() => {
    if (!map || typeof google === 'undefined' || !google.maps?.LatLngBounds) return;

    const bounds = new google.maps.LatLngBounds();
    let pointCount = 0;

    const addPt = (lat: number, lng: number) => {
      bounds.extend({ lat, lng });
      pointCount += 1;
    };

    const selected = routes.find((r) => r.id === selectedRouteId) || routes[0];
    if (selected && selected.coordinates.length >= 2) {
      selected.coordinates.forEach(([lat, lng]) => addPt(lat, lng));
    }
    if (origin) addPt(origin.lat, origin.lng);
    if (destination) addPt(destination.lat, destination.lng);
    if (userPosition) addPt(userPosition[0], userPosition[1]);
    if (!selected && !origin && !destination && nearbyServices.length > 0) {
      nearbyServices.slice(0, 6).forEach((s) => addPt(s.lat, s.lng));
    }

    if (pointCount >= 2) {
      map.fitBounds(bounds, 44);
    } else if (pointCount === 1) {
      map.panTo(bounds.getCenter());
      map.setZoom(15);
    } else {
      map.panTo({ lat: center[0], lng: center[1] });
      map.setZoom(12);
    }
  }, [map, viewportKey]);

  return null;
};

type SelectedMarkerInfo =
  | { kind: 'service'; service: NearbyService }
  | { kind: 'origin'; lat: number; lng: number; label: string }
  | { kind: 'destination'; lat: number; lng: number; label: string }
  | { kind: 'user'; lat: number; lng: number }
  | null;

export const MapCanvas: React.FC<MapCanvasProps> = ({
  center,
  userPosition,
  origin,
  destination,
  routes = [],
  selectedRouteId,
  nearbyServices = [],
  onSelectService,
  onMapClick,
  heightClass = 'h-72 sm:h-80',
  caption,
}) => {
  const apiStatus = useApiLoadingStatus();
  const hasApiKey = Boolean(import.meta.env.VITE_GOOGLE_MAPS_API_KEY);
  const [selectedInfo, setSelectedInfo] = useState<SelectedMarkerInfo>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const defaultCenter = useMemo(
    () => ({ lat: center[0], lng: center[1] }),
    // Keep initial center memoized for uncontrolled map initialization
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  if (!hasApiKey) {
    return (
      <div
        className={`relative w-full ${heightClass} rounded-2xl overflow-hidden border border-[#E9A9BC]/45 bg-[#FFF8F2] flex items-center justify-center p-6 text-center`}
      >
        <div className="space-y-1.5 max-w-sm">
          <MapPin className="w-6 h-6 text-[#E85D68] mx-auto" />
          <p className="text-sm font-semibold text-[#514650]">Google Maps Key Required</p>
          <p className="text-xs text-[#817780]">
            Configure <code className="px-1 py-0.5 bg-white rounded">VITE_GOOGLE_MAPS_API_KEY</code> to render interactive Karnataka maps.
          </p>
        </div>
      </div>
    );
  }

  if (apiStatus === APILoadingStatus.AUTH_FAILURE || apiStatus === APILoadingStatus.FAILED) {
    return (
      <div
        className={`relative w-full ${heightClass} rounded-2xl overflow-hidden border border-[#E85D68]/40 bg-[#FFF8F2] flex items-center justify-center p-6 text-center`}
      >
        <div className="space-y-1.5 max-w-sm">
          <MapPin className="w-6 h-6 text-[#E85D68] mx-auto" />
          <p className="text-sm font-semibold text-[#514650]">Google Maps Could Not Load</p>
          <p className="text-xs text-[#817780]">
            Check your Google Maps Platform API key restrictions, billing, or quota limits.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`relative w-full ${heightClass} rounded-2xl overflow-hidden border border-[#E9A9BC]/35 bg-[#F3F1F3]`}
    >
      <GoogleMap
        defaultCenter={defaultCenter}
        defaultZoom={12}
        mapId="DEMO_MAP_ID"
        gestureHandling="greedy"
        disableDefaultUI={false}
        streetViewControl={false}
        mapTypeControl={false}
        fullscreenControl={false}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ width: '100%', height: '100%' }}
        onClick={(ev) => {
          setSelectedInfo(null);
          const latLng = ev.detail?.latLng;
          if (latLng && onMapClick) {
            onMapClick(latLng.lat, latLng.lng);
          }
        }}
      >
        <RouteAndViewportController
          routes={routes}
          selectedRouteId={selectedRouteId}
          center={center}
          userPosition={userPosition}
          origin={origin}
          destination={destination}
          nearbyServices={nearbyServices}
          containerRef={containerRef}
        />

        {/* Origin Marker */}
        {origin && (
          <AdvancedMarker
            position={{ lat: origin.lat, lng: origin.lng }}
            title={`Start: ${origin.label}`}
            onClick={() =>
              setSelectedInfo({ kind: 'origin', lat: origin.lat, lng: origin.lng, label: origin.label })
            }
          >
            <div className="w-7 h-7 rounded-full bg-[#C9DFD1] border-2 border-[#514650] shadow-md flex items-center justify-center text-[10px] font-bold text-[#234E3A]">
              A
            </div>
          </AdvancedMarker>
        )}

        {/* Destination Marker */}
        {destination && (
          <AdvancedMarker
            position={{ lat: destination.lat, lng: destination.lng }}
            title={`Destination: ${destination.label}`}
            onClick={() =>
              setSelectedInfo({
                kind: 'destination',
                lat: destination.lat,
                lng: destination.lng,
                label: destination.label,
              })
            }
          >
            <div className="w-7 h-7 rounded-full bg-[#BBA7DE] border-2 border-[#514650] shadow-md flex items-center justify-center text-[10px] font-bold text-white">
              B
            </div>
          </AdvancedMarker>
        )}

        {/* Current User GPS Marker (only rendered when coordinates are active) */}
        {userPosition && (
          <AdvancedMarker
            position={{ lat: userPosition[0], lng: userPosition[1] }}
            title="Your current / active position"
            onClick={() =>
              setSelectedInfo({ kind: 'user', lat: userPosition[0], lng: userPosition[1] })
            }
          >
            <div className="relative flex items-center justify-center">
              <span className="absolute w-7 h-7 rounded-full bg-[#F8DDE5]/80 border border-[#E9A9BC]" />
              <span className="relative w-3.5 h-3.5 rounded-full bg-[#E85D68] border-2 border-white shadow" />
            </div>
          </AdvancedMarker>
        )}

        {/* Nearby Safety Services */}
        {nearbyServices.map((svc) => {
          const style = SERVICE_STYLE_MAP[svc.type] || SERVICE_STYLE_MAP.public;
          return (
            <AdvancedMarker
              key={svc.id}
              position={{ lat: svc.lat, lng: svc.lng }}
              title={svc.name}
              onClick={() => setSelectedInfo({ kind: 'service', service: svc })}
            >
              <div
                className={`w-7 h-7 rounded-xl border-2 border-white shadow-md flex items-center justify-center ${style.bg}`}
              >
                {renderServiceIcon(svc.type)}
              </div>
            </AdvancedMarker>
          );
        })}

        {/* Single shared InfoWindow */}
        {selectedInfo && selectedInfo.kind === 'service' && (
          <InfoWindow
            position={{ lat: selectedInfo.service.lat, lng: selectedInfo.service.lng }}
            onCloseClick={() => setSelectedInfo(null)}
          >
            <div className="text-xs space-y-1.5 max-w-[235px] p-0.5 text-[#514650]">
              <div className="font-semibold text-sm leading-snug">{selectedInfo.service.name}</div>
              <div className="text-[11px] text-[#817780]">{selectedInfo.service.address}</div>
              <div className="text-[11px] font-medium">
                {selectedInfo.service.primaryTypeDisplayName ||
                  SERVICE_STYLE_MAP[selectedInfo.service.type]?.label ||
                  'Safety Location'}{' '}
                · {selectedInfo.service.distanceKm} km away
              </div>
              {selectedInfo.service.phone ? (
                <a
                  href={buildTelHref(selectedInfo.service.phone)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#514650] underline"
                >
                  <PhoneCall className="w-3 h-3 text-[#E85D68]" />
                  {selectedInfo.service.phone}
                </a>
              ) : (
                <div className="text-[10px] text-[#817780]">Phone number unavailable · Dial 112 in emergencies</div>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                <a
                  href={
                    selectedInfo.service.directionsUri ||
                    buildDirectionsUrl(
                      selectedInfo.service.lat,
                      selectedInfo.service.lng,
                      selectedInfo.service.name
                    )
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 rounded-lg border border-[#E9A9BC] text-[11px] font-medium inline-flex items-center gap-1"
                >
                  <Navigation className="w-3 h-3" />
                  Directions
                </a>
                <a
                  href={
                    selectedInfo.service.googleMapsUri ||
                    buildMapsUrl(selectedInfo.service.lat, selectedInfo.service.lng)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 rounded-lg border border-[#DCCEF2] text-[11px] font-medium inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  Maps
                </a>
                {onSelectService && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectService(selectedInfo.service);
                      setSelectedInfo(null);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#514650] text-white text-[11px] font-medium"
                  >
                    Set Safe Dest
                  </button>
                )}
              </div>
            </div>
          </InfoWindow>
        )}

        {selectedInfo && (selectedInfo.kind === 'origin' || selectedInfo.kind === 'destination') && (
          <InfoWindow
            position={{ lat: selectedInfo.lat, lng: selectedInfo.lng }}
            onCloseClick={() => setSelectedInfo(null)}
          >
            <div className="text-xs text-[#514650] max-w-[200px]">
              <div className="font-semibold">
                {selectedInfo.kind === 'origin' ? 'Start Location' : 'Destination'}
              </div>
              <div className="text-[11px] text-[#817780] mt-0.5">{selectedInfo.label}</div>
            </div>
          </InfoWindow>
        )}

        {selectedInfo && selectedInfo.kind === 'user' && (
          <InfoWindow
            position={{ lat: selectedInfo.lat, lng: selectedInfo.lng }}
            onCloseClick={() => setSelectedInfo(null)}
          >
            <div className="text-xs text-[#514650]">
              <div className="font-semibold">Your Active Position</div>
              <div className="text-[11px] text-[#817780] tabular-nums">
                {selectedInfo.lat.toFixed(5)}, {selectedInfo.lng.toFixed(5)}
              </div>
            </div>
          </InfoWindow>
        )}
      </GoogleMap>

      <div className="pointer-events-none absolute bottom-2 left-2 z-10 bg-white/92 backdrop-blur-sm px-2.5 py-1 rounded-lg text-[11px] text-[#514650] border border-[#F3F1F3] shadow-xs">
        {caption || 'Google Maps · Karnataka Focus · Tap markers for details'}
      </div>
    </div>
  );
};
