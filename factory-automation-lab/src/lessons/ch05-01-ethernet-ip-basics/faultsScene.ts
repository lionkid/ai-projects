import type { LessonContext } from '@/types';
import { simTitle, type Scene } from '@/ui';
import { MASK24, PLAN, PingLedger, buildFaults, duplicateFixed, maskFixed, restoreHosts } from './logic';
import { netBench } from './netBench';

/** Step 4: HMI2 duplicates PLC1's address, and RIO1 has a mask that is too narrow. */
export function faultsScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '兩個設定錯誤，等你找出來', '排錯');
  const lab = buildFaults();
  const ledger = new PingLedger();
  const bench = netBench(host, {
    lab, width: 440, height: 236, focus: 'eng1', source: 'eng1', target: PLAN.plc1,
    roles: { eng1: '工程筆電', plc1: '產線 PLC', hmi2: '新接上的面板', rio1: '遠端 I/O', sw1: '交換器' },
    chips: [
      { ip: PLAN.plc1, label: `PLC1 ${PLAN.plc1}` }, { ip: PLAN.hmi2, label: `HMI2 規劃 ${PLAN.hmi2}` }, { ip: PLAN.rio1, label: `RIO1 ${PLAN.rio1}` },
      { ip: PLAN.eng1, label: `ENG1 ${PLAN.eng1}` },
    ],
    draw: (d) => {
      d.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 52, ports: 5 })
        .addNode({ id: 'eng1', kind: 'laptop', label: 'ENG1', x: 57, y: 168, size: 44 })
        .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', x: 166, y: 168, size: 44 })
        .addNode({ id: 'hmi2', kind: 'hmi', label: 'HMI2', x: 274, y: 168, size: 44 })
        .addNode({ id: 'rio1', kind: 'io', label: 'RIO1', x: 383, y: 168, size: 44 });
    },
    judge: (run) => {
      ledger.record(run);
      return [
        ...(duplicateFixed(lab, ledger) ? ['fix-duplicate-ip'] : []),
        ...(maskFixed(lab, ledger) ? ['fix-mask'] : []),
      ];
    },
    onSettings: () => ledger.settingsChanged(),
    onComplete: (id) => ctx.completeTask(id),
  });

  return {
    destroy: () => bench.destroy(),
    async solve(taskId) {
      if (taskId === 'fix-duplicate-ip') {
        restoreHosts(lab, ['eng1', 'plc1']);
        ledger.settingsChanged();
        bench.configure('hmi2', { ip: PLAN.hmi2, mask: MASK24 });
        // Keep the other fault in place, but out of the way of the new address.
        if (lab.host('rio1').ip === PLAN.hmi2 || lab.host('rio1').ip === PLAN.plc1) restoreHosts(lab, ['rio1']);
        bench.clearArp();
        await bench.ping('eng1', PLAN.plc1, 5);
        await bench.ping('eng1', PLAN.hmi2, 5);
        bench.say('做法：PLC1 保留規劃的位址，把後來才接上的 HMI2 改成沒人用的 192.168.10.21；清除 ARP 快取後兩台都 ping 一次。');
      } else if (taskId === 'fix-mask') {
        restoreHosts(lab, ['eng1']);
        for (const id of ['plc1', 'hmi2']) if (lab.host(id).ip === PLAN.rio1) restoreHosts(lab, [id]);
        ledger.settingsChanged();
        bench.configure('rio1', { ip: PLAN.rio1, mask: MASK24 });
        bench.clearArp();
        await bench.ping('eng1', PLAN.rio1, 4);
        bench.say('做法：RIO1 的遮罩從 255.255.255.128 改回 255.255.255.0，它才會把 .200 的 ENG1 當成同一個網段、直接回覆。');
      }
    },
  };
}
