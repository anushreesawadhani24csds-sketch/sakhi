import React, { useCallback, useEffect, useState } from 'react';
import {
  Shield,
  Cross,
  PhoneCall,
  Plus,
  Trash2,
  Star,
  Navigation,
  RefreshCw,
  AlertOctagon,
  Edit3,
  Check,
  X,
  Compass,
  CheckCircle2,
} from 'lucide-react';
import type {
  ContactRole,
  EmergencyAlertSummary,
  EmergencyContact,
  JourneyRecord,
  LocationState,
  NearbyService,
  ResolvedPlace,
  SosLogItem,
} from '../types/sakhi';
import { DEFAULT_KARNATAKA_CENTER, fetchNearbyServices } from '../services/geoService';
import {
  INDIA_HELPLINES,
  buildMapsUrl,
  buildTelHref,
  formatDeliveryStatusLabel,
  normalizeMessengerHandle,
  normalizePhoneToE164,
} from '../services/emergencyService';
import { MapCanvas } from '../components/MapCanvas';
import { LocationAutocomplete } from '../components/LocationAutocomplete';

interface SafetyScreenProps {
  location: LocationState;
  contacts: EmergencyContact[];
  sosLogs: SosLogItem[];
  emergencyAlerts: EmergencyAlertSummary[];
  activeJourney: JourneyRecord | null;
  testModeEnabled: boolean;
  onRequestGps?: () => void;
  onSaveContact: (contact: Omit<EmergencyContact, 'id' | 'ownerId'>, existingId?: string) => Promise<void>;
  onDeleteContact: (id: string) => Promise<void>;
  onSetPrimaryContact: (id: string) => Promise<void>;
  onRerouteToService: (service: NearbyService) => Promise<void>;
  onOpenSos: () => void;
}

export const SafetyScreen: React.FC<SafetyScreenProps> = ({
  location,
  contacts,
  sosLogs,
  emergencyAlerts,
  activeJourney,
  testModeEnabled,
  onRequestGps,
  onSaveContact,
  onDeleteContact,
  onSetPrimaryContact,
  onRerouteToService,
  onOpenSos,
}) => {
  const [searchCenter, setSearchCenter] = useState<ResolvedPlace | null>(null);
  const [services, setServices] = useState<NearbyService[]>([]);
  const [servicesSource, setServicesSource] = useState<'google_places' | 'unavailable'>('google_places');
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [loadingServices, setLoadingServices] = useState(false);
  const [serviceFilter, setServiceFilter] = useState<'all' | 'police' | 'hospital'>('all');

  // Contact form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('Family');
  const [phone, setPhone] = useState('');
  const [messengerHandle, setMessengerHandle] = useState('');
  const [contactRole, setContactRole] = useState<ContactRole>('primary');
  const [isTestContact, setIsTestContact] = useState(false);
  const [contactError, setContactError] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [dialerNotice, setDialerNotice] = useState<string | null>(null);

  const hasLiveGps = location.permission === 'granted' && location.lat !== null && location.lng !== null;
  const targetLat = searchCenter?.lat ?? (hasLiveGps ? location.lat! : DEFAULT_KARNATAKA_CENTER.lat);
  const targetLng = searchCenter?.lng ?? (hasLiveGps ? location.lng! : DEFAULT_KARNATAKA_CENTER.lng);

  const loadServices = useCallback(async () => {
    setLoadingServices(true);
    setServiceError(null);
    try {
      const res = await fetchNearbyServices(targetLat, targetLng, serviceFilter);
      setServices(res.services);
      setServicesSource(res.source);
    } catch (err) {
      setServices([]);
      setServicesSource('unavailable');
      setServiceError(err instanceof Error ? err.message : 'Unable to fetch nearby police and hospitals.');
    } finally {
      setLoadingServices(false);
    }
  }, [targetLat, targetLng, serviceFilter]);

  useEffect(() => {
    void loadServices();
  }, [loadServices]);

  const filteredServices = services.filter((s) =>
    serviceFilter === 'all' ? true : s.type === serviceFilter
  );

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setRelationship('Family');
    setPhone('');
    setMessengerHandle('');
    setContactRole(contacts.length === 0 ? 'primary' : contacts.length === 1 ? 'secondary' : 'other');
    setIsTestContact(false);
    setContactError('');
    setShowAddForm(false);
  };

  const handleEditClick = (c: EmergencyContact) => {
    setEditingId(c.id);
    setName(c.name);
    setRelationship(c.relationship);
    setPhone(c.phone);
    setMessengerHandle(c.messengerHandle || '');
    setContactRole(c.isPrimary ? 'primary' : c.contactRole || 'other');
    setIsTestContact(Boolean(c.isTestContact));
    setContactError('');
    setShowAddForm(true);
  };

  const handleContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactError('');
    if (name.trim().length < 2) {
      setContactError('Please enter a contact name.');
      return;
    }
    const phoneCheck = normalizePhoneToE164(phone);
    if (!phoneCheck.valid || !phoneCheck.e164) {
      setContactError(phoneCheck.reason || 'Please enter a valid phone number in E.164 format.');
      return;
    }
    const rawHandle = messengerHandle.trim();
    const handleCheck = normalizeMessengerHandle(rawHandle);
    if (rawHandle && (!handleCheck.valid || !handleCheck.handle)) {
      setContactError(
        handleCheck.reason ||
          'Messenger handle must be a valid username (letters, numbers, ".", "_", "-") or m.me link.'
      );
      return;
    }

    setSavingContact(true);
    try {
      const effectiveRole: ContactRole = contacts.length === 0 ? 'primary' : contactRole;
      await onSaveContact(
        {
          name: name.trim(),
          relationship: relationship.trim() || 'Trusted Contact',
          phone: phoneCheck.e164,
          contactRole: effectiveRole,
          isPrimary: effectiveRole === 'primary',
          isTestContact,
          messengerHandle: handleCheck.handle || undefined,
        },
        editingId || undefined
      );
      resetForm();
    } catch (err) {
      setContactError(err instanceof Error ? err.message : 'Unable to save contact.');
    } finally {
      setSavingContact(false);
    }
  };

  const handleOpenDialer = (label: string, number: string) => {
    setDialerNotice(`Dialler opened for ${label} (${number}). Confirm the call on your device.`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#514650]">
            Safety Circle & Nearby Help
          </h1>
          <p className="text-sm text-[#817780] mt-1">
            Manage primary & secondary E.164 contacts, locate Karnataka police & hospitals, or trigger emergency alerts.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSos}
          className="min-h-[46px] px-5 rounded-2xl bg-[#E85D68] text-white text-sm font-semibold inline-flex items-center gap-2 hover:brightness-95"
        >
          <AlertOctagon className="w-4 h-4" />
          {testModeEnabled ? 'Test SOS Workflow' : 'Emergency SOS'}
        </button>
      </div>

      {/* Nearby Emergency Services Map + List */}
      <section className="bg-white rounded-3xl p-5 sm:p-6 border border-[#F8DDE5] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-semibold text-[#514650]">Nearby Safety Services</h2>
            <p className="text-xs text-[#817780]">
              {serviceError
                ? serviceError
                : servicesSource === 'google_places'
                ? searchCenter
                  ? `Live Google Places police & medical facilities near ${searchCenter.label}`
                  : hasLiveGps
                  ? 'Live Google Places police & medical facilities near your GPS position'
                  : 'GPS unavailable/denied — showing Bengaluru, Karnataka facilities or search any Karnataka area below'
                : 'Google Places service lookup unavailable right now. Dial 112, 100, or 108 in emergencies.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-[#F3F1F3] rounded-xl text-xs">
              {(['all', 'police', 'hospital'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setServiceFilter(f)}
                  className={`px-3 py-1.5 rounded-lg capitalize font-medium ${
                    serviceFilter === f ? 'bg-white text-[#514650] shadow-xs' : 'text-[#817780]'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void loadServices()}
              aria-label="Refresh nearby safety services"
              className="min-h-[38px] min-w-[38px] rounded-xl bg-[#FFF8F2] border border-[#F3F1F3] flex items-center justify-center text-[#514650]"
            >
              <RefreshCw className={`w-4 h-4 ${loadingServices ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Karnataka Area Search Bar */}
        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
          <div className="flex-1">
            <LocationAutocomplete
              value={searchCenter}
              onSelect={(place) => setSearchCenter(place)}
              userCoords={hasLiveGps ? { lat: location.lat!, lng: location.lng! } : null}
              ariaLabel="Search Karnataka city or locality for nearby police and hospitals"
              placeholder="Search any Karnataka locality or city (e.g., RR Nagar, Mysuru, Mangaluru)..."
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setSearchCenter(null);
              if (!hasLiveGps) onRequestGps?.();
            }}
            className="min-h-[44px] px-4 rounded-2xl bg-[#FFF8F2] border border-[#F3F1F3] text-xs font-medium text-[#514650] inline-flex items-center justify-center gap-1.5 hover:border-[#E9A9BC] shrink-0"
          >
            <Compass className="w-4 h-4" />
            {hasLiveGps ? 'Use My GPS' : 'Retry Browser GPS'}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 min-w-0">
            <MapCanvas
              center={[targetLat, targetLng]}
              userPosition={hasLiveGps ? [location.lat!, location.lng!] : null}
              origin={searchCenter}
              nearbyServices={filteredServices}
              onSelectService={activeJourney ? onRerouteToService : undefined}
              caption={
                searchCenter
                  ? `Showing police & hospitals near ${searchCenter.label.split(',')[0]}`
                  : hasLiveGps
                  ? 'Google Maps · Nearby around your live GPS'
                  : 'Google Maps · Bengaluru, Karnataka preview (GPS inactive)'
              }
              heightClass="h-72 sm:h-80"
            />
          </div>
          <div className="lg:col-span-5 space-y-2.5 max-h-80 overflow-y-auto pr-1">
            {loadingServices ? (
              <div className="rounded-2xl bg-[#FFF8F2] p-4 text-xs text-[#817780]">
                Searching Google Places for nearby police stations & hospitals...
              </div>
            ) : filteredServices.length === 0 ? (
              <div className="rounded-2xl bg-[#FFF8F2] p-4 text-xs text-[#817780]">
                {serviceError
                  ? 'Live Google Places service lookup could not complete right now. Please tap 112 / 100 / 108 below for immediate help.'
                  : 'No matching police stations or hospitals found within 15 km of this location.'}
              </div>
            ) : (
              filteredServices.map((svc) => (
                <div
                  key={svc.id}
                  className="rounded-2xl bg-[#FFF8F2] p-3.5 border border-[#F3F1F3] space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5">
                      <div
                        className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                          svc.type === 'police'
                            ? 'bg-[#DCCEF2] text-[#514650]'
                            : 'bg-[#C9DFD1] text-[#234E3A]'
                        }`}
                      >
                        {svc.type === 'police' ? <Shield className="w-4 h-4" /> : <Cross className="w-4 h-4" />}
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-[#514650] leading-snug">{svc.name}</div>
                        <div className="text-[11px] text-[#817780]">{svc.address}</div>
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-[#514650] tabular-nums shrink-0">
                      {svc.distanceKm} km
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href={buildMapsUrl(svc.lat, svc.lng)}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1.5 rounded-xl bg-white border border-[#E9A9BC]/40 text-xs font-medium text-[#514650] inline-flex items-center gap-1"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      Directions
                    </a>
                    {activeJourney && (
                      <button
                        type="button"
                        onClick={() => onRerouteToService(svc)}
                        className="px-3 py-1.5 rounded-xl bg-[#514650] text-white text-xs font-medium"
                      >
                        Reroute Journey Here
                      </button>
                    )}
                    {svc.phone ? (
                      <a
                        href={buildTelHref(svc.phone)}
                        onClick={() => handleOpenDialer(svc.name, svc.phone!)}
                        className="px-3 py-1.5 rounded-xl bg-[#F8DDE5] text-xs font-medium text-[#514650] inline-flex items-center gap-1"
                      >
                        <PhoneCall className="w-3.5 h-3.5" />
                        {svc.phone}
                      </a>
                    ) : (
                      <span className="text-[11px] text-[#817780]">
                        Phone unavailable · Dial 112 / {svc.type === 'police' ? '100' : '108'}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Trusted Emergency Contacts + India Helplines */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-white rounded-3xl p-5 sm:p-6 border border-[#F3F1F3] space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#514650]">Emergency Contacts</h2>
              <p className="text-xs text-[#817780]">
                All saved numbers are stored in E.164 format (+91...). Primary & secondary contacts receive SOS alerts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                resetForm();
                setShowAddForm(true);
              }}
              className="min-h-[42px] px-3.5 rounded-2xl bg-[#514650] text-white text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Add Contact
            </button>
          </div>

          {showAddForm && (
            <form onSubmit={handleContactSubmit} className="rounded-2xl bg-[#FFF8F2] p-4 border border-[#F8DDE5] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#514650]">
                  {editingId ? 'Edit Emergency Contact' : 'New Emergency Contact'}
                </span>
                <button type="button" onClick={resetForm} className="text-[#817780] hover:text-[#514650]">
                  <X className="w-4 h-4" />
                </button>
              </div>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full Name (e.g. Priya Sharma)"
                  className="w-full h-11 px-3 rounded-xl border border-[#F3F1F3] bg-white text-base sm:text-sm"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={relationship}
                    onChange={(e) => setRelationship(e.target.value)}
                    placeholder="Relationship (Sister, Friend)"
                    className="w-full h-11 px-3 rounded-xl border border-[#F3F1F3] bg-white text-base sm:text-sm"
                  />
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-full h-11 px-3 rounded-xl border border-[#F3F1F3] bg-white text-base sm:text-sm"
                  />
                </div>
                <input
                  type="text"
                  value={messengerHandle}
                  onChange={(e) => setMessengerHandle(e.target.value)}
                  placeholder="Optional Messenger username (e.g. priya.sharma for m.me link)"
                  className="w-full h-11 px-3 rounded-xl border border-[#F3F1F3] bg-white text-base sm:text-sm"
                />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <select
                  value={contactRole}
                  onChange={(e) => setContactRole(e.target.value as ContactRole)}
                  className="w-full h-10 px-3 rounded-xl border border-[#F3F1F3] bg-white text-xs text-[#514650]"
                >
                  <option value="primary">Primary Emergency Contact</option>
                  <option value="secondary">Secondary Emergency Contact</option>
                  <option value="other">Additional Trusted Contact</option>
                </select>
                <label className="flex items-center gap-2 text-xs text-[#514650] px-2">
                  <input
                    type="checkbox"
                    checked={isTestContact}
                    onChange={(e) => setIsTestContact(e.target.checked)}
                    className="w-4 h-4 accent-[#514650]"
                  />
                  Safe Test recipient
                </label>
              </div>
              {contactError && <p className="text-xs text-[#C83E4A]">{contactError}</p>}
              <button
                type="submit"
                disabled={savingContact}
                className="w-full min-h-[44px] rounded-xl bg-[#514650] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                {savingContact ? 'Saving...' : editingId ? 'Update Contact' : 'Save Contact'}
              </button>
            </form>
          )}

          {contacts.length === 0 ? (
            <div className="rounded-2xl bg-[#FFF8F2] p-5 text-center text-xs text-[#817780]">
              No emergency contacts saved yet. Add a trusted family member or friend for SOS alerts.
            </div>
          ) : (
            <div className="divide-y divide-[#F3F1F3]">
              {contacts.map((c) => {
                const roleLabel = c.isPrimary
                  ? 'Primary'
                  : c.contactRole === 'secondary'
                  ? 'Secondary'
                  : 'Trusted';
                return (
                  <div key={c.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-[#514650] truncate">{c.name}</span>
                        <span
                          className={`text-[11px] font-medium ${
                            c.isPrimary ? 'text-[#2F7A57]' : 'text-[#817780]'
                          }`}
                        >
                          · {roleLabel}
                        </span>
                        {c.isTestContact && (
                          <span className="text-[11px] text-[#817780]">(Test)</span>
                        )}
                      </div>
                      <div className="text-xs text-[#817780] tabular-nums truncate">
                        {c.relationship} · {c.phone}
                        {c.messengerHandle ? ` · m.me/${c.messengerHandle}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <a
                        href={buildTelHref(c.phone)}
                        onClick={() => handleOpenDialer(c.name, c.phone)}
                        aria-label={`Call ${c.name}`}
                        className="min-h-[38px] px-2.5 rounded-xl bg-[#F8DDE5] text-[#514650] text-xs font-medium inline-flex items-center gap-1 hover:brightness-95"
                      >
                        <PhoneCall className="w-3.5 h-3.5 text-[#E85D68]" />
                        Call
                      </a>
                      {!c.isPrimary && (
                        <button
                          type="button"
                          onClick={() => onSetPrimaryContact(c.id)}
                          title="Set as Primary"
                          className="min-h-[38px] min-w-[38px] rounded-xl text-[#817780] hover:bg-[#FFF8F2] flex items-center justify-center"
                        >
                          <Star className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleEditClick(c)}
                        aria-label={`Edit ${c.name}`}
                        className="min-h-[38px] min-w-[38px] rounded-xl text-[#817780] hover:bg-[#FFF8F2] flex items-center justify-center"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteContact(c.id)}
                        aria-label={`Delete ${c.name}`}
                        className="min-h-[38px] min-w-[38px] rounded-xl text-[#E85D68] hover:bg-[#F8DDE5]/50 flex items-center justify-center"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {dialerNotice && (
            <div className="rounded-2xl bg-[#C9DFD1]/55 p-3 text-xs text-[#234E3A] flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{dialerNotice}</span>
            </div>
          )}
        </section>

        {/* Verified India Helplines & Emergency Alert Delivery Logs */}
        <section className="lg:col-span-6 space-y-4">
          <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#F3F1F3] space-y-3">
            <h2 className="font-display text-xl font-semibold text-[#514650]">Verified Helplines (India)</h2>
            <p className="text-xs text-[#817780]">Tap any number to open your phone dialler directly.</p>
            <div className="divide-y divide-[#F3F1F3]">
              {INDIA_HELPLINES.slice(0, 5).map((h) => (
                <div key={h.id} className="py-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-[#514650]">{h.name}</div>
                    <div className="text-xs text-[#817780]">{h.description}</div>
                  </div>
                  <a
                    href={buildTelHref(h.number)}
                    onClick={() => handleOpenDialer(h.name, h.number)}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#F8DDE5] text-[#514650] text-xs font-semibold tabular-nums inline-flex items-center gap-1.5 shrink-0"
                  >
                    <PhoneCall className="w-3.5 h-3.5 text-[#E85D68]" />
                    {h.number}
                  </a>
                </div>
              ))}
            </div>
          </div>

          {emergencyAlerts.length > 0 && (
            <div className="bg-white rounded-3xl p-5 border border-[#F3F1F3] space-y-2.5">
              <h3 className="text-sm font-semibold text-[#514650]">Emergency Alert & SMS Delivery History</h3>
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {emergencyAlerts.slice(0, 5).map((al) => (
                  <div key={al.alertId} className="rounded-xl bg-[#FFF8F2] p-3 text-xs space-y-1.5 border border-[#F3F1F3]">
                    <div className="flex justify-between font-medium text-[#514650]">
                      <span>
                        {al.isSimulation ? 'Safe Test Simulation' : al.triggerSource.replace('_', ' ')} ·{' '}
                        {formatDeliveryStatusLabel(al.alertStatus)}
                      </span>
                      <span className="text-[#817780] tabular-nums">
                        {new Date(al.createdAtIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    {al.contacts.map((c) => (
                      <div key={c.logId} className="flex items-center justify-between text-[11px] text-[#817780]">
                        <span className="truncate">
                          {c.contactName} ({c.phoneE164})
                        </span>
                        <span className="font-medium text-[#514650] shrink-0">
                          {formatDeliveryStatusLabel(c.deliveryStatus)}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          {sosLogs.length > 0 && (
            <div className="bg-white rounded-3xl p-5 border border-[#F3F1F3] space-y-2.5">
              <h3 className="text-sm font-semibold text-[#514650]">Recent SOS & Dialler Activity</h3>
              <div className="space-y-2 max-h-44 overflow-y-auto">
                {sosLogs.slice(0, 5).map((log) => (
                  <div key={log.id} className="rounded-xl bg-[#FFF8F2] p-3 text-xs space-y-0.5">
                    <div className="flex justify-between font-medium text-[#514650]">
                      <span>{log.isSimulation ? 'SIMULATED TEST' : log.triggerSource.replace('_', ' ')}</span>
                      <span className="text-[#817780] tabular-nums">
                        {new Date(log.createdAtIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-[#817780]">{log.summary}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
