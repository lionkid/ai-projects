import type { LessonContext } from '@/types';
import { simTitle, type Scene } from '@/ui';
import { PLAN, buildRouted, gatewayWorks, restoreHosts, returnPathWorks } from './logic';
import { netBench } from './netBench';

/** Step 5: router R1 between the control network and the office network. */
export function routedScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '控制網路 ⇄ R1 ⇄ 辦公網路', '跨網段');
  const lab = buildRouted();
  const bench = netBench(host, {
    lab, width: 440, height: 292, focus: 'scada1', source: 'scada1', target: PLAN.mes1,
    roles: { scada1: 'SCADA 伺服器', plc1: '產線 PLC', mes1: 'MES 伺服器', sw1: '交換器', r1: '路由器' },
    chips: [
      { ip: PLAN.mes1, label: `MES1 ${PLAN.mes1}` }, { ip: PLAN.gateway, label: `R1 ${PLAN.gateway}` }, { ip: PLAN.plc1, label: `PLC1 ${PLAN.plc1}` },
    ],
    draw: (d) => {
      d.addZone({ id: 'ot', label: '控制 192.168.10.0/24', x: 4, y: 4, w: 278, h: 284, tone: 'accent' })
        .addZone({ id: 'it', label: '辦公 10.20.0.0/24', x: 290, y: 4, w: 146, h: 284, tone: 'data' })
        .addNode({ id: 'r1', kind: 'router', label: 'R1', x: 286, y: 62, ports: ['ot', 'it'] })
        .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 120, y: 124, ports: 5 })
        .addNode({ id: 'scada1', kind: 'server', label: 'SCADA1', x: 72, y: 224, size: 44 })
        .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', x: 200, y: 224, size: 44 })
        .addNode({ id: 'mes1', kind: 'server', label: 'MES1', x: 364, y: 190, size: 44 });
    },
    judge: (run) => [...(gatewayWorks(run) ? ['set-gateway'] : []), ...(returnPathWorks(run) ? ['fix-return-path'] : [])],
    onComplete: (id) => ctx.completeTask(id),
  });

  return {
    destroy: () => bench.destroy(),
    async solve(taskId) {
      if (taskId === 'set-gateway') {
        restoreHosts(lab, ['mes1', 'scada1']);
        if (lab.host('plc1').ip !== PLAN.plc1) restoreHosts(lab, ['plc1']);
        bench.configure('scada1', { gateway: PLAN.gateway });
        await bench.ping('scada1', PLAN.mes1, 4);
        bench.say('做法：SCADA1 的預設閘道填 R1 在控制側的位址 192.168.10.1。閘道一定要在自己的網段裡，不是填對面的 10.20.0.1。');
      } else if (taskId === 'fix-return-path') {
        restoreHosts(lab, ['mes1', 'plc1']);
        if (lab.host('scada1').ip !== PLAN.scada1) restoreHosts(lab, ['scada1']);
        bench.configure('plc1', { gateway: PLAN.gateway });
        await bench.ping('mes1', PLAN.plc1, 4);
        bench.say('做法：MES1 的請求本來就到得了 PLC1，缺的是回程。PLC1 也要設預設閘道 192.168.10.1，回覆才出得去。');
      }
    },
  };
}
