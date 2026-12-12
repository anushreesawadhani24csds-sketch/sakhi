import React, { useMemo } from 'react';
import {
  ShieldCheck,
  Navigation,
  Users,
  MapPin,
  MessageCircleHeart,
  AlertOctagon,
  Compass,
  Sparkles,
  ArrowRight,
  WifiOff,
} from 'lucide-react';
import type {
  AppTab,
  EmergencyContact,
  ExploreSubView,
  JourneyRecord,
  LocationState,
} from '../types/sakhi';

interface HomeScreenProps {
  userName: string;
  location: LocationState;
  isOnline: boolean;
  activeJourney: JourneyRecord | null;
  contacts: EmergencyContact[];
  hasJourneyPin: boolean;
  onRequestGps: () => void;
  onNavigateTab: (tab: AppTab) => void;
  onOpenExploreView: (view: ExploreSubView) => void;
  onOpenSos: () => void;
}

const DAILY_TIPS = [
  'Share your route with a trusted contact before stepping into a cab, and verify the vehicle number plate against your app.',
  'Sit behind the driver or near an aisle exit on transit so you always have clear visibility and an easy exit path.',
  'Keep 112 and 1091 on speed dial, and trust your instincts early if a route feels poorly lit or deserted.',
  'When checking into a new hotel or rental, do a quick mirror and outlet visual check using our Camera & Privacy Check guide.',
];

export const HomeScreen: React.FC<HomeScreenProps> = ({
  userName,
  location,
  isOnline,
  activeJourney,
  contacts,
  hasJourneyPin,
  onRequestGps,
  onNavigateTab,
  onOpenExploreView,
  onOpenSos,
}) => {
  const firstName = userName.split(' ')[0] || 'Friend';
  const greeting = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }, []);

  const tipOfDay = DAILY_TIPS[new Date().getDate() % DAILY_TIPS.length];

  return (
    <div className="space-y-6">
      {!isOnline && (
        <div className="rounded-2xl bg-[#F8DDE5] px-4 py-3 text-xs text-[#514650] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <WifiOff className="w-4 h-4 text-[#E85D68] shrink-0" />
            <span>You are offline. Emergency SOS calling, SMS handoffs, and last-known coordinates remain available.</span>
          </div>
        </div>
      )}

      {/* Hero Editorial Card — Bloom-inspired soft daylight calm */}
      <section className="relative overflow-hidden rounded-3xl bg-white border border-[#F8DDE5] shadow-sm">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-between gap-6">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#817780]">
                <span>{greeting}, {firstName}</span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onRequestGps}
                  className="inline-flex items-center gap-1 text-[#514650] font-medium hover:underline"
                >
                  <MapPin className="w-3.5 h-3.5 text-[#E9A9BC]" />
                  <span className="truncate max-w-[220px]">
                    {location.permission === 'loading'
                      ? 'Detecting GPS location...'
                      : location.permission === 'granted' && !location.isSimulated && location.lat !== null
                      ? location.label
                      : location.isSimulated
                      ? `Simulated: ${location.label}`
                      : location.permission === 'denied'
                      ? 'Location denied · tap to retry'
                      : 'GPS unavailable · tap to retry'}
                  </span>
                </button>
              </div>

              {activeJourney ? (
                <>
                  <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#514650] leading-tight">
                    Safe Journey in Progress
                  </h1>
                  <p className="text-sm text-[#817780] max-w-xl leading-relaxed">
                    Monitoring your route from <strong className="text-[#514650]">{activeJourney.originLabel}</strong> to{' '}
                    <strong className="text-[#514650]">{activeJourney.destinationLabel}</strong>. Periodic safety checks are active.
                  </p>
                </>
              ) : (
                <>
                  <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#514650] leading-tight">
                    Move through your day with calm confidence.
                  </h1>
                  <p className="text-sm text-[#817780] max-w-xl leading-relaxed">
                    Evaluate route safety indicators, verify journeys with your personal PIN, and keep trusted contacts one tap away.
                  </p>
                </>
              )}
            </div>

            {/* Dominant Single Primary Anchor + Urgent SOS */}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigateTab('journey')}
                className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#514650] text-white text-sm font-medium inline-flex items-center gap-2.5 shadow-sm hover:opacity-95 transition-opacity"
              >
                <Navigation className="w-4 h-4" />
                {activeJourney ? 'Open Active Journey' : 'Start Safe Journey'}
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onOpenSos}
                className="min-h-[48px] px-5 py-3 rounded-2xl bg-[#E85D68] text-white text-sm font-semibold inline-flex items-center gap-2 shadow-sm hover:brightness-95 transition-all"
              >
                <AlertOctagon className="w-4 h-4" />
                Emergency SOS
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 relative min-h-[190px] lg:min-h-[260px] bg-gradient-to-br from-[#F8DDE5] via-[#FFF8F2] to-[#DCCEF2]">
            <img
              src="/src/assets/images/sakhi_home_calm_1796891055876.jpg"
              alt="Soft morning sunlight and camellia petals representing calm protection"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          </div>
        </div>
      </section>

      {/* Clean Quick Readiness Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => onNavigateTab('safety')}
          className="text-left bg-white rounded-2xl p-5 border border-[#F3F1F3] shadow-xs hover:border-[#E9A9BC] transition-colors flex items-start justify-between gap-3"
        >
          <div className="space-y-1">
            <div className="text-xs text-[#817780]">Emergency Circle</div>
            <div className="text-base font-semibold text-[#514650] tabular-nums">
              {contacts.length} {contacts.length === 1 ? 'Trusted Contact' : 'Trusted Contacts'}
            </div>
            <div className="text-xs text-[#817780]">
              {contacts.find((c) => c.isPrimary)?.name || 'Tap to add primary contact'}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#F8DDE5] text-[#514650] flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenExploreView('menu')}
          className="text-left bg-white rounded-2xl p-5 border border-[#F3F1F3] shadow-xs hover:border-[#BBA7DE] transition-colors flex items-start justify-between gap-3"
        >
          <div className="space-y-1 min-w-0">
            <div className="text-xs text-[#817780]">Nearby Services</div>
            <div className="text-base font-semibold text-[#514650]">Safety Places Map</div>
            <div className="text-xs text-[#817780]">Police, hospitals, pharmacies & transit</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#C9DFD1] text-[#234E3A] flex items-center justify-center shrink-0">
            <Compass className="w-5 h-5" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenExploreView('assistant')}
          className="text-left bg-white rounded-2xl p-5 border border-[#F3F1F3] shadow-xs hover:border-[#BBA7DE] transition-colors flex items-start justify-between gap-3"
        >
          <div className="space-y-1">
            <div className="text-xs text-[#817780]">SAKHI Companion</div>
            <div className="text-base font-semibold text-[#514650]">AI Safety Assistant</div>
            <div className="text-xs text-[#817780]">Travel & preparedness guidance</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#DCCEF2] text-[#514650] flex items-center justify-center shrink-0">
            <MessageCircleHeart className="w-5 h-5" />
          </div>
        </button>
      </section>

      {/* Daily Safety Tip & PIN Status */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-8 bg-white rounded-2xl p-6 border border-[#F3F1F3] space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-[#817780]">
            <Sparkles className="w-4 h-4 text-[#E9A9BC]" />
            <span>Daily Safety Tip</span>
          </div>
          <p className="text-sm sm:text-base text-[#514650] leading-relaxed">{tipOfDay}</p>
        </div>

        <div className="lg:col-span-4 bg-[#FFF8F2] rounded-2xl p-6 border border-[#DCCEF2] flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-[#817780]">
              <ShieldCheck className="w-4 h-4 text-[#2F7A57]" />
              <span>Journey PIN Readiness</span>
            </div>
            <p className="text-sm font-medium text-[#514650]">
              {hasJourneyPin ? '4-digit Journey PIN active' : 'No Journey PIN set yet'}
            </p>
            <p className="text-xs text-[#817780]">
              {hasJourneyPin
                ? 'Guards journey activation; never delays SOS.'
                : 'Set your PIN in Profile or during Journey setup.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('profile')}
            className="text-xs font-semibold text-[#514650] underline text-left"
          >
            {hasJourneyPin ? 'Manage PIN & Privacy' : 'Create Journey PIN'}
          </button>
        </div>
      </section>
    </div>
  );
};
