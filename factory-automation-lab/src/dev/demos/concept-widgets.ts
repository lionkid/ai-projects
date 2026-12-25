/** Gallery demo: scene host, card sorter and option cards (the building blocks of concept lessons). */
import type { DevDemo } from '@/app/devGallery';
import type { LessonContext } from '@/types';
import { button, el, note, simTitle } from '@/ui';
import { cardSorter } from '@/ui/sorter';
import { optionCards } from '@/ui/choices';
import { sceneHost, taskChecker, type Scene } from '@/ui/scenes';

const demo: DevDemo = {
  title: '觀念課元件',
  mount(host) {
    simTitle(host, '分類卡片', 'sorter.ts');
    const sorter = cardSorter(host, {
      layout: 'rows',
      cards: [
        { id: 'sensor', label: '光電感測器', kind: 'sensor' },
        { id: 'plc', label: 'PLC', kind: 'plc' },
        { id: 'hmi', label: 'HMI', kind: 'hmi' },
        { id: 'mes', label: 'MES 伺服器', kind: 'server' },
        { id: 'valve', label: '電磁閥', kind: 'valve' },
      ],
      buckets: [
        { id: 'l3', label: 'L3 製造營運', sublabel: '分鐘～班次' },
        { id: 'l2', label: 'L2 監控', sublabel: '秒' },
        { id: 'l1', label: 'L1 控制', sublabel: '毫秒' },
        { id: 'l0', label: 'L0 現場', sublabel: '即時的物理訊號' },
      ],
      answer: { sensor: 'l0', valve: 'l0', plc: 'l1', hmi: 'l2', mes: 'l3' },
      explain: { hmi: 'HMI 是給人看的畫面，屬於監控層。' },
      onSolved: () => { status.textContent = '分類完成'; },
    });
    const r = el('div', { class: 'fa-inline' }); host.appendChild(r);
    button(r, { label: '示範解答', small: true, onClick: () => sorter.solve() });
    button(r, { label: '重來', small: true, variant: 'ghost', onClick: () => { sorter.reset(); status.textContent = ''; } });
    const status = el('span', { class: 'muted' }); r.appendChild(status);

    simTitle(host, '選項卡', 'choices.ts');
    const choices = optionCards(host, {
      prompt: '電表只有 RS-485（Modbus RTU），要讓乙太網路上的 SCADA 讀到它，該加哪一種設備？',
      options: [
        { id: 'switch', title: '乙太網路交換器', desc: '只轉送乙太網路訊框', kind: 'switch' },
        { id: 'gateway', title: 'Modbus 閘道器', desc: 'Modbus TCP ⇄ RTU 協定轉換', kind: 'gateway' },
        { id: 'vfd', title: '變頻器', desc: '改變馬達轉速', kind: 'drive' },
      ],
      onChange: (id) => {
        choices.clearMarks();
        if (id === 'gateway') choices.mark(id, 'ok', '正確：閘道器把兩種協定接起來。');
        else choices.mark(id, 'bad', '這個設備不會做協定轉換。');
      },
    });

    simTitle(host, '場景切換', 'scenes.ts');
    const frame = el('div'); host.appendChild(frame);
    const log = el('div', { class: 'muted mono' });
    const done = new Set<string>();
    const ctx: LessonContext = {
      theme: 'light', onThemeChange: () => () => undefined, currentStep: 0,
      completeTask: (id) => { done.add(id); log.textContent = `completeTask(${[...done].join(', ')})`; },
      isTaskDone: (id) => done.has(id),
    };
    const counterScene = (label: string, goal: number, taskId: string) => (h: HTMLElement, c: LessonContext): Scene => {
      let n = 0;
      const out = el('span', { class: 'mono' }, '0');
      const check = taskChecker(c, { [taskId]: () => n >= goal });
      const bump = (): void => { n += 1; out.textContent = String(n); check(); };
      const line = el('div', { class: 'fa-inline' }, `${label}：按 ${goal} 次 → `, out); h.appendChild(line);
      button(line, { label: '+1', small: true, onClick: bump });
      return { destroy() { /* nothing to stop */ }, solve() { while (n < goal) bump(); } };
    };
    const handle = sceneHost(frame, ctx, { steps: ['a', 'a', 'b'], scenes: { a: counterScene('場景 A', 3, 'task-a'), b: counterScene('場景 B', 2, 'task-b') } });
    const nav = el('div', { class: 'fa-inline' }); host.appendChild(nav);
    [0, 1, 2].forEach((i) => button(nav, { label: `步驟 ${i + 1}`, small: true, variant: 'ghost', onClick: () => handle.onStep?.(i) }));
    button(nav, { label: '看解答 A', small: true, onClick: () => { handle.onStep?.(0); void handle.solveTask?.('task-a'); } });
    button(nav, { label: '看解答 B', small: true, onClick: () => { handle.onStep?.(2); void handle.solveTask?.('task-b'); } });
    host.appendChild(log);
    note(host, '步驟 1、2 共用場景 A（狀態保留），步驟 3 換成場景 B（重新建立）。');
    return () => handle.destroy();
  },
};
export default demo;
