const I = (d: string, size = 18) => () => <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: d }} />

export const Icon = {
  camera: I('<rect x="3" y="6.500" width="12.500" height="11" rx="2.500"/><path d="m15.500 10.500 5-2.800v8.600l-5-2.800"/>'),
  screen: I('<rect x="3" y="4.500" width="18" height="12" rx="2.200"/><path d="M9 20h6M12 16.500V20"/>'),
  push: I('<circle cx="12" cy="12" r="2"/><path d="M8.200 15.800a5.400 5.400 0 0 1 0-7.600M15.800 8.200a5.400 5.400 0 0 1 0 7.600M5.400 18.600a9.300 9.300 0 0 1 0-13.200M18.600 5.400a9.300 9.300 0 0 1 0 13.200"/>'),
  link: I('<path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>'),
  film: I('<rect x="3.500" y="4.500" width="17" height="15" rx="2.500"/><path d="M8 4.500v15M16 4.500v15M3.500 12h17M3.500 8.200H8M3.500 15.800H8M16 8.200h4.500M16 15.800h4.500"/>'),
  drop: I('<path d="M12 4v10M8 10.500l4 4 4-4M4.500 16.500v1.200A2.300 2.300 0 0 0 6.800 20h10.400a2.300 2.300 0 0 0 2.300-2.300v-1.200"/>', 26),
  back: I('<path d="m14.500 5.500-6.500 6.500 6.500 6.500"/>'),
  plus: I('<path d="M12 5.500v13M5.500 12h13"/>', 16),
  x: I('<path d="m6.500 6.500 11 11M17.500 6.500l-11 11"/>', 15),
  go: I('<path d="M5 12h14M13 6l6 6-6 6"/>', 16),
  gear: I('<path d="M4 7.500h9M17 7.500h3M4 16.500h3M11 16.500h9"/><circle cx="15" cy="7.500" r="2"/><circle cx="9" cy="16.500" r="2"/>'),
  play: () => <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path d="M7.500 5.300v13.400a.8.8 0 0 0 1.200.7l10.600-6.700a.8.8 0 0 0 0-1.400L8.700 4.600a.8.8 0 0 0-1.200.7z" fill="currentColor" /></svg>,
  pause: () => <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><rect x="6.500" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="13.500" y="5" width="4" height="14" rx="1" fill="currentColor" /></svg>,
  prev: I('<path d="m13.500 6-6 6 6 6M17.500 6v12"/>', 16),
  next: I('<path d="m10.500 6 6 6-6 6M6.500 6v12"/>', 16),
  save: I('<path d="M12 4.500v10M8 11l4 4 4-4M5 19.500h14"/>', 16),
  folder: I('<path d="M3.500 7.500A2 2 0 0 1 5.500 5.500h3.700l2 2.300h7.300a2 2 0 0 1 2 2v6.700a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>', 16),
  trash: I('<path d="M5 7h14M10 7V5h4v2M7 7l.8 11.500a1.200 1.200 0 0 0 1.200 1h6a1.200 1.200 0 0 0 1.200-1L17 7"/>', 16),
  copy: I('<rect x="8.500" y="8.500" width="11" height="11" rx="2"/><path d="M15.500 8.500v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>', 15),
  check: I('<path d="m5.500 12.500 4.200 4.200 8.800-9.400"/>', 16),
}
