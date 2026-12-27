import { simTitle, staticScene } from '@/ui';
import './lesson.css';

const DIAGRAM = `
<svg class="mv-diagram" viewBox="0 0 400 452" role="img" aria-label="變頻器主回路由上到下：市電、斷路器、變頻器、屏蔽馬達線、馬達">
  <text class="t" x="70" y="18" text-anchor="middle">市電 220 V 60 Hz</text>
  <path class="hot" d="M54 26V54M70 26V54M86 26V54"/>
  <rect class="box" x="24" y="54" width="92" height="34" rx="5"/><text class="t" x="70" y="76" text-anchor="middle">斷路器 F1</text>
  <path class="hot" d="M54 88V122M70 88V122M86 88V122"/>
  <text class="s" x="94" y="110">R S T</text>
  <rect class="box" x="14" y="122" width="126" height="120" rx="6"/>
  <text class="t" x="77" y="142" text-anchor="middle">VFD1</text>
  <text class="s" x="77" y="162" text-anchor="middle">整流 → 直流母線</text>
  <path class="cap" d="M77 170V180M62 180H92M62 187H92M77 187V197"/>
  <text class="s" x="77" y="214" text-anchor="middle">電容 → 逆變</text>
  <text class="s" x="94" y="258">U V W</text>
  <path class="hot" d="M54 242V360M70 242V360M86 242V360"/>
  <rect class="shield" x="44" y="268" width="52" height="68" rx="8"/>
  <path class="pe" d="M44 274H22V290M14 290H30M17 295H27M20 300H24"/>
  <path class="pe" d="M44 330H22V346M14 346H30M17 351H27M20 356H24"/>
  <circle class="box" cx="70" cy="388" r="28"/><text class="t" x="70" y="393" text-anchor="middle">M1</text>

  <text class="t" x="164" y="68">先切電源，再等放電</text>
  <text class="s" x="164" y="85">切斷後仍要等待並量測母線電壓</text>
  <text class="t good" x="164" y="110">✓ 市電只接 R／S／T</text>
  <text class="t bad" x="164" y="176">⚠ 電容斷電後仍帶電</text>
  <text class="s" x="164" y="193">等待時間看機身標示與手冊，</text>
  <text class="s" x="164" y="208">再用電表確認</text>
  <text class="t bad" x="164" y="252">✕ 市電接到 U／V／W 會燒毀</text>
  <text class="t good" x="164" y="284">✓ 屏蔽線，屏蔽層兩端接地</text>
  <text class="s" x="164" y="301">與訊號線分開走</text>
  <text class="t bad" x="164" y="328">✕ 輸出側不裝進相電容</text>
  <text class="t bad" x="164" y="350">✕ 運轉中不切斷輸出側</text>
  <text class="t good" x="164" y="384">✓ 馬達外殼接保護接地 PE</text>
  <path class="pe" d="M70 416V430M58 430H82M62 435H78M66 440H74"/>
</svg>`;

/** Step 7: the power circuit with the installation rules next to the place they apply to. */
export const installScene = staticScene((host) => {
  simTitle(host, '主回路安裝重點', '由上往下看');
  const box = document.createElement('div');
  box.innerHTML = DIAGRAM;
  host.appendChild(box);
});
