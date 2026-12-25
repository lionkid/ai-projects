import type { GlossaryCategory, GlossaryEntry } from '@/types';

export const GLOSSARY_CATEGORIES: { id: GlossaryCategory; title: string }[] = [
  { id: 'architecture', title: '架構與整體概念' },
  { id: 'field', title: '現場層：感測器、致動器與電氣' },
  { id: 'control', title: '控制層：PLC 與控制' },
  { id: 'serial', title: '串列通訊與 Modbus' },
  { id: 'network', title: '工業乙太網路' },
  { id: 'data', title: '監控、資料與資訊整合' },
  { id: 'safety', title: '機械安全' },
  { id: 'security', title: 'OT 資安' },
];

/**
 * Course glossary. `[[key]]` (or `[[key|shown text]]`) in lesson markdown renders the term with a
 * popover showing `zh` + `def`. Keys are matched case-insensitively; `aliases` also resolve.
 * Keep definitions short, plain and vendor-neutral.
 */
export const GLOSSARY: GlossaryEntry[] = [
  // ---- architecture
  { key: '自動化金字塔', en: 'Automation Pyramid', zh: '自動化金字塔', cat: 'architecture', aliases: ['automation pyramid'], def: '把工廠系統由下而上分成現場、控制、監控、製造營運、企業五層的示意模型。越往下反應越快、資料越零碎；越往上時間尺度越長、資料越彙總。' },
  { key: 'ISA-95', en: 'ANSI/ISA-95 (IEC 62264)', zh: '企業與控制系統整合標準', cat: 'architecture', aliases: ['IEC 62264'], def: '定義企業系統（Level 4）與製造營運（Level 3）之間交換哪些資訊的國際標準，也是「Level 0–4」階層說法的來源。' },
  { key: 'Purdue 模型', en: 'Purdue Enterprise Reference Architecture', zh: 'Purdue 參考模型', cat: 'architecture', aliases: ['Purdue', 'PERA'], def: '把工廠網路分成 Level 0–5 的參考架構，常用來規劃 OT 網路分區與防火牆位置。' },
  { key: 'OT', en: 'Operational Technology', zh: '營運技術', cat: 'architecture', def: '直接監視或控制實體設備與製程的硬體和軟體（PLC、SCADA、變頻器…）。最重視的是可用性與安全。' },
  { key: 'IT', en: 'Information Technology', zh: '資訊技術', cat: 'architecture', def: '處理商業資料的系統（ERP、郵件、辦公室網路）。與 OT 相比更重視機密性，設備更新週期也短得多。' },
  { key: 'IIoT', en: 'Industrial Internet of Things', zh: '工業物聯網', cat: 'architecture', def: '把現場設備的資料透過 MQTT、OPC UA 等方式送到邊緣或雲端平台做分析的做法，常與既有的金字塔階層並存。' },
  { key: '工業 4.0', en: 'Industry 4.0', zh: '工業 4.0', cat: 'architecture', aliases: ['Industry 4.0'], def: '以資料互通、數位分身與彈性生產為目標的製造業數位化浪潮；本課程的通訊與資訊整合章節是它的基礎。' },
  { key: '離散製造', en: 'Discrete Manufacturing', zh: '離散製造', cat: 'architecture', def: '產品可以一個一個數的生產方式（汽車、手機、瓶裝）。控制以順序邏輯與運動控制為主，多用 PLC。' },
  { key: '連續製程', en: 'Continuous Process', zh: '連續製程', cat: 'architecture', aliases: ['製程自動化', 'process automation'], def: '原料連續流動、不中斷的生產方式（煉油、化工、水處理）。控制以類比量與迴路控制為主，多用 DCS。' },
  { key: '批次製程', en: 'Batch Process', zh: '批次製程', cat: 'architecture', def: '依配方一批一批生產（食品、製藥、塗料）。介於離散與連續之間，常以 ISA-88 描述配方與設備階段。' },
  { key: 'DCS', en: 'Distributed Control System', zh: '分散式控制系統', cat: 'architecture', def: '為大型連續製程設計的整合式控制系統：控制器、I/O、操作站與工程工具出自同一平台，強調迴路控制與高可用性。' },
  { key: '邊緣閘道器', en: 'Edge Gateway', zh: '邊緣閘道器', cat: 'architecture', aliases: ['edge gateway', 'IIoT gateway'], def: '放在現場的小型運算設備：向下用 Modbus、OPC UA 等協定讀設備，向上用 MQTT 等協定把整理過的資料送到上層或雲端。' },

  // ---- field
  { key: '感測器', en: 'Sensor', zh: '感測器', cat: 'field', aliases: ['sensor'], def: '把物理量（有無物體、位置、溫度、壓力…）轉成電氣訊號的元件，是控制系統的「眼睛」。' },
  { key: '致動器', en: 'Actuator', zh: '致動器', cat: 'field', aliases: ['actuator'], def: '把控制訊號轉成動作的元件：電磁閥、氣缸、馬達、加熱器等，是控制系統的「手腳」。' },
  { key: '近接開關', en: 'Proximity Sensor', zh: '近接開關', cat: 'field', aliases: ['proximity sensor', '近接感測器'], def: '不接觸就能偵測物體的感測器。電感式偵測金屬、電容式也能偵測非金屬，輸出通常是開關量。' },
  { key: '光電開關', en: 'Photoelectric Sensor', zh: '光電開關', cat: 'field', aliases: ['photoelectric sensor', '光電感測器'], def: '用光束是否被遮斷或反射來偵測物體，分為對照式、回歸反射式與擴散反射式。' },
  { key: 'PNP', en: 'PNP (sourcing) output', zh: 'PNP 輸出（源型）', cat: 'field', def: '感測器動作時把輸出線接到 +24 V，電流從感測器「流出」到負載。要搭配 Sink（漏型）輸入，歐洲設備多用這種。' },
  { key: 'NPN', en: 'NPN (sinking) output', zh: 'NPN 輸出（漏型）', cat: 'field', def: '感測器動作時把輸出線接到 0 V，電流從負載「流入」感測器。要搭配 Source（源型）輸入，日系設備常見。' },
  { key: 'Sink', en: 'Sinking', zh: '漏型（吸入電流）', cat: 'field', aliases: ['sinking', '漏型'], def: '端子在導通時讓電流流進來再回到 0 V。Sink 輸入的公共端接 0 V，配 PNP 感測器。' },
  { key: 'Source', en: 'Sourcing', zh: '源型（送出電流）', cat: 'field', aliases: ['sourcing', '源型'], def: '端子在導通時把電流從 +24 V 送出去。Source 輸入的公共端接 +24 V，配 NPN 感測器。' },
  { key: 'NO', en: 'Normally Open', zh: '常開接點', cat: 'field', aliases: ['常開'], def: '沒有動作時是斷開的接點，動作後才閉合。' },
  { key: 'NC', en: 'Normally Closed', zh: '常閉接點', cat: 'field', aliases: ['常閉'], def: '沒有動作時是閉合的接點，動作後斷開。停止鈕與急停用 NC，斷線時會自然落到安全側。' },
  { key: 'DI', en: 'Digital Input', zh: '數位輸入', cat: 'field', def: '只分辨 ON／OFF 的輸入點，例如按鈕、近接開關。24 VDC 系統通常約 15 V 以上判為 ON、5 V 以下判為 OFF。' },
  { key: 'DO', en: 'Digital Output', zh: '數位輸出', cat: 'field', def: '只有 ON／OFF 的輸出點，用來驅動指示燈、繼電器、電磁閥。常見型式有電晶體輸出與繼電器輸出。' },
  { key: 'AI', en: 'Analog Input', zh: '類比輸入', cat: 'field', def: '量測連續量的輸入點，常見訊號是 4–20 mA 或 0–10 V，經 ADC 轉成數值後再換算成工程單位。' },
  { key: 'AO', en: 'Analog Output', zh: '類比輸出', cat: 'field', def: '輸出連續量的點，例如用 0–10 V 或 4–20 mA 給變頻器速度指令或控制比例閥開度。' },
  { key: '4–20 mA', en: '4–20 mA current loop', zh: '4–20 mA 電流迴路', cat: 'field', aliases: ['4-20mA', '4-20 mA', '電流迴路'], def: '用電流大小表示量測值的類比訊號：4 mA 是量程下限、20 mA 是上限。電流不受線路壓降影響，0 mA 則代表斷線。' },
  { key: '傳送器', en: 'Transmitter', zh: '傳送器', cat: 'field', aliases: ['transmitter', '變送器'], def: '把感測元件的微弱訊號轉成標準訊號（多為 4–20 mA）的儀表。二線式由迴路供電，四線式另有獨立電源。' },
  { key: '繼電器', en: 'Relay', zh: '繼電器', cat: 'field', aliases: ['relay'], def: '用線圈通電產生的磁力帶動接點的開關。常當作中間繼電器，讓小電流的 PLC 輸出去切換較大或不同電壓的負載。' },
  { key: '接觸器', en: 'Contactor', zh: '電磁接觸器', cat: 'field', aliases: ['contactor', '電磁接觸器'], def: '為切換馬達等大電流負載而設計的大型繼電器，有主接點與輔助接點。' },
  { key: '電磁閥', en: 'Solenoid Valve', zh: '電磁閥', cat: 'field', aliases: ['solenoid valve'], def: '用線圈控制閥芯位置的閥，最常用來切換壓縮空氣去推動氣缸。' },
  { key: '續流二極體', en: 'Flyback (freewheeling) Diode', zh: '續流二極體', cat: 'field', aliases: ['flyback diode', '飛輪二極體'], def: '並聯在直流線圈兩端的二極體，線圈斷電時給電流一條回路，避免產生高壓突波打壞輸出電晶體。' },
  { key: 'DIN 軌', en: 'DIN Rail', zh: 'DIN 軌道', cat: 'field', aliases: ['DIN rail', 'DIN 軌道'], def: '控制盤內用來卡裝元件的標準金屬軌道，最常見的是 35 mm 寬的 TS35。' },
  { key: 'PE', en: 'Protective Earth', zh: '保護接地', cat: 'field', aliases: ['保護接地'], def: '防止觸電的安全接地導體，絕緣皮為黃綠相間。所有外露金屬件都要可靠地接到 PE。' },
  { key: 'SMPS', en: 'Switched-Mode Power Supply', zh: '交換式電源供應器', cat: 'field', aliases: ['電源供應器'], def: '把交流市電轉成 24 VDC 的電源，是控制盤裡所有控制元件的能量來源，選型時要留 20–30% 餘裕。' },
  { key: 'MCB', en: 'Miniature Circuit Breaker', zh: '小型斷路器', cat: 'field', aliases: ['斷路器'], def: '過電流或短路時自動跳脫的保護開關，可重複投入。用來保護線路，並把故障限制在單一分支。' },
  { key: 'IP 等級', en: 'Ingress Protection Rating', zh: '防護等級', cat: 'field', aliases: ['IP rating', 'IP67', 'IP65', 'IP20'], def: '外殼防塵（第一位數）與防水（第二位數）的等級。盤內元件多為 IP20，裝在機台上的 I/O 與感測器常為 IP65／IP67。' },
  { key: '屏蔽', en: 'Shield', zh: '屏蔽層', cat: 'field', aliases: ['shield', '遮蔽'], def: '包在訊號線外的金屬編織或鋁箔，把電磁干擾導到地。接地方式（單端或兩端、是否 360° 夾持）會直接影響效果。' },
  { key: 'IO-Link', en: 'IO-Link (IEC 61131-9)', zh: 'IO-Link', cat: 'field', def: '感測器與致動器的點對點數位通訊介面，沿用三線感測器電纜，除了量測值還能傳參數與診斷資訊。' },

  // ---- control
  { key: 'PLC', en: 'Programmable Logic Controller', zh: '可程式邏輯控制器', cat: 'control', def: '工業用的即時控制電腦：週期性地讀輸入、執行程式、寫輸出。耐環境、I/O 模組化，是機台控制的核心。' },
  { key: '掃描週期', en: 'Scan Cycle', zh: '掃描週期', cat: 'control', aliases: ['scan cycle', '掃描時間', 'scan time'], def: 'PLC 重複執行「讀輸入 → 執行程式 → 寫輸出」一輪所需的時間，通常是數毫秒到數十毫秒，決定了控制的反應速度。' },
  { key: '輸入映像', en: 'Process Image Input', zh: '輸入映像區', cat: 'control', aliases: ['process image', '映像區'], def: '每次掃描開始時把所有實體輸入複製到記憶體的一份快照。程式在整個掃描中看到的都是這份快照，確保邏輯前後一致。' },
  { key: '階梯圖', en: 'Ladder Diagram (LD)', zh: '階梯圖', cat: 'control', aliases: ['LD', 'ladder'], def: '模仿繼電器電路圖的圖形化 PLC 語言：左右兩條電源軌，中間是接點（條件）與線圈（結果）。' },
  { key: 'ST', en: 'Structured Text', zh: '結構化文字', cat: 'control', aliases: ['Structured Text'], def: 'IEC 61131-3 的文字式語言，語法類似 Pascal，適合運算、資料處理與狀態機。' },
  { key: 'SFC', en: 'Sequential Function Chart', zh: '順序功能圖', cat: 'control', def: '用「步」與「轉移條件」描述順序流程的圖形化語言，一眼就能看出機器現在做到哪一步。' },
  { key: 'FBD', en: 'Function Block Diagram', zh: '功能方塊圖', cat: 'control', def: '把功能方塊用連線接起來的圖形化語言，製程控制與安全程式常用。' },
  { key: 'IEC 61131-3', en: 'IEC 61131-3', zh: 'PLC 程式語言標準', cat: 'control', def: '定義 PLC 程式語言（LD、FBD、ST、SFC）、資料型別與程式組織方式的國際標準。' },
  { key: '自保持', en: 'Seal-in / Latching Circuit', zh: '自保持回路', cat: 'control', aliases: ['seal-in', '自保持回路', '自保'], def: '用輸出本身的接點並聯在啟動鈕旁，讓放開按鈕後輸出仍維持導通的經典回路。' },
  { key: '互鎖', en: 'Interlock', zh: '互鎖', cat: 'control', aliases: ['interlock'], def: '用一個條件阻止另一個動作，例如正轉時禁止反轉。保護設備用的互鎖寫在 PLC，保護人的要用安全回路。' },
  { key: 'TON', en: 'On-delay Timer', zh: '通電延遲計時器', cat: 'control', def: '輸入持續為真達到設定時間後輸出才變真；輸入一掉，輸出與計時立即歸零。' },
  { key: 'TOF', en: 'Off-delay Timer', zh: '斷電延遲計時器', cat: 'control', def: '輸入為真時輸出立刻為真；輸入掉了之後再延遲設定時間才關閉。' },
  { key: 'CTU', en: 'Count-Up Counter', zh: '上數計數器', cat: 'control', def: '每偵測到一次輸入的上升緣就加一，計數值達到設定值時輸出為真，用重設端歸零。' },
  { key: '上升緣', en: 'Rising Edge', zh: '上升緣', cat: 'control', aliases: ['rising edge', '邊緣偵測'], def: '訊號由 0 變 1 的那一瞬間。邊緣偵測指令只在那一次掃描為真，用來「只做一次」。' },
  { key: '遠端 I/O', en: 'Remote I/O', zh: '遠端 I/O', cat: 'control', aliases: ['remote I/O', '分散式 I/O', 'distributed I/O'], def: '裝在機台旁的 I/O 站，用網路把現場訊號帶回 PLC。它本身不做邏輯，可大幅減少配線。' },
  { key: 'HMI', en: 'Human-Machine Interface', zh: '人機介面', cat: 'control', def: '操作員監看與操作機器的畫面，多半是裝在機台上的觸控螢幕，直接與一台或數台 PLC 通訊。' },
  { key: 'VFD', en: 'Variable Frequency Drive', zh: '變頻器', cat: 'control', aliases: ['變頻器', 'inverter', 'drive'], def: '改變輸出頻率與電壓來控制交流馬達轉速的驅動器，可平順加減速並節能。' },
  { key: '伺服', en: 'Servo Drive', zh: '伺服驅動器', cat: 'control', aliases: ['servo'], def: '搭配編碼器回授做精密位置、速度、扭力控制的驅動器，用在定位與同步運動。' },
  { key: 'PID', en: 'Proportional–Integral–Derivative', zh: 'PID 控制', cat: 'control', def: '依誤差的比例、積分、微分三項計算輸出的迴路控制法，用來把溫度、壓力、液位等量維持在設定值。' },
  { key: 'SP', en: 'Setpoint', zh: '設定值', cat: 'control', aliases: ['setpoint'], def: '希望被控量達到的目標值。' },
  { key: 'PV', en: 'Process Variable', zh: '製程值（量測值）', cat: 'control', aliases: ['process variable'], def: '被控量目前實際的量測值。' },
  { key: 'Tag', en: 'Tag', zh: '標籤（變數）', cat: 'control', aliases: ['tag', '標籤'], def: '給一筆資料取的名字，例如 Motor_Run。程式、HMI 與上層系統都用 Tag 名稱而不是記憶體位址來溝通。' },

  // ---- serial
  { key: 'UART', en: 'Universal Asynchronous Receiver/Transmitter', zh: '非同步串列收發', cat: 'serial', def: '不需要時脈線的串列傳輸方式：每個字元以起始位元開頭、停止位元結尾，雙方必須事先約定相同的鮑率與格式。' },
  { key: '鮑率', en: 'Baud Rate', zh: '鮑率', cat: 'serial', aliases: ['baud', 'baud rate', '傳輸速率'], def: '每秒傳送的符號數；在 UART 上等於每秒位元數。9600 表示每個位元約 104 µs。' },
  { key: '同位元', en: 'Parity Bit', zh: '同位元檢查', cat: 'serial', aliases: ['parity', '同位'], def: '附加在資料位元後的 1 個檢查位元，讓 1 的個數成為偶數（Even）或奇數（Odd），可偵測單一位元錯誤。' },
  { key: 'RS-232', en: 'RS-232 (TIA-232)', zh: 'RS-232', cat: 'serial', def: '點對點的單端串列介面，以對地的正負電壓表示位元。距離短（約 15 m）、只能一對一。' },
  { key: 'RS-422', en: 'RS-422 (TIA-422)', zh: 'RS-422', cat: 'serial', def: '差動式串列介面，收、發各用一對線（四線全雙工），一個驅動器可帶多個接收器，距離可達 1200 m。' },
  { key: 'RS-485', en: 'RS-485 (TIA-485)', zh: 'RS-485', cat: 'serial', def: '差動式多點匯流排：一對雙絞線上可掛多台設備，同一時間只有一台發送（半雙工）。Modbus RTU 與許多現場匯流排的實體層。' },
  { key: '差動訊號', en: 'Differential Signaling', zh: '差動訊號', cat: 'serial', aliases: ['differential'], def: '用兩條線之間的電壓差表示位元。外來雜訊會同時加在兩條線上而被抵消，所以抗干擾、傳得遠。' },
  { key: '終端電阻', en: 'Termination Resistor', zh: '終端電阻', cat: 'serial', aliases: ['termination', 'terminator'], def: '裝在匯流排兩個實體端點、阻值等於電纜特性阻抗（RS-485 約 120 Ω）的電阻，用來吸收訊號避免反射。' },
  { key: '偏壓電阻', en: 'Bias (Fail-safe) Resistors', zh: '偏壓電阻', cat: 'serial', aliases: ['bias', 'biasing', 'fail-safe bias'], def: '把 RS-485 兩條線分別上拉與下拉的電阻，確保沒有設備發送時線路停在確定的閒置狀態，不會被誤判成資料。' },
  { key: '菊鏈', en: 'Daisy Chain', zh: '菊鏈（手牽手）', cat: 'serial', aliases: ['daisy chain', '手牽手', '手拉手'], def: '設備一台接一台串成一條線的佈線方式。RS-485 必須這樣接，不能接成星狀。' },
  { key: 'Modbus', en: 'Modbus', zh: 'Modbus', cat: 'serial', def: '1979 年問世、公開且簡單的工業通訊協定：主站向從站讀寫線圈與暫存器。有串列版（RTU／ASCII）與乙太網路版（TCP）。' },
  { key: 'Modbus RTU', en: 'Modbus RTU', zh: 'Modbus RTU', cat: 'serial', def: '在 RS-485／RS-232 上以二進位傳送的 Modbus：位址 + 功能碼 + 資料 + CRC，訊框之間以至少 3.5 個字元時間的靜默分隔。' },
  { key: '主站', en: 'Master (Client)', zh: '主站', cat: 'serial', aliases: ['master', 'Modbus master', 'client'], def: '主動發出請求的一方。Modbus 串列匯流排上只能有一個主站，從站不會主動說話。' },
  { key: '從站', en: 'Slave (Server)', zh: '從站', cat: 'serial', aliases: ['slave', 'server', '從站位址', 'slave ID'], def: '被動回應請求的設備。每台從站有唯一的位址（1–247），只回應指名給自己的請求。' },
  { key: '功能碼', en: 'Function Code', zh: '功能碼', cat: 'serial', aliases: ['function code', 'FC'], def: 'Modbus 請求中指定動作的 1 個位元組，例如 03 讀保持暫存器、06 寫單一暫存器、16 寫多個暫存器。' },
  { key: '保持暫存器', en: 'Holding Register', zh: '保持暫存器', cat: 'serial', aliases: ['holding register', '4x'], def: 'Modbus 的 16 位元可讀寫資料區（參考編號 4xxxx），設定值與控制字多半放在這裡。' },
  { key: '輸入暫存器', en: 'Input Register', zh: '輸入暫存器', cat: 'serial', aliases: ['input register', '3x'], def: 'Modbus 的 16 位元唯讀資料區（參考編號 3xxxx），通常放量測值。' },
  { key: '線圈', en: 'Coil', zh: '線圈', cat: 'serial', aliases: ['coil', '0x'], def: 'Modbus 的 1 位元可讀寫資料區（參考編號 0xxxx），對應開關量輸出。名稱沿用繼電器線圈。' },
  { key: 'CRC', en: 'Cyclic Redundancy Check', zh: '循環冗餘檢查', cat: 'serial', aliases: ['CRC-16'], def: '由訊框內容算出的檢查碼。接收端重新計算，結果不符就丟棄訊框。Modbus RTU 用 16 位元 CRC，低位元組先送。' },
  { key: '例外碼', en: 'Exception Code', zh: '例外碼', cat: 'serial', aliases: ['exception', 'exception code'], def: '從站無法執行請求時回覆的錯誤碼：01 不支援的功能、02 位址不存在、03 資料值不合法、04 設備故障…' },
  { key: '位元組順序', en: 'Byte / Word Order (Endianness)', zh: '位元組順序', cat: 'serial', aliases: ['endianness', 'byte order', 'word order', '大小端', '字組順序'], def: '多位元組資料在傳輸時誰先誰後。Modbus 規定單一暫存器高位元組在前，但 32 位元值橫跨兩個暫存器時的先後由各廠商自訂。' },
  { key: '逾時', en: 'Timeout', zh: '逾時', cat: 'serial', aliases: ['timeout', 'response timeout'], def: '主站發出請求後願意等待回應的最長時間。設太短會誤判設備離線，設太長則一台壞掉會拖慢整條匯流排。' },

  // ---- network
  { key: '乙太網路', en: 'Ethernet (IEEE 802.3)', zh: '乙太網路', cat: 'network', aliases: ['Ethernet'], def: '最普及的區域網路技術。工業上以它為基礎再加上即時協定、強固型硬體與備援機制，稱為工業乙太網路。' },
  { key: 'MAC 位址', en: 'MAC Address', zh: 'MAC 位址', cat: 'network', aliases: ['MAC', 'MAC address'], def: '網路介面出廠時燒錄的 48 位元硬體位址，例如 00:1A:2B:3C:4D:5E。交換器靠它決定訊框送往哪個埠。' },
  { key: 'IP 位址', en: 'IP Address', zh: 'IP 位址', cat: 'network', aliases: ['IP', 'IP address', 'IPv4'], def: '由使用者規劃指定的 32 位元邏輯位址，例如 192.168.1.10。搭配子網路遮罩才知道哪些位址算是同一個網段。' },
  { key: '子網路遮罩', en: 'Subnet Mask', zh: '子網路遮罩', cat: 'network', aliases: ['subnet mask', 'netmask', '遮罩'], def: '標示 IP 位址中哪幾位是網路號碼的遮罩。255.255.255.0（/24）表示前三段相同的位址在同一網段，可以直接互通。' },
  { key: '預設閘道', en: 'Default Gateway', zh: '預設閘道', cat: 'network', aliases: ['default gateway', 'gateway IP'], def: '目的位址不在自己網段時，把封包交給它轉送的路由器位址。只在同網段內通訊的設備可以不設。' },
  { key: 'ARP', en: 'Address Resolution Protocol', zh: '位址解析協定', cat: 'network', def: '用廣播詢問「誰是這個 IP？」來取得對方 MAC 位址的協定。同網段的第一次通訊都從 ARP 開始。' },
  { key: 'Ping', en: 'Ping (ICMP Echo)', zh: 'Ping', cat: 'network', aliases: ['ping', 'ICMP'], def: '送出 ICMP 回聲請求並等待回覆的工具，是確認「IP 層通不通」最基本的診斷。' },
  { key: '交換器', en: 'Ethernet Switch', zh: '乙太網路交換器', cat: 'network', aliases: ['switch', 'Ethernet switch'], def: '依 MAC 位址把訊框只轉送到目的埠的設備。非網管型即插即用；網管型還能設定 VLAN、備援、鏡射與診斷。' },
  { key: '網管型交換器', en: 'Managed Switch', zh: '網管型交換器', cat: 'network', aliases: ['managed switch', '管理型交換器'], def: '可以設定與監控的交換器，支援 VLAN、環網備援、QoS、埠鏡射、SNMP 等功能，是工業骨幹網路的標準配備。' },
  { key: '廣播', en: 'Broadcast', zh: '廣播', cat: 'network', aliases: ['broadcast'], def: '送給同一網段內所有設備的訊框（目的 MAC 為 FF:FF:FF:FF:FF:FF）。交換器會把它送到同一 VLAN 的每個埠。' },
  { key: 'VLAN', en: 'Virtual LAN (IEEE 802.1Q)', zh: '虛擬區域網路', cat: 'network', def: '在同一批交換器上切出彼此隔離的邏輯網路。不同 VLAN 之間的廣播互不可見，要互通必須經過路由器。' },
  { key: 'Trunk', en: 'Trunk Port', zh: '主幹埠', cat: 'network', aliases: ['trunk'], def: '同時承載多個 VLAN 的交換器埠，訊框會帶著 802.1Q 標籤，通常用在交換器之間的連線。' },
  { key: '路由器', en: 'Router', zh: '路由器', cat: 'network', aliases: ['router'], def: '在不同 IP 網段之間轉送封包的設備。工業路由器常同時具備防火牆、NAT 與 VPN 功能。' },
  { key: 'NAT', en: 'Network Address Translation', zh: '網路位址轉換', cat: 'network', def: '在路由器上改寫封包位址的技術。1:1 NAT 可讓多台 IP 設定完全相同的機台接進同一個廠區網路。' },
  { key: 'Modbus TCP', en: 'Modbus TCP', zh: 'Modbus TCP', cat: 'network', aliases: ['Modbus/TCP'], def: '跑在 TCP 502 埠上的 Modbus：以 MBAP 標頭取代位址與 CRC，其餘功能碼與資料格式和 RTU 相同。' },
  { key: 'MBAP', en: 'Modbus Application Protocol header', zh: 'MBAP 標頭', cat: 'network', def: 'Modbus TCP 訊框開頭的 7 個位元組：交易識別碼、協定識別碼（0）、長度、Unit ID。' },
  { key: 'Unit ID', en: 'Unit Identifier', zh: '單元識別碼', cat: 'network', aliases: ['unit identifier'], def: 'MBAP 標頭的最後 1 個位元組。經過閘道器時，它就是閘道器後方串列從站的位址。' },
  { key: '協定閘道器', en: 'Protocol Gateway', zh: '協定閘道器', cat: 'network', aliases: ['protocol gateway', 'gateway', '閘道器'], def: '在兩種協定之間翻譯的設備，例如把 Modbus TCP 請求轉成 Modbus RTU 送到 RS-485 上，再把回應轉回去。' },
  { key: '串列設備伺服器', en: 'Serial Device Server', zh: '串列設備伺服器', cat: 'network', aliases: ['serial device server', 'serial-to-Ethernet', '串口伺服器'], def: '把串列埠的原始位元組原封不動地搬到乙太網路上的設備，不解讀內容。常見模式有虛擬 COM、TCP Server、TCP Client 與 UDP。' },
  { key: 'PROFINET', en: 'PROFINET', zh: 'PROFINET', cat: 'network', def: '以 IO 控制器週期性交換 I/O 資料的工業乙太網路。設備以「裝置名稱」識別，模組組態由 GSD 檔描述。' },
  { key: 'EtherNet/IP', en: 'EtherNet/IP (CIP)', zh: 'EtherNet/IP', cat: 'network', def: '把 CIP 協定跑在標準 TCP／UDP 上的工業乙太網路。I/O 資料依 RPI 週期交換，設備由 EDS 檔描述。' },
  { key: 'EtherCAT', en: 'EtherCAT', zh: 'EtherCAT', cat: 'network', def: '訊框依序穿過每一台從站、在通過時即時讀寫資料的工業乙太網路，週期可短至 100 µs 等級，常用於運動控制。' },
  { key: 'GSD', en: 'General Station Description (GSDML)', zh: '裝置描述檔', cat: 'network', aliases: ['GSDML', 'EDS', 'ESI', '裝置描述檔'], def: '由設備廠商提供、描述設備有哪些模組與參數的檔案。工程軟體匯入後才能把該設備加入組態。' },
  { key: '看門狗', en: 'Watchdog', zh: '看門狗', cat: 'network', aliases: ['watchdog'], def: '連續若干個週期沒收到資料就判定通訊中斷的監視機制。中斷後設備會把輸出切到預設的安全狀態。' },
  { key: 'RSTP', en: 'Rapid Spanning Tree Protocol', zh: '快速擴展樹協定', cat: 'network', aliases: ['STP', 'spanning tree'], def: '在有迴路的網路中自動封鎖多餘路徑的協定；線路故障時再重新開通，收斂時間約在一秒上下。' },
  { key: '環網備援', en: 'Ring Redundancy', zh: '環網備援', cat: 'network', aliases: ['ring redundancy', 'MRP', '環狀備援'], def: '把交換器接成一個環，由環管理者平時封鎖一個埠，斷線時在數十毫秒內改走另一邊。MRP 是 IEC 62439-2 定義的標準做法。' },
  { key: '廣播風暴', en: 'Broadcast Storm', zh: '廣播風暴', cat: 'network', aliases: ['broadcast storm'], def: '網路有迴路又沒有備援協定時，廣播訊框不斷被複製轉送，瞬間塞滿頻寬使整個網路癱瘓。' },
  { key: 'PRP', en: 'Parallel Redundancy Protocol', zh: '平行備援協定', cat: 'network', aliases: ['HSR'], def: '把每個訊框同時送到兩個獨立網路的備援方式（IEC 62439-3），任何單點故障都不會造成中斷，切換時間為零。' },
  { key: 'TSN', en: 'Time-Sensitive Networking', zh: '時效性網路', cat: 'network', def: 'IEEE 802.1 的一組標準，讓標準乙太網路也能提供時間同步與有界延遲，使即時與一般流量共用同一條線。' },
  { key: '埠鏡射', en: 'Port Mirroring', zh: '埠鏡射', cat: 'network', aliases: ['port mirroring', 'mirror port', 'SPAN', '埠鏡像'], def: '讓交換器把某個埠的流量複製一份到另一個埠，以便接上電腦用封包分析軟體觀察。' },

  // ---- data
  { key: 'SCADA', en: 'Supervisory Control and Data Acquisition', zh: '監控與資料擷取系統', cat: 'data', def: '集中監看整條產線或整座廠的軟體系統：向各台 PLC 收集資料，提供畫面、警報、趨勢與報表。' },
  { key: 'Historian', en: 'Process Historian', zh: '歷史資料庫', cat: 'data', aliases: ['historian', '歷史資料庫'], def: '專門長期儲存時間序列資料的資料庫，並用壓縮演算法節省空間，供趨勢分析與追溯使用。' },
  { key: '輪詢', en: 'Polling', zh: '輪詢', cat: 'data', aliases: ['polling', 'poll'], def: '主動端每隔固定時間去問一次資料的方式。簡單可靠，但輪詢週期內的短暫變化可能看不到。' },
  { key: '警報', en: 'Alarm', zh: '警報', cat: 'data', aliases: ['alarm'], def: '需要操作員及時回應的異常通知。要搭配死區與延遲避免抖動，並有確認（Acknowledge）流程。' },
  { key: '死區', en: 'Deadband', zh: '死區', cat: 'data', aliases: ['deadband', '遲滯', 'hysteresis'], def: '數值變化未超過某個幅度就當作沒變的範圍。用來避免警報反覆跳動，也用來減少資料回報量。' },
  { key: 'OPC UA', en: 'OPC Unified Architecture (IEC 62541)', zh: 'OPC 統一架構', cat: 'data', aliases: ['OPC', 'OPCUA'], def: '跨平台、內建安全機制的工業資料交換標準。伺服器把資料組織成可瀏覽的節點樹，用戶端可以讀寫與訂閱。' },
  { key: 'NodeId', en: 'Node Identifier', zh: '節點識別碼', cat: 'data', def: 'OPC UA 位址空間中每個節點的唯一編號，由命名空間索引與識別值組成，例如 ns=2;s=Line1.Filler.Speed。' },
  { key: '訂閱', en: 'Subscription', zh: '訂閱', cat: 'data', aliases: ['subscription', 'subscribe'], def: '請對方在資料變化時主動通知的機制。相較於輪詢，流量更少、反應也更即時。' },
  { key: 'MQTT', en: 'MQTT', zh: 'MQTT', cat: 'data', def: '輕量的發布／訂閱訊息協定。設備把資料發布到 Broker 的某個主題，訂閱該主題的程式就會收到。' },
  { key: 'Broker', en: 'Message Broker', zh: '訊息代理伺服器', cat: 'data', aliases: ['broker'], def: 'MQTT 的中心節點：接收所有發布的訊息，再依主題轉送給訂閱者。發布者與訂閱者彼此不需要認識。' },
  { key: 'Topic', en: 'Topic', zh: '主題', cat: 'data', aliases: ['topic', '主題'], def: 'MQTT 訊息的分類路徑，以斜線分層，例如 plant1/line2/filler/temperature。訂閱時可用 + 與 # 萬用字元。' },
  { key: 'QoS', en: 'Quality of Service', zh: '服務品質', cat: 'data', def: '在 MQTT 中指訊息傳遞的保證等級：0 最多一次、1 至少一次、2 恰好一次。在交換器上則指流量的優先權。' },
  { key: 'Sparkplug', en: 'Sparkplug B', zh: 'Sparkplug B', cat: 'data', aliases: ['Sparkplug B'], def: '建立在 MQTT 之上的工業規範：統一主題結構、資料格式與設備上線／離線的狀態通知。' },
  { key: 'UNS', en: 'Unified Namespace', zh: '統一命名空間', cat: 'data', aliases: ['unified namespace'], def: '把全廠即時資料依「企業／廠區／區域／產線／設備」階層放在同一個 Broker 上，當作所有系統共同資料來源的架構。' },
  { key: 'MES', en: 'Manufacturing Execution System', zh: '製造執行系統', cat: 'data', def: '管理工單派發、生產追蹤、品質與追溯的系統，位於 ISA-95 的 Level 3，連接上層 ERP 與下層控制系統。' },
  { key: 'ERP', en: 'Enterprise Resource Planning', zh: '企業資源規劃', cat: 'data', def: '管理訂單、物料、採購與財務的企業系統，位於 ISA-95 的 Level 4，時間尺度是天到月。' },
  { key: 'OEE', en: 'Overall Equipment Effectiveness', zh: '整體設備效率', cat: 'data', def: '衡量設備實際產出占理想產出比例的指標，等於稼動率 × 性能 × 良率。' },

  // ---- safety
  { key: '急停', en: 'Emergency Stop', zh: '緊急停止', cat: 'safety', aliases: ['E-stop', 'emergency stop', '緊急停止'], def: '黃底紅色蘑菇頭按鈕，按下後自鎖並切斷危險動力。它是補充性的保護措施，不能取代防護罩等主要安全設計。' },
  { key: '安全繼電器', en: 'Safety Relay', zh: '安全繼電器', cat: 'safety', aliases: ['safety relay'], def: '專為安全功能設計的監控模組：內部備援、雙通道輸入、檢查外部接觸器是否熔接，確認無故障才允許重新啟動。' },
  { key: '雙通道', en: 'Dual Channel', zh: '雙通道', cat: 'safety', aliases: ['dual channel', '冗餘'], def: '同一個安全訊號用兩組獨立接點與線路傳送。只要其中一路故障就能被發現，而且另一路仍能讓機器停下來。' },
  { key: 'PL', en: 'Performance Level (ISO 13849-1)', zh: '性能等級', cat: 'safety', aliases: ['performance level'], def: '安全功能可靠度的等級，由低到高為 a–e，取決於回路架構（類別）、元件可靠度與診斷涵蓋率。' },
  { key: 'SIL', en: 'Safety Integrity Level (IEC 61508 / 62061)', zh: '安全完整性等級', cat: 'safety', def: '以危險失效機率定義的安全等級，機械領域常用 SIL 1–3，大致可與 PL 對應。' },
  { key: 'STO', en: 'Safe Torque Off', zh: '安全扭力關斷', cat: 'safety', def: '驅動器內建的安全功能：切斷功率級的觸發訊號使馬達無法產生扭力，不需要再靠外部接觸器斷電。' },
  { key: '安全 PLC', en: 'Safety PLC', zh: '安全 PLC', cat: 'safety', aliases: ['safety PLC', 'F-CPU'], def: '經過認證、內部具備備援與自我診斷的 PLC，可以用程式實現安全功能，並透過安全通訊協定連接安全 I/O。' },

  // ---- security
  { key: 'IEC 62443', en: 'IEC 62443', zh: '工業自動化與控制系統資安標準', cat: 'security', def: '工控資安的國際標準系列，涵蓋業主、系統整合商與設備製造商各自的要求，核心概念是區域、管道與安全等級。' },
  { key: '區域與管道', en: 'Zones and Conduits', zh: '區域與管道', cat: 'security', aliases: ['zones and conduits', 'zone', 'conduit'], def: '把安全需求相近的設備劃成一個區域，區域之間只能透過受控的管道（防火牆規則）通訊。' },
  { key: '縱深防禦', en: 'Defense in Depth', zh: '縱深防禦', cat: 'security', aliases: ['defense in depth'], def: '疊加多層互相獨立的防護（實體、網路分區、設備強化、帳號權限、監控），讓單一防線失效時仍有其他防線。' },
  { key: '防火牆', en: 'Firewall', zh: '防火牆', cat: 'security', aliases: ['firewall'], def: '依規則決定封包能否通過的設備。OT 網路的原則是預設全部拒絕，只開放確實需要的來源、目的與埠號。' },
  { key: 'DMZ', en: 'Demilitarized Zone (IDMZ)', zh: '非軍事區', cat: 'security', aliases: ['IDMZ'], def: '夾在辦公網路與工控網路之間的緩衝區。兩邊都只能連到 DMZ 內的伺服器，不能直接互連。' },
  { key: 'VPN', en: 'Virtual Private Network', zh: '虛擬私人網路', cat: 'security', def: '在不受信任的網路上建立加密通道的技術。遠端維護應經由 VPN 連到跳板主機，而不是把設備直接暴露在網際網路上。' },
  { key: '白名單', en: 'Allow-list', zh: '允許清單', cat: 'security', aliases: ['allow-list', 'whitelist', '允許清單'], def: '只明確列出允許的項目，其餘一律拒絕的管制方式。OT 環境的通訊關係固定，很適合採用。' },
];

const index = new Map<string, GlossaryEntry>();
for (const e of GLOSSARY) {
  index.set(e.key.toLowerCase(), e);
  for (const a of e.aliases ?? []) if (!index.has(a.toLowerCase())) index.set(a.toLowerCase(), e);
}

/** Case-insensitive lookup by key or alias. */
export function lookupTerm(term: string): GlossaryEntry | undefined {
  return index.get(term.trim().toLowerCase());
}
