import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  PhoneCall,
  MessageSquare,
  ShieldAlert,
  Navigation,
  Mic,
  Square,
  Download,
  X,
  WifiOff,
  CheckCircle2,
  RefreshCw,
  AlertTriangle,
  ExternalLink,
  Copy,
  RotateCcw,
} from 'lucide-react';
import type {
  ContactNotificationStatus,
  EmergencyAlertSummary,
  EmergencyContact,
  JourneyRecord,
  LocationState,
  SosLogItem,
} from '../types/sakhi';
import {
  buildEmergencyMessage,
  buildMessengerHref,
  buildSmsHref,
  buildTelHref,
  buildWhatsAppHref,
  formatDeliveryStatusLabel,
  normalizeMessengerHandle,
} from '../services/emergencyService';

interface SosModalProps {
  userName: string;
  location: LocationState;
  activeJourney: JourneyRecord | null;
  contacts: EmergencyContact[];
  primaryContact: EmergencyContact | null;
  testModeEnabled: boolean;
  audioConsent: boolean;
  isOnline: boolean;
  isCloudAuthenticated: boolean;
  exotelConfigured: boolean;
  triggerSource: 'manual_sos' | 'missed_checkin' | 'test_mode';
  initialAlert: EmergencyAlertSummary | null;
  onDispatchEmergencyAlert: (
    source: 'manual_sos' | 'missed_checkin' | 'test_mode',
    options?: { selectedContactIds?: string[]; customMessage?: string }
  ) => Promise<EmergencyAlertSummary>;
  onRefreshAlertStatus: (alertId: string) => Promise<EmergencyAlertSummary | null>;
  onRetryFailedAlert: (alertId: string) => Promise<EmergencyAlertSummary | null>;
  onLogSos: (entry: Omit<SosLogItem, 'id' | 'createdAtIso'>) => Promise<void>;
  onViewNearbyServices: () => void;
  onClose: () => void;
}

export const SosModal: React.FC<SosModalProps> = ({
  userName,
  location,
  activeJourney,
  contacts,
  primaryContact,
  testModeEnabled,
  audioConsent,
  isOnline,
  isCloudAuthenticated,
  exotelConfigured,
  triggerSource,
  initialAlert,
  onDispatchEmergencyAlert,
  onRefreshAlertStatus,
  onRetryFailedAlert,
  onLogSos,
  onViewNearbyServices,
  onClose,
}) => {
  const sortedContacts = useMemo(() => {
    const rank = (c: EmergencyContact) => (c.isPrimary ? 0 : c.contactRole === 'secondary' ? 1 : 2);
    return [...contacts].sort((a, b) => rank(a) - rank(b));
  }, [contacts]);

  const [alertSummary, setAlertSummary] = useState<EmergencyAlertSummary | null>(initialAlert);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>(() =>
    sortedContacts.map((c) => c.id)
  );
  const [dispatching, setDispatching] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [pendingDialConfirm, setPendingDialConfirm] = useState<{ label: string; phone: string } | null>(null);

  const [recording, setRecording] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    setSelectedContactIds((prev) => {
      const available = new Set(sortedContacts.map((c) => c.id));
      const kept = prev.filter((id) => available.has(id));
      return kept.length > 0 ? kept : sortedContacts.map((c) => c.id);
    });
  }, [sortedContacts]);

  useEffect(() => {
    if (initialAlert) {
      setAlertSummary(initialAlert);
    }
  }, [initialAlert]);

  const hasRealCoords =
    typeof location.lat === 'number' &&
    typeof location.lng === 'number' &&
    Number.isFinite(location.lat) &&
    Number.isFinite(location.lng) &&
    !(location.lat === 0 && location.lng === 0);

  const fallbackLat =
    typeof activeJourney?.lastLat === 'number' &&
    typeof activeJourney?.lastLng === 'number' &&
    !(activeJourney.lastLat === 0 && activeJourney.lastLng === 0)
      ? activeJourney.lastLat
      : null;

  const fallbackLng = fallbackLat !== null ? activeJourney!.lastLng : null;
  const effectiveLat = hasRealCoords ? location.lat : fallbackLat;
  const effectiveLng = hasRealCoords ? location.lng : fallbackLng;
  const logLat = effectiveLat ?? 0;
  const logLng = effectiveLng ?? 0;
  const coordNote = effectiveLat !== null && effectiveLng !== null ? '' : ' (GPS coordinates unavailable)';

  const defaultMessage = useMemo(
    () =>
      initialAlert?.messageBody ||
      buildEmergencyMessage({
        userName,
        lat: effectiveLat,
        lng: effectiveLng,
        timestampIso: new Date().toISOString(),
        originLabel: activeJourney?.originLabel,
        destinationLabel: activeJourney?.destinationLabel,
        travelMode: activeJourney?.travelMode,
        reason:
          triggerSource === 'missed_checkin'
            ? 'Unconfirmed periodic safety check (grace timer expired)'
            : testModeEnabled
            ? 'SAFE TEST MODE simulation'
            : 'Manual Emergency SOS activated',
      }),
    [
      initialAlert?.messageBody,
      userName,
      effectiveLat,
      effectiveLng,
      activeJourney?.originLabel,
      activeJourney?.destinationLabel,
      activeJourney?.travelMode,
      triggerSource,
      testModeEnabled,
    ]
  );

  const [editableMessage, setEditableMessage] = useState<string>(defaultMessage);
  const [hasCustomEditedMessage, setHasCustomEditedMessage] = useState(false);

  useEffect(() => {
    if (!hasCustomEditedMessage) {
      setEditableMessage(defaultMessage);
    }
  }, [defaultMessage, hasCustomEditedMessage]);

  const effectiveMessage = editableMessage.trim() || defaultMessage;

  const selectedContacts = useMemo(
    () => sortedContacts.filter((c) => selectedContactIds.includes(c.id)),
    [sortedContacts, selectedContactIds]
  );

  const targetPrimary =
    selectedContacts.find((c) => c.isPrimary) ||
    selectedContacts[0] ||
    primaryContact ||
    sortedContacts[0] ||
    null;

  const targetSecondary =
    selectedContacts.find((c) => c.id !== targetPrimary?.id && c.contactRole === 'secondary') ||
    selectedContacts.find((c) => c.id !== targetPrimary?.id) ||
    sortedContacts.find((c) => c.id !== targetPrimary?.id) ||
    null;

  // Poll live delivery status while any Exotel SMS is still pending or submitted
  useEffect(() => {
    if (
      !alertSummary ||
      alertSummary.isSimulation ||
      !isOnline ||
      !isCloudAuthenticated ||
      !alertSummary.contacts.some((c) => c.deliveryStatus === 'pending' || c.deliveryStatus === 'submitted')
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      void onRefreshAlertStatus(alertSummary.alertId).then((updated) => {
        if (updated) setAlertSummary(updated);
      });
    }, 5000);

    return () => window.clearInterval(timer);
  }, [alertSummary, isOnline, isCloudAuthenticated, onRefreshAlertStatus]);

  const toggleContactSelection = (id: string) => {
    setSelectedContactIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleDispatchEmergency = async () => {
    if (sortedContacts.length > 0 && selectedContacts.length === 0) {
      setActionFeedback('Select at least one emergency contact below before dispatching alerts.');
      return;
    }
    setDispatching(true);
    setActionFeedback(null);
    try {
      const result = await onDispatchEmergencyAlert(
        testModeEnabled ? 'test_mode' : triggerSource,
        {
          selectedContactIds: selectedContacts.map((c) => c.id),
          customMessage: effectiveMessage,
        }
      );
      setAlertSummary(result);
      if (result.isSimulation) {
        setActionFeedback(
          `Safe Test Mode: Alert ${result.alertId} simulated for ${result.contacts.length} selected contact(s). No real SMS was sent.`
        );
      } else if (result.contacts.length === 0) {
        setActionFeedback(
          'Alert recorded, but no emergency contacts are saved. Use 1091 / 112 calling below.'
        );
      } else if (result.fallbackRequired) {
        setActionFeedback(
          'Alert created. Gateway SMS failed for one or more contacts — use WhatsApp, Messenger, Native SMS, or Call below (requires your tap to send).'
        );
      } else {
        setActionFeedback(
          `Alert created & SMS request submitted to Exotel for ${result.contacts.length} contact(s). Delivery updates appear below.`
        );
      }
    } catch (err) {
      setActionFeedback(
        err instanceof Error
          ? `${err.message} Use WhatsApp, Native SMS, or phone dialler below.`
          : 'Unable to submit emergency SMS alert. Use WhatsApp, Native SMS, or phone dialler below.'
      );
    } finally {
      setDispatching(false);
    }
  };

  const handleManualRefresh = async () => {
    if (!alertSummary) return;
    setRefreshingStatus(true);
    try {
      const updated = await onRefreshAlertStatus(alertSummary.alertId);
      if (updated) setAlertSummary(updated);
    } finally {
      setRefreshingStatus(false);
    }
  };

  const handleRetryFailed = async () => {
    if (!alertSummary) return;
    setDispatching(true);
    try {
      const updated = await onRetryFailedAlert(alertSummary.alertId);
      if (updated) setAlertSummary(updated);
    } finally {
      setDispatching(false);
    }
  };

  const handleCopyMessage = async () => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(effectiveMessage).catch(() => {});
      setActionFeedback('Emergency message copied to clipboard so you can paste it into any app.');
    } else {
      setActionFeedback('Select and copy the emergency message from the text box above.');
    }
  };

  const handleOpenNativeSmsFallback = async (contactName: string, phone: string) => {
    if (testModeEnabled) {
      await onLogSos({
        journeyId: activeJourney?.id || '',
        triggerSource: 'test_mode',
        isSimulation: true,
        lat: logLat,
        lng: logLng,
        deliveryStatus: 'simulated',
        summary: `SIMULATED TEST: Native SMS composer preview for ${contactName} (${phone}).`,
      });
      setActionFeedback(
        `Safe Test Mode: Native SMS composer previewed for ${contactName} without opening device messaging.`
      );
      return;
    }

    await onLogSos({
      journeyId: activeJourney?.id || '',
      triggerSource,
      isSimulation: false,
      lat: logLat,
      lng: logLng,
      deliveryStatus: isOnline ? 'handoff_opened' : 'queued_offline',
      summary: `Opened native SMS composer for ${contactName} (${phone})${coordNote}.`,
    });

    window.location.href = buildSmsHref(phone, effectiveMessage);
    setActionFeedback(
      `Opened your device SMS composer for ${contactName} (${phone}). Tap Send in your messaging app to deliver.`
    );
  };

  const handleWhatsAppHandoff = async (
    contact: EmergencyContact,
    e: React.MouseEvent<HTMLAnchorElement>
  ) => {
    if (testModeEnabled) {
      e.preventDefault();
      await onLogSos({
        journeyId: activeJourney?.id || '',
        triggerSource: 'test_mode',
        isSimulation: true,
        lat: logLat,
        lng: logLng,
        deliveryStatus: 'simulated',
        summary: `SIMULATED TEST: WhatsApp link preview for ${contact.name} (${contact.phone}).`,
      });
      setActionFeedback(
        `Safe Test Mode: WhatsApp handoff previewed for ${contact.name}; external WhatsApp was not launched.`
      );
      return;
    }

    await onLogSos({
      journeyId: activeJourney?.id || '',
      triggerSource,
      isSimulation: false,
      lat: logLat,
      lng: logLng,
      deliveryStatus: 'handoff_opened',
      summary: `Opened WhatsApp handoff for ${contact.name} (${contact.phone})${coordNote}.`,
    });
    setActionFeedback(
      `Opening WhatsApp for ${contact.name} with your pre-filled alert. Tap Send inside WhatsApp to deliver.`
    );
  };

  const handleMessengerHandoff = async (
    contact: EmergencyContact,
    e: React.MouseEvent<HTMLAnchorElement>
  ) => {
    const handle = normalizeMessengerHandle(contact.messengerHandle || '');
    if (!handle) {
      e.preventDefault();
      setActionFeedback(
        `Messenger handle not saved for ${contact.name}. Add their Messenger username in Safety -> Contacts, or use WhatsApp / SMS / Call.`
      );
      return;
    }

    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(effectiveMessage).catch(() => {});
    }

    if (testModeEnabled) {
      e.preventDefault();
      await onLogSos({
        journeyId: activeJourney?.id || '',
        triggerSource: 'test_mode',
        isSimulation: true,
        lat: logLat,
        lng: logLng,
        deliveryStatus: 'simulated',
        summary: `SIMULATED TEST: Messenger preview (m.me/${handle}) for ${contact.name}.`,
      });
      setActionFeedback(
        `Safe Test Mode: Messenger previewed for m.me/${handle} and alert text copied. External Messenger was not launched.`
      );
      return;
    }

    await onLogSos({
      journeyId: activeJourney?.id || '',
      triggerSource,
      isSimulation: false,
      lat: logLat,
      lng: logLng,
      deliveryStatus: 'handoff_opened',
      summary: `Opened Messenger (m.me/${handle}) for ${contact.name}${coordNote}.`,
    });
    setActionFeedback(
      `Alert copied to clipboard & opening Messenger (m.me/${handle}) for ${contact.name}. Paste and tap Send inside Messenger.`
    );
  };

  const executePhoneDialerHandoff = async (label: string, phone: string) => {
    setPendingDialConfirm(null);
    if (testModeEnabled) {
      await onLogSos({
        journeyId: activeJourney?.id || '',
        triggerSource: 'test_mode',
        isSimulation: true,
        lat: logLat,
        lng: logLng,
        deliveryStatus: 'simulated',
        summary: `SIMULATED TEST: Dialler handoff preview for ${label} (${phone}). No real call placed.`,
      });
      setActionFeedback(`Safe Test Mode: Dialler previewed for ${label} (${phone}); no real call was placed.`);
      return;
    }

    await onLogSos({
      journeyId: activeJourney?.id || '',
      triggerSource,
      isSimulation: false,
      lat: logLat,
      lng: logLng,
      deliveryStatus: 'handoff_opened',
      summary: `Dialler opened for ${label} (${phone})${coordNote}.`,
    });
    window.location.href = buildTelHref(phone);
    setActionFeedback(`Dialler opened for ${label} (${phone}). Press Call on your device to connect.`);
  };

  const handleCallRequest = (label: string, phone: string, requireConfirm: boolean) => {
    if (requireConfirm && !testModeEnabled) {
      setPendingDialConfirm({ label, phone });
      return;
    }
    void executePhoneDialerHandoff(label, phone);
  };

  const handleToggleAudio = async () => {
    if (recording) {
      mediaRecorderRef.current?.stop();
      setRecording(false);
      return;
    }

    if (!audioConsent) {
      setAudioNotice('Enable Audio Evidence consent in Profile Privacy Settings before recording.');
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setAudioNotice('Browser audio recording is not supported on this device.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        const url = URL.createObjectURL(blob);
        setAudioUrl(url);
        stream.getTracks().forEach((t) => t.stop());
        setAudioNotice('Foreground audio clip saved locally on your device. Download below to share.');
      };
      recorder.start();
      mediaRecorderRef.current = recorder;
      setRecording(true);
      setAudioNotice('Recording foreground audio (browser tab must remain open).');
    } catch {
      setAudioNotice('Microphone permission was denied or unavailable.');
    }
  };

  const renderStatusPill = (c: ContactNotificationStatus) => {
    const label = formatDeliveryStatusLabel(c.deliveryStatus);
    const tone =
      c.deliveryStatus === 'delivered'
        ? 'bg-[#C9DFD1] text-[#234E3A]'
        : c.deliveryStatus === 'failed'
        ? 'bg-[#F8DDE5] text-[#9F2D37]'
        : c.deliveryStatus === 'simulated'
        ? 'bg-[#DCCEF2] text-[#514650]'
        : 'bg-[#FFF8F2] text-[#514650] border border-[#E9A9BC]/40';
    return <span className={`px-2 py-0.5 rounded-lg text-[10px] font-semibold ${tone}`}>{label}</span>;
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#514650]/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain">
      <div className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-3xl p-4 sm:p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl border border-[#E85D68]/30 space-y-4 max-h-[92dvh] overflow-y-auto overscroll-contain">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-[#E85D68] text-white flex items-center justify-center shrink-0">
              <AlertOctagon className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-xl sm:text-2xl font-semibold text-[#514650]">
                Emergency SOS
              </h2>
              <p className="text-xs text-[#817780] leading-snug">
                {testModeEnabled
                  ? 'SAFE TEST MODE · Alerts simulated without sending real SMS or placing calls'
                  : triggerSource === 'missed_checkin'
                  ? 'AUTO-ESCALATION · Missed periodic safety check'
                  : 'Available from every screen · Server SMS + WhatsApp, Messenger, SMS & Call handoffs'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close SOS panel"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#817780] hover:bg-[#F3F1F3] shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {!isOnline && (
          <div className="rounded-2xl bg-[#F8DDE5] p-3.5 text-xs text-[#514650] flex items-start gap-2.5">
            <WifiOff className="w-4 h-4 text-[#E85D68] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Offline — Use Native SMS & Cellular Calls</p>
              <p className="text-[#817780] mt-0.5">
                Server SMS and WhatsApp/Messenger require internet, while native cellular calls (112 / 1091 / contacts) and SMS composer work offline.
              </p>
            </div>
          </div>
        )}

        {isOnline && !testModeEnabled && (!exotelConfigured || !isCloudAuthenticated) && (
          <div className="rounded-2xl bg-[#FFF8F2] border border-[#E9A9BC] p-3 text-xs text-[#514650] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-[#E85D68] shrink-0 mt-0.5" />
            <span>
              {!isCloudAuthenticated
                ? 'Sign in with Google in Profile to use automated Exotel server SMS. Direct WhatsApp, Messenger, SMS & Call handoffs remain ready below.'
                : 'Server Exotel SMS is not configured; triggering SOS logs the alert and opens direct WhatsApp, Messenger, SMS & Call handoffs below (requires your tap to send).'}
            </span>
          </div>
        )}

        {/* Dial Confirmation Prompt */}
        {pendingDialConfirm && (
          <div className="rounded-2xl bg-[#F8DDE5]/65 border border-[#E85D68]/40 p-3.5 space-y-2.5">
            <p className="text-xs font-semibold text-[#514650]">
              Open phone dialler to call {pendingDialConfirm.label} ({pendingDialConfirm.phone})?
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => executePhoneDialerHandoff(pendingDialConfirm.label, pendingDialConfirm.phone)}
                className="flex-1 min-h-[42px] rounded-xl bg-[#E85D68] text-white text-xs font-semibold"
              >
                Open Dialler Now
              </button>
              <button
                type="button"
                onClick={() => setPendingDialConfirm(null)}
                className="px-4 min-h-[42px] rounded-xl bg-white text-[#514650] text-xs font-medium border border-[#E9A9BC]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Editable Emergency Message & Coordinates */}
        <div className="rounded-2xl bg-[#FFF8F2] border border-[#F8DDE5] p-3.5 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[#514650]">Emergency Message</span>
            <div className="flex items-center gap-2">
              {hasCustomEditedMessage && (
                <button
                  type="button"
                  onClick={() => {
                    setHasCustomEditedMessage(false);
                    setEditableMessage(defaultMessage);
                  }}
                  className="text-[11px] font-medium text-[#514650] underline inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleCopyMessage()}
                className="px-2 py-1 rounded-lg bg-white border border-[#F3F1F3] text-[11px] font-medium text-[#514650] inline-flex items-center gap-1"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
          </div>
          <div className="text-[#817780] tabular-nums">
            Location:{' '}
            {hasRealCoords
              ? `${location.lat!.toFixed(5)}, ${location.lng!.toFixed(5)} · ${
                  location.isSimulated ? 'SIMULATED DEMO GPS' : 'Device GPS'
                }`
              : fallbackLat !== null && fallbackLng !== null
              ? `${fallbackLat.toFixed(5)}, ${fallbackLng.toFixed(5)} · Last known route point`
              : 'Unavailable (GPS denied or disabled; no map link fabricated)'}
          </div>
          <textarea
            rows={4}
            maxLength={900}
            aria-label="Editable emergency alert message"
            value={editableMessage}
            onChange={(e) => {
              setHasCustomEditedMessage(true);
              setEditableMessage(e.target.value);
            }}
            className="w-full rounded-xl border border-[#F3F1F3] bg-white p-2.5 text-sm sm:text-xs text-[#514650] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#BBA7DE]"
          />
          <p className="text-[11px] text-[#817780]">
            WhatsApp, Messenger, and SMS links open the selected app with your details — you must tap Send inside that app to deliver.
          </p>
        </div>

        {/* Contact Selection & Per-Contact Direct Communication */}
        <div className="rounded-2xl bg-white border border-[#F3F1F3] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#514650]">
              Trusted Contacts ({selectedContacts.length}/{sortedContacts.length} selected)
            </span>
            {sortedContacts.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setSelectedContactIds(
                    selectedContacts.length === sortedContacts.length
                      ? [sortedContacts[0].id]
                      : sortedContacts.map((c) => c.id)
                  )
                }
                className="text-[11px] font-medium text-[#514650] underline"
              >
                {selectedContacts.length === sortedContacts.length ? 'Primary Only' : 'Select All'}
              </button>
            )}
          </div>

          {sortedContacts.length === 0 ? (
            <p className="text-xs text-[#817780] bg-[#FFF8F2] rounded-xl p-3">
              No saved emergency contacts yet. Add contacts in Safety & Contacts or dial 1091 / 112 below.
            </p>
          ) : (
            <div className="space-y-2">
              {sortedContacts.map((c) => {
                const isSelected = selectedContactIds.includes(c.id);
                const whatsappHref = buildWhatsAppHref(c.phone, effectiveMessage);
                const messengerHref = buildMessengerHref(c.messengerHandle);
                return (
                  <div
                    key={c.id}
                    className={`rounded-2xl p-3 border space-y-2 transition-colors ${
                      isSelected
                        ? 'bg-[#FFF8F2] border-[#E9A9BC]/70'
                        : 'bg-[#F3F1F3]/45 border-[#F3F1F3] opacity-75'
                    }`}
                  >
                    <label className="flex items-start justify-between gap-2.5 cursor-pointer">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleContactSelection(c.id)}
                          className="mt-0.5 w-4 h-4 accent-[#E85D68] shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#514650] truncate">
                            {c.name}{' '}
                            <span className="font-normal text-[#817780]">
                              · {c.isPrimary ? 'Primary' : c.contactRole || 'Trusted'}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#817780] tabular-nums truncate">
                            {c.phone}
                            {c.messengerHandle ? ` · m.me/${c.messengerHandle}` : ''}
                          </div>
                        </div>
                      </div>
                    </label>

                    <div className="flex flex-wrap gap-1.5 pl-6">
                      <button
                        type="button"
                        onClick={() => handleCallRequest(c.name, c.phone, true)}
                        className="min-h-[36px] px-2.5 rounded-xl bg-[#F8DDE5] text-[#514650] text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <PhoneCall className="w-3 h-3 text-[#E85D68]" />
                        Call
                      </button>

                      {whatsappHref && (
                        <a
                          href={whatsappHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => void handleWhatsAppHandoff(c, e)}
                          className="min-h-[36px] px-2.5 rounded-xl bg-[#C9DFD1] text-[#234E3A] text-[11px] font-semibold inline-flex items-center gap-1"
                        >
                          WhatsApp
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}

                      {messengerHref ? (
                        <a
                          href={messengerHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => void handleMessengerHandoff(c, e)}
                          className="min-h-[36px] px-2.5 rounded-xl bg-[#DCCEF2] text-[#514650] text-[11px] font-semibold inline-flex items-center gap-1"
                        >
                          Messenger
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setActionFeedback(
                              `Messenger username not saved for ${c.name}. Add their Messenger handle in Safety -> Contacts, or use WhatsApp / SMS / Call.`
                            )
                          }
                          className="min-h-[36px] px-2.5 rounded-xl bg-[#F3F1F3] text-[#817780] text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          Messenger (No ID)
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleOpenNativeSmsFallback(c.name, c.phone)}
                        className="min-h-[36px] px-2.5 rounded-xl bg-white border border-[#E9A9BC]/60 text-[#514650] text-[11px] font-semibold inline-flex items-center gap-1"
                      >
                        <MessageSquare className="w-3 h-3" />
                        SMS
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Per-Contact Server Notification Status Breakdown */}
        {alertSummary && alertSummary.contacts.length > 0 && (
          <div className="rounded-2xl bg-white border border-[#DCCEF2] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#514650]">
                Alert Delivery Status ({alertSummary.contacts.length}) ·{' '}
                {formatDeliveryStatusLabel(alertSummary.alertStatus)}
              </span>
              <div className="flex items-center gap-1.5">
                {alertSummary.contacts.some((c) => c.deliveryStatus === 'failed') && !alertSummary.isSimulation && (
                  <button
                    type="button"
                    onClick={handleRetryFailed}
                    disabled={dispatching}
                    className="px-2.5 py-1 rounded-lg bg-[#E85D68] text-white text-[11px] font-medium"
                  >
                    Retry Failed
                  </button>
                )}
                {!alertSummary.isSimulation && isCloudAuthenticated && (
                  <button
                    type="button"
                    onClick={handleManualRefresh}
                    disabled={refreshingStatus}
                    className="px-2.5 py-1 rounded-lg bg-[#F3F1F3] text-[#514650] text-[11px] font-medium inline-flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${refreshingStatus ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2">
              {alertSummary.contacts.map((c) => (
                <div key={c.logId} className="rounded-xl bg-[#FFF8F2] p-2.5 border border-[#F3F1F3] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#514650] truncate">
                        {c.contactName} · <span className="capitalize text-[#817780]">{c.contactRole}</span>
                      </div>
                      <div className="text-[11px] text-[#817780] tabular-nums">{c.phoneE164}</div>
                    </div>
                    {renderStatusPill(c)}
                  </div>
                  <div className="text-[11px] text-[#817780]">
                    Submission: <strong className="text-[#514650]">{formatDeliveryStatusLabel(c.submissionStatus)}</strong>
                    {c.providerMessageId ? ` · ID: ${c.providerMessageId.slice(0, 14)}` : ''}
                  </div>
                  {c.errorMessage && <p className="text-[11px] text-[#9F2D37]">{c.errorMessage}</p>}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Primary Emergency Actions */}
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={handleDispatchEmergency}
            disabled={dispatching || (sortedContacts.length > 0 && selectedContacts.length === 0)}
            className="w-full min-h-[48px] px-4 rounded-2xl bg-[#E85D68] text-white text-sm font-semibold flex items-center justify-between gap-2 hover:brightness-95 transition-all disabled:opacity-60"
          >
            <span className="flex items-center gap-2 min-w-0 truncate">
              <MessageSquare className="w-4 h-4 shrink-0" />
              <span className="truncate">
                {dispatching
                  ? 'Dispatching Alert...'
                  : alertSummary
                  ? 'Re-send / Refresh Server Alert'
                  : testModeEnabled
                  ? '1. Simulate SOS Alert (Test Mode)'
                  : '1. Send Alert to Selected Contacts'}
              </span>
            </span>
            <span className="text-xs font-normal opacity-90 shrink-0">
              {sortedContacts.length > 0 ? `${selectedContacts.length} selected` : 'No contact'}
            </span>
          </button>

          {targetPrimary && (
            <button
              type="button"
              onClick={() =>
                handleCallRequest(targetPrimary.name, targetPrimary.phone, true)
              }
              className="w-full min-h-[46px] px-4 rounded-2xl bg-[#F8DDE5] text-[#514650] text-sm font-semibold flex items-center justify-between gap-2 hover:brightness-95 transition-all"
            >
              <span className="flex items-center gap-2 min-w-0 truncate">
                <PhoneCall className="w-4 h-4 text-[#E85D68] shrink-0" />
                <span className="truncate">2. Call {targetPrimary.name.split(' ')[0]}</span>
              </span>
              <span className="text-xs text-[#817780] tabular-nums shrink-0">{targetPrimary.phone}</span>
            </button>
          )}

          {targetSecondary && (
            <button
              type="button"
              onClick={() => handleCallRequest(targetSecondary.name, targetSecondary.phone, true)}
              className="w-full min-h-[44px] px-4 rounded-2xl bg-[#F8DDE5]/65 text-[#514650] text-sm font-semibold flex items-center justify-between gap-2 hover:brightness-95 transition-all"
            >
              <span className="flex items-center gap-2 min-w-0 truncate">
                <PhoneCall className="w-4 h-4 text-[#E85D68] shrink-0" />
                <span className="truncate">Call {targetSecondary.name.split(' ')[0]}</span>
              </span>
              <span className="text-xs text-[#817780] tabular-nums shrink-0">{targetSecondary.phone}</span>
            </button>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => handleCallRequest('Women Helpline (India)', '1091', false)}
              className="min-h-[48px] px-3.5 rounded-2xl bg-[#DCCEF2] text-[#514650] text-xs sm:text-sm font-semibold flex items-center justify-between gap-1.5 hover:brightness-95 transition-all"
            >
              <span className="flex items-center gap-1.5 truncate">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                Women Help
              </span>
              <span className="font-bold tabular-nums shrink-0">1091</span>
            </button>

            <button
              type="button"
              onClick={() => handleCallRequest('National Emergency Services', '112', false)}
              className="min-h-[48px] px-3.5 rounded-2xl bg-[#514650] text-white text-xs sm:text-sm font-semibold flex items-center justify-between gap-1.5 hover:opacity-95 transition-all"
            >
              <span className="flex items-center gap-1.5 truncate">
                <PhoneCall className="w-4 h-4 shrink-0" />
                Emergency
              </span>
              <span className="font-bold tabular-nums shrink-0">112</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onClose();
              onViewNearbyServices();
            }}
            className="w-full min-h-[46px] px-4 rounded-2xl border border-[#E9A9BC] bg-white text-[#514650] text-sm font-medium flex items-center justify-between gap-2 hover:bg-[#FFF8F2]"
          >
            <span className="flex items-center gap-2 min-w-0 truncate">
              <Navigation className="w-4 h-4 text-[#2F7A57] shrink-0" />
              <span className="truncate">Nearby Police, Hospitals & Safe Places</span>
            </span>
            <span className="text-xs text-[#817780] shrink-0">Explore</span>
          </button>
        </div>

        {/* Optional Foreground Audio Evidence */}
        <div className="rounded-2xl bg-[#F3F1F3] p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[#514650]">Foreground Audio Evidence (Optional)</p>
              <p className="text-[11px] text-[#817780]">
                Recorded locally only while this tab stays open. Requires microphone permission.
              </p>
            </div>
            <button
              type="button"
              onClick={handleToggleAudio}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 shrink-0 ${
                recording ? 'bg-[#E85D68] text-white' : 'bg-white text-[#514650] border border-[#E9A9BC]/40'
              }`}
            >
              {recording ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              {recording ? 'Stop' : 'Record'}
            </button>
          </div>
          {audioNotice && <p className="text-[11px] text-[#514650]">{audioNotice}</p>}
          {audioUrl && (
            <a
              href={audioUrl}
              download={`sakhi-evidence-${Date.now()}.webm`}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#514650] underline"
            >
              <Download className="w-3.5 h-3.5" />
              Download Recorded Evidence Clip (.webm)
            </a>
          )}
        </div>

        {actionFeedback && (
          <div className="rounded-2xl bg-[#C9DFD1]/60 p-3 text-xs text-[#234E3A] flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{actionFeedback}</span>
          </div>
        )}
      </div>
    </div>
  );
};
