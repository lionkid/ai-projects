import type { LessonContext } from '@/types';
import { button, createLoop, el, kv, logConsole, note, numberField, selectField, simTitle, statusPill, taskChecker, type Scene } from '@/ui';
import { MAX_TARGET, ORDER, RECIPES, REJECT_STREAK, SURPLUS_LIMIT, pct, runWorkOrder, thousands, type WorkOrderRun } from './logic';
import { clock } from './strip';

/** Real seconds a whole work order takes on screen. */
const PLAY_S = 6;

/** Step 1: the learner is the MES planner and turns an ERP order into a work order. */
export function dispatchScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '派工台：你就是 MES', ORDER.orderId);
  const cards = el('div', { class: 'l64-cards' });
  host.appendChild(cards);
  const card = (title: string, sub: string): HTMLElement => {
    const c = el('section', { class: 'l64-card' }, el('header', {}, el('b', {}, title), el('span', {}, sub)));
    cards.appendChild(c);
    return c;
  };

  const erp = card('ERP', 'L4：要什麼、多少、何時');
  const erpStatus = statusPill(erp, { text: '等待派工' });
  const erpKv = kv(erp, ['品名', '需要良品', '交期', '回報良品', '回報報廢']);
  erpKv.set('品名', ORDER.material);
  erpKv.set('需要良品', `${thousands(ORDER.quantity)} 支`);
  erpKv.set('交期', ORDER.due);

  const mes = card('MES', 'L3：誰做、用哪個配方、投產多少');
  const recipe = selectField(mes, {
    label: '配方', value: '',
    options: [{ value: '', label: '請選擇…' }, ...RECIPES.map((r) => ({ value: r.id, label: `#${r.number} ${r.id}` }))],
    onChange: () => paintButtons(),
  });
  const target = numberField(mes, { label: '投產量', value: ORDER.quantity, min: ORDER.quantity, max: MAX_TARGET, integer: true, unit: '支' });
  note(mes, `Line 1 近期不良率約 2.5 %。良品多出超過 ${SURPLUS_LIMIT} 支就算超產。`);
  const mesButtons = el('div', { class: 'fa-inline' });
  mes.appendChild(mesButtons);
  const sendBtn = button(mesButtons, { label: '派工', variant: 'primary', onClick: () => dispatch() });
  const skipBtn = button(mesButtons, { label: '跳到結果', onClick: () => { if (run) advance(run.endS); } });

  const plc = card('PLC1', 'L1：照做並計數');
  const plcStatus = statusPill(plc, { text: '待命' });
  const plcKv = kv(plc, ['配方編號', '充填量', 'TargetCount', 'TotalCount', 'GoodCount', '班次時間']);
  const bar = el('span');
  plc.appendChild(el('div', { class: 'l64-progress' }, bar));

  const log = logConsole(host, { title: '訊息紀錄', height: 128, placeholder: '派工後，這裡會列出各系統之間傳了什麼' });

  let run: WorkOrderRun | null = null;
  let t = 0;
  let finished = false;
  // Judged by what reached the PLC and what the ERP was told, not by the form.
  const check = taskChecker(ctx, { 'dispatch-order': () => finished && run?.outcome === 'completed' });

  function paintButtons(): void {
    const busy = !!run && !finished;
    sendBtn.disabled = busy || !recipe.value;
    sendBtn.textContent = run ? '重新派工' : '派工';
    skipBtn.disabled = !busy;
  }

  function clearPlc(): void {
    for (const k of ['配方編號', '充填量', 'TargetCount', 'TotalCount', 'GoodCount', '班次時間']) plcKv.set(k, '–');
    for (const k of ['回報良品', '回報報廢']) erpKv.set(k, '–');
    bar.style.width = '0';
  }

  function dispatch(): void {
    if (!recipe.value || !target.valid) return;
    loop.stop();
    loop.speed = 1;
    run = runWorkOrder(recipe.value, target.value);
    t = 0;
    finished = false;
    clearPlc();
    log.clear();
    const { workOrder, job } = run.flow;
    log.log(`ERP → MES　生產訂單 ${ORDER.orderId}：良品 ${thousands(ORDER.quantity)} 支`, { level: 'tx' });
    log.log(`MES　建立工單 ${workOrder.workOrderId}：Line 1、配方 ${workOrder.recipe}、投產 ${thousands(workOrder.targetQuantity)} 支`, { level: 'info' });
    log.log(`MES → SCADA → PLC　配方 #${job.recipeNumber}、TargetCount = ${job.targetCount}`, { level: 'tx' });
    plcKv.set('配方編號', `#${job.recipeNumber}`);
    plcKv.set('充填量', `${job.setpoints.fillVolumeMl} ml`);
    plcKv.set('TargetCount', String(job.targetCount));
    erpStatus.set('生產中', 'accent');
    paintButtons();
    advance(0);
    loop.start();
  }

  function advance(to: number): void {
    if (!run || finished) return;
    t = Math.min(run.endS, to);
    run.line.seek(t);
    const c = run.line.counters;
    plcKv.set('TotalCount', String(c.totalCount));
    plcKv.set('GoodCount', String(c.goodCount));
    plcKv.set('班次時間', clock(t));
    bar.style.width = `${Math.min(100, (c.totalCount / run.flow.job.targetCount) * 100)}%`;
    const s = run.line.state;
    if (s === 'running') plcStatus.set('運轉', 'ok');
    else if (s === 'idle') plcStatus.set('計畫休息', 'muted');
    else plcStatus.set(s === 'micro-stop' ? '短暫停機' : '停機', 'warn');
    if (t >= run.endS) finish(run);
  }

  function finish(r: WorkOrderRun): void {
    finished = true;
    loop.stop();
    const rep = r.flow.report;
    erpKv.set('回報良品', `${thousands(rep.goodQuantity)} 支`);
    erpKv.set('回報報廢', `${thousands(rep.scrapQuantity)} 支`);
    log.log(`PLC → SCADA → MES　總產量 ${thousands(rep.producedQuantity)}、良品 ${thousands(rep.goodQuantity)}`, { level: 'rx' });
    log.log(`MES → ERP　${rep.workOrderId} 回報：良品 ${thousands(rep.goodQuantity)}、報廢 ${thousands(rep.scrapQuantity)}`, { level: 'rx' });
    switch (r.outcome) {
      case 'completed':
        plcStatus.set('工單完成', 'ok');
        erpStatus.set('完工', 'ok');
        log.log(`訂單 ${ORDER.orderId} 完工。實際不良率 ${pct(rep.scrapQuantity / rep.producedQuantity)}，多投的量補上了報廢。`, { level: 'ok' });
        break;
      case 'short':
        plcStatus.set('工單完成', 'ok');
        erpStatus.set(`短缺 ${thousands(rep.shortfall)} 支`, 'danger');
        log.log('PLC 做滿了目標數量，但其中有不良品，良品不夠。投產量要預留報廢。', { level: 'warn' });
        break;
      case 'overproduced':
        plcStatus.set('工單完成', 'ok');
        erpStatus.set(`超產 ${thousands(rep.goodQuantity - ORDER.quantity)} 支`, 'warn');
        log.log('良品夠了，卻多出一大批沒人訂的庫存，也占用了產線時間。投產量抓太多。', { level: 'warn' });
        break;
      case 'wrong-recipe':
        plcStatus.set('連續剔除，停線', 'danger');
        erpStatus.set('異常：沒有良品', 'danger');
        log.log(`600 ml 的瓶子用了 ${r.recipe.volumeMl} ml 的配方，充填量不對：檢查站連續剔除 ${REJECT_STREAK} 支，PLC 停線。PLC 只會照配方做，不知道配方選錯。`, { level: 'error' });
        break;
    }
    paintButtons();
    check();
  }

  const loop = createLoop((dt) => { if (run) advance(t + dt * (run.endS / PLAY_S)); });
  clearPlc();
  paintButtons();

  return {
    destroy() { loop.stop(); },
    solve(taskId) {
      if (taskId !== 'dispatch-order') return;
      recipe.set('WATER-600');
      target.set(Math.ceil(ORDER.quantity / (1 - 0.025)));
      dispatch();
      log.log('示範：600 ml 要用配方 #12；投產量 = 12,000 ÷ (1 − 2.5 %) ≈ 12,308 支', { level: 'muted' });
      loop.speed = 2.5;
    },
  };
}
