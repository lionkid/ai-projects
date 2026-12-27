import type { LessonStep, QuizQuestion } from '@/types';

export const steps: LessonStep[] = [
  {
    title: '為什麼需要 OPC UA',
    md: `
用 [[Modbus]] 讀到的是「某個位址上的數字」。例如 1203，是轉速還是溫度？要不要除以 10？答案只寫在手冊裡，每接一台設備就要重做一張對照表。

[[OPC UA]] 讓資料**自己說明自己**：名稱、型別、單位、品質與時間戳都跟著值一起回來，而且連線本身就能驗證身分與加密。它跨廠牌、跨作業系統，也取代了綁定 Windows DCOM 技術的舊版 OPC（OPC Classic：DA、HDA、A&E）。

右邊是工程筆電 ENG1 上的 OPC UA 用戶端，伺服器就在 [[PLC]] 裡：\`opc.tcp://192.168.10.10:4840\`（4840 是 OPC UA 的預設埠）。先用最簡單的方式連上去：[[端點]]選 **None / None**，使用者選 **Anonymous**。

連線會依序呼叫四個服務，下方的時序圖看得到：**GetEndpoints**（有哪些連法）→ **OpenSecureChannel**（建立通道）→ **CreateSession**（建立工作階段）→ **ActivateSession**（登入）。（實際的用戶端會先開一條臨時通道去問端點，這裡省略。）
`,
    simHint: '按「連線」，比較左右兩張卡片，再點時序圖裡的訊息看說明。',
  },
  {
    title: '位址空間：所有東西都是節點',
    md: `
伺服器把資料整理成[[位址空間]]：物件、變數、方法都是**節點**，節點之間用**參考**（reference）相連。你看到的樹，就是沿著參考一層一層 **Browse** 出來的。

每台伺服器的起點都一樣：Root（\`i=84\`）下面有 Objects（\`i=85\`），設備的資料通常從 Objects 往下找。

每個節點有唯一的 [[NodeId]]，由兩部分組成：

| 部分 | 例：\`ns=2;s=Line1.Filler.Speed\` |
|---|---|
| 命名空間索引 | \`ns=2\`，對應 \`urn:demo:line1\` |
| 識別碼 | \`s=\` 字串；另有 \`i=\` 數字、\`g=\` GUID、\`b=\` 位元組串 |

\`i=84\` 沒寫 ns，代表命名空間 0，也就是 OPC UA 標準自己定義的節點。

> [!WARN]
> \`ns=2\` 只是**這台伺服器**的 NamespaceArray 裡的第幾項，換一台或改版後可能不同。程式應該用命名空間 URI 去查索引，不要寫死。
`,
    simHint: '從 Objects 展開 Line1 → Filler，點 Speed，看右邊的屬性表。',
    tasks: [
      {
        id: 'browse-to-node',
        text: '從 Objects 一路瀏覽到 **Line1 → Filler → Speed**，讀出它的值與 NodeId',
        hint: '點節點前面的 ▸ 展開。每展開一層就是一次 Browse；最後點 Speed，屬性表就會顯示 Read 的結果。',
      },
    ],
  },
  {
    title: '讀寫：值、品質與權限',
    md: `
讀一個變數，回來的不只是值，而是一包 **DataValue**：值、[[StatusCode]]（品質）、來源時間戳、伺服器時間戳。StatusCode 是 Bad 時，值就不能拿來用。把「溫度感測器斷線」打開，再讀一次 Temperature 看看。

寫入要過兩關：

* **節點允不允許寫**：\`Speed\` 是量測值，唯讀，寫它會得到 \`BadNotWritable\`。
* **你有沒有權限**：\`SetSpeed\` 可以寫，但匿名使用者只有觀察者（observer）角色，會得到 \`BadUserAccessDenied\`。

想寫入，就要用有權限的帳號登入。這台伺服器的 None 端點只收匿名；帳號密碼要走有安全保護的端點。（這一步雙方的憑證已經預先互信，第 5 步再自己處理。）

> [!FIELD]
> 開放寫入前先問：真的需要嗎？很多工廠只讓監控系統讀，設定值一律從 [[HMI]] 改。寫錯一個值，現場的機器是真的會動。
`,
    simHint: '選 SetSpeed 按 Write；被拒絕後換端點與使用者重新連線，再寫一次。',
    tasks: [
      {
        id: 'write-denied',
        text: '用匿名身分寫 **SetSpeed**，看到伺服器回 `BadUserAccessDenied`',
        hint: '端點 None / None、使用者 Anonymous 連線，在樹上點 SetSpeed，按 Write。',
      },
      {
        id: 'write-setpoint',
        text: '以有權限的使用者寫入新的 **SetSpeed**，讓充填機的實際速度跟著改變',
        hint: '改選 Sign 或 SignAndEncrypt 端點，使用者選 operator，重新連線後再寫。新值要在 0–200 之間，而且和原本的值差 5 以上。',
      },
    ],
  },
  {
    title: '訂閱：有變才通知',
    md: `
輪詢是用戶端一直問「變了嗎？」，[[訂閱]]則是伺服器替你盯著，**值有變才通知**。三個設定分屬兩個層次：

| 設定 | 屬於 | 意思 |
|---|---|---|
| 取樣間隔 | MonitoredItem | 伺服器多久看一次值 |
| [[死區]] | MonitoredItem | 和上次回報值差多少才算有變 |
| 發布間隔 | Subscription | 多久把累積的通知打包送出 |

兩次發布之間的多筆變化會先放進 MonitoredItem 的**佇列**；佇列長度也是用戶端要求的，設成 1 就只留最新一筆（右邊設為 100）。值一直沒變時，伺服器只會偶爾送一個 **keep-alive**，表示訂閱還活著。

溫度以 21.5 °C 為中心、每分鐘上下起伏約 1.2 °C，另外疊著很小的雜訊。現在的設定把每次雜訊都當成變化，通知多到像洪水。試著讓通知變少，但畫面仍要跟得上現場。

> [!TIP]
> 死區要**大於雜訊、小於你在意的變化**。
`,
    simHint: '改設定後按「套用」，再按「快轉 60 秒」看結果。',
    tasks: [
      {
        id: 'tune-subscription',
        text: '讓 60 秒內的通知 **≤ 20 筆**，同時畫面與實際溫度的差距一直**小於 1 °C**',
        hint: '先只動一個設定。通知多是因為雜訊也算變化；但死區太大或發布太慢，1 °C 的變化就會漏掉或遲到。',
      },
    ],
  },
  {
    title: '安全連線：雙方都要點頭',
    md: `
一個**端點**＝位址＋安全模式＋安全策略＋可用的登入方式。

* **安全模式**：None、Sign（防竄改）、SignAndEncrypt（再加上防偷看）。
* **安全策略**：用哪組演算法，例如 Basic256Sha256、Aes128_Sha256_RsaOaep。Basic128Rsa15 與 Basic256 已不建議使用。

選了有安全的端點，兩邊都要出示[[應用程式憑證]]，**也都要信任對方**：

1. 用戶端不認得伺服器 → 用戶端自己停下來（\`BadCertificateUntrusted\`）。
2. 伺服器不認得用戶端 → 回你一個籠統的 \`BadSecurityChecksFailed\`。

第 2 種最讓人卡關：伺服器故意不說原因，用戶端這邊再怎麼重試都沒用。要到**伺服器**的「被拒絕的憑證」清單，把用戶端的憑證移到信任清單。

應用程式互信之後，還有**使用者登入**這一關，兩者是分開的。

> [!FIELD]
> 按下信任之前，先核對兩邊顯示的憑證指紋是否相同。憑證也有有效期限，記得列入維護行事曆；設備時鐘不準，也會讓好的憑證被當成無效。
`,
    simHint: '先連一次，看停在哪一步、是哪一邊拒絕，再到那一邊處理憑證。',
    tasks: [
      {
        id: 'connect-secure',
        text: '用 **SignAndEncrypt** 端點連線成功',
        hint: '每次失敗都看 StatusCode：BadCertificateUntrusted 在用戶端處理，BadSecurityChecksFailed 到伺服器處理，BadIdentityTokenRejected 則是登入方式不對。',
      },
    ],
  },
  {
    title: '資訊模型與 PubSub',
    md: `
OPC UA 規定了資料**怎麼描述**，但沒規定充填機的速度該叫什麼名字。右邊兩台機器都符合 OPC UA，為 A 機寫的程式卻讀不了 B 機。

[[Companion Specification]]（伴隨規範）補上這一塊：同一類設備的廠商共同約定一套物件、名稱與單位，例如工具機、射出機、機器人都有各自的規範。採用同一套模型，同一支程式就能接不同廠牌。

另外，前面用的都是 Client／Server：一對一、先建立連線。OPC UA 還有 **PubSub**，由發布者把資料送出去，不必認識每個接收者：

| | Client／Server | PubSub |
|---|---|---|
| 適合 | 瀏覽、讀寫、設定、診斷 | 一份資料給很多接收者 |
| 傳輸 | \`opc.tcp\` | UDP，或經由 [[MQTT]] 的 [[Broker]] |

> [!FIELD]
> 採購設備時別只寫「支援 OPC UA」，要寫明需要哪些節點、哪一份 Companion Specification、支援哪些安全策略。
`,
    simHint: '先按「同一支程式讀兩台」，再把兩個選單都改成共用模型，讀一次比較。',
  },
  {
    title: '回顧：連線檢查清單',
    md: `
連一台 OPC UA 伺服器，照這個順序走：

1. 網路通不通：先 ping，再確認 4840 埠沒有被[[防火牆]]擋住。
2. GetEndpoints，選一個有安全保護的端點。
3. 用戶端信任伺服器憑證，伺服器信任用戶端憑證。
4. 用權限剛好夠用的帳號登入。
5. Browse 找到節點，Read 確認值、單位與品質。
6. 建立訂閱，調整取樣、死區與發布間隔。

| 狀態碼 | 先查哪裡 |
|---|---|
| \`BadTimeout\` | IP、網路、伺服器有沒有開 |
| \`BadSecurityChecksFailed\` | **伺服器**的被拒絕憑證清單與紀錄，再看憑證期限與兩邊時鐘 |
| \`BadIdentityTokenRejected\` | 端點不接受這種登入方式 |
| \`BadUserAccessDenied\` | 帳號密碼或角色權限 |
| \`BadNodeIdUnknown\` | NodeId 拼字、命名空間索引 |
| \`BadNotWritable\` | 節點本身是唯讀 |

右邊又是一台「還不認識你」的伺服器，試著不看第 5 步，自己從頭連一次。

下一課 [MQTT 與 IIoT](#lesson-ch06-03-mqtt-iiot) 會把這些資料送出控制網路，讓許多系統同時取用。
`,
    simHint: '不看步驟，自己從頭完成一次安全連線。',
  },
];

export const quiz: QuizQuestion[] = [
  {
    question: '新裝的 SCADA 用 SignAndEncrypt 端點連 PLC，已經按下「信任伺服器憑證」，卻一直得到 `BadSecurityChecksFailed`。最該先做什麼？',
    options: [
      '在 SCADA 上換一組使用者帳號密碼',
      '把 SCADA 重新安裝一次',
      '到 PLC 的憑證管理，查看被拒絕的憑證清單裡有沒有 SCADA 的憑證',
      '把發布間隔調長，減少流量',
    ],
    answer: 2,
    explanation: '用戶端已信任伺服器，剩下的是伺服器信不信任用戶端。伺服器對憑證問題只回籠統的錯誤，真正的原因要到伺服器端看。換帳號沒有用：錯誤發生在 OpenSecureChannel，還沒走到使用者登入。',
  },
  {
    question: '溫度一整晚都沒有變。用「訂閱」監看它的用戶端會收到什麼？',
    options: [
      '只有偶爾的 keep-alive，沒有值的通知',
      '每個取樣間隔都收到一筆相同的值',
      '什麼都沒有，所以無法分辨是沒變還是斷線',
      '伺服器會因為沒有變化而刪除訂閱',
    ],
    answer: 0,
    explanation: '建立訂閱時會先送一次目前的值，之後值沒變就不通知，但伺服器會送 keep-alive，讓用戶端知道訂閱還活著，所以分得出「沒變」和「斷線」。每個間隔都收到相同的值，那是輪詢的樣子。',
  },
  {
    question: '讀取水槽液位，得到的 DataValue 是：值 0.0、StatusCode 為 `BadSensorFailure`。程式該怎麼處理？',
    options: [
      '液位是 0，立刻開進水閥',
      '改讀伺服器時間戳，時間是新的就可以相信',
      '把 0.0 存進歷史資料庫，當作正常量測',
      '不使用這個值，顯示為無效並提示感測器故障',
    ],
    answer: 3,
    explanation: 'StatusCode 為 Bad 代表值不可用，不管它看起來多合理。伺服器時間戳只說明伺服器何時處理，不代表量測是好的。把 0 當真去開進水閥，可能讓水槽溢流。',
  },
  {
    question: '你的程式寫死 `ns=2;s=Line1.Filler.Speed`。伺服器韌體更新後得到 `BadNodeIdUnknown`，但用工具瀏覽時 Speed 明明還在。最可能的原因是？',
    options: [
      '使用者權限不足',
      '命名空間的順序變了，同一個節點現在的索引不是 2',
      '死區設得太大，值被過濾掉了',
      '用戶端憑證過期了',
    ],
    answer: 1,
    explanation: 'NodeId = 命名空間 + 識別碼，ns 只是 NamespaceArray 裡的位置，更新後可能改變。應該用命名空間 URI 查出目前的索引。權限不足會是 BadUserAccessDenied，憑證問題則在連線時就失敗。',
  },
];
