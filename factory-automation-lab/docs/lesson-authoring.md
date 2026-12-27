# 課程撰寫指南

給「寫一堂課」的人（或代理人）看。課程內容規格在 `docs/curriculum/`；共用程式庫的規範在 `docs/toolkit-conventions.md`。
最好的範例是 `src/lessons/ch00-01-how-to-use/`——先把它讀一遍再動手。

## 1. 一堂課的檔案

```
src/lessons/<lesson-id>/
  meta.ts          export const meta: LessonMeta        （輕量；導覽列會預先載入）
  content.ts       export const steps: LessonStep[]、export const quiz: QuizQuestion[]
  index.ts         default export 一個 Lesson（steps、quiz、mount）
  <name>Scene.ts   各場景的實作，一個場景一個檔（範例課的 benchScene.ts、sortScene.ts）；場景很小時可合併成 scenes.ts
  logic.ts + logic.test.ts   （有的話）本課專用、與 DOM 無關的計算或模型，要有單元測試
```

* 目錄名稱 = `meta.id`，格式 `chNN-MM-kebab-title`，以 `docs/curriculum/README.md` 的清單為準。
* 課程由 `import.meta.glob` 自動發現：**不需要、也不可以**修改任何共用檔案（`src/app/*`、`src/ui/*`、`src/sim/*`、`src/content/*`、`src/styles.css`、`src/types.ts`）。
  需要共用層改動時，在回報中說明，不要自己改。
* 只寫自己那一課的目錄。同時有別人在寫別的課。不要執行任何會改動版本庫的 git 指令。

```ts
// meta.ts
import type { LessonMeta } from '@/types';
export const meta: LessonMeta = {
  id: 'ch02-01-digital-inputs',
  chapter: 2,
  order: 1,
  title: '數位輸入接線：PNP、NPN 與 Sink／Source',
  refs: 'IEC 61131-2（數位輸入 Type 1/2/3）、IEC 60947-5-2',
  summary: '把按鈕與三線式感測器接到 PLC 的數位輸入，弄懂 PNP／NPN 與公共端的搭配，並學會用電表找出輸入不亮的原因。',
  estMinutes: 20,
  tags: ['DI', 'PNP/NPN', '接線'],
  kind: 'hands-on',
};
```

```ts
// index.ts
import type { Lesson } from '@/types';
import { sceneHost } from '@/ui';
import { meta } from './meta';
import { steps, quiz } from './content';
import { buttonScene } from './buttonScene';
import { pnpScene } from './pnpScene';

const lesson: Lesson = {
  meta, steps, quiz,
  mount(host, ctx) {
    return sceneHost(host, ctx, {
      steps: ['button', 'pnp', 'pnp'],            // 每個步驟用哪個場景（依步驟順序）
      scenes: { button: buttonScene, pnp: pnpScene },
    });
  },
};
export default lesson;
```

## 2. 步驟文字（`content.ts`）

每一步是一小段 Markdown（+LaTeX），搭配右側的模擬。原則：

* **4–7 個步驟**（上限 8），每步 80–200 個中文字，一步只講一件事。先給直覺與現象，再給名詞與數字。
* 第一步要讓人知道「學這個能做什麼」；最後一步是回顧＋預告下一課，並給一張可帶走的小表或檢查清單。
* 每一步的 `simHint` 用一句話告訴學習者現在右邊該操作什麼。
* 寫「你」不寫「我們」；句子短；先結論後細節。專有名詞保留英文（PLC、RS-485、OPC UA），第一次出現時給中文說明。
* 數字要有單位，數字與單位之間空一格（`24 V`、`4–20 mA`、`19200 bit/s`）。範圍用 en dash（`4–20`）。
* 不出現真實廠牌、型號。各廠做法不同的地方要明說「因廠而異」。
* 內容以 `docs/curriculum/` 該課規格的「一定要對」為準；不確定的事實不要寫。

可用語法：

| 語法 | 效果 |
|---|---|
| `[[PLC]]`、`[[終端電阻]]`、`[[VFD\|變頻器]]` | 名詞彈窗（key 或別名必須存在於 `src/content/glossary.ts`；不存在會在主控台警告並讓冒煙測試失敗）。每個名詞在一課中連結第一次出現的地方即可 |
| `$…$`、`$$…$$` | KaTeX 數學式（在 TS 字串裡反斜線要寫兩次，或用 `String.raw`）；金額等真正的錢字號寫 `\$` |
| `> [!TIP]`、`> [!NOTE]`、`> [!WARN]`、`> [!DANGER]`、`> [!FIELD]` | 提示框，會自動加上標籤「提示／補充／常見錯誤／安全警告／現場實務」，內文不要再重複標籤。一步最多一個 |
| 表格、清單、`程式碼` | 一般 Markdown。表格裡的名詞連結要寫成 `[[key\|顯示文字]]`（直線前加反斜線）。`**粗體**` 緊接在中文標點後面也能正常顯示（例如 `**比例（P）**讓…`） |

`[!FIELD]`（現場實務）是這門課的特色：寫「老師傅會告訴你的事」，例如「不通時先看 LED 再拿電表」。
`[!DANGER]` 只用在真的有人身危險的地方（盤內作業、馬達、急停）。

### 任務（`tasks`）

```ts
{
  title: '三線式感測器',
  md: `…`,
  simHint: '把 B1 的三條線接好，再點金屬塊讓它靠近感測器。',
  tasks: [
    { id: 'wire-pnp', text: '接線讓 **I0** 在金屬塊靠近時亮起、移開時熄滅', hint: '棕線接 +24 V、藍線接 0 V、黑線接 I0；別忘了模組的 COM。' },
  ],
}
```

* 任務描述的是**可觀察的結果**，不是操作步驟；`hint` 才給方向（不直接給答案也可以）。
* 每課 3–7 個任務，id 用 kebab-case，全課唯一，並與課程規格一致。
* 觀念課至少也要有 2–3 個任務（探索、分類、預測後驗證都可以）。

### 測驗（`quiz`）

3–4 題單選，考「理解與判斷」而不是背誦：給一個現象問原因、給一個需求問做法、給一組數字要算。
每題的 `explanation` 要說明為什麼對、以及最誘人的錯誤選項錯在哪。正確答案的位置要分散。

## 3. 場景（`sceneHost`）

右側模擬由「場景」組成；`sceneHost` 負責在學習者換步驟時切換場景：

```ts
import type { LessonContext } from '@/types';
import { taskChecker, type Scene } from '@/ui';

export function pnpScene(host: HTMLElement, ctx: LessonContext): Scene {
  // 1. 建立模型與畫面 …
  // 2. 任務判定：每次狀態改變後呼叫 check()
  const check = taskChecker(ctx, {
    'wire-pnp': () => seenOn && seenOff,       // 條件成立就會自動 ctx.completeTask
  });
  // 3. 回傳 Scene
  return {
    destroy() { /* 停止迴圈、計時器、移除全域監聽 */ },
    solve(taskId) { /* 示範解法：把接線／設定改成正確答案，讓 check() 自然成立 */ },
    onStep(i) { /* 同一場景跨多個步驟時，可依步驟調整提示或顯示的面板 */ },
  };
}
```

規則：

* **連續的步驟可以共用一個場景**（學習者的接線與設定會保留）；換到不同場景時舊場景被銷毀、新場景從初始狀態建立。
  「⟲ 重置模擬」會重建目前步驟的場景。
* 每個場景的初始狀態要能獨立成立：直接跳到第 5 步的人，也要看到一個合理的起點（需要的前置接線就預先接好）。
* 沒有任務的步驟也要有場景：延續上一個場景，或放一張與內文呼應的圖／動畫（`staticScene`）。不要留白。
* 場景內所有 `requestAnimationFrame`／計時器／`window` 監聽都必須在 `destroy()` 清掉。用 `createLoop`、`Canvas2D`、各 widget 的 `destroy()`。

### 任務判定

* 條件用**模擬的狀態**判定（電路解出來 I0 為 ON、ping 成功、讀到的值正確），不要用「使用者點了哪顆按鈕」或比對設定字串——
  同一個目標通常有不只一種正確做法。
* 需要「先 ON 再 OFF」「連續 N 次成功」這類條件時，自己在場景裡記錄旗標或計數。
* 判定要抗誤觸：不要讓初始狀態或隨手亂點就完成任務。冒煙測試的亂點階段結束後會先「重做本課任務」再逐一解題，但真人不會。
* `ctx.completeTask(id)` 可以重複呼叫（冪等）。id 必須在 `content.ts` 宣告過，否則主控台會警告。
* `ctx.currentStep` 永遠是「現在顯示的那一步」，不只是掛載當下的值；換步驟時重建的場景可以直接讀它。

### 看解答（`solve`）

* 每個任務都要實作 `solve(taskId)`：從**目前任何狀態**出發（建議先把與該任務有關的東西重設），以程式做出正確的接線／設定／操作，
  讓判定條件經由正常路徑成立。不可以直接呼叫 `ctx.completeTask`。
* 解答要讓人**看得到**發生了什麼（線接上了、參數改了、封包動畫播了），並用場景內的訊息列或 `logConsole` 留下 1–3 行說明「做了什麼、為什麼」。
* 需要時間才成立的條件（馬達加速到 45 Hz、跑完 12 支瓶子）：`solve` 內可直接把模擬快轉，整體控制在約 3 秒內完成
  （冒煙測試每個任務預設等 6 秒）。`solve` 可以是 `async`。

## 4. 版面與互動

* 模擬區寬度：桌面約 600–820 px，手機約 330–400 px。所有場景都要在 390 px 寬的手機上可用（冒煙測試的 `--mobile` 就是 390 px）：
  用會換行的容器（`fa-inline`、`controlPanel`、`fa-stack`），SVG 用 `viewBox` 縮放，真的放不下就讓該區塊水平捲動。
* 高度：盡量讓主要互動在 600 px 高度內完成，不需要一直上下捲。次要資訊放到 `tabs` 分頁裡。
* 由上而下的建議順序：主要畫面（接線台／網路圖／機台動畫）→ 操作面板 → 讀值與紀錄。
* 顏色只用主題變數（`var(--accent)`、`--ok`、`--warn`、`--danger`、`--wire-*`、`--led-*`…），深色主題要能看。
  Canvas 繪圖用 `cssVar()`／`themeColor()` 取色。
* 介面文字用台灣繁體中文，技術名詞保留英文。程式碼的識別字與註解用英文。
* 點擊優先於拖曳；可點的目標至少約 22 px；鍵盤可操作（元件已內建）。
* 動畫不要太快也不要逼人等：預設速度讓人看得懂，另外提供加速或「跳到結果」。
* 錯誤要有回饋：接錯、設錯時畫面上要看得到後果（燈不亮、電源跳脫、逾時），並盡量指出可以量哪裡，而不是只顯示「錯誤」。

## 5. 工具組索引

共用元件一律從 `@/ui` 匯入；模擬核心從各自的子路徑匯入（`@/sim/electrical`、`@/sim/plc`…）。
每個模擬模組的 `README.md` 是 API 的權威說明，`#/dev/<demo>`（`src/dev/demos/*.ts`）有可執行的範例。

<!-- TOOLKIT-INDEX:START -->
### 模擬核心與專用元件

| 你要做的事 | 模擬核心（匯入路徑） | 畫面元件（匯入路徑） | 說明文件 | 示範頁 `#/dev/…` |
|---|---|---|---|---|
| 24 V 控制電路、接線、量測：電源、保險絲、按鈕、感測器、燈、繼電器、DI／DO／AI／AO 模組、傳送器 | `@/sim/electrical` | `WiringLab`（`@/ui/wiringLab`）、`WiringBench`（`@/ui/wiring`，只要連通性時） | `src/sim/electrical/README.md` | `wiring-bench` |
| PLC：標籤、TON／CTU 等功能塊、階梯圖、Structured Text、掃描週期、以情境測試程式 | `@/sim/plc` | `LadderView`（`@/ui/ladder`）、`TimingDiagram`（`@/ui/timing`） | `src/sim/plc/README.md` | `ladder`、`timing-diagram` |
| UART 位元框、RS-485 匯流排的終端／偏壓／極性與訊號品質 | `@/sim/serial` | `Plot2D`、`TimingDiagram` | `src/sim/serial/README.md` | `modbus-frames` |
| Modbus RTU／TCP：CRC、訊框、資料模型、主站輪詢、匯流排時序、閘道器、設備模型 | `@/sim/modbus` | `frameView`（`@/ui/frameView`） | `src/sim/modbus/README.md` | `modbus-frames` |
| 乙太網路：IP 設定、ARP、ping、交換器與 VLAN、路由器與防火牆、備援、週期性 I/O | `@/sim/net` | `NetDiagram`（`@/ui/netDiagram`） | `src/sim/net/README.md` | `net-diagram` |
| 機台與製程：水槽、溫度、輸送帶、氣壓缸、馬達與變頻器、PID 與整定 | `@/sim/process` | `@/ui/processGraphics`（輸送帶、水槽、馬達等圖形） | `src/sim/process/README.md` | `process` |
| OPC UA：位址空間、連線與安全、讀寫、訂閱 | `@/sim/opcua` | `treeView`（`@/ui/treeView`）、`SequenceDiagram`（`@/ui/sequenceDiagram`） | `src/sim/opcua/README.md` | `data-widgets` |
| MQTT：Broker、QoS、retained、遺囑、Sparkplug、UNS、邊緣閘道 | `@/sim/mqtt` | `SequenceDiagram`、`treeView` | `src/sim/mqtt/README.md` | `data-widgets` |
| 生產與管理：班次模擬、OEE、工單資料流 | `@/sim/production` | `Plot2D`、`dataTable`、`meter` | `src/sim/production/README.md` | `data-widgets` |
| 共用小工具：亂數（固定種子）、事件佇列、十六進位 | `@/sim/util` | — | 原始碼註解 | — |

這些專用元件**不**從 `@/ui` 匯出，請用表中的路徑匯入（它們會自己載入需要的 CSS）。

### 通用元件（全部從 `@/ui` 匯入）

| 類別 | 元件 |
|---|---|
| 場景 | `sceneHost`、`staticScene`、`taskChecker`、型別 `Scene`、`SceneFactory` |
| 觀念課 | `cardSorter`（分類卡片）、`optionCards`（選項卡）、`algorithmStepper`（逐步播放）、`presetChips` |
| 版面與控制 | `simTitle`、`controlPanel`、`row`、`split`、`tabs`、`slider`、`toggle`、`button`、`select`、`playback`、`note`、`legend`、`kv`、`readout` |
| 表單（設備設定畫面） | `configPanel`、`textField`、`numberField`、`ipField`、`selectField`、`isDottedQuad` |
| 顯示 | `led`、`statusPill`、`meter`、`dataTable`、`logConsole`、`codeEditor`、`deviceIcon`／`deviceIconGroup`（設備圖示）、`Plot2D`、`plotGroup`、`Canvas2D` |
| 文字 | `renderMarkdown`、`renderInline`、`mdElement`、`mathEl` |
| 工具 | `el`、`svgEl`、`append`、`clear`、`fmt`、`cssVar`、`themeColor`、`createLoop`、`substep`、`rafThrottle` |

各元件的選項見原始碼開頭的註解與 `#/dev/basics`、`#/dev/concept-widgets`（`src/dev/demos/`）。
<!-- TOOLKIT-INDEX:END -->

## 6. 驗證（交付前必做）

```bash
cd factory-automation-lab
npx tsc --noEmit -p tsconfig.json                  # 型別檢查（別人的檔案出錯可忽略，自己的要全清）
npx vitest run src/content src/lessons/<lesson-id> # 課程內容檢查（步驟、任務、測驗、名詞連結）＋本課的 logic.test.ts
node scripts/smoke.mjs --lesson <lesson-id> --screens <scratch>/<lesson-id> --step-shots
node scripts/smoke.mjs --lesson <lesson-id> --screens <scratch>/<lesson-id> --dark --mobile --no-fuzz
```

冒煙測試會：開啟課程 → 逐步瀏覽 → 亂點一輪 → 按「重做本課任務」→ 對每個任務按「看解答」並等待它被判定完成 → 作答測驗 →
檢查主控台沒有錯誤與 `[falab]` 警告。**通過之後一定要用 Read 工具打開截圖逐張檢查**：

* 每一步的畫面與內文對得上嗎？文字有沒有被截斷、重疊、超出邊界？
* `-solved` 截圖裡，任務真的呈現「做對了」的樣子嗎？
* 深色與手機版可讀嗎？
* 第一次看到這個畫面的人，知道要點哪裡嗎？

再**像學習者一樣手動完成至少一個任務**（不靠 `solve`），確認判定真的會觸發，也確認「故意做錯」不會被判定完成。
`scripts/drive.mjs` 已經包好開伺服器、開瀏覽器與常用操作，腳本放在 scratch 目錄即可：

```js
// <scratch>/check.mjs → node <scratch>/check.mjs
import { openLesson } from '/home/user/ai-projects/factory-automation-lab/scripts/drive.mjs';
const t = await openLesson('ch00-01-how-to-use');           // 選項：{ mobile: true, dark: true }
await t.gotoStep(2);                                          // 步驟編號從 1 開始
await t.connect('G1.L+', 'H1.X1'); await t.connect('H1.X2', 'G1.M');   // 故意接錯：繞過按鈕
await t.hold('[data-id="S1"] [data-hot="act"]', 300);         // 按住按鈕
console.log('wrong wiring counts?', await t.isDone('light-lamp'));     // 應為 false
await t.removeWire(0);                                        // 點導線 → 「✕ 移除」
await t.connect('G1.L+', 'S1.13'); await t.connect('S1.14', 'H1.X1');
await t.press('[data-id="S1"] [data-hot="act"]'); await t.wait(300);
console.log('done?', await t.isDone('light-lamp'));           // 應為 true
await t.release();
await t.shot('<scratch>/after.png');                          // 只截模擬區
await t.close();                                              // 會印出主控台錯誤與 [falab] 警告
```

其他操作直接用 `t.page`（Playwright 的 page）：`t.page.getByRole('button', { name: '…' }).click()`、`t.page.fill(…)` 等。
常用的定位：接線台端子 `[data-ref="G1.L+"]`、設備 `[data-id="S1"]`、設備上的可操作區 `[data-hot="…"]`、
分類卡片 `[data-card="…"]` 與區域 `[data-bucket="…"]`；其餘元件的定位方式見各模組 README。

### 自我檢查清單

- [ ] `meta.id` = 目錄名；`chapter`、`order`、`kind`、`estMinutes`、`refs`、`tags` 都填了
- [ ] 步驟 4–7 個；每步有 `simHint`；最後一步是回顧；至少 2 個由模擬驗證的任務
- [ ] 規格中的每個任務都實作了判定與 `solve`；沒有任何任務能靠亂點完成
- [ ] 每個場景的 `destroy()` 清乾淨（切換步驟 10 次後沒有殘留的計時器或錯誤）
- [ ] 「一定要對」的事實逐條核對過；典型值有標明「典型」
- [ ] 測驗 3–4 題，有解說，答案位置分散
- [ ] `[[名詞]]` 都存在於名詞表；沒有真實廠牌
- [ ] 沒有修改自己課程目錄以外的任何檔案
- [ ] 型別檢查、單元測試、冒煙測試（含深色、手機）全過，截圖看過

## 7. 回報格式

完成後請簡短回報：做了哪些場景與任務、如何驗證（指令與結果）、與規格不同之處及理由、
工具組的問題或建議（含你為了繞過問題所做的事）、名詞表中缺少而你想用的名詞。
