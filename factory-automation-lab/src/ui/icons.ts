/**
 * Line-art device icons on a 48×48 grid, used by network diagrams, architecture maps and
 * device cards. Strokes follow `currentColor`; bodies use the themed `--dev-body` fill.
 */

export type DeviceKind =
  | 'plc' | 'io' | 'hmi' | 'pc' | 'laptop' | 'server' | 'switch' | 'router' | 'firewall' | 'gateway' | 'serial-server'
  | 'drive' | 'motor' | 'sensor' | 'valve' | 'meter' | 'cloud' | 'database' | 'ap' | 'robot' | 'cabinet'
  | 'tank' | 'pump' | 'stack-light' | 'broker' | 'app' | 'camera' | 'scanner' | 'safety' | 'psu' | 'tablet' | 'controller';

const B = 'fill="var(--dev-body)"';
const B2 = 'fill="var(--dev-body-2)"';
const N = 'fill="none"';
const A = 'fill="var(--accent)" stroke="none"';
const G = 'fill="var(--led-green)" stroke="none"';

/** Inner SVG markup per kind (static, trusted strings). */
const ICONS: Record<DeviceKind, string> = {
  plc: `<rect x="4" y="11" width="40" height="26" rx="2.5" ${B}/><rect x="4" y="11" width="13" height="26" rx="2.5" ${B2}/><path d="M17 11v26M26 11v26M35 11v26" ${N}/><circle cx="8.5" cy="16" r="1.4" ${G}/><circle cx="12.5" cy="16" r="1.4" ${A}/><path d="M8 24h5M8 28h5M20 31h3M29 31h3M38 31h3M20 17h3M29 17h3M38 17h3" ${N}/>`,
  io: `<rect x="9" y="9" width="30" height="30" rx="2.5" ${B}/><path d="M19 9v30M29 9v30" ${N}/><path d="M12.5 15h3M22.5 15h3M32.5 15h3M12.5 20h3M22.5 20h3M32.5 20h3" ${N}/><rect x="12" y="29" width="4" height="6" ${B2}/><rect x="22" y="29" width="4" height="6" ${B2}/><rect x="32" y="29" width="4" height="6" ${B2}/>`,
  hmi: `<rect x="5" y="9" width="38" height="28" rx="3" ${B}/><rect x="9" y="13" width="30" height="17" rx="1" ${B2}/><path d="M12 26l5-5 4 3 6-7 5 4" ${N}/><circle cx="14" cy="33.5" r="1.3" ${A}/><circle cx="19" cy="33.5" r="1.3" ${G}/><path d="M24 39v3M16 42h16" ${N}/>`,
  pc: `<rect x="6" y="8" width="36" height="24" rx="2.5" ${B}/><rect x="10" y="12" width="28" height="16" ${B2}/><path d="M20 32l-2 7h12l-2-7M14 39h20" ${N}/><path d="M14 17h10M14 21h16M14 25h7" ${N}/>`,
  laptop: `<rect x="10" y="10" width="28" height="20" rx="2" ${B}/><rect x="13" y="13" width="22" height="14" ${B2}/><path d="M5 36h38l-3-6H8z" ${B}/><path d="M20 33h8" ${N}/>`,
  server: `<rect x="9" y="6" width="30" height="11" rx="2" ${B}/><rect x="9" y="18.5" width="30" height="11" rx="2" ${B}/><rect x="9" y="31" width="30" height="11" rx="2" ${B}/><circle cx="14" cy="11.5" r="1.4" ${G}/><circle cx="14" cy="24" r="1.4" ${G}/><circle cx="14" cy="36.5" r="1.4" ${A}/><path d="M22 11.5h12M22 24h12M22 36.5h12" ${N}/>`,
  switch: `<rect x="4" y="15" width="40" height="18" rx="3" ${B}/><rect x="8" y="24" width="4.5" height="5" ${B2}/><rect x="14.5" y="24" width="4.5" height="5" ${B2}/><rect x="21" y="24" width="4.5" height="5" ${B2}/><rect x="27.5" y="24" width="4.5" height="5" ${B2}/><rect x="34" y="24" width="4.5" height="5" ${B2}/><path d="M9 20h10m-3-2.5l3 2.5-3 2.5M39 20H29m3-2.5L29 20l3 2.5" ${N}/>`,
  router: `<ellipse cx="24" cy="24" rx="19" ry="12" ${B}/><path d="M11 24h10m-3-3l3 3-3 3M37 24H27m3-3l-3 3 3 3M24 15v6m-3-3l3-3 3 3M24 33v-6m-3 3l3 3 3-3" ${N}/>`,
  firewall: `<rect x="6" y="9" width="36" height="30" rx="2" ${B}/><path d="M6 19h36M6 29h36M18 9v10M30 9v10M12 19v10M24 19v10M36 19v10M18 29v10M30 29v10" ${N}/>`,
  gateway: `<rect x="6" y="12" width="36" height="24" rx="3" ${B}/><path d="M13 21h18m-4-3l4 3-4 3M35 28H17m4-3l-4 3 4 3" ${N}/><rect x="2" y="20" width="4" height="8" ${B2}/><rect x="42" y="20" width="4" height="8" ${B2}/>`,
  'serial-server': `<rect x="6" y="12" width="36" height="24" rx="3" ${B}/><path d="M11 19h12l-2 9H13z" ${B2}/><circle cx="14.5" cy="22" r="0.9" fill="currentColor" stroke="none"/><circle cx="17" cy="22" r="0.9" fill="currentColor" stroke="none"/><circle cx="19.5" cy="22" r="0.9" fill="currentColor" stroke="none"/><circle cx="15.8" cy="25" r="0.9" fill="currentColor" stroke="none"/><circle cx="18.3" cy="25" r="0.9" fill="currentColor" stroke="none"/><rect x="29" y="19" width="9" height="9" rx="1" ${B2}/><path d="M31 28v-3h5v3" ${N}/><circle cx="12" cy="32.5" r="1.2" ${G}/>`,
  drive: `<rect x="11" y="4" width="26" height="40" rx="2.5" ${B}/><rect x="15" y="9" width="18" height="9" rx="1" ${B2}/><path d="M18 14.5h5M26 14.5h4" ${N}/><circle cx="19" cy="24" r="2" ${N}/><circle cx="29" cy="24" r="2" ${N}/><path d="M15 31h18M15 35h18M15 39h18" ${N}/>`,
  motor: `<rect x="8" y="14" width="26" height="20" rx="4" ${B}/><path d="M14 14v20M20 14v20M26 14v20" ${N}/><rect x="34" y="20" width="4" height="8" ${B2}/><path d="M38 24h7" stroke-width="3" ${N}/><path d="M12 34v4h18v-4" ${N}/><rect x="16" y="9" width="10" height="5" ${B2}/>`,
  sensor: `<rect x="5" y="18" width="24" height="12" rx="2" ${B}/><rect x="29" y="20" width="5" height="8" ${B2}/><path d="M38 19c1.6 1.4 2.4 3 2.4 5s-.8 3.600-2.400 5M42 16c2.400 2.200 3.600 4.800 3.600 8s-1.200 5.800-3.600 8" ${N}/><circle cx="10" cy="24" r="1.5" ${A}/><path d="M5 24H1" ${N}/>`,
  valve: `<path d="M8 22l16 8-16 8zM40 22l-16 8 16 8z" ${B}/><path d="M24 30V17" ${N}/><rect x="16" y="6" width="16" height="11" rx="2" ${B2}/><path d="M2 30h6M40 30h6" ${N}/>`,
  meter: `<rect x="8" y="8" width="32" height="32" rx="3" ${B}/><rect x="12" y="13" width="24" height="11" rx="1" ${B2}/><path d="M15 21v-5M19 21v-5h3v5M26 21v-5h3v5h-3M33 21v-5" ${N}/><circle cx="16" cy="32" r="2" ${N}/><circle cx="24" cy="32" r="2" ${N}/><circle cx="32" cy="32" r="2" ${N}/>`,
  cloud: `<path d="M14 36a9 9 0 01-1-17.900A11 11 0 0134.500 17 8.500 8.500 0 0135 36z" ${B}/>`,
  database: `<path d="M9 12v24c0 3 6.700 5.500 15 5.500S39 39 39 36V12" ${B}/><ellipse cx="24" cy="12" rx="15" ry="5.500" ${B2}/><path d="M9 20c0 3 6.700 5.500 15 5.500S39 23 39 20M9 28c0 3 6.700 5.500 15 5.500S39 31 39 28" ${N}/>`,
  ap: `<rect x="9" y="29" width="30" height="10" rx="3" ${B}/><circle cx="15" cy="34" r="1.4" ${G}/><path d="M24 29V19" ${N}/><path d="M17.500 16.500a9 9 0 0113 0M13.500 12.500a14.500 14.500 0 0121 0" ${N}/><circle cx="24" cy="19" r="1.600" fill="currentColor" stroke="none"/>`,
  robot: `<rect x="6" y="36" width="18" height="6" rx="1.500" ${B2}/><path d="M15 36V26l12-11 10 7" stroke-width="4" stroke-linejoin="round" ${N}/><circle cx="15" cy="26" r="3.200" ${B}/><circle cx="27" cy="15" r="3.200" ${B}/><path d="M36 19l5 3-3 5" ${N}/>`,
  cabinet: `<rect x="9" y="4" width="30" height="40" rx="2" ${B}/><rect x="13" y="8" width="22" height="32" ${B2}/><path d="M32 22v5" stroke-width="2.500" ${N}/><path d="M16 14h10M16 19h14M16 31h12" ${N}/>`,
  tank: `<path d="M11 10v26c0 3 5.800 5 13 5s13-2 13-5V10" ${B}/><ellipse cx="24" cy="10" rx="13" ry="4.500" ${B2}/><path d="M11 25c4 2 8-2 13 0s9 2 13 0" ${N}/><path d="M37 33h7M4 14h7" ${N}/>`,
  pump: `<circle cx="22" cy="24" r="13" ${B}/><path d="M22 11h20v8H33" ${N}/><path d="M15 24a7 7 0 0114 0" ${N}/><circle cx="22" cy="24" r="2.500" ${B2}/><path d="M12 36l-4 6h28l-4-6" ${N}/>`,
  'stack-light': `<rect x="17" y="5" width="14" height="9" rx="2" fill="var(--led-red)"/><rect x="17" y="14" width="14" height="9" fill="var(--led-amber)"/><rect x="17" y="23" width="14" height="9" fill="var(--led-green)"/><path d="M24 32v8M16 42h16" stroke-width="3" ${N}/>`,
  broker: `<circle cx="24" cy="24" r="8" ${B}/><circle cx="8" cy="10" r="4" ${B2}/><circle cx="40" cy="10" r="4" ${B2}/><circle cx="8" cy="38" r="4" ${B2}/><circle cx="40" cy="38" r="4" ${B2}/><path d="M11 13l7 6M37 13l-7 6M11 35l7-6M37 35l-7-6" ${N}/><path d="M21 24h6m-2.500-2.500L27 24l-2.500 2.500" ${N}/>`,
  app: `<rect x="5" y="8" width="38" height="32" rx="3" ${B}/><path d="M5 16h38" ${N}/><circle cx="10" cy="12" r="1.200" ${A}/><circle cx="14.500" cy="12" r="1.200" ${G}/><rect x="10" y="21" width="12" height="14" ${B2}/><path d="M27 23h11M27 28h11M27 33h7" ${N}/>`,
  camera: `<rect x="5" y="15" width="28" height="18" rx="3" ${B}/><circle cx="19" cy="24" r="6" ${B2}/><circle cx="19" cy="24" r="2.500" ${N}/><path d="M33 20l10-5v18l-10-5z" ${B}/>`,
  scanner: `<path d="M8 10h22a6 6 0 016 6v6H8z" ${B}/><path d="M14 22l-4 20h10l2-20" ${B2}/><path d="M38 12v12M42 10v16M12 15h1.500M16 15h3M22 15h1.500M26 15h3" ${N}/>`,
  safety: `<path d="M24 4l17 6v12c0 11-7 18-17 22C14 40 7 33 7 22V10z" ${B}/><circle cx="24" cy="23" r="9" fill="var(--led-red)"/><circle cx="24" cy="23" r="4" ${B2}/>`,
  psu: `<rect x="9" y="6" width="30" height="36" rx="2.500" ${B}/><path d="M9 16h30" ${N}/><path d="M14 11h4M22 11h4M30 11h4" ${N}/><path d="M26 21l-6 9h7l-3 8" ${N}/><circle cx="34" cy="37" r="1.500" ${G}/>`,
  tablet: `<rect x="11" y="5" width="26" height="38" rx="3" ${B}/><rect x="14" y="9" width="20" height="27" ${B2}/><circle cx="24" cy="39.500" r="1.300" fill="currentColor" stroke="none"/>`,
  controller: `<rect x="6" y="12" width="36" height="24" rx="3" ${B}/><rect x="11" y="17" width="12" height="8" rx="1" ${B2}/><path d="M28 19h9M28 23h9" ${N}/><circle cx="13" cy="31" r="1.400" ${G}/><circle cx="18" cy="31" r="1.400" ${A}/><path d="M28 31h9" ${N}/>`,
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const STROKE = 'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';

/** Markup of an icon wrapped in a `<g>` with the shared stroke style (for embedding in a larger SVG). */
export function deviceIconMarkup(kind: DeviceKind): string {
  return `<g ${STROKE}>${ICONS[kind] ?? ICONS.controller}</g>`;
}

/** Stand-alone `<svg>` icon element. */
export function deviceIcon(kind: DeviceKind, size = 40): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', 'fa-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = deviceIconMarkup(kind);
  return svg;
}

/** A `<g>` holding the icon, translated and scaled so that it occupies `size`×`size` at (x, y). */
export function deviceIconGroup(kind: DeviceKind, x: number, y: number, size = 48): SVGGElement {
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('transform', `translate(${x} ${y}) scale(${size / 48})`);
  g.setAttribute('class', 'fa-icon');
  g.innerHTML = deviceIconMarkup(kind);
  return g;
}

export const DEVICE_KINDS = Object.keys(ICONS) as DeviceKind[];

/** Default zh-TW display names, for legends and palettes. */
export const DEVICE_LABELS: Record<DeviceKind, string> = {
  plc: 'PLC', io: '遠端 I/O', hmi: 'HMI 人機介面', pc: '工作站', laptop: '工程筆電', server: '伺服器', switch: '交換器', router: '路由器',
  firewall: '防火牆', gateway: '協定閘道器', 'serial-server': '串列設備伺服器', drive: '變頻器', motor: '馬達', sensor: '感測器', valve: '閥',
  meter: '電表／儀表', cloud: '雲端', database: '資料庫', ap: '無線基地台', robot: '機器手臂', cabinet: '控制盤', tank: '儲槽', pump: '泵浦',
  'stack-light': '三色燈', broker: 'MQTT Broker', app: '應用系統', camera: '攝影機', scanner: '條碼掃描器', safety: '安全元件', psu: '電源供應器',
  tablet: '平板', controller: '控制器',
};
