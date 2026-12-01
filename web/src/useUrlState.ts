import { useCallback, useEffect, useState } from 'react';

/**
 * A piece of screen state kept in the URL query string.
 *
 * Filters that live only in component state cannot be linked to, which is the
 * difference between "look at the incidents page and filter it yourself" and
 * pasting a link that opens exactly what you were looking at. Routing here is
 * hash-based, so the query lives inside the hash: `#/incidents?severity=critical`.
 */
function readHash(): [string, URLSearchParams] {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  return [path ?? '', new URLSearchParams(qs ?? '')];
}

function writeHash(path: string, params: URLSearchParams) {
  const qs = params.toString();
  const next = `#/${path}${qs ? `?${qs}` : ''}`;
  if (next !== window.location.hash) {
    // Replace rather than push: typing in a search box should not fill the
    // back stack with one entry per keystroke.
    history.replaceState(null, '', next);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
}

export function useUrlState<T extends string>(
  key: string,
  fallback: T,
  allowed?: readonly T[],
): [T, (v: T) => void] {
  const read = useCallback((): T => {
    const [, params] = readHash();
    const v = params.get(key) as T | null;
    if (!v) return fallback;
    if (allowed && !allowed.includes(v)) return fallback;
    return v;
  }, [key, fallback, allowed]);

  const [value, setValue] = useState<T>(read);

  useEffect(() => {
    const onHash = () => setValue(read());
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    // A child's effect can rewrite the URL before this listener exists
    // (effects run child-first), so read once after subscribing.
    onHash();
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
    };
  }, [read]);

  const set = useCallback(
    (v: T) => {
      const [path, params] = readHash();
      if (!v || v === fallback) params.delete(key);
      else params.set(key, v);
      writeHash(path, params);
      setValue(v);
    },
    [key, fallback],
  );

  return [value, set];
}

/**
 * Set one query parameter on the current hash route.
 *
 * `push` adds a history entry, so the browser's Back button returns to the
 * previous value — used when a person opens something. `replace` rewrites the
 * current entry — used for keyboard movement and defaults, so walking a list
 * with j/k does not leave one Back step per row.
 */
export function setUrlParam(key: string, value: string, mode: 'push' | 'replace') {
  const [path, params] = readHash();
  if (value) params.set(key, value);
  else params.delete(key);
  const qs = params.toString();
  const next = `#/${path}${qs ? `?${qs}` : ''}`;
  if (next === window.location.hash) return;
  if (mode === 'push') {
    window.location.hash = next.slice(1);
  } else {
    history.replaceState(null, '', next);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
}
