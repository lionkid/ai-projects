/**
 * Learner-facing (Traditional Chinese) descriptions of Modbus frames, results and bus events.
 *
 * Everything else in this module reports codes and English details; the wording a learner reads
 * lives here. `describeRtuFrame` / `describeTcpFrame` split a frame into labelled fields for the
 * `frameView` widget (`src/ui/frameView.ts`).
 */
import { bin8, hex2, hex4 } from '../util';
import { parseRtuFrame, parseTcpFrame } from './adu';
import { toReference } from './codec';
import { COIL_OFF, COIL_ON, TABLES, exceptionInfo, functionInfo, parseRequest, readU16, toInt16, type ModbusTable } from './pdu';
import type { RtuEvent, RtuSlaveView, TransactionStatus } from './rtuBus';
import type { GatewayEvent } from './gateway';

/** Colour group of a field: address, function code, data, CRC, MBAP header, or something wrong. */
export type FrameTone = 'addr' | 'fc' | 'data' | 'crc' | 'mbap' | 'error';

export interface FrameField {
  /** Stable id of the field inside its frame (`address`, `function`, `startAddress`, `quantity`, `byteCount`, `reg0`, `crc`, …). */
  key: string;
  /** Short zh-TW label shown under the bytes. */
  label: string;
  /** Index of the first byte in the frame. */
  start: number;
  /** Number of bytes. */
  length: number;
  /** The decoded value as text. */
  valueText: string;
  /** zh-TW explanation: what the field means and how its value was obtained. */
  note: string;
  tone: FrameTone;
  /** False for bytes that are not a quantity (a checksum, an unparsable remainder): viewers then show no decimal value. */
  numeric?: boolean;
}

export type FrameRole = 'request' | 'response';

export interface DescribeContext {
  /** The request PDU a response answers; lets data fields carry real addresses instead of "1st, 2nd …". */
  requestPdu?: ArrayLike<number>;
  /** Name of a point, e.g. from a device's register documentation. */
  pointName?: (table: ModbusTable, address: number) => string | undefined;
}

/** zh-TW name of each tone, for legends. */
export const FRAME_TONE_LABELS: Record<FrameTone, string> = {
  addr: '位址',
  fc: '功能碼',
  data: '資料',
  crc: 'CRC 檢查碼',
  mbap: 'MBAP 標頭',
  error: '錯誤／例外',
};

const withHex16 = (v: number): string => `${v} (0x${hex4(v)})`;
const bits8 = (b: number): string => `${bin8(b).slice(0, 4)} ${bin8(b).slice(4)}`;

/** What usually causes each exception code (zh-TW). */
const EXCEPTION_HINTS: Record<number, string> = {
  0x01: '從站不支援這個功能碼。例如設備只提供保持暫存器，卻用 FC 04 去讀輸入暫存器。',
  0x02: '請求的位址（或「位址 + 數量」的範圍）超出這台設備的定義。最常見的原因是位址差 1（參照編號 40001 對應協定位址 0），或一次讀取跨過了沒有定義的暫存器。',
  0x03: '請求的內容本身不合法：數量超過上限、FC 05 的值不是 FF00／0000、位元組數對不上，或寫入值超出設備允許的範圍。',
  0x04: '從站在執行請求時發生無法復原的錯誤，請檢查設備本身的狀態。',
  0x05: '從站已接受請求，但需要較長時間處理；這個回應是為了避免主站逾時。',
  0x06: '從站正忙著處理一個耗時的命令，請稍後再試。',
  0x08: '從站讀取延伸記憶體時發現同位錯誤（只用在少數檔案記錄功能）。',
  0x0a: '閘道器找不到通往這個單元識別碼的路徑：路由表沒有對應的設定，或單元識別碼填錯了。',
  0x0b: '閘道器已把請求轉送到序列埠，但目標從站沒有回應：從站離線、位址不存在，或序列埠的鮑率／同位元與從站不一致。',
};

/** Name and likely cause of an exception code (zh-TW). */
export function describeException(code: number): { name: string; zh: string; hint: string } {
  const info = exceptionInfo(code);
  return { name: info.name, zh: info.zh, hint: EXCEPTION_HINTS[code] ?? '這個例外碼不在 Modbus 規範定義的常用範圍內，請查閱設備手冊。' };
}

const ITEM_WORD: Record<ModbusTable, string> = { coils: '線圈', discreteInputs: '離散輸入', inputRegisters: '暫存器', holdingRegisters: '暫存器' };

/**
 * Describe the fields of a PDU (function code + data). `at` is the index of the PDU's first
 * byte inside the surrounding frame, so the returned `start` values refer to the whole frame.
 */
export function describePdu(pduBytes: ArrayLike<number>, role: FrameRole, context: DescribeContext = {}, at = 0): FrameField[] {
  const pdu = Array.from(pduBytes, (b) => b & 0xff);
  const out: FrameField[] = [];
  if (!pdu.length) return out;
  const n = pdu.length;
  const add = (key: string, label: string, start: number, length: number, valueText: string, note: string, tone: FrameTone = 'data') => {
    out.push({ key, label, start: at + start, length, valueText, note, tone });
  };
  /** Everything from `from` on could not be interpreted. */
  const malformed = (from: number, why: string) => {
    if (from < n) out.push({ key: 'malformed', label: '無法解析', start: at + from, length: n - from, valueText: `${n - from} 個位元組`, note: why, tone: 'error', numeric: false });
  };
  const fcByte = pdu[0];

  // ---- exception response
  if (role === 'response' && fcByte & 0x80) {
    const orig = fcByte & 0x7f;
    const info = functionInfo(orig);
    add('function', '功能碼', 0, 1, `${hex2(fcByte)} 例外回應`,
      `功能碼的最高位元被設為 1：0x${hex2(fcByte)} = 0x${hex2(orig)} + 0x80，表示從站拒絕了「${info ? info.zh : `功能碼 ${hex2(orig)}`}」這個請求。原因寫在下一個位元組。`, 'error');
    if (n < 2) return out;
    const d = describeException(pdu[1]);
    add('exceptionCode', '例外碼', 1, 1, `${hex2(pdu[1])} ${d.zh}`, `${d.name}。${d.hint}`, 'error');
    malformed(2, '例外回應只有功能碼與例外碼兩個位元組，後面不應該再有資料。');
    return out;
  }

  const info = functionInfo(fcByte);
  if (!info) {
    add('function', '功能碼', 0, 1, `${hex2(fcByte)} 未知`, '這個功能碼不在本課程涵蓋的八個常用功能碼（01–06、0F、10）之內；從站若不支援會回例外碼 01。', 'fc');
    if (n > 1) add('data', '資料', 1, n - 1, `${n - 1} 個位元組`, '內容依該功能碼的定義解讀。');
    return out;
  }
  const table = info.table;
  const tinfo = TABLES[table];
  const word = ITEM_WORD[table];
  const isBits = tinfo.bits === 1;
  add('function', '功能碼', 0, 1, `${hex2(fcByte)} ${info.zh}`,
    `${info.name}（${info.zh}），作用在「${tinfo.zh}」資料表，參照編號以 ${tinfo.prefix} 開頭。`, 'fc');

  const nameOf = (address: number): string => {
    const name = context.pointName?.(table, address);
    return name ? `這是「${name}」。` : '';
  };
  const addressField = (label: string) => {
    const a = readU16(pdu, 1);
    add('startAddress', label, 1, 2, withHex16(a),
      `協定裡的位址從 0 起算，高位元組在前。位址 ${a} 對應的參照編號是 ${toReference(table, a)}（${tinfo.zh}）。${nameOf(a)}`);
    return a;
  };
  const quantityField = (address: number, verb: string) => {
    const q = readU16(pdu, 3);
    const bad = q < 1 || q > info.maxQuantity;
    add('quantity', '數量', 3, 2, `${q} 個${word}`,
      bad
        ? `這個功能碼一次只能${verb} 1–${info.maxQuantity} 個${word}；${q} 不在範圍內，從站會回例外碼 03。`
        : `從位址 ${address} ${verb}到位址 ${address + q - 1}。這個功能碼一次最多 ${info.maxQuantity} 個${word}。`,
      bad ? 'error' : 'data');
    return q;
  };
  const registerFields = (from: number, count: number, firstAddress: number | null) => {
    for (let i = 0; i < count; i++) {
      const v = readU16(pdu, from + 2 * i);
      const signed = toInt16(v);
      const a = firstAddress === null ? null : firstAddress + i;
      add(`reg${i}`, a === null ? `第 ${i + 1} 個${word}` : `${word} ${a}`, from + 2 * i, 2, withHex16(v),
        `一個暫存器 16 位元，高位元組在前 (big-endian)：0x${hex2(pdu[from + 2 * i])} × 256 + 0x${hex2(pdu[from + 2 * i + 1])} = ${v}。`
        + (signed !== v ? `若視為有號數 (int16) 則是 ${signed}。` : '')
        + (a === null ? '' : `參照編號 ${toReference(table, a)}。${nameOf(a)}`));
    }
  };
  const bitFields = (from: number, byteCount: number, firstAddress: number | null, quantity: number | null) => {
    for (let i = 0; i < byteCount; i++) {
      const b = pdu[from + i];
      const used = quantity === null ? 8 : Math.max(0, Math.min(8, quantity - 8 * i));
      const lo = firstAddress === null ? 8 * i + 1 : firstAddress + 8 * i;
      const hi = lo + Math.max(1, used) - 1;
      const states = Array.from({ length: used }, (_, k) => ((b >> k) & 1 ? 'ON' : 'OFF')).join('、');
      add(`bits${i}`, firstAddress === null ? `第 ${lo}–${hi} 個${word}` : lo === hi ? `${word} ${lo}` : `${word} ${lo}–${hi}`, from + i, 1, bits8(b),
        `每個位元代表一個${word}，最低位元 (bit 0) 是${firstAddress === null ? `第 ${lo} 個` : `位址 ${lo}`}。由低位元到高位元：${states}。`
        + (used < 8 ? `剩下的 ${8 - used} 個高位元沒有用到，補 0。` : ''));
    }
  };
  /** Start address and quantity of the request this response answers, when known and consistent. */
  const asked = (): { address: number; quantity: number } | null => {
    if (!context.requestPdu) return null;
    const r = parseRequest(context.requestPdu);
    if (!r.ok || r.request.fc !== fcByte) return null;
    const req = r.request;
    return 'quantity' in req ? { address: req.address, quantity: req.quantity } : null;
  };

  switch (info.kind) {
    case 'read': {
      if (role === 'request') {
        if (n < 5) { malformed(1, '讀取請求需要 2 個位元組的起始位址與 2 個位元組的數量。'); break; }
        const a = addressField('起始位址');
        quantityField(a, '讀');
        malformed(5, '讀取請求的 PDU 固定是 5 個位元組，後面多出來的資料不合法。');
        break;
      }
      if (n < 2) break;
      const count = pdu[1];
      const req = asked();
      const expected = isBits ? null : count / 2;
      add('byteCount', '位元組數', 1, 1, `${count}`,
        isBits
          ? `後面有 ${count} 個位元組的狀態資料，每個位元組裝 8 個${word}（數量 ÷ 8，無條件進位）。`
          : `後面有 ${count} 個位元組的資料 = ${expected} 個暫存器 × 2。`,
        count !== n - 2 || (!isBits && count % 2 !== 0) ? 'error' : 'data');
      if (count !== n - 2 || (!isBits && count % 2 !== 0)) { malformed(2, `位元組數欄位寫 ${count}，但實際跟著 ${n - 2} 個位元組，回應不完整或已損壞。`); break; }
      if (isBits) bitFields(2, count, req ? req.address : null, req ? req.quantity : null);
      else registerFields(2, count / 2, req ? req.address : null);
      break;
    }
    case 'write-single': {
      if (n < 5) { malformed(1, '寫入單一點需要 2 個位元組的位址與 2 個位元組的值。'); break; }
      const a = readU16(pdu, 1);
      add('startAddress', isBits ? '線圈位址' : '暫存器位址', 1, 2, withHex16(a),
        `協定位址從 0 起算；位址 ${a} 對應參照編號 ${toReference(table, a)}。${nameOf(a)}`);
      const v = readU16(pdu, 3);
      if (isBits) {
        const valid = v === COIL_ON || v === COIL_OFF;
        add('value', '輸出值', 3, 2, v === COIL_ON ? 'FF00 = ON' : v === COIL_OFF ? '0000 = OFF' : `${hex4(v)}（不合法）`,
          valid ? 'FC 05 只有兩個合法的值：0xFF00 表示 ON、0x0000 表示 OFF。' : 'FC 05 只接受 0xFF00 (ON) 或 0x0000 (OFF)。寫成 0x0001 是常見的錯誤，從站會回例外碼 03。',
          valid ? 'data' : 'error');
      } else {
        const signed = toInt16(v);
        add('value', '寫入值', 3, 2, withHex16(v), `16 位元的值，高位元組在前。${signed !== v ? `若視為有號數 (int16) 則是 ${signed}。` : ''}實際的工程單位要再乘上設備手冊裡的比例。`);
      }
      if (role === 'response' && out.length) out[out.length - 1].note += '寫入成功時，回應與請求一模一樣（回聲）。';
      malformed(5, '這個功能碼的 PDU 固定是 5 個位元組。');
      break;
    }
    case 'write-multiple': {
      if (n < 5) { malformed(1, '需要 2 個位元組的起始位址與 2 個位元組的數量。'); break; }
      const a = addressField('起始位址');
      const q = quantityField(a, '寫');
      if (role === 'response') {
        out[out.length - 1].note += '從站回報實際寫入的起始位址與數量，不會把資料再送回來。';
        malformed(5, '寫入多點的回應固定是 5 個位元組。');
        break;
      }
      if (n < 6) break;
      const count = pdu[5];
      const want = isBits ? Math.ceil(q / 8) : q * 2;
      const okCount = count === want && count === n - 6;
      add('byteCount', '位元組數', 5, 1, `${count}`,
        isBits ? `後面資料的位元組數 = 數量 ÷ 8 無條件進位 = ${want}。` : `後面資料的位元組數 = 數量 × 2 = ${want}。`, okCount ? 'data' : 'error');
      if (!okCount) { malformed(6, `位元組數應為 ${want}，欄位寫 ${count}，實際跟著 ${n - 6} 個位元組；從站會回例外碼 03。`); break; }
      if (isBits) bitFields(6, count, a, q);
      else registerFields(6, q, a);
      break;
    }
  }
  return out;
}

/**
 * Split a Modbus RTU frame (address, PDU, CRC) into described fields.
 *
 * @param bytes   the frame as seen on the wire, including the two CRC bytes
 * @param role    whether it travels master → slave (`request`) or back (`response`)
 * @param context optional: the request a response answers, and point names
 */
export function describeRtuFrame(bytes: ArrayLike<number>, role: FrameRole, context: DescribeContext = {}): FrameField[] {
  const frame = Array.from(bytes, (b) => b & 0xff);
  const parsed = parseRtuFrame(frame);
  if (!parsed) {
    if (!frame.length) return [];
    return [{
      key: 'malformed', label: '訊框太短', start: 0, length: frame.length, numeric: false, valueText: `${frame.length} 個位元組`,
      note: 'RTU 訊框至少要有 1 個位元組的位址、1 個位元組的功能碼和 2 個位元組的 CRC。這麼短的片段通常是雜訊，或是訊框被切斷了。', tone: 'error',
    }];
  }
  const out: FrameField[] = [];
  const unit = parsed.unitId;
  out.push({
    key: 'address', label: '從站位址', start: 0, length: 1,
    valueText: unit === 0 ? '0（廣播）' : `${unit}`,
    note: unit === 0
      ? '位址 0 是廣播：所有從站都會執行這個請求，但沒有任何一台會回應。只能用在寫入。'
      : unit > 247
        ? `合法的從站位址是 1–247；${unit} 屬於保留範圍，正常的設備不會使用。`
        : role === 'request'
          ? `主站指名要位址 ${unit} 的從站回應（合法範圍 1–247）。匯流排上的每一台都會收到這個訊框，但只有位址相符的那一台處理。`
          : `回應的從站把自己的位址 ${unit} 放在最前面，主站用它確認是誰回的。`,
    tone: unit > 247 ? 'error' : 'addr',
  });
  out.push(...describePdu(parsed.pdu, role, context, 1));
  const lo = frame[frame.length - 2], hi = frame[frame.length - 1];
  out.push(parsed.crcOk
    ? {
      key: 'crc', label: 'CRC-16', start: frame.length - 2, length: 2, numeric: false, valueText: `0x${hex4(parsed.crc)}`,
      note: `CRC-16/Modbus（多項式 0xA001、初值 0xFFFF），對前面 ${frame.length - 2} 個位元組計算得 0x${hex4(parsed.crc)}。傳送時低位元組在前，所以線上看到的是 ${hex2(lo)} ${hex2(hi)}。接收端重新計算，結果相同 → 訊框完整。`,
      tone: 'crc',
    }
    : {
      key: 'crc', label: 'CRC 錯誤', start: frame.length - 2, length: 2, numeric: false, valueText: `收到 0x${hex4(parsed.crc)} ≠ 計算 0x${hex4(parsed.crcComputed)}`,
      note: `訊框尾端帶的 CRC 是 0x${hex4(parsed.crc)}（線上順序 ${hex2(lo)} ${hex2(hi)}），但依照前面 ${frame.length - 2} 個位元組重新計算應該是 0x${hex4(parsed.crcComputed)}。兩者不同，表示訊框在傳輸途中被改動了；接收端會直接丟棄，不做任何回應。`,
      tone: 'error',
    });
  return out;
}

/**
 * Split a Modbus TCP frame (MBAP header + PDU) into described fields.
 * A TCP frame has no CRC: TCP and Ethernet already protect the data.
 */
export function describeTcpFrame(bytes: ArrayLike<number>, role: FrameRole, context: DescribeContext = {}): FrameField[] {
  const frame = Array.from(bytes, (b) => b & 0xff);
  const parsed = parseTcpFrame(frame);
  if (!parsed) {
    if (!frame.length) return [];
    return [{
      key: 'malformed', label: '訊框太短', start: 0, length: frame.length, numeric: false, valueText: `${frame.length} 個位元組`,
      note: 'Modbus TCP 訊框至少要有 7 個位元組的 MBAP 標頭和 1 個位元組的功能碼。', tone: 'error',
    }];
  }
  const out: FrameField[] = [];
  out.push({
    key: 'transactionId', label: '交易識別碼', start: 0, length: 2, valueText: withHex16(parsed.transactionId),
    note: role === 'request'
      ? '由用戶端自行編號（通常每次加 1）。伺服器會原封不動地放回回應裡，用戶端靠它把回應和請求配對。'
      : '與請求的交易識別碼相同，用戶端靠它確認這是哪一個請求的回應。',
    tone: 'mbap',
  });
  out.push({
    key: 'protocolId', label: '協定識別碼', start: 2, length: 2, valueText: parsed.protocolId === 0 ? '0 = Modbus' : `${parsed.protocolId}（不是 Modbus）`,
    note: parsed.protocolId === 0 ? 'Modbus 協定固定填 0。' : '這個欄位必須是 0；不是 0 的訊框會被伺服器忽略。',
    tone: parsed.protocolId === 0 ? 'mbap' : 'error',
  });
  out.push({
    key: 'length', label: '長度', start: 4, length: 2, valueText: `${parsed.length}`,
    note: parsed.lengthOk
      ? `這個欄位之後還有 ${parsed.length} 個位元組：單元識別碼 1 個 + PDU ${parsed.length - 1} 個。TCP 是連續的位元組串流，接收端靠這個數字知道訊框在哪裡結束。`
      : `欄位寫 ${parsed.length}，但後面實際有 ${frame.length - 6} 個位元組，訊框不完整或格式錯誤。`,
    tone: parsed.lengthOk ? 'mbap' : 'error',
  });
  out.push({
    key: 'unitId', label: '單元識別碼', start: 6, length: 1, valueText: `${parsed.unitId}${parsed.unitId === 0xff ? ' (0xFF)' : ''}`,
    note: '直接連到 Modbus TCP 設備時，設備是用 IP 位址找到的，這個欄位通常填 255 (0xFF) 或 1。經過閘道器時，它就是序列埠那一側的從站位址，閘道器靠它決定把請求轉給誰。',
    tone: 'addr',
  });
  out.push(...describePdu(parsed.pdu, role, context, 7));
  return out;
}

// ------------------------------------------------------------------ results and events

export interface StatusText {
  /** Short heading, e.g. `逾時`. */
  title: string;
  /** What the master observed. */
  text: string;
  /** What to check, most likely cause first. */
  hints: string[];
}

/** Explain the outcome of a transaction the way a commissioning engineer would read it (zh-TW). */
export function describeStatus(status: TransactionStatus, exceptionCode?: number): StatusText {
  switch (status) {
    case 'ok':
      return { title: '成功', text: '收到正確的回應：位址、功能碼與 CRC 都符合。', hints: [] };
    case 'exception': {
      const d = describeException(exceptionCode ?? 0);
      return {
        title: `例外回應 ${hex2(exceptionCode ?? 0)}（${d.zh}）`,
        text: '通訊本身是正常的：從站收到了請求，也回了一個格式正確的訊框，只是拒絕執行。問題出在請求的內容，而不是接線或序列埠設定。',
        hints: [d.hint],
      };
    }
    case 'timeout':
      return {
        title: '逾時（沒有回應）',
        text: '主站送出請求後，在時限內沒有收到任何位元組。從站可能根本沒收到、收到的是亂碼而丟棄，或是來不及回。',
        hints: [
          '從站位址是否正確？匯流排上有沒有這個位址？',
          '鮑率、同位元、停止位元是否和從站一致？不一致時從站只會看到亂碼，並保持沉默。',
          'A/B（D0/D1）是否接反？設備有沒有上電？線有沒有斷？',
          '逾時設定是否比從站的反應時間短？',
          '訊號品質：請求在途中損壞時，從站會直接丟棄而不回應。高鮑率、長距離時檢查終端電阻、偏壓電阻與支線長度。',
        ],
      };
    case 'crc-error':
      return {
        title: 'CRC 錯誤',
        text: '主站收到了一個訊框，但重新計算的 CRC 和訊框尾端的不一樣，表示內容在途中被改動了。',
        hints: [
          '有沒有兩台從站用了同一個位址？它們會同時回應，訊號互相蓋掉。',
          '終端電阻、偏壓電阻是否正確？電纜是否太長、支線太多？',
          '附近是否有變頻器、馬達電纜等雜訊源？屏蔽層是否單點接地？',
        ],
      };
    case 'frame-error':
      return {
        title: '訊框錯誤',
        text: '主站收到了一些位元組，但它們不是一個可用的回應：有同位元／框架錯誤、長度不對，或位址、功能碼和請求對不上。',
        hints: [
          '重複的從站位址會讓兩個回應撞在一起。',
          '逾時設定太短時，上一個請求遲到的回應會被當成這一次的回應。',
          '閒置狀態不確定（沒有偏壓電阻）時，訊框前後會多出雜訊字元。',
        ],
      };
    case 'broadcast':
      return { title: '廣播', text: '請求送往位址 0，所有從站都會執行，但沒有任何一台回應；主站等一段時間後繼續下一個請求。', hints: [] };
  }
}

const hexList = (bytes: number[] | undefined): string => (bytes ? bytes.map(hex2).join(' ') : '');

/** One log line (zh-TW) for an event of an RTU transaction. */
export function describeRtuEvent(ev: RtuEvent): string {
  const who = ev.who === 'master' ? '主站' : ev.who === 'bus' ? '匯流排' : ev.who;
  switch (ev.type) {
    case 'request': return `主站送出請求（${ev.bytes?.length ?? 0} 個位元組）：${hexList(ev.bytes)}`;
    case 'request-end': return '請求送完，主站釋放匯流排並開始等待';
    case 'slave-accept': return ev.code === 'broadcast' ? `${who} 收到廣播並執行（不回應）` : `${who} 收到完整的請求，位址相符，開始處理`;
    case 'slave-discard':
      switch (ev.code) {
        case 'crc-error': return `${who} 算出的 CRC 不符，丟棄訊框、不回應`;
        case 'parity-error': return `${who} 偵測到同位元錯誤，丟棄訊框、不回應`;
        case 'framing-error': return `${who} 偵測到框架錯誤 (framing error)，丟棄訊框、不回應`;
        case 'too-short': return `${who} 只收到 ${ev.bytes?.length ?? 0} 個位元組，不成訊框，丟棄`;
        case 'gap': return `${who} 發現訊框中間的停頓超過 1.5 個字元時間，丟棄訊框`;
        default: return `${who} 丟棄了收到的訊框`;
      }
    case 'slave-busy': return `${who} 還在處理上一個請求，這個請求被漏掉了`;
    case 'response': return `${who} ${ev.code === 'exception' ? '送出例外回應' : '開始回應'}：${hexList(ev.bytes)}`;
    case 'response-end': return `${who} 回應送完，釋放匯流排`;
    case 'collision': return `匯流排衝突：${(ev.nodes ?? []).map((n) => (n === 'master' ? '主站' : n)).join(' 與 ')} 同時發送，訊號互相干擾`;
    case 'glitch': return `${who} 在匯流排釋放後多收到一個雜訊字元（閒置狀態不確定）`;
    case 'master-rx': return `主站收到 ${ev.bytes?.length ?? 0} 個位元組：${hexList(ev.bytes)}`;
    case 'timeout': return '逾時：主站在時限內沒有收到任何回應';
    case 'done':
      switch (ev.code) {
        case 'ok': return '主站：回應正確';
        case 'exception': return '主站：收到例外回應（通訊正常，請求被拒絕）';
        case 'crc-error': return '主站：CRC 不符，丟棄回應';
        case 'frame-error': return '主站：收到的位元組不是可用的回應（訊框錯誤）';
        case 'broadcast': return '主站：廣播不會有回應，等待一段時間後繼續';
        default: return '主站：交易結束';
      }
  }
}

/** What one slave made of a request (zh-TW), for a per-device diagnosis line. */
export function describeSlaveOutcome(outcome: RtuSlaveView['outcome']): string {
  switch (outcome) {
    case 'accepted': return '收到正確的請求並處理';
    case 'not-addressed': return '收到正確的訊框，但位址不是自己，忽略';
    case 'crc-error': return '收到的訊框 CRC 不符，丟棄';
    case 'char-error': return '收到的字元有同位元或框架錯誤，丟棄';
    case 'too-short': return '只收到零星的位元組，丟棄';
    case 'busy': return '還在處理上一個請求，漏掉了這一個';
    case 'nothing-received': return '沒有辨認出任何字元';
    case 'offline': return '設備沒有上電';
    case 'not-connected': return '設備沒有接到這條匯流排';
  }
}

/** One log line (zh-TW) for an event of a gateway transaction. */
export function describeGatewayEvent(ev: GatewayEvent): string {
  switch (ev.type) {
    case 'tcp-request': return `閘道器從 TCP 收到請求：${hexList(ev.bytes)}`;
    case 'discard': return '閘道器丟棄了格式不正確的 TCP 訊框（不回應）';
    case 'no-route': return `路由表裡沒有單元識別碼 ${ev.unitId ?? '?'} → 回覆例外碼 0A（閘道路徑無法使用）`;
    case 'route': return `單元識別碼 ${ev.unitId ?? '?'} → 序列埠「${ev.port ?? '?'}」；拿掉 MBAP 標頭，加上位址與 CRC`;
    case 'serial-request': return `序列埠第 ${ev.attempt ?? 1} 次送出 RTU 訊框：${hexList(ev.bytes)}`;
    case 'serial-result':
      switch (ev.code) {
        case 'ok': return `從站回應：${hexList(ev.bytes)}`;
        case 'exception': return `從站回覆例外回應：${hexList(ev.bytes)}`;
        case 'timeout': return '序列埠逾時：從站沒有回應';
        case 'crc-error': return '序列埠收到的回應 CRC 不符';
        case 'frame-error': return '序列埠收到的不是可用的回應';
        case 'broadcast': return '廣播已送出（不會有回應）';
        default: return '序列埠交易結束';
      }
    case 'retry': return `重試（第 ${ev.attempt ?? 2} 次）`;
    case 'target-failed': return '重試次數用完，目標從站仍無回應 → 回覆例外碼 0B（閘道目標設備未回應）';
    case 'tcp-response': return `閘道器把回應包上 MBAP 標頭（交易識別碼不變）送回 TCP：${hexList(ev.bytes)}`;
    case 'no-response': return '這個請求不會有 TCP 回應';
  }
}
