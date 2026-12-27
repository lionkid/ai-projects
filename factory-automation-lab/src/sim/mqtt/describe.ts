/**
 * Learner-facing (zh-TW) wording for MQTT packets, refusals and broker events, plus a compact
 * protocol-notation label for sequence diagrams. The simulation itself only produces codes.
 */
import type { BrokerEvent, CloseReason, ConnectRefusal, MqttPacket } from './broker';

/**
 * Short protocol-notation label, language neutral: `PUBLISH q1 #7 DUP line1/temp`,
 * `SUBACK #2 → QoS 1`, `CONNACK rc=5`.
 */
export function packetLabel(p: MqttPacket): string {
  const id = p.packetId != null ? ` #${p.packetId}` : '';
  switch (p.type) {
    case 'CONNECT': return `CONNECT ${p.clientId}`;
    case 'CONNACK': return p.returnCode ? `CONNACK rc=${p.returnCode}` : `CONNACK${p.sessionPresent ? ' SP=1' : ''}`;
    case 'PUBLISH': return `PUBLISH q${p.qos ?? 0}${id}${p.dup ? ' DUP' : ''}${p.retain ? ' R' : ''} ${p.topic ?? ''}`;
    case 'SUBSCRIBE': return `SUBSCRIBE${id} ${p.topic ?? ''} q${p.qos ?? 0}`;
    case 'SUBACK': return p.returnCode === 0x80 ? `SUBACK${id} 0x80` : `SUBACK${id} → QoS ${p.returnCode ?? 0}`;
    case 'UNSUBSCRIBE': return `UNSUBSCRIBE${id} ${p.topic ?? ''}`;
    default: return `${p.type}${id}`;
  }
}

/** One or two zh-TW sentences explaining what a packet means in its exchange. */
export function describePacket(p: MqttPacket): string {
  const lost = p.lost ? '（這個封包在途中遺失，對方沒有收到。）' : '';
  switch (p.type) {
    case 'CONNECT': {
      const c = p.connect;
      const parts = c ? [
        `Client ID「${p.clientId}」`,
        c.cleanSession ? 'Clean Session = 1（不保留舊 session）' : 'Clean Session = 0（要求沿用／保留 session）',
        c.keepAliveS > 0 ? `Keep Alive ${c.keepAliveS} 秒` : 'Keep Alive 0（停用）',
        c.will ? `遺囑 Will：${c.will.topic}（QoS ${c.will.qos}${c.will.retain ? '，retain' : ''}）` : '沒有遺囑',
        c.username != null ? `使用者 ${c.username}` : '匿名',
      ] : [];
      return `Client 要求建立連線：${parts.join('、')}。${lost}`;
    }
    case 'CONNACK':
      if (p.returnCode) return `Broker 拒絕連線，return code ${p.returnCode}：${describeConnackCode(p.returnCode)}`;
      return `Broker 接受連線。Session Present = ${p.sessionPresent ? '1：Broker 還留著這個 Client ID 的訂閱與未送達訊息' : '0：這是一個全新的 session'}。`;
    case 'PUBLISH': {
      const who = p.dir === 'c2b' ? 'Client 發布訊息到 Broker' : 'Broker 把訊息轉送給訂閱者';
      const q = p.qos === 0 ? 'QoS 0：送出就算數，不等回覆。' : p.qos === 1 ? `QoS 1：要等 PUBACK（Packet ID ${p.packetId}）。` : `QoS 2：四步交握的第一步（Packet ID ${p.packetId}）。`;
      const dup = p.dup ? 'DUP = 1：這是重送，對方可能已經收過。' : '';
      const ret = p.retain ? (p.dir === 'c2b' ? (p.payload === '' ? 'RETAIN = 1 且 payload 為空：清除這個 topic 的保留訊息。' : 'RETAIN = 1：Broker 會保留這則訊息給之後才訂閱的人。') : 'RETAIN = 1：這是 Broker 保留的舊訊息，不是剛剛才發布的。') : '';
      return `${who}，topic「${p.topic}」。${q}${dup}${ret}${lost}`;
    }
    case 'PUBACK': return `確認收到 QoS 1 訊息（Packet ID ${p.packetId}），發送端可以丟掉備份。${lost}`;
    case 'PUBREC': return `QoS 2 第二步：接收端已收下訊息（Packet ID ${p.packetId}），之後同一個 ID 的重送都不會被當成新訊息。${lost}`;
    case 'PUBREL': return `QoS 2 第三步：發送端通知「可以放行」（Packet ID ${p.packetId}），接收端此時才把訊息往下交付。${lost}`;
    case 'PUBCOMP': return `QoS 2 第四步：交握完成，雙方都可以釋放 Packet ID ${p.packetId}。${lost}`;
    case 'SUBSCRIBE': return `訂閱 topic filter「${p.topic}」，希望的最高 QoS 為 ${p.qos ?? 0}。`;
    case 'SUBACK': return p.returnCode === 0x80 ? 'Broker 拒絕這個訂閱（return code 0x80），通常是 ACL 沒有讀取權限。' : `訂閱成功，Broker 核准的最高 QoS 為 ${p.returnCode ?? 0}；實際送達的 QoS 是「發布 QoS」與它兩者取小。`;
    case 'UNSUBSCRIBE': return `取消訂閱「${p.topic}」。`;
    case 'UNSUBACK': return '取消訂閱完成。';
    case 'PINGREQ': return 'Keep Alive 心跳：Client 在一個 Keep Alive 週期內沒有其他封包可送時，送 PINGREQ 告訴 Broker「我還在」。';
    case 'PINGRESP': return 'Broker 回應心跳。';
    case 'DISCONNECT': return 'Client 正常離線：Broker 收到 DISCONNECT 就會丟掉遺囑，不會發布 Will。';
  }
}

/** zh-TW meaning of a CONNACK return code (MQTT 3.1.1 Table 3.1). */
export function describeConnackCode(code: number): string {
  switch (code) {
    case 0: return '連線已接受。';
    case 1: return 'Broker 不支援 Client 要求的 MQTT 協定版本。';
    case 2: return 'Client ID 不被接受（例如空的 Client ID 卻要求保留 session）。';
    case 3: return 'Broker 目前無法服務（例如連線數已滿）。';
    case 4: return '使用者名稱或密碼錯誤。';
    case 5: return '未授權：這個 Client 不被允許連線（例如 Broker 不接受匿名）。';
    default: return `未知的 return code ${code}。`;
  }
}

/** zh-TW explanation of a failed connection attempt, with the usual remedy. */
export function describeConnectRefusal(reason: ConnectRefusal): string {
  switch (reason) {
    case 'unacceptable-protocol-version': return 'CONNACK 1：Broker 不支援這個 MQTT 版本。把 Client 的協定版本改成 3.1.1。';
    case 'identifier-rejected': return 'CONNACK 2：Client ID 被拒絕。Clean Session = 0 時一定要給固定的 Client ID。';
    case 'server-unavailable': return 'CONNACK 3：Broker 無法服務，連線數已達上限。';
    case 'bad-username-or-password': return 'CONNACK 4：使用者名稱或密碼錯誤。檢查帳號設定（注意大小寫）。';
    case 'not-authorized': return 'CONNACK 5：未授權。Broker 不接受匿名連線，請填入使用者名稱與密碼。';
    case 'network-unreachable': return '連不到 Broker：位址沒有回應（Broker 沒開、IP 填錯，或網路不通）。這一層還沒輪到 MQTT。';
    case 'connection-refused': return 'TCP 連線被拒：那個 port 沒有服務在聽。MQTT 預設 1883，TLS 預設 8883。';
    case 'tls-required': return 'TLS 交握失敗：這個 port 只接受 TLS 連線（通常是 8883），Client 卻用明文連。';
    case 'tls-not-offered': return 'TLS 交握失敗：這個 port 是明文 MQTT（通常是 1883），Client 卻要求 TLS。';
    case 'protocol-error': return 'CONNECT 封包內容不合法（例如 Will topic 含萬用字元），Broker 直接關閉連線。';
  }
}

/** zh-TW wording for the reason a client's connection ended. */
export function describeCloseReason(reason: CloseReason): string {
  switch (reason) {
    case 'client-disconnect': return 'Client 送出 DISCONNECT 正常離線。';
    case 'connection-lost': return '連線中斷（沒有送出 DISCONNECT）。';
    case 'session-taken-over': return '另一個連線用了相同的 Client ID，Broker 把舊連線踢掉。';
    case 'keepalive-timeout': return 'Broker 在 1.5 倍 Keep Alive 時間內沒收到任何封包，判定離線。';
    case 'server-shutdown': return 'Broker 停止服務。';
  }
}

/** zh-TW wording for a broker event. */
export function describeBrokerEvent(e: BrokerEvent): string {
  const who = e.clientId ? `「${e.clientId}」` : '';
  const topic = e.topic ? `「${e.topic}」` : '';
  switch (e.kind) {
    case 'client-connected': return `${who} 已連線。`;
    case 'client-disconnected': return `${who} 的連線已關閉。`;
    case 'connect-refused': return `連線被拒：${e.detail}`;
    case 'keepalive-timeout': return `${who} 超過 1.5 × Keep Alive 沒有任何封包，Broker 判定它已離線並關閉連線。`;
    case 'session-taken-over': return `${who}：相同 Client ID 的新連線進來，舊連線被踢掉。`;
    case 'session-resumed': return `${who} 的 session 還在：訂閱照舊，補送離線期間的 QoS 1/2 訊息。`;
    case 'session-discarded': return `${who} 以 Clean Session = 1 連線，舊 session（訂閱與排隊訊息）被丟棄。`;
    case 'will-published': return `Broker 代替 ${who} 發布遺囑到 ${topic}。`;
    case 'retained-stored': return `${topic} 的保留訊息已更新。`;
    case 'retained-cleared': return `${topic} 的保留訊息已清除（收到空 payload 的 retain 訊息）。`;
    case 'message-queued': return `${who} 不在線上，QoS 1/2 訊息先替它排隊。`;
    case 'queue-overflow': return `${who} 的離線佇列滿了，新訊息被丟棄。`;
    case 'publish-denied': return `${who} 沒有發布到 ${topic} 的權限（ACL），訊息被丟棄；MQTT 3.1.1 不會通知發布者。`;
    case 'subscribe-denied': return `${who} 沒有訂閱 ${topic} 的權限（ACL），SUBACK 回 0x80。`;
    case 'event-storm': return '偵測到訊息迴圈：有 Client 把收到的訊息又發布回自己訂閱的 topic。';
  }
}
