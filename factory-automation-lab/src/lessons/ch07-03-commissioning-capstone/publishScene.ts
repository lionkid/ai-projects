/** Step 6: map the PLC count to an MQTT topic; the dashboard already subscribes to the agreed one. */
import type { LessonContext } from '@/types';
import { configPanel, el, selectField, simTitle, statusPill, taskChecker, textField, type Scene } from '@/ui';
import { describeTopicIssue, validateTopicName } from '@/sim/mqtt';
import { autoNotice, lineView, netView } from './common';
import { COUNT_TOPIC, PLC_MAP, PUBLISH_REF, type PublishCfg, type SourceTag, type Station } from './station';

export function publishScene(host: HTMLElement, ctx: LessonContext, st: Station): Scene {
  autoNotice(host, st.enter(6));
  st.pressStart();
  simTitle(host, '把計數發布到 MQTT', 'EDGE1 → BROKER1 · 1883');
  const net = netView(host, st, () => st.lastPublish, 'MQTT PUBLISH');

  const cp = configPanel(host, { title: 'EDGE1 發布設定', subtitle: '每秒讀 PLC1，值有變化才發布' });
  const fTag = selectField<SourceTag>(cp.body, { label: '來源（PLC1 的暫存器）', options: PLC_MAP.map((m) => ({ value: m.tag, label: `${m.address}：${m.zh}` })), value: st.publishCfg.tag, onChange: (v) => st.setPublish({ tag: v }) });
  const fTopic = textField(cp.body, {
    label: 'Topic', value: st.publishCfg.topic, mono: true, width: '100%',
    validate: (v) => { const c = validateTopicName(v); return c.ok ? null : describeTopicIssue(c); },
    onChange: (v) => { if (validateTopicName(v).ok) st.setPublish({ topic: v }); },
  });
  fTopic.el.style.gridColumn = '1 / -1';   // the whole topic must be readable
  const fFormat = selectField<PublishCfg['format']>(cp.body, { label: '內容格式', options: [{ value: 'json', label: 'JSON（值＋品質＋時間）' }, { value: 'raw', label: '純數字' }], value: st.publishCfg.format, onChange: (v) => st.setPublish({ format: v }) });

  fFormat.el.style.gridColumn = '1 / -1';  // the longest option must not be clipped

  const dash = el('div', { class: 'cap-screen' });
  const big = el('span', { class: 'big' }, '—'), sub = el('span', { class: 'sub' });
  dash.append(el('b', {}, '儀表板｜已檢查數量'), big);
  const pill = statusPill(dash, { text: '尚未收到' });
  dash.append(sub);
  host.append(dash, el('div', { class: 'cap-empty' }, '儀表板訂閱的 topic：', el('code', {}, COUNT_TOPIC), '，讀取 JSON 的 ', el('code', {}, 'value'), ' 欄位。'));
  const seen = el('div', { class: 'cap-empty' });
  host.append(seen);

  const good = () => st.dash.good && st.dashMatches.length >= 3;
  const check = taskChecker(ctx, { 'publish-count': good });
  let frame = 0;
  const line = lineView(host, st, {
    controls: 'plc',
    onFrame() {
      if (++frame % 6 === 0) {
        big.textContent = st.dash.value === null ? '—' : String(st.dash.value);
        pill.set(st.dash.good ? '更新中' : st.dash.polls ? '內容無法解讀' : '尚未收到', st.dash.good ? 'ok' : st.dash.polls ? 'danger' : 'muted');
        sub.textContent = `PLC 內的值 ${st.count}`;
        const last = st.broker.log.filter((p) => p.type === 'PUBLISH' && p.dir === 'c2b').at(-1);
        seen.textContent = last ? `broker 最近收到：${last.topic} ← ${last.payload}` : 'broker 還沒有收到任何發布。';
      }
      check();
    },
  });
  return {
    destroy() { net.destroy(); line.destroy(); },
    async solve() {
      fTag.set(PUBLISH_REF.tag, { silent: true }); fTopic.set(PUBLISH_REF.topic, { silent: true }); fFormat.set(PUBLISH_REF.format, { silent: true });
      st.setPublish(PUBLISH_REF);
      cp.setStatus('與約定一致', 'ok');
      if (!st.plc.tags.bool('LineRun')) st.pressStart();
      await line.fastForward(good, 40);
    },
  };
}
