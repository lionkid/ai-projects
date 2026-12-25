# ai-projects

這個 repo 收集我和 AI coding agent（Claude）一起開發的個人專案。每個子目錄都是獨立專案，各有自己的 README、相依套件和建置指令，彼此互不影響。

## 專案列表

| 專案 | 簡介 | 技術 | 線上閱讀 |
|---|---|---|---|
| [modern-robotics-lab](modern-robotics-lab/) | 互動式機器人學實驗室。共 39 課，每課包含分步導讀、互動模擬與自我檢測，對照 *Modern Robotics*（Lynch & Park）第 2–13 章 | TypeScript、Vite、Three.js、KaTeX | [GitHub Pages](https://lionkid.github.io/ai-projects/modern-robotics-lab/) |
| [factory-automation-lab](factory-automation-lab/) | 互動式工廠自動化實驗室。共 32 課，從自動化金字塔、感測器接線、PLC，到 RS-485／Modbus、工業乙太網路、OPC UA／MQTT、機械安全與 OT 資安；每課都有由模擬驗證的動手任務 | TypeScript、Vite、KaTeX | [GitHub Pages](https://lionkid.github.io/ai-projects/factory-automation-lab/) |

### Modern Robotics Lab

從組態空間、剛體運動、正／逆向運動學、動力學、軌跡生成、運動規劃，一路學到控制、抓取與輪式移動機器人。每個概念都能在 2D 畫布或 3D 場景裡直接拖拉參數，觀察公式算出的結果。

- 內建 `src/mr` 數學函式庫：用 TypeScript 重新實作，函式命名對齊 Modern Robotics 開源程式庫（`MatrixExp6`、`FKinSpace`、`JacobianBody`、`InverseDynamics` …），並附有單元測試。
- 純靜態網站，學習進度存在瀏覽器的 `localStorage`，支援深色／淺色主題與手機版面。
- 詳細說明、完整課程列表與開發規範請見 [modern-robotics-lab/README.md](modern-robotics-lab/README.md)。

### Factory Automation Lab

先看懂一座自動化工廠的整體架構，再一層一層動手學會控制與通訊設備怎麼接線、設定、連接、驗證與排錯。

- 模擬是真的在算：直流控制電路由節點分析解出、PLC 依掃描週期執行階梯圖與 ST、Modbus 訊框逐位元組編碼並計算 CRC、封包一跳一跳經過交換器與防火牆。接錯或設錯會得到和現場一樣的症狀。
- 每一步的「動手做」由模擬狀態自動驗證；卡住可以看提示，或讓模擬示範解法。另有排錯實驗、名詞表與速查表。
- 內容不綁廠牌，以標準與通則為主（IEC 61131、Modbus、IEEE 802、IEC 62541、IEC 62443 …）。
- 詳細說明、課程地圖與開發規範請見 [factory-automation-lab/README.md](factory-automation-lab/README.md)。

## 本機執行

需要 Node.js 20 以上版本（開發環境使用 Node 24）。兩個專案的指令相同，進入各自的目錄執行即可。

```bash
cd modern-robotics-lab          # 或 cd factory-automation-lab
npm ci
npm run dev        # 開發伺服器：http://localhost:5173
npm run check      # typecheck + test + build，輸出到 dist/
npm run preview    # 預覽 build 結果
```

## 線上部署（GitHub Pages）

推送到預設分支時，[`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) 會自動執行以下步驟：

1. 分別在 `modern-robotics-lab/` 與 `factory-automation-lab/` 執行 `npm ci` 和 `npm run check`。只要任一專案的型別檢查或測試失敗，就不會部署。
2. 把各專案的 `dist/` 放到網站的 `/<專案名稱>/` 路徑，並在網站根目錄產生一個列出所有專案的入口頁。
3. 用 GitHub Pages 發布，網址是 <https://lionkid.github.io/ai-projects/>。

也可以到 Actions 頁籤找 **Deploy to GitHub Pages**，用 **Run workflow** 手動觸發。

首次使用需要啟用：repo 的 **Settings → Pages → Build and deployment → Source** 選 **GitHub Actions**。

> 注意：GitHub Pages 發布的網站一律公開，即使 repo 是 private 也一樣。private repo 要使用 Pages，帳號必須是 GitHub Pro 以上的方案。

## 目錄結構

```
ai-projects/
├─ README.md                      # 本文件
├─ .github/workflows/
│  └─ deploy-pages.yml            # build 並部署到 GitHub Pages
├─ modern-robotics-lab/           # 互動式機器人學實驗室（Vite + TypeScript）
└─ factory-automation-lab/        # 互動式工廠自動化實驗室（Vite + TypeScript）
```

## 新增專案

1. 在根目錄建立新的子目錄，放入該專案自己的 `README.md`。
2. 把專案加到上方的「專案列表」。
3. 如果是要上線的靜態網站，在 `deploy-pages.yml` 加上對應的 build 步驟與觸發路徑，把輸出複製到 `_site/<專案名稱>/`，並在根目錄入口頁加上連結。
