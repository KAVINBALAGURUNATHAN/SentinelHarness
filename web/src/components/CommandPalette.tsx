import { useEffect, useMemo, useRef, useState } from 'react';
import { ROUTES, type RouteId } from '../App';
import type { Harness } from '../useHarness';
import { Dot, type Tone } from './ui';

/**
 * Command palette.
 *
 * Two kinds of command, both backed by something real: jump to a destination,
 * or start one of the supervised scenarios the backend actually offers. There
 * is no fuzzy-search theatre over invented entries — if it is listed, invoking
 * it does something.
 */

interface Cmd {
  id: string;
  label: string;
  hint: string;
  group: 'Go to' | 'Run a supervised agent';
  tone?: Tone;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  h,
  onNavigate,
  onOpenRun,
}: {
  open: boolean;
  onClose: () => void;
  h: Harness;
  onNavigate: (r: RouteId) => void;
  /** Show a run's detail page once the runtime has accepted it. */
  onOpenRun: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const commands = useMemo<Cmd[]>(() => {
    const nav: Cmd[] = ROUTES.map((r) => ({
      id: `nav:${r.id}`,
      label: r.label,
      hint: 'Navigate',
      group: 'Go to',
      run: () => onNavigate(r.id),
    }));
    const runs: Cmd[] = h.scenarios
      .filter((s) => s.available)
      .map((s) => ({
        id: `run:${s.id}`,
        label: s.label,
        hint: s.id,
        group: 'Run a supervised agent',
        tone:
          s.expectedOutcome === 'killed' || s.expectedOutcome === 'escalated'
            ? 'danger'
            : s.expectedOutcome === 'review'
              ? 'warn'
              : 'ok',
        run: () => {
          void h.start(s.id).then((id) => id && onOpenRun(id));
        },
      }));
    return [...nav, ...runs];
  }, [h.scenarios, h.start, onNavigate, onOpenRun]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) =>
      `${c.label} ${c.hint} ${c.group}`.toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      // Focus after paint so the dialog is in the tree first.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => setActive(0), [query]);

  // Keep the highlighted row in view when arrowing past the fold.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const choose = (cmd?: Cmd) => {
    if (!cmd) return;
    cmd.run();
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(results[active]);
    } else if (e.key === 'Escape') {
      onClose();
    }
  };

  let lastGroup = '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[12vh]"
      onMouseDown={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-[560px] overflow-hidden rounded-md border border-line-strong bg-panel"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="border-b border-line px-4">
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a screen, or start a supervised run"
            aria-label="Command"
            className="h-12 w-full bg-transparent text-[14px] text-fg placeholder:text-fg-3 focus:outline-none"
          />
        </div>

        <div ref={listRef} className="max-h-[46vh] overflow-y-auto p-2" role="listbox">
          {results.length === 0 && (
            <p className="px-3 py-6 text-center text-[13.5px] text-fg-3">
              Nothing matches “{query}”. Try a screen name, or a scenario id like{' '}
              <span className="mono">sim_mcp</span>.
            </p>
          )}

          {results.map((cmd, i) => {
            const header = cmd.group !== lastGroup ? cmd.group : null;
            lastGroup = cmd.group;
            return (
              <div key={cmd.id}>
                {header && (
                  <p className="px-2 pb-1 pt-2 text-[12px] font-medium text-fg-3">
                    {header}
                  </p>
                )}
                <button
                  data-active={i === active}
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(cmd)}
                  className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left transition-colors ${
                    i === active ? 'bg-white/[0.06]' : ''
                  }`}
                >
                  {cmd.tone ? (
                    <Dot tone={cmd.tone} />
                  ) : (
                    <span className="h-1.5 w-1.5" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg">
                    {cmd.label}
                  </span>
                  <span className={`shrink-0 text-fg-3 ${cmd.group === 'Go to' ? 'text-[12.5px]' : 'mono text-[12px]'}`}>{cmd.hint}</span>
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-[12px] text-fg-3">
          <span>
            <kbd className="mono">↑↓</kbd> navigate
          </span>
          <span>
            <kbd className="mono">⏎</kbd> select
          </span>
          <span>
            <kbd className="mono">esc</kbd> close
          </span>
          <span className="ml-auto tnum">{results.length}</span>
        </div>
      </div>
    </div>
  );
}
