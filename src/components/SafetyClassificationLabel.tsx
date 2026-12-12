import React from 'react';
import { ShieldCheck, AlertTriangle, ShieldAlert } from 'lucide-react';
import type { RouteClassification } from '../types/sakhi';

interface Props {
  classification: RouteClassification;
  score?: number;
}

export const SafetyClassificationLabel: React.FC<Props> = ({ classification, score }) => {
  const config =
    classification === 'GREEN'
      ? {
          icon: ShieldCheck,
          text: 'GREEN · Lower Estimated Risk',
          colorClass: 'text-[#2F7A57]',
        }
      : classification === 'ORANGE'
      ? {
          icon: AlertTriangle,
          text: 'ORANGE · Moderate Estimated Risk',
          colorClass: 'text-[#B45309]',
        }
      : {
          icon: ShieldAlert,
          text: 'RED · Higher Estimated Risk',
          colorClass: 'text-[#C83E4A]',
        };

  const Icon = config.icon;

  return (
    <div className={`inline-flex items-center gap-1.5 text-xs font-semibold ${config.colorClass}`}>
      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>{config.text}</span>
      {typeof score === 'number' && (
        <>
          <span aria-hidden="true" className="text-[#817780] font-normal">·</span>
          <span className="tabular-nums text-[#514650] font-medium">{score}/100</span>
        </>
      )}
    </div>
  );
};
