// The skink from the app icon (images/icon.svg), without its green tile, in
// the current text color, so it reads in light and dark themes alike.
export function SkinkLogo({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="140 250 700 700"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="Skink"
      data-testid="skink-logo"
    >
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M 640 560 C 740 600 800 660 790 740" strokeWidth="64" />
        <path d="M 790 740 C 782 800 730 840 660 846" strokeWidth="40" />
        <path d="M 660 846 C 620 848 590 838 570 822" strokeWidth="20" />
        <path d="M 400 470 L 350 370 L 300 352" strokeWidth="34" />
        <path d="M 380 545 L 330 640 L 282 664" strokeWidth="34" />
        <path d="M 600 515 L 670 420 L 722 410" strokeWidth="34" />
        <path d="M 590 575 L 640 670 L 694 690" strokeWidth="34" />
      </g>
      <g fill="currentColor">
        <ellipse cx="480" cy="515" rx="200" ry="74" transform="rotate(10 480 515)" />
        <ellipse cx="250" cy="470" rx="92" ry="62" transform="rotate(12 250 470)" />
      </g>
    </svg>
  );
}
