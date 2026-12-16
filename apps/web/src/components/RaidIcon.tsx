/** Crossed swords, shown next to raid-level keys. */
export function RaidIcon() {
  return (
    <svg
      className="raid-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      role="img"
      aria-label="Raid key"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    >
      <title>Raid key</title>
      <path d="M2.5 2.5 10.5 10.5M8.5 12.5l4-4M11.5 11.5l2.5 2.5" />
      <path d="M13.5 2.5 5.5 10.5M3.5 8.5l4 4M4.5 11.5 2 14" />
    </svg>
  );
}
