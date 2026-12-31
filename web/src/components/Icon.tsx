const PATHS = {
  check: 'M4 10.5l4 4 8-9',
  lock: 'M6.5 9V6.500a3.500 3.500 0 017 0V9M4.500 9h11v8h-11z',
  cross: 'M5 5l10 10M15 5L5 15',
  dash: 'M5 10h10',
  flag: 'M5 17V3.5h9.5L12.5 7l2 3.5H5',
  clock: 'M10 17a7 7 0 100-14 7 7 0 000 14zM10 6v4l2.8 1.8',
  sun: 'M10 13.2a3.2 3.2 0 100-6.4 3.2 3.2 0 000 6.4zM10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M15.7 4.3l-1.4 1.4M5.7 14.3l-1.4 1.4',
  moon: 'M16 12.2A6.5 6.5 0 017.8 4a6.5 6.5 0 108.2 8.2z',
  grid: 'M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z',
  previous: 'M12.5 4.5L7 10l5.5 5.5',
  next: 'M7.5 4.5L13 10l-5.5 5.5',
  up: 'M4.5 12.5L10 7l5.5 5.5',
  down: 'M4.5 7.5L10 13l5.5-5.5',
  alert: 'M10 3L2.5 16.5h15zM10 8.5v3.5M10 14.2v.1',
  menu: 'M3 6h14M3 10h14M3 14h14',
  plus: 'M10 4v12M4 10h12',
  external: 'M11 4h5v5M16 4l-7 7M14 12v4H4V6h4',
  grip: 'M7 5v.1M13 5v.1M7 10v.1M13 10v.1M7 15v.1M13 15v.1',
  arrow: 'M4 10h12M11 5l5 5-5 5',
  'arrow-back': 'M16 10H4M9 5l-5 5 5 5',
  sparkle: 'M8 3l1.6 4.4L14 9l-4.4 1.6L8 15l-1.6-4.4L2 9l4.4-1.6zM15 2.5v3M13.5 4h3M15 13.5v3M13.5 15h3',
  star: 'M10 2.5l2.3 4.8 5.2.7-3.8 3.6.9 5.2-4.6-2.5-4.6 2.5.9-5.2L2.500 8l5.2-.7z',
  chat: 'M3 4.5h10v7H8l-3 2.500v-2.500H3zM15 8h2v6.500h-1.500V17l-3-2.500H9',
  resume: 'M3.5 10a6.500 6.500 0 101.9-4.600M3.500 3v3.500H7M10 6.500V10l2.500 1.5',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      className={`icon icon-${name}`}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'grip' ? 2.4 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
