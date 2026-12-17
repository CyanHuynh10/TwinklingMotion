import { AlertTriangle, CheckCircle2, Info, Loader2, WifiOff } from 'lucide-react';

const VARIANT_CONFIG = {
  ok: {
    icon: CheckCircle2,
    className: 'status-badge--ok',
  },
  degraded: {
    icon: AlertTriangle,
    className: 'status-badge--degraded',
  },
  unreachable: {
    icon: WifiOff,
    className: 'status-badge--unreachable',
  },
  loading: {
    icon: Loader2,
    className: 'status-badge--loading',
  },
  neutral: {
    icon: Info,
    className: 'status-badge--neutral',
  },
};

export function StatusBadge({ variant = 'neutral', label }) {
  const config = VARIANT_CONFIG[variant] ?? VARIANT_CONFIG.neutral;
  const Icon = config.icon;

  return (
    <span className={`status-badge ${config.className}`} role="status" aria-live="polite">
      <Icon size={15} strokeWidth={2.5} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
