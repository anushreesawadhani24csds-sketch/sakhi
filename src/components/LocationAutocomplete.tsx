import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { Loader2, MapPin, RotateCcw, Search, X } from 'lucide-react';
import type { GeoSuggestion, ResolvedPlace } from '../types/sakhi';
import {
  KARNATAKA_BIAS_BOUNDS,
  dispatchQuotaEventIfNeeded,
  fetchAutocompleteProxy,
  fetchPlaceDetailsProxy,
  searchLocations,
} from '../services/geoService';

interface LocationAutocompleteProps {
  value: ResolvedPlace | null;
  onSelect: (place: ResolvedPlace | null) => void;
  onUnresolvedInputChange?: (hasUnresolvedText: boolean) => void;
  placeholder?: string;
  userCoords?: { lat: number; lng: number } | null;
  borderAccentClass?: string;
  ariaLabel?: string;
}

interface UnifiedPrediction {
  id: string;
  primaryText: string;
  secondaryText?: string;
  fullText: string;
  sdkSuggestion?: google.maps.places.AutocompleteSuggestion;
  proxySuggestion?: GeoSuggestion;
}

export const LocationAutocomplete: React.FC<LocationAutocompleteProps> = ({
  value,
  onSelect,
  onUnresolvedInputChange,
  placeholder = 'Search any place, landmark, metro, or address...',
  userCoords,
  borderAccentClass = 'border-[#F3F1F3]',
  ariaLabel = 'Search location',
}) => {
  const placesLib = useMapsLibrary('places');

  const [inputValue, setInputValue] = useState(value?.label || '');
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [predictions, setPredictions] = useState<UnifiedPrediction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hasSearchedEmpty, setHasSearchedEmpty] = useState(false);
  const [retryCounter, setRetryCounter] = useState(0);

  const sessionTokenObjRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const sessionTokenStrRef = useRef<string>('');
  const lastFetchedKeyRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Sync external selection updates (e.g. map click or "Use Current GPS")
  useEffect(() => {
    setInputValue(value?.label || '');
    setIsOpen(false);
    setHasSearchedEmpty(false);
    setError(null);
    onUnresolvedInputChange?.(false);
  }, [value?.label, value?.lat, value?.lng]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const resetSession = useCallback(() => {
    sessionTokenObjRef.current = null;
    sessionTokenStrRef.current = '';
    lastFetchedKeyRef.current = null;
  }, []);

  const userLat = userCoords?.lat ?? null;
  const userLng = userCoords?.lng ?? null;

  useEffect(() => {
    const trimmed = inputValue.trim();

    // If input matches currently resolved value, don't re-query autocomplete
    if (value && trimmed === value.label.trim()) {
      setPredictions([]);
      setIsLoading(false);
      setHasSearchedEmpty(false);
      setError(null);
      return;
    }

    if (trimmed.length < 2) {
      lastFetchedKeyRef.current = null;
      setPredictions([]);
      setIsLoading(false);
      setHasSearchedEmpty(false);
      setError(null);
      return;
    }

    const requestKey = `${trimmed}::${userLat ?? ''},${userLng ?? ''}::${retryCounter}`;
    if (lastFetchedKeyRef.current === requestKey) return;

    let cancelled = false;
    let completed = false;
    const abortCtrl = new AbortController();

    const timerId = window.setTimeout(async () => {
      if (cancelled) return;
      lastFetchedKeyRef.current = requestKey;
      setIsLoading(true);
      setError(null);
      setHasSearchedEmpty(false);

      try {
        if (placesLib?.AutocompleteSuggestion && placesLib?.AutocompleteSessionToken) {
          if (!sessionTokenObjRef.current) {
            sessionTokenObjRef.current = new placesLib.AutocompleteSessionToken();
          }

          const request: google.maps.places.AutocompleteRequest = {
            input: trimmed,
            sessionToken: sessionTokenObjRef.current,
            language: 'en',
            locationBias: KARNATAKA_BIAS_BOUNDS,
            ...(userLat !== null && userLng !== null ? { origin: { lat: userLat, lng: userLng } } : {}),
          };

          const res = await placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);
          if (cancelled) return;
          completed = true;

          const items: UnifiedPrediction[] = (res.suggestions ?? [])
            .filter((s) => s.placePrediction)
            .map((s, idx) => {
              const pred = s.placePrediction!;
              return {
                id: pred.placeId || `sdk_${idx}`,
                primaryText: pred.mainText?.text || pred.text.text,
                secondaryText: pred.secondaryText?.text,
                fullText: pred.text.text,
                sdkSuggestion: s,
              };
            });

          setPredictions(items);
          setHasSearchedEmpty(items.length === 0);
          setIsOpen(true);
          setIsLoading(false);
          return;
        }

        // Fallback to server proxy when Places JS library is unavailable
        if (!sessionTokenStrRef.current) {
          sessionTokenStrRef.current =
            typeof crypto !== 'undefined' && crypto.randomUUID
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        }

        const proxyRes = await fetchAutocompleteProxy(
          trimmed,
          sessionTokenStrRef.current,
          userLat !== null && userLng !== null ? { lat: userLat, lng: userLng } : null,
          abortCtrl.signal
        );
        if (cancelled) return;
        completed = true;

        const items: UnifiedPrediction[] = (proxyRes.suggestions ?? []).map((s) => ({
          id: s.placeId || s.id,
          primaryText: s.label.split(',')[0] || s.label,
          secondaryText: s.secondaryText || s.label.split(',').slice(1).join(',').trim(),
          fullText: s.label,
          proxySuggestion: s,
        }));

        setPredictions(items);
        setHasSearchedEmpty(items.length === 0);
        setIsOpen(true);
        setIsLoading(false);
      } catch (err: unknown) {
        if (cancelled) return;
        completed = true;
        const msg = err instanceof Error ? err.message : String(err);
        dispatchQuotaEventIfNeeded(undefined, msg);
        setPredictions([]);
        setHasSearchedEmpty(false);
        setIsLoading(false);
        setError('Unable to load place suggestions. Tap retry or select a point on the map.');
        setIsOpen(true);
      }
    }, 300);

    return () => {
      cancelled = true;
      abortCtrl.abort();
      window.clearTimeout(timerId);
      if (!completed && lastFetchedKeyRef.current === requestKey) {
        lastFetchedKeyRef.current = null;
      }
    };
  }, [placesLib, inputValue, value, userLat, userLng, retryCounter]);

  const handleSelectPrediction = async (item: UnifiedPrediction) => {
    setIsLoading(true);
    setError(null);
    try {
      if (item.sdkSuggestion?.placePrediction) {
        const place = item.sdkSuggestion.placePrediction.toPlace();
        await place.fetchFields({
          fields: ['id', 'displayName', 'formattedAddress', 'location'],
        });
        if (!place.location) {
          throw new Error('Selected place has no coordinates.');
        }
        const name = place.displayName || '';
        const addr = place.formattedAddress || item.fullText;
        const label =
          name && addr && !addr.toLowerCase().startsWith(name.toLowerCase())
            ? `${name}, ${addr}`
            : addr || name;

        const resolved: ResolvedPlace = {
          placeId: place.id,
          lat: place.location.lat(),
          lng: place.location.lng(),
          label,
        };
        setInputValue(label);
        setPredictions([]);
        setIsOpen(false);
        resetSession();
        onUnresolvedInputChange?.(false);
        onSelect(resolved);
        return;
      }

      if (item.proxySuggestion?.placeId) {
        const resolved = await fetchPlaceDetailsProxy(
          item.proxySuggestion.placeId,
          sessionTokenStrRef.current
        );
        setInputValue(resolved.label);
        setPredictions([]);
        setIsOpen(false);
        resetSession();
        onUnresolvedInputChange?.(false);
        onSelect(resolved);
        return;
      }

      if (
        item.proxySuggestion &&
        typeof item.proxySuggestion.lat === 'number' &&
        typeof item.proxySuggestion.lng === 'number'
      ) {
        const resolved: ResolvedPlace = {
          placeId: item.proxySuggestion.placeId,
          lat: item.proxySuggestion.lat,
          lng: item.proxySuggestion.lng,
          label: item.proxySuggestion.label,
        };
        setInputValue(resolved.label);
        setPredictions([]);
        setIsOpen(false);
        resetSession();
        onUnresolvedInputChange?.(false);
        onSelect(resolved);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      dispatchQuotaEventIfNeeded(undefined, msg);
      setError('Could not retrieve exact coordinates for that place. Try another suggestion.');
    } finally {
      setIsLoading(false);
    }
  };

  // Explicit Enter-key Text Search resolution if user submits without clicking dropdown
  const handleManualResolveOnEnter = async () => {
    const trimmed = inputValue.trim();
    if (trimmed.length < 2) return;
    if (predictions.length > 0) {
      await handleSelectPrediction(predictions[0]);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      if (placesLib?.Place?.searchByText) {
        const { places } = await placesLib.Place.searchByText({
          textQuery: trimmed,
          fields: ['id', 'displayName', 'formattedAddress', 'location'],
          locationBias: KARNATAKA_BIAS_BOUNDS,
          language: 'en',
          maxResultCount: 5,
        });
        const items: UnifiedPrediction[] = (places ?? [])
          .filter((p) => p.location)
          .map((p, idx) => {
            const name = p.displayName || '';
            const addr = p.formattedAddress || '';
            const label =
              name && addr && !addr.toLowerCase().startsWith(name.toLowerCase())
                ? `${name}, ${addr}`
                : addr || name;
            return {
              id: p.id || `txt_${idx}`,
              primaryText: name || label,
              secondaryText: addr,
              fullText: label,
              proxySuggestion: {
                id: p.id || `txt_${idx}`,
                placeId: p.id,
                label,
                lat: p.location!.lat(),
                lng: p.location!.lng(),
                category: 'place',
                source: 'google_places',
              },
            };
          });
        setPredictions(items);
        setHasSearchedEmpty(items.length === 0);
        setIsOpen(true);
        if (items.length === 1) {
          await handleSelectPrediction(items[0]);
        }
        return;
      }

      const res = await searchLocations(trimmed);
      const items: UnifiedPrediction[] = (res.results ?? []).map((r) => ({
        id: r.id,
        primaryText: r.label.split(',')[0] || r.label,
        secondaryText: r.secondaryText || r.label.split(',').slice(1).join(',').trim(),
        fullText: r.label,
        proxySuggestion: r,
      }));
      setPredictions(items);
      setHasSearchedEmpty(items.length === 0);
      setIsOpen(true);
    } catch (err: unknown) {
      dispatchQuotaEventIfNeeded(undefined, err instanceof Error ? err.message : String(err));
      setError('Place search failed. Check your connection or tap the map.');
      setIsOpen(true);
    } finally {
      setIsLoading(false);
    }
  };

  const handleClear = () => {
    setInputValue('');
    setPredictions([]);
    setHasSearchedEmpty(false);
    setError(null);
    setIsOpen(false);
    resetSession();
    onUnresolvedInputChange?.(false);
    onSelect(null);
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search className="w-4 h-4 text-[#817780] absolute left-3.5 top-3.5 pointer-events-none" />
        <input
          type="text"
          value={inputValue}
          aria-label={ariaLabel}
          onChange={(e) => {
            const next = e.target.value;
            setInputValue(next);
            const hasTyped = next.trim().length > 0 && (!value || next.trim() !== value.label.trim());
            onUnresolvedInputChange?.(hasTyped);
            if (!next.trim() && value) {
              onSelect(null);
            }
          }}
          onFocus={() => {
            if (predictions.length > 0 || hasSearchedEmpty || error) setIsOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleManualResolveOnEnter();
            } else if (e.key === 'Escape') {
              setIsOpen(false);
            }
          }}
          placeholder={placeholder}
          className={`w-full h-11 pl-10 pr-16 rounded-2xl border ${borderAccentClass} bg-[#FFF8F2] text-base sm:text-sm text-[#514650] focus:outline-none focus:ring-2 focus:ring-[#BBA7DE]`}
        />
        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
          {isLoading && <Loader2 className="w-4 h-4 text-[#BBA7DE] animate-spin" />}
          {inputValue.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Clear location search"
              className="min-w-[36px] min-h-[36px] rounded-lg text-[#817780] hover:bg-[#F3F1F3] hover:text-[#514650] flex items-center justify-center"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {isOpen && (predictions.length > 0 || hasSearchedEmpty || error) && (
        <div className="absolute z-40 left-0 right-0 mt-1.5 rounded-2xl border border-[#F3F1F3] bg-white shadow-lg overflow-hidden max-h-60 overflow-y-auto overscroll-contain">
          {error ? (
            <div className="p-3 text-xs text-[#9F2D37] bg-[#F8DDE5]/40 flex items-center justify-between gap-2">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => {
                  lastFetchedKeyRef.current = null;
                  setRetryCounter((c) => c + 1);
                }}
                className="px-2.5 py-1 rounded-lg bg-white border border-[#E9A9BC] text-[#514650] font-medium inline-flex items-center gap-1 shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                Retry
              </button>
            </div>
          ) : hasSearchedEmpty ? (
            <div className="p-3 text-xs text-[#817780]">
              No matching places found. Try adding the city, state, or country, or tap the map.
            </div>
          ) : (
            <ul className="divide-y divide-[#F3F1F3]">
              {predictions.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void handleSelectPrediction(item)}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-[#FFF8F2] flex items-start gap-2.5 transition-colors"
                  >
                    <MapPin className="w-4 h-4 text-[#E9A9BC] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#514650] truncate">
                        {item.primaryText}
                      </div>
                      {item.secondaryText && (
                        <div className="text-[11px] text-[#817780] truncate">
                          {item.secondaryText}
                        </div>
                      )}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
