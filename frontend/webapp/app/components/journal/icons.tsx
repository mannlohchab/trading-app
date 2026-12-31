// Small line icons for the journal page (column types and toolbar), drawn at 16px.
import type { ReactNode } from "react";
import type { ColumnType } from "../../lib/api/journal";

const svg = (d: ReactNode, size = 15) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

export const I = {
  title: svg(<><path d="M3 4.5h10M8 4.5V13" /><path d="M5.5 13h5" /></>),
  text: svg(<path d="M3 4h10M3 8h10M3 12h6" />),
  number: svg(<path d="M6 2.5 4.8 13.5M11.2 2.5 10 13.5M2.8 6h11M2.2 10.5h11" />),
  date: svg(<><rect x="2.5" y="3.5" width="11" height="10" rx="2" /><path d="M2.5 7h11M5.5 2v3M10.5 2v3" /></>),
  select: svg(<><circle cx="8" cy="8" r="5.5" /><path d="m5.8 7.2 2.2 2.2 2.2-2.2" /></>),
  multi_select: svg(<><path d="M2.5 4h2M2.5 8h2M2.5 12h2" /><path d="M7 4h6.5M7 8h6.5M7 12h6.5" /></>),
  checkbox: svg(<><rect x="2.5" y="2.5" width="11" height="11" rx="2.5" /><path d="m5.3 8.2 1.9 1.9 3.6-4" /></>),
  url: svg(<><path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.7.7" /><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.7-.7" /></>),
  images: svg(<><path d="M9.5 2.5H4.5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-5" /><path d="m2.8 11.5 3-3 2.3 2.3 1.6-1.6 3.6 3.6" /><path d="M11 2.2v4M9 4.2h4" /></>),
  filter: svg(<path d="M2.5 4h11M4.5 8h7M6.5 12h3" />),
  sort: svg(<><path d="M5 2.8v10.4M2.6 10.8 5 13.2l2.4-2.4" /><path d="M11 13.2V2.8M8.6 5.2 11 2.8l2.4 2.4" /></>),
  search: svg(<><circle cx="7" cy="7" r="4.3" /><path d="m10.2 10.2 3.3 3.3" /></>),
  settings: svg(<><path d="M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6" /><circle cx="10" cy="5" r="1.5" /><circle cx="6" cy="11" r="1.5" /></>),
  plus: svg(<path d="M8 3v10M3 8h10" />),
  trash: svg(<><path d="M3 4.5h10M6.5 4.5V3h3v1.5" /><path d="M4.3 4.5 5 13.2h6l.7-8.7" /></>),
  duplicate: svg(<><rect x="5.5" y="5.5" width="8" height="8" rx="1.8" /><path d="M10.5 3.2A1.7 1.7 0 0 0 9 2.5H4.2a1.7 1.7 0 0 0-1.7 1.7V9a1.7 1.7 0 0 0 .7 1.4" /></>),
  drag: svg(<><circle cx="6" cy="4" r=".9" fill="currentColor" stroke="none" /><circle cx="10" cy="4" r=".9" fill="currentColor" stroke="none" /><circle cx="6" cy="8" r=".9" fill="currentColor" stroke="none" /><circle cx="10" cy="8" r=".9" fill="currentColor" stroke="none" /><circle cx="6" cy="12" r=".9" fill="currentColor" stroke="none" /><circle cx="10" cy="12" r=".9" fill="currentColor" stroke="none" /></>),
  open: svg(<><path d="M9.5 2.5h4v4M13.5 2.5 8.5 7.5" /><path d="M12 9.5v2.3a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7V5.7A1.7 1.7 0 0 1 4.2 4h2.3" /></>),
  chevron: svg(<path d="m4.5 6.5 3.5 3.5 3.5-3.5" />, 13),
  chevronRight: svg(<path d="m6.5 4.5 3.5 3.5-3.5 3.5" />, 13),
  eyeOff: svg(<><path d="M2.5 8s2-4 5.5-4c1 0 1.9.3 2.7.8M13.5 8s-.7 1.4-2 2.5c-1 .9-2.2 1.5-3.5 1.5-1.2 0-2.2-.4-3-1" /><path d="m3 13 10-10" /></>),
  eye: svg(<><path d="M2 8s2.2-4.2 6-4.2S14 8 14 8s-2.2 4.2-6 4.2S2 8 2 8Z" /><circle cx="8" cy="8" r="1.8" /></>),
  up: svg(<path d="M8 13V3M4 7l4-4 4 4" />),
  down: svg(<path d="M8 3v10M4 9l4 4 4-4" />),
  left: svg(<path d="M13 8H3M7 4 3 8l4 4" />),
  right: svg(<path d="M3 8h10M9 4l4 4-4 4" />),
  close: svg(<path d="m4 4 8 8M12 4l-8 8" />),
  more: svg(<><circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" /><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" /><circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" /></>),
  wrap: svg(<><path d="M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H9" /><path d="m10.5 10.5-1.5 1.5 1.5 1.5M2.5 12h4" /></>),
  table: svg(<><rect x="2.5" y="3" width="11" height="10" rx="1.8" /><path d="M2.5 6.5h11M6.5 6.5V13" /></>),
  grid: svg(<><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="9" width="4.5" height="4.5" rx="1.2" /></>),
  smile: svg(<><circle cx="8" cy="8" r="5.5" /><path d="M5.8 9.6c.6.8 1.3 1.1 2.2 1.1s1.6-.3 2.2-1.1" /><circle cx="6.2" cy="6.6" r=".7" fill="currentColor" stroke="none" /><circle cx="9.8" cy="6.6" r=".7" fill="currentColor" stroke="none" /></>),
  info: svg(<><circle cx="8" cy="8" r="5.5" /><path d="M8 7.3v3.4M8 5.2v.1" /></>),
  picture: svg(<><rect x="2.5" y="3" width="11" height="10" rx="1.8" /><path d="m2.8 11 3-3 2.4 2.4 1.6-1.6L13.2 12" /><circle cx="10.5" cy="6" r="1" /></>),
  book: svg(<><path d="M3 3.5A1.5 1.5 0 0 1 4.5 2h8.5v10H4.5A1.5 1.5 0 0 0 3 13.5Z" /><path d="M3 13.5A1.5 1.5 0 0 0 4.5 15H13v-3" /></>),
};

export function TypeIcon({ type }: { type: ColumnType }) {
  return I[type];
}
