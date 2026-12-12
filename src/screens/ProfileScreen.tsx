import React, { useEffect, useState } from 'react';
import {
  Lock,
  LogIn,
  LogOut,
  ShieldCheck,
  MapPin,
  Fingerprint,
  History,
  Check,
  KeyRound,
} from 'lucide-react';
import type { JourneyRecord, LocationState, UserProfile } from '../types/sakhi';
import { PinModal } from '../components/PinModal';

interface ProfileScreenProps {
  profile: UserProfile;
  isCloudAuthenticated: boolean;
  location: LocationState;
  journeys: JourneyRecord[];
  onSignInGoogle: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onUpdateProfileDetails: (details: { displayName: string; phone: string; city: string }) => Promise<void>;
  onUpdateSettings: (settings: {
    locationSharingConsent: boolean;
    audioEvidenceConsent: boolean;
    checkInIntervalMinutes: number;
    gracePeriodSeconds: number;
    testModeEnabled: boolean;
  }) => Promise<void>;
  onCreateOrChangePin: (pin: string) => Promise<void>;
  onRequestGps: () => void;
}

export const ProfileScreen: React.FC<ProfileScreenProps> = ({
  profile,
  isCloudAuthenticated,
  location,
  journeys,
  onSignInGoogle,
  onSignOut,
  onUpdateProfileDetails,
  onUpdateSettings,
  onCreateOrChangePin,
  onRequestGps,
}) => {
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [phone, setPhone] = useState(profile.phone);
  const [city, setCity] = useState(profile.city);
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailsSaved, setDetailsSaved] = useState(false);

  const [showPinModal, setShowPinModal] = useState(false);
  const [biometricSupported, setBiometricSupported] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    setDisplayName(profile.displayName);
    setPhone(profile.phone);
    setCity(profile.city);
  }, [profile]);

  useEffect(() => {
    if (window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable) {
      window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
        .then((ok) => setBiometricSupported(ok))
        .catch(() => setBiometricSupported(false));
    }
  }, []);

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingDetails(true);
    setDetailsSaved(false);
    try {
      await onUpdateProfileDetails({ displayName, phone, city });
      setDetailsSaved(true);
    } finally {
      setSavingDetails(false);
    }
  };

  const handleGoogleLogin = async () => {
    setAuthError('');
    setAuthBusy(true);
    try {
      await onSignInGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in could not be completed.');
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#514650]">
          Profile & Safety Settings
        </h1>
        <p className="text-sm text-[#817780] mt-1">
          Manage your account sync, Journey PIN, privacy consents, and safe test preferences.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Account & Profile Details */}
        <div className="lg:col-span-6 space-y-5">
          <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#F8DDE5] space-y-4">
            <div className="flex items-center gap-4">
              <img
                src="/src/assets/images/sakhi_emblem_avatar_1796891057621.jpg"
                alt="SAKHI Botanical Emblem"
                referrerPolicy="no-referrer"
                className="w-16 h-16 rounded-2xl object-cover bg-[#F8DDE5] shrink-0"
              />
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-semibold text-[#514650] truncate">{profile.displayName}</h2>
                <p className="text-xs text-[#817780] truncate">{profile.email}</p>
                <p className="text-[11px] font-medium text-[#2F7A57] mt-0.5">
                  {isCloudAuthenticated ? 'Cloud Synced (Firebase)' : 'Local Browser Preview Mode'}
                </p>
              </div>
            </div>

            {isCloudAuthenticated ? (
              <button
                type="button"
                onClick={onSignOut}
                className="w-full min-h-[44px] rounded-2xl border border-[#E9A9BC]/50 text-xs font-medium text-[#514650] inline-flex items-center justify-center gap-2 hover:bg-[#FFF8F2]"
              >
                <LogOut className="w-4 h-4" />
                Sign Out of Cloud Account
              </button>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={handleGoogleLogin}
                  disabled={authBusy}
                  className="w-full min-h-[46px] rounded-2xl bg-[#514650] text-white text-xs font-medium inline-flex items-center justify-center gap-2 hover:opacity-95"
                >
                  <LogIn className="w-4 h-4" />
                  {authBusy ? 'Connecting...' : 'Sign In / Register with Google'}
                </button>
                <div className="flex items-center justify-between text-[11px] text-[#817780] px-1">
                  <span>Syncs contacts, PIN hash & journey history across devices.</span>
                  <a
                    href="https://accounts.google.com/signin/recovery"
                    target="_blank"
                    rel="noreferrer"
                    className="underline text-[#514650] shrink-0 ml-2"
                  >
                    Account Recovery
                  </a>
                </div>
                {authError && <p className="text-xs text-[#C83E4A]">{authError}</p>}
              </div>
            )}

            <form onSubmit={handleSaveDetails} className="space-y-3 pt-3 border-t border-[#F3F1F3]">
              <div>
                <label className="block text-xs font-medium text-[#514650] mb-1">Display Name</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={80}
                  className="w-full h-11 px-3 rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] text-sm"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#514650] mb-1">Phone Number</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    maxLength={20}
                    placeholder="+91 ..."
                    className="w-full h-11 px-3 rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#514650] mb-1">Home City</label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    maxLength={80}
                    className="w-full h-11 px-3 rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={savingDetails}
                className="min-h-[44px] px-5 rounded-xl bg-[#F8DDE5] text-[#514650] text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                {savingDetails ? 'Saving...' : 'Save Profile'}
              </button>
              {detailsSaved && <span className="text-xs text-[#2F7A57] ml-3">Saved</span>}
            </form>
          </div>

          {/* Journey PIN Management */}
          <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#DCCEF2] flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#514650]">
                <KeyRound className="w-4 h-4 text-[#BBA7DE]" />
                <span>Journey PIN</span>
              </div>
              <p className="text-xs text-[#817780]">
                {profile.pinHash
                  ? 'Active (salted SHA-256 hash). Required only when starting a journey.'
                  : 'Not created yet. Recommended before starting monitoring.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPinModal(true)}
              className="min-h-[44px] px-4 rounded-xl bg-[#514650] text-white text-xs font-medium shrink-0 inline-flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5" />
              {profile.pinHash ? 'Change PIN' : 'Set PIN'}
            </button>
          </div>
        </div>

        {/* Privacy, Permissions & Safety Cadence */}
        <div className="lg:col-span-6 space-y-5">
          <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#F3F1F3] space-y-4">
            <h2 className="font-display text-xl font-semibold text-[#514650]">
              Permissions & Monitoring Controls
            </h2>

            <div className="rounded-2xl bg-[#FFF8F2] p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs">
                <MapPin className="w-4 h-4 text-[#2F7A57]" />
                <div>
                  <div className="font-semibold text-[#514650]">Location Access</div>
                  <div className="text-[#817780]">Status: {location.permission}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={onRequestGps}
                className="px-3 py-1.5 rounded-xl bg-white border border-[#F3F1F3] text-xs font-medium text-[#514650]"
              >
                Refresh GPS
              </button>
            </div>

            <label className="flex items-center justify-between gap-4 py-1 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-[#514650]">Safe Test / Simulation Mode</div>
                <div className="text-xs text-[#817780]">
                  Prevents real emergency SMS or dialer triggers when testing SOS workflows.
                </div>
              </div>
              <input
                type="checkbox"
                checked={profile.testModeEnabled}
                onChange={(e) =>
                  onUpdateSettings({
                    ...profile,
                    testModeEnabled: e.target.checked,
                  })
                }
                className="w-5 h-5 accent-[#514650]"
              />
            </label>

            <label className="flex items-center justify-between gap-4 py-1 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-[#514650]">Allow Live Location Link Sharing</div>
                <div className="text-xs text-[#817780]">
                  Lets you share a map link with your chosen emergency contact during journeys.
                </div>
              </div>
              <input
                type="checkbox"
                checked={profile.locationSharingConsent}
                onChange={(e) =>
                  onUpdateSettings({
                    ...profile,
                    locationSharingConsent: e.target.checked,
                  })
                }
                className="w-5 h-5 accent-[#514650]"
              />
            </label>

            <label className="flex items-center justify-between gap-4 py-1 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-[#514650]">Allow Foreground Audio Evidence</div>
                <div className="text-xs text-[#817780]">
                  Browser tabs can only record audio while open in the foreground.
                </div>
              </div>
              <input
                type="checkbox"
                checked={profile.audioEvidenceConsent}
                onChange={(e) =>
                  onUpdateSettings({
                    ...profile,
                    audioEvidenceConsent: e.target.checked,
                  })
                }
                className="w-5 h-5 accent-[#514650]"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#F3F1F3]">
              <div>
                <label className="block text-xs font-medium text-[#514650] mb-1">
                  Safety Check Interval (min)
                </label>
                <select
                  value={profile.checkInIntervalMinutes}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...profile,
                      checkInIntervalMinutes: Number(e.target.value),
                    })
                  }
                  className="w-full h-10 px-3 rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] text-sm"
                >
                  {[1, 3, 5, 10, 15, 30].map((m) => (
                    <option key={m} value={m}>
                      Every {m} min
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#514650] mb-1">
                  Escalation Grace Timer (sec)
                </label>
                <select
                  value={profile.gracePeriodSeconds}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...profile,
                      gracePeriodSeconds: Number(e.target.value),
                    })
                  }
                  className="w-full h-10 px-3 rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] text-sm"
                >
                  {[15, 20, 30, 45, 60].map((s) => (
                    <option key={s} value={s}>
                      {s} seconds
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="rounded-2xl bg-[#F3F1F3] p-3 text-xs text-[#817780] flex items-center gap-2.5">
              <Fingerprint className="w-4 h-4 text-[#514650] shrink-0" />
              <span>
                Device Biometric Support: {biometricSupported ? 'Platform authenticator available' : 'Standard PIN & Google login active'}
              </span>
            </div>
          </div>

          {/* Journey History */}
          <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#F3F1F3] space-y-3">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#817780]" />
              <h3 className="text-sm font-semibold text-[#514650]">Recent Safe Journeys</h3>
            </div>
            {journeys.length === 0 ? (
              <p className="text-xs text-[#817780]">
                No completed journeys yet. Start one from the Journey tab whenever you travel.
              </p>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {journeys.slice(0, 6).map((j) => (
                  <div key={j.id} className="rounded-2xl bg-[#FFF8F2] p-3 text-xs flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#514650] truncate">
                        {j.originLabel.split(',')[0]} → {j.destinationLabel.split(',')[0]}
                      </div>
                      <div className="text-[#817780] tabular-nums">
                        {j.routeClassification} · {j.distanceKm} km · {j.status}
                      </div>
                    </div>
                    <ShieldCheck className="w-4 h-4 text-[#2F7A57] shrink-0" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {showPinModal && (
        <PinModal
          mode="create"
          onClose={() => setShowPinModal(false)}
          onCreatePin={onCreateOrChangePin}
        />
      )}
    </div>
  );
};
