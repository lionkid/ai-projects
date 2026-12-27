/** Step 3: complete the ladder program; judged by where the bottles really go. */
import type { LessonContext } from '@/types';
import { simTitle, statusPill, taskChecker, type Scene } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { autoNotice, lineView } from './common';
import { refProgram, type Station } from './station';

export function programScene(host: HTMLElement, ctx: LessonContext, st: Station): Scene {
  autoNotice(host, st.enter(3));
  simTitle(host, '控制程式與輸送帶', 'PLC · Conveyor');
  const good = () => st.sortStreak >= 12 && st.countOk;
  const check = taskChecker(ctx, { 'sort-every-third': good });
  const line = lineView(host, st, {
    controls: 'keypad', strip: true, restart: true,
    onFrame() {
      ladder.setTrace(st.plc.lastTrace);
      const n = st.sortStreak;
      pill.set(!st.countOk ? '計數與實際支數不同' : n >= 12 ? '連續 12 支正確' : `連續正確 ${n}／12 支`, !st.countOk ? 'danger' : n >= 12 ? 'ok' : 'muted');
      check();
    },
  });
  const pill = statusPill(line.info, { text: '連續正確 0／12 支' });
  const ladder = new LadderView(host, {
    program: st.program, tags: st.plc.tags, editable: 'slots', showAddresses: false, label: '分揀站控制程式',
    tagChoices: { contacts: ['BottleAtCheck', 'LineRun', 'RejectValve'], coils: ['RejectValve'] },
    onEdit(p) { const run = st.keypadRun; st.setProgram(p); st.keypadRun = run; },
  });
  return {
    destroy() { line.destroy(); ladder.destroy(); },
    async solve() {
      const p = refProgram();
      ladder.setProgram(p);
      st.setProgram(p);
      st.keypadRun = true;
      await line.fastForward(good, 90);
    },
  };
}
