import type { LessonContext } from '@/types';
import { cardSorter, note, simTitle, taskChecker, type Scene } from '@/ui';
import { lossFactor, type BigLoss } from '@/sim/production';

const EVENTS: { id: string; label: string; sublabel: string; loss: BigLoss; why?: string }[] = [
  { id: 'overload', label: 'M1 過載跳脫', sublabel: '等電工復歸，停 25 分鐘', loss: 'equipment-failure' },
  { id: 'jam', label: '倒瓶卡在導軌', sublabel: '操作員 20 秒排除，一班十幾次', loss: 'idling-and-minor-stops' },
  { id: 'slow', label: '怕溢出，把速度調慢', sublabel: '整班用設計速度的 85 % 跑', loss: 'reduced-speed' },
  { id: 'format', label: '600 ml 換 330 ml', sublabel: '換治具、調整，40 分鐘', loss: 'setup-and-adjustments' },
  { id: 'underfill', label: '液位不足被剔除', sublabel: '穩定生產中，一班 200 支', loss: 'process-defects' },
  { id: 'first', label: '換線後前 30 支報廢', sublabel: '充填量還沒穩定', loss: 'reduced-yield', why: '瓶子已經做出來，只是不合格。' },
  { id: 'dirty', label: 'B1 鏡面髒污誤觸', sublabel: '停 10 秒自動恢復', loss: 'idling-and-minor-stops' },
  { id: 'starved', label: '上游缺空瓶', sublabel: '整線等了 12 分鐘', loss: 'equipment-failure', why: '機器沒壞，但本課程把等料也算進來。' },
];

/** Feedback in the same words as the lesson text. A changeover is not called "planned" here: step 2 deducts planned stops. */
const LOSS_TEXT: Record<BigLoss, string> = {
  'equipment-failure': '非計畫停機：該生產的時間，線卻停了好幾分鐘。影響稼動率。',
  'setup-and-adjustments': '換線與調整：這段時間沒有從計畫生產時間扣掉，所以算停機。影響稼動率。',
  'idling-and-minor-stops': '短暫停機：很快就排除、通常沒人記錄的停頓。影響產能效率。',
  'reduced-speed': '速度降低：機器一直在跑，但比理想週期慢。影響產能效率。',
  'process-defects': '製程不良：穩定生產中做出的不良品。影響良率。',
  'reduced-yield': '開機不良：開機或換線後、製程穩定前做出的不良品。影響良率。',
};

/** Step 3: eight events from the shop floor, sorted by the factor they reduce. */
export function lossScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '這件事傷到哪個因子？', '六大損失');
  const sorter = cardSorter(host, {
    layout: 'columns',
    trayLabel: '現場事件',
    cards: EVENTS.map(({ id, label, sublabel }) => ({ id, label, sublabel })),
    buckets: [
      { id: 'availability', label: '稼動率損失', sublabel: '該跑卻停著' },
      { id: 'performance', label: '產能效率損失', sublabel: '在跑，但產出比理想慢' },
      { id: 'quality', label: '良率損失', sublabel: '做出來了，但不合格' },
    ],
    answer: Object.fromEntries(EVENTS.map((e) => [e.id, lossFactor(e.loss)])),
    explain: Object.fromEntries(EVENTS.map((e) => [e.id, `${e.why ?? ''}${LOSS_TEXT[e.loss]}`])),
    onChange: () => check(),
  });
  const check = taskChecker(ctx, { 'classify-losses': () => sorter.solved });
  note(host, '本課約定：幾分鐘內就排除、通常不報修的停頓算短暫停機。界線（常見為 5 分鐘）因廠而異。');
  return {
    destroy() { /* nothing running */ },
    solve(taskId) {
      if (taskId !== 'classify-losses') return;
      sorter.reset();
      sorter.solve();
    },
  };
}
