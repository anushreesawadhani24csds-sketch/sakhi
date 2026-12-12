import React, { useState } from 'react';
import { Lock, X, ShieldCheck } from 'lucide-react';

interface PinModalProps {
  mode: 'create' | 'verify';
  onClose: () => void;
  onCreatePin?: (pin: string) => Promise<void>;
  onVerifyPin?: (pin: string) => Promise<boolean>;
  title?: string;
  subtitle?: string;
}

export const PinModal: React.FC<PinModalProps> = ({
  mode,
  onClose,
  onCreatePin,
  onVerifyPin,
  title,
  subtitle,
}) => {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!/^\d{4}$/.test(pin)) {
      setError('Please enter a 4-digit numeric PIN.');
      return;
    }

    if (mode === 'create') {
      if (pin !== confirmPin) {
        setError('PINs do not match. Please re-enter.');
        return;
      }
      if (!onCreatePin) return;
      setBusy(true);
      try {
        await onCreatePin(pin);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to save Journey PIN.');
      } finally {
        setBusy(false);
      }
    } else {
      if (!onVerifyPin) return;
      setBusy(true);
      try {
        const ok = await onVerifyPin(pin);
        if (!ok) {
          setError('Incorrect Journey PIN. Please try again.');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not verify PIN.');
      } finally {
        setBusy(false);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#514650]/45 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain">
      <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-xl border border-[#F8DDE5] max-h-[90dvh] overflow-y-auto overscroll-contain">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#DCCEF2] text-[#514650] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display text-xl font-semibold text-[#514650]">
                {title || (mode === 'create' ? 'Set Your Journey PIN' : 'Verify Journey PIN')}
              </h3>
              <p className="text-xs text-[#817780] mt-0.5">
                {subtitle ||
                  (mode === 'create'
                    ? 'Protects against accidental journey starts. Never blocks SOS or safety checks.'
                    : 'Enter your 4-digit PIN to activate Safe Journey monitoring.')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close PIN dialog"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#817780] hover:bg-[#F3F1F3]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#514650] mb-1.5">
              4-Digit Journey PIN
            </label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="••••"
              autoFocus
              className="w-full h-12 px-4 rounded-2xl border border-[#E9A9BC]/50 bg-[#FFF8F2] text-center text-xl tracking-[0.6em] tabular-nums text-[#514650] focus:outline-none focus:ring-2 focus:ring-[#BBA7DE]"
            />
          </div>

          {mode === 'create' && (
            <div>
              <label className="block text-xs font-medium text-[#514650] mb-1.5">
                Confirm 4-Digit PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="w-full h-12 px-4 rounded-2xl border border-[#E9A9BC]/50 bg-[#FFF8F2] text-center text-xl tracking-[0.6em] tabular-nums text-[#514650] focus:outline-none focus:ring-2 focus:ring-[#BBA7DE]"
              />
            </div>
          )}

          {error && (
            <p className="text-xs font-medium text-[#C83E4A] bg-[#F8DDE5]/60 rounded-xl px-3 py-2">
              {error}
            </p>
          )}

          <div className="rounded-2xl bg-[#F3F1F3] p-3 text-xs text-[#817780] flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[#2F7A57] shrink-0 mt-0.5" />
            <span>
              Your PIN is stored as a salted SHA-256 hash and is never required to respond to safety checks or trigger SOS.
            </span>
          </div>

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[48px] rounded-2xl border border-[#E9A9BC]/40 text-sm font-medium text-[#514650] hover:bg-[#F3F1F3]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || pin.length !== 4}
              className="flex-1 min-h-[48px] rounded-2xl bg-[#514650] text-white text-sm font-medium hover:opacity-95 disabled:opacity-50"
            >
              {busy ? 'Verifying...' : mode === 'create' ? 'Save PIN' : 'Confirm & Start'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
