import type { LessonContext } from '@/types';
import { simTitle, type Scene } from '@/ui';
import { MASK24, PLAN, buildLan, hadArpExchange, plcReachedOnPlan, restoreHosts } from './logic';
import { netBench } from './netBench';

/** Index of the ARP step. */
const ARP_STEP = 2;

/** Steps 1–3: three devices on one switch; PLC1 still has its factory address. */
export function lanScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '控制網路的三台設備', '點設備看設定');
  const lab = buildLan();
  let step = ctx.currentStep;
  const bench = netBench(host, {
    lab, width: 440, height: 236, focus: 'eng1', source: 'eng1', target: PLAN.hmi1,
    roles: { eng1: '工程筆電', plc1: '產線 PLC', hmi1: '操作面板', sw1: '交換器' },
    chips: [
      { ip: PLAN.plc1, label: `PLC1 規劃 ${PLAN.plc1}` }, { ip: PLAN.plcFactory, label: `PLC1 出廠 ${PLAN.plcFactory}` }, { ip: PLAN.hmi1, label: `HMI1 ${PLAN.hmi1}` },
    ],
    draw: (d) => {
      d.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 52, ports: 5 })
        .addNode({ id: 'eng1', kind: 'laptop', label: 'ENG1', x: 72, y: 168, size: 44 })
        .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', x: 220, y: 168, size: 44 })
        .addNode({ id: 'hmi1', kind: 'hmi', label: 'HMI1', x: 368, y: 168, size: 44 });
    },
    judge: (run) => (plcReachedOnPlan(lab, run) ? ['set-plc-ip'] : []),
    onOpenFrame: (run, opened) => {
      if (step === ARP_STEP && hadArpExchange(run) && opened.has('arp-request') && opened.has('arp-reply')) ctx.completeTask('watch-arp');
    },
    onComplete: (id) => ctx.completeTask(id),
  });

  return {
    destroy: () => bench.destroy(),
    onStep(i) {
      // Frames opened while reading step 2 do not count: the ARP task starts from a closed log.
      if (i === ARP_STEP && step !== ARP_STEP) bench.collapseFrames();
      step = i;
    },
    async solve(taskId) {
      restoreHosts(lab, ['eng1', 'hmi1']);
      if (taskId === 'set-plc-ip') {
        bench.configure('plc1', { ip: PLAN.plc1, mask: MASK24, gateway: '' });
        await bench.ping('eng1', PLAN.plc1, 3);
        bench.say('做法：PLC1 改成 192.168.10.10、遮罩 255.255.255.0，和 ENG1 在同一個網段，再用 ping 驗證。');
      } else if (taskId === 'watch-arp') {
        bench.clearArp();
        await bench.ping('eng1', PLAN.hmi1, 3);
        bench.openFrame('arp-request');
        bench.openFrame('arp-reply');
        bench.say('做法：先清除 ARP 快取再 ping，紀錄最前面就會多出 ARP 請求（廣播）與 ARP 回應，各點開一次。');
      }
    },
  };
}
