/** Learner-facing (zh-TW) explanations of OPC UA terms, so lessons do not have to repeat them. */
import type { UaNodeClass, UaReferenceType } from './addressSpace';
import type { UaSecurityMode, UaSecurityPolicy, UaUserTokenType } from './security';
import { DEPRECATED_SECURITY_POLICIES } from './security';
import type { UaAttribute, UaService } from './server';

export function describeNodeClass(nodeClass: UaNodeClass): string {
  switch (nodeClass) {
    case 'Object': return 'Object：用來組織其他節點的容器（一台機器、一個模組、一個資料夾），本身沒有數值。';
    case 'Variable': return 'Variable：帶有數值（Value）的節點，是讀寫與訂閱的對象。';
    case 'Method': return 'Method：可以呼叫的功能，像函式一樣有輸入與輸出參數。';
    case 'ObjectType': return 'ObjectType：物件的型別定義（藍圖）。';
    case 'VariableType': return 'VariableType：變數的型別定義。';
    case 'ReferenceType': return 'ReferenceType：定義節點之間「關係」的種類。';
    case 'DataType': return 'DataType：資料型別，例如 Double、Int32、String。';
  }
}

export function describeReferenceType(type: UaReferenceType): string {
  switch (type) {
    case 'Organizes': return 'Organizes：資料夾式的歸類，「這個資料夾裡有…」。';
    case 'HasComponent': return 'HasComponent：組成關係，「這個物件包含這個變數／方法／子物件」。';
    case 'HasProperty': return 'HasProperty：屬性，描述所屬節點本身的特性（例如工程單位、量程）。';
    case 'HasTypeDefinition': return 'HasTypeDefinition：指向這個節點的型別定義。';
    case 'HasSubtype': return 'HasSubtype：型別之間的繼承關係。';
  }
}

export function describeAttribute(attribute: UaAttribute): string {
  switch (attribute) {
    case 'NodeId': return '節點在這台 Server 裡唯一的識別碼：namespace index + 識別值。';
    case 'NodeClass': return '節點的種類（Object、Variable、Method…）。';
    case 'BrowseName': return '用在 browse path 裡的名稱，前面的數字是 namespace index。';
    case 'DisplayName': return '顯示給人看的名稱。';
    case 'Description': return '說明文字。';
    case 'Value': return '變數目前的值，連同品質（StatusCode）與時間戳記一起回傳。';
    case 'DataType': return '值的資料型別。寫入時型別必須完全相符，不會自動轉換。';
    case 'AccessLevel': return '這個變數本身允許的存取方式（CurrentRead／CurrentWrite）。';
    case 'UserAccessLevel': return '「目前登入的使用者」實際被允許的存取方式；會比 AccessLevel 少或相同。';
    case 'Executable': return '這個 Method 目前是否可以執行。';
    case 'UserExecutable': return '目前登入的使用者是否可以執行這個 Method。';
  }
}

export function describeSecurityMode(mode: UaSecurityMode): string {
  switch (mode) {
    case 'None': return 'None：訊息不簽章也不加密，任何人都能偷看或竄改。只適合隔離的測試環境。';
    case 'Sign': return 'Sign：訊息加上簽章，可以確認來源且沒被竄改，但內容仍是明文。';
    case 'SignAndEncrypt': return 'SignAndEncrypt：簽章並加密，別人看不到內容也改不了。正式環境的建議設定。';
  }
}

export function describeSecurityPolicy(policy: UaSecurityPolicy): string {
  if (policy === 'None') return 'None：不使用任何加密演算法，只能搭配 Security Mode = None。';
  if (DEPRECATED_SECURITY_POLICIES.includes(policy)) return `${policy}：已淘汰（使用 SHA-1），只為了相容舊設備才開啟。`;
  if (policy === 'Basic256Sha256') return 'Basic256Sha256：目前最普遍支援的安全等級，新設備的基本選項。';
  return `${policy}：較新的演算法組合，兩端都支援時優先選用。`;
}

export function describeUserToken(token: UaUserTokenType): string {
  switch (token) {
    case 'Anonymous': return 'Anonymous：不需登入。通常只給唯讀權限，正式環境多半關閉。';
    case 'UserName': return 'UserName：帳號與密碼。Server 依帳號對應的角色決定可讀寫的範圍。';
    case 'Certificate': return 'Certificate：用「使用者憑證」登入（和應用程式憑證是兩回事）。';
  }
}

export function describeService(service: UaService): string {
  switch (service) {
    case 'GetEndpoints': return '詢問 Server 提供哪些 Endpoint。';
    case 'OpenSecureChannel': return '建立安全通道並交換憑證。';
    case 'CreateSession': return '建立 Session。';
    case 'ActivateSession': return '以使用者身分啟用 Session。';
    case 'CloseSession': return '關閉 Session。';
    case 'Browse': return '列出一個節點底下的參考（子節點）。';
    case 'Read': return '讀取節點的屬性（最常見的是 Value）。';
    case 'Write': return '寫入變數的 Value。';
    case 'Call': return '呼叫 Method。';
    case 'TranslateBrowsePathsToNodeIds': return '把 browse path 轉成 NodeId。';
    case 'CreateSubscription': return '建立 Subscription，約定多久回報一次。';
    case 'SetPublishingMode': return '暫停或恢復 Subscription 的回報。';
    case 'DeleteSubscriptions': return '刪除 Subscription。';
    case 'CreateMonitoredItems': return '在 Subscription 裡加入要監看的節點。';
    case 'DeleteMonitoredItems': return '移除監看項目。';
    case 'Publish': return 'Server 回報有變化的數值；沒有變化時定期送 keep-alive。';
  }
}
