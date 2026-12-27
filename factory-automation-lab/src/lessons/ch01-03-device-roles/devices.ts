import type { DeviceKind } from '@/ui';

export type DeviceGroup = 'control' | 'comms' | 'info';
export type DeviceId = 'plc' | 'rio' | 'hmi' | 'vfd' | 'safety' | 'switch' | 'router' | 'gateway' | 'serial' | 'ap' | 'edge' | 'scada';

export interface Device {
  id: DeviceId;
  group: DeviceGroup;
  kind: DeviceKind;
  name: string;
  does: string;
  ports: string;
  setup: string;
  mistake: string;
}

export const GROUPS: { id: DeviceGroup; label: string }[] = [
  { id: 'control', label: '控制類：決定、執行與操作動作' },
  { id: 'comms', label: '通訊類：讓設備互通' },
  { id: 'info', label: '資訊類：收集、顯示、運算' },
];

export const DEVICES: Device[] = [
  {
    id: 'plc', group: 'control', kind: 'plc', name: 'PLC',
    does: '反覆讀入輸入、執行程式、寫出輸出，典型每幾毫秒到幾十毫秒一輪。產線的動作由它決定。',
    ports: '數位／類比 I/O 端子、RJ45 乙太網路，許多機種另有 RS-485 端子。',
    setup: 'I/O 組態、IP 位址、控制程式、通訊對象。',
    mistake: '程式沒問題，卻忘了接輸入模組的公共端 COM，整排輸入都不亮。',
  },
  {
    id: 'rio', group: 'control', kind: 'io', name: '遠端 I/O',
    does: '把遠處的輸入與輸出收集起來，用一條網路線和 PLC 交換。它搬運訊號，不執行主要的控制程式。',
    ports: '數位／類比 I/O 端子、乙太網路或現場匯流排接口（常有兩個埠可以串接）。',
    setup: '位址或站名、模組排列、更新週期、斷線時輸出要歸零還是保持。',
    mistake: '實際插的模組順序和組態不一致，PLC 連不上這一站。',
  },
  {
    id: 'hmi', group: 'control', kind: 'hmi', name: 'HMI',
    does: '機台旁的操作畫面：看狀態、改設定、確認警報。它把操作寫給 PLC，動作仍由 PLC 執行。',
    ports: 'RJ45 乙太網路、24 V 電源端子，部分機種有串列埠與 USB。',
    setup: 'IP 位址、要連的 PLC、畫面元件對應的標籤、使用者權限。',
    mistake: 'PLC 換了 IP 或標籤改名，畫面上的數值全變成錯誤符號。',
  },
  {
    id: 'vfd', group: 'control', kind: 'drive', name: '變頻器',
    does: '改變輸出的頻率與電壓，讓交流馬達平順啟動並無段變速。',
    ports: '三相動力端子、控制端子（啟停、0–10 V 或 4–20 mA）、RS-485 或乙太網路。',
    setup: '馬達額定電壓、電流與頻率，加減速時間，命令來源，站號。',
    mistake: '命令來源還停在面板，PLC 送出的啟動命令完全沒作用。',
  },
  {
    id: 'safety', group: 'control', kind: 'safety', name: '安全繼電器',
    does: '監看急停、安全門等雙通道回路，一有動作或線路異常就切斷危險動作的動力。',
    ports: '雙通道輸入端子、安全輸出接點、復歸與回授（監看接觸器）端子。',
    setup: '通常靠接線與旋鈕：自動或手動復歸、是否監看回授。',
    mistake: '把兩個通道並在一起只接一條，失去偵測單一故障的能力。',
  },
  {
    id: 'switch', group: 'comms', kind: 'switch', name: '交換器',
    does: '把多台乙太網路設備接成同一個網路，依 MAC 位址把訊框送到正確的埠（第 2 層）。',
    ports: '多個 RJ45 或 M12 埠，部分有光纖埠。',
    setup: '非管理型插上就能用；管理型可設 VLAN、環狀備援、埠鏡像與診斷。',
    mistake: '用非管理型交換器把線接成一圈，廣播風暴癱瘓整個網路。',
  },
  {
    id: 'router', group: 'comms', kind: 'firewall', name: '路由器／防火牆',
    does: '依 IP 位址在不同網段之間轉送（第 3 層），並用規則決定哪些連線可以通過。',
    ports: '至少兩個網路介面，每個介面屬於不同網段。',
    setup: '各介面的 IP、路由、放行規則、NAT。',
    mistake: '設備沒填預設閘道，同網段都通，一跨網段就不通。',
  },
  {
    id: 'gateway', group: 'comms', kind: 'gateway', name: '協定閘道器',
    does: '看懂一種協定，再改寫成另一種（第 7 層），例如把 Modbus TCP 的請求改寫成 Modbus RTU。',
    ports: '依型式而定，常見一側是 RJ45、另一側是 RS-485 端子。',
    setup: 'IP 位址、串列鮑率與同位、站號或資料的對應、逾時時間。',
    mistake: '串列側的鮑率或同位和設備不同：閘道器 Ping 得到，設備卻都逾時。',
  },
  {
    id: 'serial', group: 'comms', kind: 'serial-server', name: '串列伺服器',
    does: '把串列埠搬到網路上：位元組原封不動地送過去，不看內容，也不翻譯協定。',
    ports: 'RS-232／422／485（DB9 或端子）與 RJ45。',
    setup: 'IP 位址、TCP 埠、串列參數；電腦端常搭配虛擬 COM 埠。',
    mistake: '以為它會把 Modbus RTU 變成 Modbus TCP，結果對方看不懂收到的內容。',
  },
  {
    id: 'ap', group: 'comms', kind: 'ap', name: '無線 AP',
    does: '讓移動或不方便拉線的設備用無線電連上有線網路。',
    ports: 'RJ45（常可由網路線供電）、天線接頭。',
    setup: 'SSID、頻段與頻道、加密方式、允許連線的設備。',
    mistake: '只量空曠時的訊號，等金屬貨架與機台就位後才發現死角。',
  },
  {
    id: 'edge', group: 'info', kind: 'pc', name: '工業電腦／邊緣閘道',
    does: '在現場收集多台設備的資料，做整理、暫存與運算，再送到上層或雲端。',
    ports: '多個 RJ45、USB，常有串列埠；可選無線或行動網路。',
    setup: '資料來源、上傳的主題與頻率、斷線暫存、帳號憑證與更新。',
    mistake: '沒設斷線暫存，網路一斷，那段時間的資料就永遠缺了一塊。',
  },
  {
    id: 'scada', group: 'info', kind: 'server', name: 'SCADA 伺服器',
    does: '集中監看整條線或整座廠：總覽畫面、警報、趨勢與歷史紀錄，典型每秒更新。',
    ports: 'RJ45 乙太網路，常有兩張網路卡。',
    setup: '通訊驅動、標籤與輪詢週期、警報條件、使用者權限、備份。',
    mistake: '把需要毫秒反應的聯鎖寫在 SCADA，網路一慢就失效。',
  },
];

export const deviceById = (id: string): Device => DEVICES.find((d) => d.id === id)!;

/** "Which device is this order looking for?" The order of the entries is the order of asking. */
export const TICKETS: Record<string, { text: string; answer: DeviceId }> = {
  motor: { text: '調機時要輸入馬達額定電流和加減速時間。', answer: 'vfd' },
  com: { text: '搬走舊電腦後，老軟體仍要透過「虛擬 COM 埠」和遠處的儀器說話，內容一個位元組都不能改。', answer: 'serial' },
  mac: { text: '依 MAC 位址決定訊框該從哪一個埠送出去。', answer: 'switch' },
  dual: { text: '有雙通道輸入和復歸端子，一有異常就切斷動力。', answer: 'safety' },
  haul: { text: '把遠處一整排 I/O 點搬回來給 PLC，自己不做主要的控制決定。', answer: 'rio' },
  rules: { text: '兩個介面屬於不同網段，還要逐條設定哪些連線可以通過。', answer: 'router' },
  rewrite: { text: '看得懂請求的內容，並把它改寫成另一種協定。', answer: 'gateway' },
  ssid: { text: '要設定 SSID、頻道和加密方式。', answer: 'ap' },
  trend: { text: '集中存放整條產線的警報與趨勢，給中控室看。', answer: 'scada' },
};
