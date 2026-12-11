import { useEffect, useState } from 'react';
import { SkinkLogo } from './SkinkLogo';

// A skink's run is a side-to-side body wiggle, so the frames tilt it back and forth.
const FRAMES = ['rotate(0deg)', 'rotate(-8deg)', 'rotate(0deg)', 'rotate(8deg)'];

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function ScurryingSkink({
  className = '',
  cycleInterval = 150,
}: {
  className?: string;
  cycleInterval?: number;
}) {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (prefersReducedMotion()) return;
    const interval = setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), cycleInterval);
    return () => clearInterval(interval);
  }, [cycleInterval]);

  return (
    <div
      className={`transition-transform duration-150 ${className}`}
      style={{ transform: FRAMES[frame] }}
    >
      <SkinkLogo className="size-4" />
    </div>
  );
}
