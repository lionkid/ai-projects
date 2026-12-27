# Factory Automation Lab｜互動式工廠自動化實驗室

用「左邊讀、右邊做」的方式學工廠自動化：先看懂一座自動化工廠的**整體架構**，再一層一層動手學會
控制與通訊設備怎麼**接線、設定、連接、驗證與排錯**。

* **32 堂課、8 個章節**：從感測器接線、PLC、變頻器、PID，到 RS-485、Modbus、工業乙太網路、OPC UA、MQTT、OEE，以及機械安全與 OT 資安。
* **模擬是真的在算**：電路由節點分析解出來、PLC 真的執行掃描週期、Modbus 訊框逐位元組編碼並計算 CRC、
  封包一跳一跳經過交換器與防火牆。接錯、設錯會得到和現場一樣的症狀。
* **任務由模擬驗證**：每一步的「動手做」達成時自動打勾；卡住可以看提示，或讓模擬示範解法。
* **不綁廠牌**：講標準與通則（IEC 61131、Modbus、IEEE 802、IEC 62541、IEC 62443…），各廠做法不同之處會明講。
* 純靜態網站：進度存在瀏覽器 `localStorage`，支援深色／淺色主題與手機版面，內建名詞表與速查表。

> 模擬只用來學觀念與流程。實際的配電、馬達與安全回路作業有人身危險，必須由合格人員依規範執行。

## 課程地圖

| 章 | 主題 | 課程 |
|---|---|---|
| 0 | 開始之前 | 如何使用這個實驗室 |
| 1 | 整體概念 | 自動化金字塔｜一個訊號的旅程｜認識設備 |
| 2 | 現場層：感測器、致動器與接線 | 數位輸入（PNP／NPN）｜數位輸出（繼電器、接觸器）｜4–20 mA 類比訊號｜控制盤電源與接地 |
| 3 | 控制層：PLC 與控制程式 | 掃描週期｜階梯圖基礎｜計時計數與邊緣｜順序控制與 ST｜變頻器設定｜PID 迴路 |
| 4 | 串列通訊與 Modbus | UART｜RS-485 安裝｜Modbus RTU｜Modbus 資料解讀｜Modbus 排錯實驗 |
| 5 | 工業乙太網路 | IP 位址設定｜交換器與 VLAN｜Modbus TCP 與閘道器｜即時乙太網路｜拓撲與備援 |
| 6 | 監控與資訊整合 | HMI／SCADA｜OPC UA｜MQTT 與 IIoT｜MES 與 OEE |
| 7 | 安全、資安與系統整合 | 機械安全回路｜OT 資安｜整合實作：分揀站上線｜排錯實驗：沿著訊號找故障 |

三條建議路徑（首頁可選）：**全貌速覽**、**控制工程**、**通訊與網路**。
每一課的詳細規格（步驟、任務、必須正確的事實）在 [`docs/curriculum/`](docs/curriculum/README.md)。

## 本機執行

需要 Node.js 20 以上版本（開發環境使用 Node 24）。

```bash
npm ci
npm run dev        # 開發伺服器：http://localhost:5173
npm run check      # typecheck + 單元測試 + build，輸出到 dist/
npm run preview    # 預覽 build 結果
npm run smoke      # 以無頭瀏覽器走過每一課：逐步瀏覽、解每個任務、作答測驗（需要 Playwright）
```

`scripts/smoke.mjs` 的常用參數：`--lesson <id,…>`、`--dev all`（工具組示範頁）、`--pages all`（首頁／名詞表／速查表）、
`--screens <dir> --step-shots`（存下每一步與解題後的截圖）、`--dark`、`--mobile`。

## 專案結構

```
factory-automation-lab/
├─ index.html
├─ src/
│  ├─ main.ts               # 路由與頁面切換
│  ├─ types.ts              # 課程契約：LessonMeta、LessonStep、StepTask、LessonHandle…
│  ├─ app/                  # 外殼：側欄、首頁、課程頁（步驟／任務／測驗）、名詞表、速查表、進度
│  ├─ content/              # 章節與學習路徑、名詞表、速查表
│  ├─ lessons/<id>/         # 一課一個目錄：meta.ts、content.ts、index.ts、場景
│  ├─ sim/                  # 與 DOM 無關、可單元測試的模擬核心
│  │  ├─ electrical/        #   直流控制電路解算器與元件（電源、感測器、I/O 模組、繼電器、傳送器…）
│  │  ├─ plc/               #   標籤表、階梯圖與 ST 直譯器、標準功能塊、掃描週期
│  │  ├─ serial/            #   UART 編解碼、RS-485 實體層
│  │  ├─ modbus/            #   CRC、PDU、RTU／TCP、匯流排時序、閘道器、設備模型
│  │  ├─ net/               #   IPv4、主機與 ARP、交換器與 VLAN、路由器與防火牆、備援、週期性 I/O
│  │  ├─ process/           #   水槽、溫度、輸送帶、馬達與變頻器、PID
│  │  ├─ opcua/             #   位址空間、連線與安全、讀寫、訂閱
│  │  ├─ mqtt/              #   Broker、QoS、retained、遺囑、Sparkplug、邊緣閘道
│  │  └─ production/        #   班次模擬與 OEE
│  ├─ ui/                   # 共用元件：接線工作台、階梯圖、網路圖、訊框檢視、時序圖、表單…
│  └─ dev/demos/            # 工具組示範頁（#/dev）
├─ scripts/smoke.mjs        # 冒煙測試
└─ docs/
   ├─ curriculum/           # 課程規格書
   ├─ lesson-authoring.md   # 課程撰寫指南
   └─ toolkit-conventions.md# 模擬核心與元件的開發規範
```

## 設計原則

1. **先現象、後名詞**：每一步先讓人在模擬裡看到一件事，再給它名字與數字。
2. **結果導向的任務**：任務描述要達成的結果，由模擬狀態判定，所以同一題可以有不只一種正確做法。
3. **誠實的簡化**：模型做了哪些簡化都寫在各模組的 README；標準裡的數字照標準，典型值會標明是典型值。
4. **故障也是教材**：每一層都安排「故意做錯」與排錯實驗，症狀必須符合真實機制。
5. **一課一目錄**：課程由 `import.meta.glob` 自動發現，新增課程不需要改任何共用檔案。

新增或修改課程請先讀 [`docs/lesson-authoring.md`](docs/lesson-authoring.md)。
