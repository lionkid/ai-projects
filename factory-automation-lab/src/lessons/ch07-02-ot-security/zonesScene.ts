import type { LessonContext } from '@/types';
import { cardSorter, el, simTitle, taskChecker, type Scene } from '@/ui';
import { ZONE_ANSWER, zoneMates } from './logic';
import './lesson.css';

const NAMES: Record<string, string> = {
  erp: 'ERP 伺服器', pc: '辦公室 PC', jump: '跳板主機', replica: '歷史資料複本', scada: 'SCADA1', hmi: 'HMI1', plc: 'PLC1', rio: 'RIO1',
};
const CONTROL = ['plc', 'rio', 'hmi', 'scada'];

/** Step 2: sort eight devices into four zones and see who shares a zone with the office PC. */
export function zonesScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '把 8 台設備放進 4 個區域', '區域與管道');
  const sorter = cardSorter(host, {
    layout: 'rows',
    trayLabel: '設備卡片',
    cards: [
      { id: 'plc', label: 'PLC1', sublabel: '產線控制', kind: 'plc' },
      { id: 'pc', label: '辦公室 PC', sublabel: '收信、上網、寫報表', kind: 'pc' },
      { id: 'replica', label: '歷史資料複本', sublabel: '給辦公室查產線資料', kind: 'database' },
      { id: 'scada', label: 'SCADA1', sublabel: '全線畫面與警報', kind: 'server' },
      { id: 'erp', label: 'ERP 伺服器', sublabel: '訂單與庫存', kind: 'server' },
      { id: 'rio', label: 'RIO1', sublabel: '感測器與閥的遠端 I/O', kind: 'io' },
      { id: 'jump', label: '跳板主機', sublabel: '遠端維護先連到這裡', kind: 'server' },
      { id: 'hmi', label: 'HMI1', sublabel: '機台旁操作面板', kind: 'hmi' },
    ],
    buckets: [
      { id: 'ent', label: '企業網路', sublabel: '會上網、收信' },
      { id: 'dmz', label: 'DMZ', sublabel: 'IT 與 OT 之間的緩衝，兩邊都只連到這裡' },
      { id: 'sup', label: '監控區', sublabel: '看畫面、收警報、下命令' },
      { id: 'ctl', label: '控制區', sublabel: '停了，產線就停' },
    ],
    answer: ZONE_ANSWER,
    explain: {
      plc: 'PLC1 直接控制產線，要放在保護最嚴的一區。',
      pc: '辦公室 PC 會上網、收信，風險最高，不能和產線設備放在一起。',
      replica: '這份複本要給辦公室查詢，資料又來自產線。放在中間，兩邊就不必直接互連。',
      scada: 'SCADA1 負責監看整條產線，不直接驅動輸出，也不該和辦公電腦同區。',
      erp: 'ERP 處理訂單與庫存，是公司的商業系統。',
      rio: 'RIO1 直接接感測器與閥，和 PLC1 一起工作。',
      jump: '外面的人先連到跳板主機，再由它連進產線，所以它在兩邊之間。',
      hmi: 'HMI1 是操作與監看的畫面，不屬於辦公網路，也不是中繼設備。',
    },
    onChange: () => update(),
  });
  const check = taskChecker(ctx, { 'assign-zones': () => sorter.solved });
  const effect = el('div', { class: 'l0702-sum info', role: 'status' });
  host.append(el('div', { class: 'l0702-head' }, '假設辦公室 PC 中了惡意程式'), effect);

  function update(): void {
    const place = sorter.placement();
    if (!place.pc) { effect.className = 'l0702-sum info'; effect.textContent = '先把辦公室 PC 放進一個區域，這裡會列出和它同區、能直接碰到的設備。'; } else {
      const mates = zoneMates(place, 'pc');
      const bad = mates.some((m) => CONTROL.includes(m));
      effect.className = `l0702-sum ${bad ? 'bad' : 'info'}`;
      effect.textContent = mates.length
        ? `同一區、能直接碰到：${mates.map((m) => NAMES[m]).join('、')}。${bad ? '產線設備也在裡面！' : '產線設備不在裡面；要過去，得先經過管道上的防火牆。'}`
        : '同一區沒有其他設備。要到別的區域，得先經過管道上的防火牆。';
    }
    check();
  }
  update();

  return {
    destroy() { /* nothing running */ },
    solve(taskId) {
      if (taskId !== 'assign-zones') return;
      sorter.reset();
      sorter.solve();
      update();
    },
  };
}
