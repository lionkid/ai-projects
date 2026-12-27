/** The table of connectivity tests shared by the VLAN and the trunk scene. */
import { button, controlPanel, dataTable, logConsole, row, split, statusPill } from '@/ui';
import type { NetDiagram } from '@/ui/netDiagram';
import type { TraceEvent } from '@/sim/net';
import { runTest, wanted, type Lab, type LinkTest } from './logic';
import { Player, vlanTone } from './player';

export interface TestBoard {
  /** Every test has been run against the present settings and gave the wanted result. */
  readonly allPass: boolean;
  /** Settings changed: stop the playback and forget the results. */
  invalidate(): void;
  run(speed?: number): Promise<void>;
  say(text: string, level?: 'ok' | 'warn' | 'muted'): void;
  destroy(): void;
}

export function testBoard(host: HTMLElement, o: { lab: Lab; diagram: NetDiagram; tests: LinkTest[]; vlanOf: (hostId: string) => number; onDone: () => void; onEvent?: (e: TraceEvent) => void }): TestBoard {
  const results = new Map<string, { pass: boolean; text: string }>();
  const r = row(controlPanel(host, { compact: true }));
  button(r, { label: '執行連線測試', variant: 'primary', onClick: () => { void run(); } });
  const pill = statusPill(r, { text: '尚未測試', tone: 'muted' });
  const [left, right] = split(host);
  const table = dataTable<LinkTest>(left, {
    compact: true, rowKey: (t) => t.key, rows: o.tests,
    columns: [
      { key: 'label', label: '測試' },
      { key: 'want', label: '目標', render: wanted },
      { key: 'got', label: '結果', render: (t) => { const x = results.get(t.key); return x ? `${x.pass ? '✓' : '✕'} ${x.text}` : '—'; } },
    ],
  });
  const log = logConsole(right, { title: '每一跳的紀錄', height: 150 });
  const player = new Player(o.lab, o.diagram, log);
  const macOwner = new Map(Object.values(o.lab.hosts).map((h) => [h.iface().mac, h.id]));

  async function run(speed = 1.8): Promise<void> {
    const id = player.begin();
    results.clear();
    table.setRows(o.tests);
    pill.set('測試中…', 'accent');
    for (const t of o.tests) {
      const out = runTest(o.lab, t);
      log.log(`── ${t.label} ──`, { level: 'tx' });
      const finished = await player.play(id, out.events, out.t0, {
        speed, onEvent: o.onEvent,
        tone: (e) => vlanTone(o.vlanOf(macOwner.get(e.frame?.src ?? '') ?? '')),
      });
      if (!finished) return;
      results.set(t.key, out);
      table.setRows(o.tests);
      log.log(`${t.label}：${out.text}（${wanted(t)}）`, { level: out.pass ? 'ok' : 'error' });
    }
    const good = o.tests.filter((t) => results.get(t.key)?.pass).length;
    pill.set(`${good} / ${o.tests.length} 項符合目標`, good === o.tests.length ? 'ok' : 'danger');
    o.onDone();
  }

  return {
    get allPass() { return o.tests.every((t) => results.get(t.key)?.pass === true); },
    invalidate() {
      player.abort();
      results.clear();
      table.setRows(o.tests);
      pill.set('設定已變更，請重新測試', 'warn');
    },
    run,
    say(text, level = 'muted') { log.log(text, { level }); },
    destroy() { player.abort(); },
  };
}
