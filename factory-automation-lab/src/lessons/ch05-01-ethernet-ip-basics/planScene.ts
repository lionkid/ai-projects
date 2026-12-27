import { dataTable, clear, controlPanel, el, ipField, kv, row, select, simTitle, split, statusPill, staticScene } from '@/ui';
import { ADDRESS_TABLE, PLAN, subnetInfo } from './logic';
import type { PlanEntry, PlanVerdict } from './logic';
import './lesson.css';

function verdictText(v: PlanVerdict): [text: string, ok: boolean] {
  switch (v.status) {
    case 'free': return ['可以用：在控制網路內，而且位址表上沒有人用', true];
    case 'used': return [`不行：${v.owner} 已經在用`, false];
    case 'network': return ['不行：這是網路位址，代表整個網段', false];
    case 'broadcast': return ['不行：這是廣播位址', false];
    case 'outside': return [`不行：不在控制網路 ${PLAN.network}/${PLAN.prefix} 裡`, false];
    case 'invalid': return ['位址格式不對', false];
  }
}

/** Steps 6–7: the address table of the control network and a subnet calculator. */
export const planScene = staticScene((host) => {
  simTitle(host, '位址規劃：新設備可以用哪個 IP？', '子網路計算');
  const panel = controlPanel(host, { compact: true });
  const r = row(panel);
  const ip = ipField(r, { label: '想用的 IP', value: '192.168.10.50', onInput: () => update() });
  const prefix = select(r, {
    label: '遮罩', value: '24', onChange: () => update(),
    options: [['16', '255.255.0.0'], ['24', '255.255.255.0'], ['25', '255.255.255.128'], ['26', '255.255.255.192'], ['30', '255.255.255.252']]
      .map(([p, m]) => ({ value: p, label: `/${p}（${m}）` })),
  });
  const pillBox = el('div', {});
  panel.appendChild(pillBox);
  const pill = statusPill(pillBox, { text: '', tone: 'muted' });
  const [left, right] = split(host);
  const info = kv(left, ['網路位址', '廣播位址', '可用主機', '主機數量', '私有位址']);
  const blocks = el('div', { class: 'l0501-line muted' });
  left.appendChild(blocks);
  const table = dataTable<PlanEntry>(right, {
    caption: '控制網路的位址表（點一列帶入計算）', compact: true, rows: ADDRESS_TABLE, rowKey: (e) => e.ip,
    onRowClick: (e) => { ip.set(e.ip); update(); },
    columns: [{ key: 'ip', label: 'IP', mono: true }, { key: 'name', label: '設備' }, { key: 'role', label: '用途' }],
  });

  function update(): void {
    const s = ip.valid ? subnetInfo(ip.value, Number(prefix.value)) : null;
    const [text, ok] = verdictText(s?.verdict ?? { status: 'invalid' });
    pill.set(text, ok ? 'ok' : 'danger');
    table.highlight(s ? [ip.value] : []);
    clear(blocks);
    if (!s) return;
    info.set('網路位址', `${s.network}/${s.prefix}`);
    info.set('廣播位址', s.broadcast);
    info.set('可用主機', `${s.first} – ${s.last}`);
    info.set('主機數量', String(s.count));
    info.set('私有位址', s.privateBlock ? `是（${s.privateBlock}）` : '不是');
    if (s.prefix !== PLAN.prefix) blocks.textContent = `注意：控制網路規劃的是 /${PLAN.prefix}，同一個網段的設備要用同一個遮罩。`;
  }
  update();
});
