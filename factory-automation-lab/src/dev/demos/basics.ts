/** Gallery demo: the generic controls every lesson can use. */
import type { DevDemo } from '@/app/devGallery';
import {
  el, simTitle, controlPanel, row, slider, toggle, button, select, readout, kv, note, legend,
  textField, numberField, ipField, selectField, configPanel, logConsole, led, statusPill, meter, tabs, dataTable,
  codeEditor, deviceIcon, DEVICE_KINDS, DEVICE_LABELS, Plot2D, presetChips, mdElement,
} from '@/ui';

const demo: DevDemo = {
  title: '基本元件',
  mount(host) {
    simTitle(host, '表單與設定面板', 'form.ts');
    const cfg = configPanel(host, { title: '閘道器 GW-1', subtitle: '192.168.1.20' });
    const log = logConsole(host, { title: '事件紀錄', height: 110 });
    ipField(cfg.body, { label: 'IP 位址', value: '192.168.1.20', onChange: (v) => log.log(`IP → ${v}`, { level: 'ok' }) });
    selectField(cfg.body, { label: '鮑率', value: '9600', options: ['9600', '19200', '38400'].map((v) => ({ value: v, label: v })), onChange: (v) => log.log(`baud → ${v}`) });
    numberField(cfg.body, { label: '回應逾時', value: 1000, min: 10, max: 10000, integer: true, unit: 'ms', onChange: (v) => log.log(`timeout → ${v} ms`) });
    textField(cfg.body, { label: '裝置名稱', value: 'conv-io-1', mono: true, validate: (v) => (/^[a-z0-9-]+$/.test(v) ? null : '只能用小寫英數與連字號'), onChange: (v) => log.log(`name → ${v}`) });
    cfg.setStatus('已連線', 'ok');
    button(cfg.footer, { label: '套用', variant: 'primary', small: true, onClick: () => log.log('設定已套用', { level: 'ok', t: '0.000 s' }) });

    simTitle(host, '指示燈、狀態與量表', 'indicators.ts');
    const r1 = el('div', { class: 'fa-inline' }); host.appendChild(r1);
    led(r1, { label: 'PWR', color: 'green', state: true });
    led(r1, { label: 'RUN', color: 'green', state: 'blink' });
    led(r1, { label: 'ERR', color: 'red', state: false });
    led(r1, { label: 'TX', color: 'amber', state: 'fast' });
    statusPill(r1, { text: 'RUN', tone: 'ok' });
    statusPill(r1, { text: '逾時', tone: 'danger' });
    const m = meter(host, { label: '負載', max: 5, unit: 'A', warn: 4, danger: 4.8, value: 2.2 });

    simTitle(host, '滑桿、切換與讀值', 'controls.ts');
    const panel = controlPanel(host);
    slider(panel, { label: '電流', min: 0, max: 5, step: 0.1, value: 2.2, unit: 'A', onInput: (v) => { m.set(v); plot.push(performance.now() / 1000 - t0, [v]); } });
    toggle(panel, { label: '啟用終端電阻', value: true, onChange: (v) => log.log(`終端電阻 ${v ? 'ON' : 'OFF'}`, { level: v ? 'ok' : 'warn' }) });
    select(panel, { label: '模式', value: 'a', options: [{ value: 'a', label: 'Sink' }, { value: 'b', label: 'Source' }] });
    const rr = row(panel);
    const ro = readout(rr, { label: '線電壓 =', unit: 'V', minWidth: '6ch' }); ro.set(23.87, 2);
    presetChips(rr, [{ label: '情境 A', apply: () => log.log('情境 A') }, { label: '情境 B', apply: () => log.log('情境 B') }], { label: '情境' });
    const k = kv(host, ['TX', 'RX', 'CRC 錯誤']); k.set('TX', 12, 0); k.set('RX', 11, 0); k.set('CRC 錯誤', 1, 0);
    legend(host, [{ color: 'var(--wire-hot)', label: '+24 V' }, { color: 'var(--wire-0v)', label: '0 V' }, { color: 'var(--wire-float)', label: '浮接' }]);
    const t0 = performance.now() / 1000;
    const plot = new Plot2D(host, { title: '電流', series: [{ name: 'I' }], xWindow: 10, height: 130, yRange: [0, 5] });

    simTitle(host, '分頁、表格與程式編輯器', 'tabs.ts / table.ts / codeEditor.ts');
    const tb = tabs(host, [{ id: 'reg', label: '暫存器' }, { id: 'code', label: '程式' }, { id: 'icons', label: '圖示' }]);
    tb.setBadge('code', '1');
    const table = dataTable<{ addr: number; name: string; value: number }>(tb.panels.reg, {
      columns: [{ key: 'addr', label: '位址', mono: true, align: 'right', width: '5em' }, { key: 'name', label: '名稱' }, { key: 'value', label: '值', mono: true, align: 'right' }],
      rows: [{ addr: 0, name: '溫度 PV', value: 253 }, { addr: 1, name: '溫度 SV', value: 300 }, { addr: 2, name: '狀態字', value: 5 }],
      rowKey: (r) => String(r.addr), onRowClick: (r) => { table.highlight([String(r.addr)]); log.log(`選取位址 ${r.addr}`); }, compact: true,
    });
    const ed = codeEditor(tb.panels.code, { value: 'IF Start AND NOT Stop THEN\n  Motor := TRUE;\nEND_IF;\n', rows: 5, onChange: () => ed.setErrors([]) });
    ed.setErrors([{ line: 2, message: '示範用的錯誤標記' }]);
    const grid = el('div', { class: 'fa-inline' }); tb.panels.icons.appendChild(grid);
    for (const kind of DEVICE_KINDS) grid.appendChild(el('span', { style: { display: 'inline-flex', flexDirection: 'column', alignItems: 'center', width: '5.5rem', fontSize: '0.7rem' } }, deviceIcon(kind, 44), DEVICE_LABELS[kind]));
    host.appendChild(mdElement('> [!FIELD]\n> 這一頁只給開發者看：[[PLC]]、[[RS-485]] 等名詞可以點開。\n\n> [!WARN]\n> 常見錯誤的提示框。\n\n> [!DANGER]\n> 安全警告的提示框。\n\n> [!TIP]\n> 一般提示。'));
    note(host, '以上元件都來自 @/ui。');
    return () => { plot.destroy(); };
  },
};
export default demo;
