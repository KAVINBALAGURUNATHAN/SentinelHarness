import { Fragment, type ReactNode } from 'react';
import type { RunStatus, Severity } from '../types';

/**
 * Design-system primitives.
 *
 * Rules this file enforces so the pages can't drift:
 *  - one radius (--radius-md), one border colour, no shadows
 *  - colour only ever encodes system state
 *  - a single small-caps label style, used sparingly
 */

/* ------------------------------------------------------------------ tone --- */

export type Tone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

export const TONE_FG: Record<Tone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-info',
  neutral: 'text-fg-2',
};

const TONE_BG: Record<Tone, string> = {
  ok: 'bg-ok-dim text-ok',
  warn: 'bg-warn-dim text-warn',
  danger: 'bg-danger-dim text-danger',
  info: 'bg-info-dim text-info',
  neutral: 'bg-raised text-fg-2',
};

/** Soft-halo dots, defined in index.css so the shadow stays consistent. */
const TONE_DOT: Record<Tone, string> = {
  ok: 'dot dot-ok',
  warn: 'dot dot-warn',
  danger: 'dot dot-danger',
  info: 'dot dot-info',
  neutral: 'dot dot-neutral',
};

/** Status -> tone. Healed is a success, so it is green, not a third colour. */
export const STATUS_TONE: Record<RunStatus, Tone> = {
  running: 'info',
  healthy: 'ok',
  healed: 'ok',
  isolated: 'warn',
  escalated: 'warn',
  killed: 'danger',
  // Blocked and paused. Amber, not red: nothing bad happened, but a person
  // has to decide before anything irreversible does.
  review: 'warn',
  cleared: 'ok',
};

export const STATUS_LABEL: Record<RunStatus, string> = {
  running: 'Running',
  healthy: 'Healthy',
  healed: 'Self-healed',
  isolated: 'Isolated',
  escalated: 'Escalated',
  killed: 'Killed',
  // Kept short so it fits a table cell on one line; the run view spells out
  // "Awaiting human review" in full where there's room for it.
  review: 'Awaiting review',
  cleared: 'Cleared by human',
};

export const SEVERITY_TONE: Record<Severity, Tone> = {
  ok: 'ok',
  warning: 'warn',
  isolate: 'warn',
  kill: 'danger',
};

/* ------------------------------------------------------- status indicator --- */

export function StatusIndicator({
  status,
  withLabel = true,
}: {
  status: RunStatus;
  withLabel?: boolean;
}) {
  const tone = STATUS_TONE[status];
  return (
    <span className={`inline-flex items-center gap-2 ${TONE_FG[tone]}`}>
      <span
        className={`h-1.5 w-1.5 ${TONE_DOT[tone]} ${status === 'running' ? 'live' : ''}`}
        aria-hidden
      />
      {withLabel && (
        <span className="whitespace-nowrap text-[12px] font-medium">
          {STATUS_LABEL[status]}
        </span>
      )}
    </span>
  );
}

export function Dot({ tone, live }: { tone: Tone; live?: boolean }) {
  return (
    <span
      className={`inline-block h-1.5 w-1.5 ${TONE_DOT[tone]} ${live ? 'live' : ''}`}
      aria-hidden
    />
  );
}

/* ------------------------------------------------------------------ badge --- */

export function Badge({
  tone = 'neutral',
  children,
  mono,
}: {
  tone?: Tone;
  children: ReactNode;
  mono?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium leading-5 ring-1 ring-inset ring-current/20 ${TONE_BG[tone]} ${
        mono ? 'mono' : ''
      }`}
    >
      {children}
    </span>
  );
}

/**
 * Pill carrying a code identifier plus its state dot. Used for the tool
 * surface, where the name is the content and the dot is the verdict.
 */
export function TokenBadge({
  tone,
  children,
  struck,
}: {
  tone: Tone;
  children: ReactNode;
  struck?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2 rounded-md border border-line bg-raised px-2.5 py-1">
      <Dot tone={tone} />
      <span
        className={`mono text-[11.5px] ${
          struck ? 'text-fg-3 line-through decoration-danger/50' : 'text-fg-2'
        }`}
      >
        {children}
      </span>
    </span>
  );
}

/* ----------------------------------------------------------------- button --- */

export function Button({
  children,
  onClick,
  variant = 'default',
  size = 'md',
  disabled,
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'ghost';
  size?: 'sm' | 'md';
  disabled?: boolean;
  title?: string;
}) {
  const base =
    'inline-flex items-center justify-center gap-1.5 rounded-md border font-medium transition-all active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40 disabled:active:translate-y-0';
  const variants = {
    default:
      'border-line-strong bg-raised text-fg-2 hover:border-fg-3/60 hover:bg-overlay hover:text-fg disabled:hover:border-line-strong disabled:hover:bg-raised',
    primary:
      'border-info/40 bg-info/10 text-info hover:border-info/70 hover:bg-info/18 disabled:hover:bg-info/10',
    ghost: 'border-transparent text-fg-2 hover:bg-raised hover:text-fg',
  };
  const sizes = { sm: 'h-7 px-2.5 text-[12px]', md: 'h-8 px-3 text-[12.5px]' };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`${base} ${variants[variant]} ${sizes[size]}`}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ label --- */

/** The one small-caps style in the system. Used for section labels only. */
export function Label({ children }: { children: ReactNode }) {
  return (
    <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-fg-3">
      {children}
    </span>
  );
}

/* ---------------------------------------------------------------- section --- */

export function Section({
  title,
  action,
  children,
  flush,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  /** Remove body padding — for tables that supply their own. */
  flush?: boolean;
}) {
  return (
    <section className="rounded-lg border border-line bg-panel">
      {title && (
        <header className="flex h-11 items-center justify-between gap-3 border-b border-line px-4">
          <h2 className="text-[13px] font-semibold tracking-tight text-fg">{title}</h2>
          {action}
        </header>
      )}
      <div className={flush ? '' : 'p-4'}>{children}</div>
    </section>
  );
}

/* ------------------------------------------------------------ metric strip --- */

/**
 * KPI row. Numbers are sized for scanning, not for spectacle — the run below
 * is still the subject of the page.
 */
export function MetricStrip({
  items,
}: {
  items: { label: string; value: number | string; tone?: Tone; hint?: string }[];
}) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((m) => (
        <div
          key={m.label}
          className="rounded-lg border border-line bg-panel px-4 py-3"
        >
          <div className="flex items-center gap-2">
            <Dot tone={m.tone ?? 'neutral'} />
            <span className="text-[11.5px] font-medium text-fg-3">{m.label}</span>
          </div>
          <div
            className={`tnum mt-1.5 text-[24px] font-semibold leading-none tracking-tight ${
              m.tone ? TONE_FG[m.tone] : 'text-fg'
            }`}
          >
            {m.value}
          </div>
          {m.hint && <div className="mt-1 text-[11.5px] text-fg-3">{m.hint}</div>}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------- data table --- */

export interface Column<T> {
  key: string;
  header: ReactNode;
  /** Tailwind width class, e.g. 'w-32'. */
  width?: string;
  align?: 'left' | 'right';
  cell: (row: T) => ReactNode;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  activeKey,
  expanded,
  onToggle,
  renderExpanded,
  empty,
  minWidth = 'min-w-[520px]',
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  activeKey?: string | null;
  /** Set of expanded row keys, when the table supports inline detail. */
  expanded?: Set<string>;
  onToggle?: (key: string) => void;
  renderExpanded?: (row: T) => ReactNode;
  empty?: ReactNode;
  /**
   * Horizontal floor before the table scrolls inside its container. The default
   * suits a full-width table; a narrow split pane must lower it or its last
   * column is clipped rather than merely tight.
   */
  minWidth?: string;
}) {
  if (!rows.length && empty) return <>{empty}</>;

  const interactive = !!onRowClick || !!onToggle;

  return (
    <div className="w-full overflow-x-auto">
      <table className={`w-full ${minWidth} border-collapse text-[12.5px]`}>
        <thead>
          <tr className="border-b border-line">
            {columns.map((c) => (
              <th
                key={c.key}
                className={`whitespace-nowrap px-4 py-2.5 text-[11px] font-medium tracking-wide text-fg-3 ${
                  c.align === 'right' ? 'text-right' : 'text-left'
                } ${c.width ?? ''}`}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = rowKey(row);
            const isOpen = expanded?.has(key);
            const isActive = activeKey === key;
            return (
              <Fragment key={key}>
                <tr
                  onClick={
                    interactive
                      ? () => (onToggle ? onToggle(key) : onRowClick?.(row))
                      : undefined
                  }
                  className={`border-b border-line/60 transition-colors ${
                    interactive ? 'cursor-pointer hover:bg-white/[0.035]' : ''
                  } ${isActive ? 'bg-white/[0.05]' : ''}`}
                >
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={`px-4 py-3 align-middle ${
                        c.align === 'right' ? 'text-right' : 'text-left'
                      }`}
                    >
                      {c.cell(row)}
                    </td>
                  ))}
                </tr>
                {isOpen && renderExpanded && (
                  <tr className="border-b border-line/70 bg-canvas">
                    <td colSpan={columns.length} className="px-4 py-3">
                      {renderExpanded(row)}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ----------------------------------------------------------- detail panel --- */

/** Key/value detail rows. The default way to show structured evidence. */
export function DetailPanel({
  items,
}: {
  items: { label: string; value: ReactNode }[];
}) {
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[140px_minmax(0,1fr)]">
      {items.map((i, n) => (
        <div key={n} className="contents">
          <dt className="text-[12px] text-fg-3">{i.label}</dt>
          <dd className="min-w-0 text-[12.5px] text-fg-2">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ------------------------------------------------------------ empty state --- */

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="px-4 py-8 text-center">
      <p className="text-[13px] text-fg-2">{title}</p>
      {hint && <p className="mt-1 text-[12.5px] text-fg-3">{hint}</p>}
    </div>
  );
}

/* -------------------------------------------------------------- json view --- */

/** Raw data is opt-in, never the default presentation. */
export function RawJson({ value }: { value: unknown }) {
  return (
    <pre className="mono max-h-80 overflow-auto rounded-md border border-line bg-canvas p-3 text-[11.5px] leading-relaxed text-fg-2">
      {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}

/* ----------------------------------------------------------------- format --- */

export function ms(n: number | undefined | null) {
  if (n == null) return '—';
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${n} ms`;
}

export function clockTime(ts: number) {
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function shortId(id: string) {
  return id.slice(0, 8);
}

/* -------------------------------------------------------- compact metrics --- */

export interface CompactMetric {
  label: string;
  /** Null renders an em-dash: the number is genuinely unavailable, not zero. */
  value: number | string | null;
  tone?: Tone;
  hint?: string;
}

/**
 * A hairline-separated metrics bar.
 *
 * Deliberately not the four-up card grid: six numbers as six bordered cards is
 * the most template-looking element a console can open with, and it wastes the
 * vertical space the live stream below it needs. One grid, one hairline, no
 * per-cell chrome.
 */
export function CompactMetrics({ items }: { items: CompactMetric[] }) {
  // Track count follows the item count. A fixed six-column grid left two dead
  // cells whenever a screen had four metrics — the empty space the design
  // brief specifically calls out.
  const cols =
    {
      2: 'lg:grid-cols-2',
      3: 'lg:grid-cols-3',
      4: 'lg:grid-cols-4',
      5: 'lg:grid-cols-5',
      6: 'lg:grid-cols-6',
    }[Math.min(6, Math.max(2, items.length))] ?? 'lg:grid-cols-4';
  return (
    <div
      className={`grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-3 ${cols}`}
    >
      {items.map((m) => (
        <div key={m.label} className="bg-panel px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            {m.tone && <Dot tone={m.tone} />}
            <span className="truncate text-[11px] font-medium text-fg-3">{m.label}</span>
          </div>
          <div
            className={`tnum mt-1 text-[19px] font-semibold leading-none tracking-tight ${
              m.tone ? TONE_FG[m.tone] : 'text-fg'
            }`}
          >
            {m.value ?? <span className="text-fg-3">—</span>}
          </div>
          {m.hint && (
            <p className="mt-1 truncate text-[10.5px] text-fg-3" title={m.hint}>
              {m.hint}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
