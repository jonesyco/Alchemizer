const PATHS = {
  convert: 'M4 7h13l-3-3M20 17H7l3 3',
  pdf: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6',
  jobs: 'M4 6h16M4 12h16M4 18h10',
  history: 'M12 7v5l3 2M3.5 12a8.5 8.5 0 1 0 2.5-6M3 4v4h4',
  formats: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  add: 'M12 5v14M5 12h14',
  folder: 'M3 6h6l2 2h10v11H3z',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 5l12 7-12 7z',
  x: 'M6 6l12 12M18 6L6 18',
  retry: 'M4 4v6h6M20 20v-6h-6M5.5 15a7 7 0 0 0 12.6 2M18.5 9A7 7 0 0 0 5.9 7',
  open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, label }: { name: IconName; size?: number; label?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** App mark: the flask from resources/icon.svg, lead turning into gold. */
export function Mark() {
  const flask = 'M28.6 12.5 V26.2 L16.4 46.4 Q15 49.2 18.2 49.2 H45.8 Q49 49.2 47.6 46.4 L35.4 26.2 V12.5';
  return (
    <svg className="rail-mark" viewBox="0 0 64 64" role="img" aria-label="Alchemizer">
      <defs>
        <linearGradient id="mark-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2b4a9c" />
          <stop offset="1" stopColor="#162457" />
        </linearGradient>
        <linearGradient id="mark-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="1" stopColor="#e9a822" />
        </linearGradient>
        <clipPath id="mark-inside">
          <path d={`${flask} Z`} />
        </clipPath>
      </defs>
      <rect width="64" height="64" rx="14" fill="url(#mark-bg)" />
      <g transform="translate(0 2.6)">
        <g clipPath="url(#mark-inside)">
          <path fill="url(#mark-gold)" d="M10 40.5 C14 40.5 14.5 39.6 15.5 39.6 S17.5 41.6 18.8 41.6 S21 37.4 22.4 37.4 S24.6 43.4 26 43.4 S28.2 35.6 29.6 35.6 S31.8 44.6 33.2 44.6 S35.4 36.4 36.8 36.4 S39 43 40.4 43 S42.6 38.6 44 38.6 S46.2 41.2 47.6 41.2 S50 40.5 54 40.5 V56 H10 Z" />
          <rect x="22.6" y="41.4" width="5.6" height="5.6" rx="0.8" fill="#5d6b8a" transform="rotate(-14 25.4 44.2)" />
        </g>
        <path d={flask} fill="none" stroke="url(#mark-gold)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        <path d="M25.5 12 H38.5" stroke="url(#mark-gold)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="32.6" cy="31.2" r="2.5" fill="none" stroke="#ffe08a" strokeWidth="1.7" />
        <circle cx="32" cy="20.6" r="1.15" fill="#ffe08a" />
      </g>
      <path d="M32 3.2 L33.6 7.2 L37.6 8.8 L33.6 10.4 L32 14.4 L30.4 10.4 L26.4 8.8 L30.4 7.2 Z" fill="#ffe08a" />
    </svg>
  );
}
