import React, { useRef, useState } from 'react';

/**
 * Spotlight card — adapted from React Bits (`Spotlight Card`, MIT).
 *
 * Changes from the upstream component, all so it belongs to this console
 * rather than to a landing page:
 *
 *  - `rounded-3xl` → the 6px radius the rest of the surfaces use.
 *  - `border-neutral-800 bg-neutral-900` → the panel tokens, so it stays
 *    correct if the palette moves.
 *  - `p-8` → `p-3`; these hold one number, not a marketing paragraph.
 *  - The highlight is white at 6% rather than a saturated brand colour. A
 *    violet radial wash is the single most recognisable generated-UI tell, and
 *    colour in this product means severity — spending it on a hover effect
 *    would make the palette lie.
 *  - Honours `prefers-reduced-motion`: the highlight simply never appears.
 */

interface Position {
  x: number;
  y: number;
}

export function SpotlightCard({
  children,
  className = '',
  spotlightColor = 'rgba(255, 255, 255, 0.06)',
}: React.PropsWithChildren<{
  className?: string;
  spotlightColor?: string;
}>) {
  const divRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position>({ x: 0, y: 0 });
  const [opacity, setOpacity] = useState(0);

  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const onMouseMove: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (!divRef.current || reduced) return;
    const rect = divRef.current.getBoundingClientRect();
    setPosition({ x: e.clientX - rect.left, y: e.clientY - rect.top });
  };

  return (
    <div
      ref={divRef}
      onMouseMove={onMouseMove}
      onMouseEnter={() => !reduced && setOpacity(1)}
      onMouseLeave={() => setOpacity(0)}
      className={`surface relative overflow-hidden ${className}`}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 transition-opacity duration-300 ease-out"
        style={{
          opacity,
          background: `radial-gradient(240px circle at ${position.x}px ${position.y}px, ${spotlightColor}, transparent 70%)`,
        }}
      />
      <div className="relative">{children}</div>
    </div>
  );
}
