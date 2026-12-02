import { Fragment, type ReactNode } from 'react';
import type { RunStatus, Severity } from '../types';

/**
 * Design-system primitives.
 *
 * Rules this file enforces so the pages can't drift:
 *  - one radius (6px), one hairline border colour, no shadows
 *  - colour only ever encodes system state, and is carried by a dot or a
 *    low-alpha tinted badge; text and numbers stay neutral
 *  - sentence case everywhere; no tracked-out uppercase labels
 *  - mono only for identifiers (run ids, tool and rule names, JSON)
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

/** Flat state dots, defined in index.css. */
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
  // A low-alpha tinted pill with a glyph: the glyph carries the state for
  // anyone who cannot tell the tints apart, the word stays readable.
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-px text-[12px] font-medium leading-[18px] ${TONE_PILL[tone]}`}
      title={STATUS_LABEL[status]}
    >
      <StatusGlyph status={status} />
      {withLabel && <span>{STATUS_LABEL[status]}</span>}
    </span>
  );
}

const TONE_PILL: Record<Tone, string> = {
  ok: 'border-ok/25 bg-ok-dim text-ok',
  warn: 'border-warn/25 bg-warn-dim text-warn',
  danger: 'border-danger/25 bg-danger-dim text-danger',
  info: 'border-info/25 bg-info-dim text-info',
  neutral: 'border-line-strong bg-raised text-fg-2',
};

function StatusGlyph({ status }: { status: RunStatus }) {
  const common = {
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (status) {
    case 'running':
      return (
        <svg {...common} className="live h-3 w-3 shrink-0">
          <circle cx="8" cy="8" r="5.5" strokeDasharray="26" strokeDashoffset="8" />
        </svg>
      );
    case 'healthy':
    case 'healed':
    case 'cleared':
      return (
        <svg {...common} className="h-3 w-3 shrink-0">
          <circle cx="8" cy="8" r="6" />
          <path d="M5.5 8l2 2 3.5-3.5" />
        </svg>
      );
    case 'killed':
      return (
        <svg {...common} className="h-3 w-3 shrink-0">
          <circle cx="8" cy="8" r="6" />
          <path d="M6 6l4 4M10 6l-4 4" />
        </svg>
      );
    case 'review':
      return (
        <svg {...common} className="h-3 w-3 shrink-0">
          <circle cx="8" cy="8" r="6" />
          <path d="M8 5v3l2 1.5" />
        </svg>
      );
    default: // escalated, isolated
      return (
        <svg {...common} className="h-3 w-3 shrink-0">
          <path d="M8 2.5l6 10.5H2z" />
          <path d="M8 6.5v2.5" />
          <path d="M8 11h.01" />
        </svg>
      );
  }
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

/**
 * State label.
 *
 * Default: a small state dot beside the word in neutral text. The dot carries
 * the state, the word stays readable. `solid` renders a subdued tinted badge
 * (low-alpha fill, muted tone text, case as given) for places a verdict must
 * survive being scanned out of context, such as an event stream's action
 * column.
 */
export function Badge({
  tone = 'neutral',
  children,
  mono,
  solid,
}: {
  tone?: Tone;
  children: ReactNode;
  mono?: boolean;
  solid?: boolean;
}) {
  if (solid) {
    return (
      <span
        className={`inline-flex h-5 items-center whitespace-nowrap rounded-sm px-1.5 text-[12px] font-medium leading-none ${TONE_BG[tone]} ${
          mono ? 'mono' : ''
        }`}
      >
        {children}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] text-fg-2 ${
        mono ? 'mono' : ''
      }`}
    >
      {tone !== 'neutral' && (
        <span className={`h-1.5 w-1.5 ${TONE_DOT[tone]}`} aria-hidden />
      )}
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
    <span className="inline-flex items-center gap-2 rounded-md border border-line bg-raised px-2 py-0.5">
      <Dot tone={tone} />
      <span
        className={`mono text-[12.5px] ${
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
  testId,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'ghost';
  size?: 'sm' | 'md';
  disabled?: boolean;
  title?: string;
  testId?: string;
}) {
  // Sentence case, quiet surface. `primary` is reserved for the single
  // committing action on a screen (saving policy, resolving a review), so a
  // filled blue button always means "this changes state".
  const base =
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';
  const variants = {
    default:
      'border-line-strong bg-raised text-fg-2 hover:bg-overlay hover:text-fg disabled:hover:bg-raised',
    primary:
      'border-info-solid bg-info-solid text-white hover:brightness-110 disabled:hover:brightness-100',
    ghost:
      'border-transparent text-fg-2 hover:bg-white/[0.04] hover:text-fg',
  };
  const sizes = { sm: 'h-7 px-2.5 text-[13px]', md: 'h-8 px-3 text-[13px]' };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      data-testid={testId}
      className={`${base} ${variants[variant]} ${sizes[size]}`}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ label --- */

/** Muted micro-label, sentence case. For field and group labels. */
export function Label({ children }: { children: ReactNode }) {
  return (
    <span className="text-[12px] font-medium text-fg-3">
      {children}
    </span>
  );
}

/* ------------------------------------------------------------ page header --- */

/**
 * Title and one plain sentence saying what the page is for. Body-adjacent
 * size: hierarchy comes from weight, not scale.
 */
export function PageHeader({
  title,
  description,
  aside,
}: {
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
      <div className="min-w-0">
        <h1 className="text-[15px] font-semibold text-fg">{title}</h1>
        {description && (
          <p className="mt-0.5 max-w-[90ch] text-[13.5px] text-fg-3">{description}</p>
        )}
      </div>
      {aside && <div className="text-[13px] text-fg-3">{aside}</div>}
    </header>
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
    <section className="surface">
      {title && (
        <header className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-2">
          <h2 className="flex items-center gap-2 text-[14px] font-medium text-fg">
            {title}
          </h2>
          {action && <div className="flex items-center gap-2">{action}</div>}
        </header>
      )}
      <div className={flush ? '' : 'p-4'}>{children}</div>
    </section>
  );
}

/* ------------------------------------------------------------ header stats --- */

/**
 * Counters that belong to a table, rendered inside its header rather than
 * floating above it as cards. Keeping them here means the table and the
 * numbers describing it cannot disagree about scope.
 */
export function HeaderStats({
  items,
}: {
  items: { label: string; value: number | string | null; tone?: Tone }[];
}) {
  return (
    <div className="flex items-center gap-x-4">
      {items.map((m) => (
        <span key={m.label} className="flex items-center gap-1.5">
          {m.tone && <Dot tone={m.tone} />}
          <span className="tnum text-[13px] font-medium text-fg">
            {m.value ?? '—'}
          </span>
          <span className="text-[12px] text-fg-3">{m.label}</span>
        </span>
      ))}
    </div>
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
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line lg:grid-cols-4">
      {items.map((m) => (
        <div key={m.label} className="bg-panel px-4 py-3">
          <div className="flex items-center gap-2">
            {m.tone && <Dot tone={m.tone} />}
            <span className="text-[13px] text-fg-3">{m.label}</span>
          </div>
          <div className="tnum mt-1 text-[22px] font-medium leading-tight tracking-tight text-fg">
            {m.value}
          </div>
          {m.hint && <div className="mt-0.5 text-[12px] text-fg-3">{m.hint}</div>}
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
  rowTone,
  testId,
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
  /**
   * Optional severity rail per row — a 2px inset indicator rather than a
   * coloured capsule in a cell. Returns undefined for rows that carry no state.
   */
  rowTone?: (row: T) => Tone | undefined;
  /** Prefix for per-row test ids: `${testId}-row-${rowKey(row)}`. */
  testId?: string;
}) {
  if (!rows.length && empty) return <>{empty}</>;

  const interactive = !!onRowClick || !!onToggle;

  return (
    <div className="w-full overflow-x-auto">
      <table className={`w-full ${minWidth} border-collapse text-[13.5px]`}>
        {/* Sticky so the column meaning survives a long scroll — the audit log
            runs to well over a thousand rows. */}
        <thead className="sticky top-0 z-10 bg-panel">
          <tr className="border-b border-line">
            {columns.map((c) => (
              <th
                key={c.key}
                className={`whitespace-nowrap px-4 py-2 text-[12px] font-medium text-fg-3 ${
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
                  data-testid={testId ? `${testId}-row-${key}` : undefined}
                  data-row-key={key}
                  onClick={
                    interactive
                      ? () => (onToggle ? onToggle(key) : onRowClick?.(row))
                      : undefined
                  }
                  className={`row-hover border-b border-line/50 ${
                    interactive ? 'cursor-pointer' : ''
                  } ${isActive ? 'bg-white/[0.04]' : ''} ${
                    rowTone?.(row) ? `rail ${TONE_FG[rowTone(row)!]}` : ''
                  }`}
                >
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={`px-4 py-2 align-middle ${
                        c.align === 'right' ? 'text-right' : 'text-left'
                      }`}
                    >
                      {c.cell(row)}
                    </td>
                  ))}
                </tr>
                {isOpen && renderExpanded && (
                  <tr
                    data-testid={testId ? `${testId}-detail-${key}` : undefined}
                    className="border-b border-line/60 bg-canvas"
                  >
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
          <dt className="text-[13px] text-fg-3">{i.label}</dt>
          <dd className="min-w-0 text-[13.5px] text-fg-2">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ------------------------------------------------------------ empty state --- */

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="px-4 py-8 text-center">
      <p className="text-[14px] text-fg-2">{title}</p>
      {hint && <p className="mt-1 text-[13.5px] text-fg-3">{hint}</p>}
    </div>
  );
}

/* -------------------------------------------------------------- json view --- */

/** Raw data is opt-in, never the default presentation. */
export function RawJson({ value }: { value: unknown }) {
  return (
    <pre className="mono max-h-80 overflow-auto rounded-md border border-line bg-canvas p-3 text-[12.5px] leading-relaxed text-fg-2">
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
        <div key={m.label} className="bg-panel px-4 py-3">
          <div className="flex items-center gap-1.5">
            {m.tone && <Dot tone={m.tone} />}
            <span className="truncate text-[13px] text-fg-3">{m.label}</span>
          </div>
          <div className="tnum mt-1 text-[20px] font-medium leading-tight tracking-tight text-fg">
            {m.value ?? <span className="text-fg-3">—</span>}
          </div>
          {m.hint && (
            <p className="mt-0.5 truncate text-[12px] text-fg-3" title={m.hint}>
              {m.hint}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------------- inputs --- */

/**
 * Docked filter toolbar.
 *
 * Sits flush under a section header and shares its border, so filters read as
 * belonging to the table rather than floating above it. Controls are 26px so a
 * full row of them costs one line of vertical space.
 */
export function Toolbar({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
      {children}
    </div>
  );
}

const CONTROL =
  'h-7 rounded-md border border-line bg-raised px-2 text-[13px] text-fg-2 transition-colors hover:border-line-strong focus:border-line-strong focus:outline-none focus-visible:ring-1 focus-visible:ring-info';

export function SearchInput({
  value,
  onChange,
  placeholder,
  label,
  className = 'w-52',
  testId,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label: string;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <svg
        viewBox="0 0 16 16"
        className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-fg-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden
      >
        <circle cx="7" cy="7" r="4.25" />
        <path d="M10.2 10.2 14 14" strokeLinecap="round" />
      </svg>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        data-testid={testId}
        className={`${CONTROL} w-full pl-7 placeholder:text-fg-3`}
      />
    </div>
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  label,
  testId,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  testId?: string;
}) {
  return (
    <label className="flex items-center gap-1.5">
      <span className="text-[12px] text-fg-3">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        aria-label={label}
        data-testid={testId}
        className={`${CONTROL} cursor-pointer pr-1`}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Segmented control. One choice from a small set, no dropdown affordance. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  testId,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  testId?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-7 items-center rounded-md border border-line bg-raised p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          data-testid={testId ? `${testId}-${o.value}` : undefined}
          className={`h-full rounded-sm px-2 text-[13px] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-info ${
            value === o.value
              ? 'bg-overlay text-fg'
              : 'text-fg-3 hover:text-fg-2'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Pushes the controls after it to the right of a toolbar. */
export function ToolbarSpacer() {
  return <span className="flex-1" aria-hidden />;
}

/**
 * Relative age, falling back to a date once it stops being useful.
 *
 * A bare clock time is misleading in any table spanning more than a day: rows
 * sort correctly by timestamp but read as out of order, because 16:21 sits
 * above 23:22 from the previous evening.
 */
export function relTime(ts: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
