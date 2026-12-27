import type { DeviceKind } from '@/ui';
import type { Need } from './logic';
import type { DeviceId } from './devices';

export interface SideNode { id: string; kind: DeviceKind; label: string; sublabel?: string }

export interface Scenario {
  id: string;
  text: string;
  left: SideNode[];
  right: SideNode[];
  needs: Need[];
  /** One sentence per option: why it fits, or why it does not. */
  why: Partial<Record<DeviceId, string>>;
}

export interface Bank {
  taskId: string;
  title: string;
  badge: string;
  options: { id: DeviceId; desc: string; caps: string[] }[];
  scenarios: Scenario[];
}

export const CONTROL: Bank = {
  taskId: 'pick-control',
  title: '選型：控制類設備',
  badge: '誰來做決定與動作',
  options: [
    { id: 'plc', desc: '執行控制程式', caps: ['io', 'logic'] },
    { id: 'rio', desc: '分散的 I/O 點', caps: ['io', 'remote'] },
    { id: 'hmi', desc: '操作畫面', caps: ['show', 'enter'] },
    { id: 'vfd', desc: '驅動交流馬達', caps: ['power', 'vary'] },
    { id: 'safety', desc: '安全回路', caps: ['dual', 'cut'] },
  ],
  scenarios: [
    {
      id: 'far-io', text: '離控制盤 200 m 的地方有 16 點感測器與電磁閥，要接進現有的 PLC1。不想拉 16 對長線。',
      left: [{ id: 'plc1', kind: 'plc', label: 'PLC1' }],
      right: [{ id: 'sens', kind: 'sensor', label: '感測器' }, { id: 'valve', kind: 'valve', label: '電磁閥' }],
      needs: [{ cap: 'io', label: '有端子可以接 16 點 I/O' }, { cap: 'remote', label: '用一條網路線就把點帶回 PLC1' }],
      why: {
        rio: '對。I/O 站放在設備旁，短線接點，一條網路線回 PLC1。注意銅線乙太網路單段上限 100 m，這裡的 200 m 要用光纖，或在中間加交換器。',
        plc: '做得到，但等於多一套程式要維護。這裡只需要把點帶回來，不需要第二個做決定的人。',
        hmi: 'HMI 是給人操作的畫面，沒有 16 點現場 I/O 可以接。',
        vfd: '變頻器是用來驅動馬達的，那幾個控制端子不是拿來收集現場訊號。',
        safety: '安全繼電器只處理急停、安全門這類安全回路，不會把一般 I/O 傳給 PLC。',
      },
    },
    {
      id: 'speed', text: '輸送帶馬達 M1 要能依產品無段變速，而且啟動時不能猛衝。',
      left: [{ id: 'plc1', kind: 'plc', label: 'PLC1' }],
      right: [{ id: 'm1', kind: 'motor', label: 'M1', sublabel: '0.75 kW' }],
      needs: [{ cap: 'power', label: '能輸出馬達需要的三相動力' }, { cap: 'vary', label: '能連續改變輸出頻率' }],
      why: {
        vfd: '對。感應馬達的轉速跟著電源頻率走，變頻器改變頻率與電壓，就能平順啟動並無段變速。',
        plc: 'PLC 可以算出「要多快」，但它的輸出只有控制訊號，推不動三相馬達。',
        rio: '遠端 I/O 只會搬運訊號，既沒有動力輸出，也不能改變頻率。',
        hmi: 'HMI 可以讓人輸入速度，但真正改變馬達轉速的是另一台設備。',
        safety: '安全繼電器只能「允許」或「切斷」動力，不能調速。',
      },
    },
    {
      id: 'operator', text: '操作員要站在機台旁看目前產量，並且修改充填量設定值。',
      left: [{ id: 'plc1', kind: 'plc', label: 'PLC1' }],
      right: [],
      needs: [{ cap: 'show', label: '能顯示數值與狀態' }, { cap: 'enter', label: '能讓人輸入設定值' }],
      why: {
        hmi: '對。HMI 從 PLC 讀標籤來顯示，操作員輸入的設定值再寫回 PLC，由程式使用。',
        plc: 'PLC 手上有這些數值，但它通常只有狀態燈，沒有給操作員使用的畫面。',
        rio: '可以接按鈕和燈號，但顯示產量、輸入數字就不適合了。',
        vfd: '變頻器的小面板是用來設定馬達參數的，看不到產量，也改不了充填量。',
        safety: '安全繼電器只有狀態燈與復歸，沒有數值可看、可改。',
      },
    },
    {
      id: 'estop', text: '按下急停 S0 時，不管 PLC 程式正在做什麼，輸送帶馬達的動力都要被切斷。',
      left: [{ id: 's0', kind: 'controller', label: 'S0', sublabel: '急停' }],
      right: [{ id: 'm1', kind: 'motor', label: 'M1' }],
      needs: [{ cap: 'dual', label: '監看急停的兩個通道' }, { cap: 'cut', label: '不靠一般程式就能切斷動力' }],
      why: {
        safety: '對。急停用雙通道硬接線接到安全繼電器，由它的安全輸出切斷接觸器，與一般 PLC 程式無關。',
        plc: '一般 PLC 可能當機、程式可能被改錯，不能單獨負責安全。PLC 可以「知道」急停被按下，但不能只靠它切斷。',
        rio: '一般遠端 I/O 還要經過網路和 PLC 程式，任何一段失效，急停就沒有作用。',
        hmi: '畫面上的停止鈕要經過軟體和網路，不能當作急停。',
        vfd: '普通的停止命令不是安全功能。有些機種有安全停止端子，但仍要由安全回路來控制它。',
      },
    },
    {
      id: 'new-machine', text: '新增一台獨立的貼標機：要依感測器訊號，每 10 ms 判斷一次閥門該不該動作。',
      left: [{ id: 'b1', kind: 'sensor', label: '感測器' }],
      right: [{ id: 'y1', kind: 'valve', label: '電磁閥' }],
      needs: [{ cap: 'io', label: '能接感測器與電磁閥' }, { cap: 'logic', label: '自己執行順序控制程式' }],
      why: {
        plc: '對。獨立的機台需要自己的「大腦」：讀輸入、執行程式、寫輸出，每一輪都在幾毫秒內完成。',
        rio: '點接得上，但沒有人做決定：遠端 I/O 要有 PLC 指揮才會動作。',
        hmi: 'HMI 的工作是顯示與操作，畫面更新的速度也不適合 10 ms 的控制。',
        vfd: '這裡要控制的是閥門的順序，不是馬達的轉速。',
        safety: '安全繼電器只負責安全切斷，不執行貼標的順序。',
      },
    },
  ],
};

export const COMMS: Bank = {
  taskId: 'pick-comms',
  title: '選型：通訊類設備',
  badge: '誰來把兩邊接起來',
  options: [
    { id: 'switch', desc: '第 2 層，看 MAC', caps: ['eth', 'samenet', 'many'] },
    { id: 'router', desc: '第 3 層，看 IP', caps: ['eth', 'route', 'filter'] },
    { id: 'gateway', desc: '第 7 層，翻譯協定', caps: ['serial', 'eth', 'translate'] },
    { id: 'serial', desc: '搬運串列位元組', caps: ['serial', 'eth', 'raw'] },
    { id: 'ap', desc: '有線轉無線', caps: ['eth', 'samenet', 'radio'] },
  ],
  scenarios: [
    {
      id: 'meter', text: 'RS-485 電表 PM1 只會 Modbus RTU；SCADA1 只有網路孔，而且只會 Modbus TCP。要讓 SCADA1 讀到用電量。',
      left: [{ id: 'pm1', kind: 'meter', label: 'PM1', sublabel: 'Modbus RTU' }],
      right: [{ id: 'scada1', kind: 'server', label: 'SCADA1', sublabel: 'Modbus TCP' }],
      needs: [{ cap: 'serial', label: '有串列埠可以接 PM1' }, { cap: 'eth', label: '有網路埠可以接 SCADA1' }, { cap: 'translate', label: '能在 Modbus TCP 與 RTU 之間改寫' }],
      why: {
        gateway: '對。閘道器收下 Modbus TCP 請求，改寫成 RTU 訊框送上 RS-485，再把回應改寫回去。',
        serial: '很接近，但它只把位元組原樣搬過去。SCADA1 收到的仍是 RTU 訊框，和它期待的 Modbus TCP 格式不同。',
        switch: '交換器只有乙太網路埠，RS-485 的兩條線根本接不上。',
        router: '路由器在不同 IP 網段之間轉送，但電表沒有 IP 位址，也沒有網路孔。',
        ap: '換成無線並不能解決問題：電表說的是串列協定，沒有網路介面。',
      },
    },
    {
      id: 'office', text: '控制網路 192.168.10.0/24 要和辦公網路 10.20.0.0/24 隔開，但 MES1 仍要收到生產報表。',
      left: [{ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: '192.168.10.10' }],
      right: [{ id: 'mes1', kind: 'server', label: 'MES1', sublabel: '10.20.0.50' }],
      needs: [{ cap: 'eth', label: '兩邊都有網路埠可接' }, { cap: 'route', label: '能在兩個 IP 網段之間轉送' }, { cap: 'filter', label: '只放行允許的連線' }],
      why: {
        router: '對。兩個介面各屬一個網段，由它轉送，並用規則只放行報表需要的連線。',
        switch: '接在同一台交換器上並沒有隔開；兩邊網段不同，沒有路由器也無法互相通訊。',
        gateway: '這裡兩邊都是 IP 網路，缺的是跨網段轉送與存取控制，不是協定翻譯。',
        serial: '兩邊都沒有串列埠要搬，這台設備派不上用場。',
        ap: '無線 AP 只是把網路延伸出去，不會隔離兩個網段，反而多一個入口。',
      },
    },
    {
      id: 'cabinet', text: '同一個機櫃裡有 6 台乙太網路設備，位址都在 192.168.10.0/24，要互相連通。',
      left: [{ id: 'a1', kind: 'plc', label: 'PLC1' }, { id: 'a2', kind: 'hmi', label: 'HMI1' }, { id: 'a3', kind: 'io', label: 'RIO1' }],
      right: [{ id: 'b1', kind: 'gateway', label: 'GW1' }, { id: 'b2', kind: 'server', label: 'SCADA1' }, { id: 'b3', kind: 'laptop', label: 'ENG1' }],
      needs: [{ cap: 'eth', label: '有乙太網路埠' }, { cap: 'samenet', label: '讓同一網段的設備直接互通' }, { cap: 'many', label: '至少 6 個埠' }],
      why: {
        switch: '對。同一網段、多台設備互連，正是交換器的工作：依 MAC 位址把訊框送到正確的埠。',
        router: '路由器的每個介面屬於不同網段，用來「跨」網段。這 6 台都在同一網段，不需要路由。',
        gateway: '大家都已經在同一個乙太網路上，沒有協定需要翻譯，埠數也不夠。',
        serial: '這 6 台都不是串列設備，沒有串列埠要搬上網路。',
        ap: '6 台設備固定在同一個機櫃裡，拉短短的網路線最可靠，沒有理由改用無線。',
      },
    },
    {
      id: 'scale', text: '電子秤用 RS-232 送出廠商自訂的文字格式。電腦上的老軟體只認 COM 埠，但電腦搬到了 80 m 外的辦公室。',
      left: [{ id: 'scale1', kind: 'meter', label: '電子秤', sublabel: 'RS-232' }],
      right: [{ id: 'pc1', kind: 'pc', label: '電腦', sublabel: '虛擬 COM 埠' }],
      needs: [{ cap: 'serial', label: '有 RS-232 埠可以接電子秤' }, { cap: 'eth', label: '有網路埠可以接到電腦' }, { cap: 'raw', label: '位元組原封不動地送達' }],
      why: {
        serial: '對。串列伺服器透過網路搬運位元組，電腦上的虛擬 COM 埠讓老軟體以為線還插在旁邊。',
        gateway: '協定閘道器只能翻譯它認得的協定。這是廠商自訂格式，而且軟體要的就是原始內容。',
        switch: '交換器沒有 RS-232 埠，電子秤接不上。',
        router: '問題不在跨網段。電子秤連網路介面都沒有，路由器接不到它。',
        ap: '電子秤沒有無線也沒有網路介面，AP 找不到對象可以連。',
      },
    },
    {
      id: 'cart', text: '一台在倉庫裡到處移動的搬運車，要隨時和同一網段的 PLC1 交換任務資訊。',
      left: [{ id: 'plc1', kind: 'plc', label: 'PLC1' }],
      right: [{ id: 'cart1', kind: 'robot', label: '搬運車', sublabel: '會移動' }],
      needs: [{ cap: 'eth', label: '能接回有線網路' }, { cap: 'samenet', label: '讓同一網段的設備直接互通' }, { cap: 'radio', label: '不用拉線到車上' }],
      why: {
        ap: '對。AP 一邊接有線網路，一邊用無線電連上移動中的車。範圍大時要多台 AP，並規劃漫遊。',
        switch: '網段沒問題，但交換器要插線，會移動的車不能拖著一條網路線。',
        router: '車子和 PLC1 在同一網段，不需要路由；沒有無線電也連不到車。',
        gateway: '兩邊沒有協定差異要翻譯，缺的是「不用線」的連接。',
        serial: '車上沒有串列埠要搬運，而且這台設備一樣要插線。',
      },
    },
  ],
};
