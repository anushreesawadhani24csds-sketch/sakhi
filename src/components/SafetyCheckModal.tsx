import React, { useEffect, useState } from 'react';
import { ShieldCheck, AlertTriangle, Clock } from 'lucide-react';

interface SafetyCheckModalProps {
  gracePeriodSeconds: number;
  onConfirmSafe: () => void;
  onNeedHelpNow: () => void;
  onGraceEscalation: () => void;
}

export const SafetyCheckModal: React.FC<SafetyCheckModalProps> = ({
  gracePeriodSeconds,
  onConfirmSafe,
  onNeedHelpNow,
  onGraceEscalation,
}) => {
  const [stage, setStage] = useState<'prompt' | 'grace'>('prompt');
  const [secondsLeft, setSecondsLeft] = useState(gracePeriodSeconds);

  useEffect(() => {
    if (stage !== 'grace') return;
    if (secondsLeft <= 0) {
      onGraceEscalation();
      return;
    }
    const timer = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [stage, secondsLeft, onGraceEscalation]);

  const startGraceCountdown = () => {
    setSecondsLeft(gracePeriodSeconds);
    setStage('grace');
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#514650]/55 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain">
      <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl border border-[#F8DDE5] space-y-5 max-h-[90dvh] overflow-y-auto overscroll-contain">
        {stage === 'prompt' ? (
          <>
            <div className="text-center space-y-2">
              <div className="w-14 h-14 rounded-2xl bg-[#F8DDE5] text-[#514650] flex items-center justify-center mx-auto">
                <Clock className="w-7 h-7" />
              </div>
              <p className="text-xs font-medium text-[#817780]">Periodic Journey Safety Check</p>
              <h3 className="font-display text-2xl font-semibold text-[#514650]">
                ARE YOU SAFE?
              </h3>
              <p className="text-sm text-[#817780]">
                No PIN is needed. Confirm you are safe to continue normal monitoring, or start help escalation.
              </p>
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={onConfirmSafe}
                className="w-full min-h-[52px] rounded-2xl bg-[#C9DFD1] text-[#234E3A] font-semibold text-sm flex items-center justify-center gap-2 hover:brightness-95 transition-all"
              >
                <ShieldCheck className="w-5 h-5" />
                YES, I'M SAFE
              </button>

              <button
                type="button"
                onClick={startGraceCountdown}
                className="w-full min-h-[52px] rounded-2xl bg-[#F8DDE5] text-[#9F2D37] font-semibold text-sm flex items-center justify-center gap-2 hover:brightness-95 transition-all"
              >
                <AlertTriangle className="w-5 h-5" />
                NO RESPONSE / NEED HELP
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="text-center space-y-3">
              <div className="w-16 h-16 rounded-full bg-[#E85D68]/15 text-[#E85D68] flex items-center justify-center mx-auto font-bold text-2xl tabular-nums">
                {secondsLeft}s
              </div>
              <h3 className="font-display text-2xl font-semibold text-[#514650]">
                Escalation Grace Period
              </h3>
              <p className="text-sm text-[#817780]">
                If you do not cancel before the timer reaches zero, SAKHI will record an unconfirmed safety check and open Emergency SOS.
              </p>
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={onConfirmSafe}
                className="w-full min-h-[52px] rounded-2xl bg-[#514650] text-white font-semibold text-sm hover:opacity-95"
              >
                Cancel Escalation — I'm Safe
              </button>
              <button
                type="button"
                onClick={onNeedHelpNow}
                className="w-full min-h-[52px] rounded-2xl bg-[#E85D68] text-white font-semibold text-sm hover:brightness-95"
              >
                Open SOS Immediately
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
