import { useInView, useMotionValue, useSpring } from 'motion/react';
import { useCallback, useEffect, useRef } from 'react';

/**
 * Animated counter — adapted from React Bits (`Count Up`, MIT).
 *
 * Two changes, both because this is a console rather than a landing page:
 *
 *  - Honours `prefers-reduced-motion` by writing the value immediately. An
 *    operator who has asked the OS to stop animating should not have to wait
 *    for a number to settle before they can read it.
 *  - Animates deltas, not the mount. Upstream springs from 0 to the value on
 *    first paint, which measured at ~4s of visibly wrong numbers — 102 shown
 *    while the store held 574. On a supervision console that is not a
 *    flourish, it is a false reading. The first paint is now the true value
 *    and only subsequent changes animate, which is also the moment worth
 *    noticing: these counters are fed by the live event stream.
 */

export function CountUp({
  to,
  from = 0,
  duration = 0.7,
  className = '',
  separator = ',',
}: {
  to: number;
  from?: number;
  duration?: number;
  className?: string;
  separator?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  // Seed at the target so the first paint is correct; `from` is honoured only
  // when a caller explicitly wants an intro sweep.
  const motionValue = useMotionValue(from || to);
  const isInView = useInView(ref, { once: true, margin: '0px' });
  const mounted = useRef(false);

  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const springValue = useSpring(motionValue, {
    damping: 20 + 40 * (1 / duration),
    stiffness: 100 * (1 / duration),
  });

  const format = useCallback(
    (v: number) => {
      const s = Intl.NumberFormat('en-US', {
        useGrouping: !!separator,
        maximumFractionDigits: 0,
      }).format(v);
      return separator === ',' ? s : s.replace(/,/g, separator);
    },
    [separator],
  );

  // First paint, reduced motion, or off-screen: write the real number outright.
  useEffect(() => {
    if (!ref.current) return;
    if (reduced || !isInView || !mounted.current) {
      ref.current.textContent = format(to);
      motionValue.jump(to);
    }
  }, [reduced, isInView, to, format, motionValue]);

  useEffect(() => {
    if (reduced || !isInView) return;
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    motionValue.set(to);
  }, [isInView, to, motionValue, reduced]);

  useEffect(() => {
    if (reduced) return;
    const unsubscribe = springValue.on('change', (latest: number) => {
      if (ref.current) ref.current.textContent = format(Math.round(latest));
    });
    return () => unsubscribe();
  }, [springValue, format, reduced]);

  return <span className={className} ref={ref} />;
}
