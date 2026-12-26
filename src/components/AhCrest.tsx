/** Auction House crest — a gold-rimmed shield bearing the auctioneer's scales; `public/favicon.svg` is the same drawing. */
export function AhCrest({ className = "" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="ah-crest-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f5c85b" />
          <stop offset="1" stopColor="#b8862e" />
        </linearGradient>
      </defs>
      <path
        d="M24 3 41 9.5V23c0 10.2-7.1 18.6-17 22C14.1 41.6 7 33.2 7 23V9.5Z"
        fill="#1e1812"
        stroke="url(#ah-crest-gold)"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <path d="M24 7.6 36.8 12.3V23c0 7.8-5.3 14.4-12.8 17.4C16.5 37.4 11.2 30.8 11.2 23V12.3Z" fill="none" stroke="#7a5c2e" strokeWidth="1" />
      <path d="M24 13.5v19M17.5 32.5h13M15 17.5h18" stroke="url(#ah-crest-gold)" strokeWidth="2.2" strokeLinecap="round" />
      <path d="m15 17.5-4.6 8.4h9.2Zm18 0-4.6 8.4h9.2Z" fill="none" stroke="url(#ah-crest-gold)" strokeWidth="1.7" strokeLinejoin="round" />
      <circle cx="24" cy="13.5" r="2.2" fill="#f5c85b" />
    </svg>
  );
}
