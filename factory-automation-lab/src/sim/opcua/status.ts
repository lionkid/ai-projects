/**
 * OPC UA StatusCodes (IEC 62541-4 / -6). Only the codes this simulation can return, plus the
 * data-quality codes lessons like to show. The numeric values are the standard's 32-bit codes:
 * the top two bits are the severity (00 Good, 01 Uncertain, 10 Bad).
 */
export const UA_STATUS_CODES = {
  Good: 0x00000000,
  Uncertain: 0x40000000,
  UncertainLastUsableValue: 0x40900000,
  UncertainSensorNotAccurate: 0x40930000,
  UncertainEngineeringUnitsExceeded: 0x40940000,
  UncertainSubNormal: 0x40950000,
  Bad: 0x80000000,
  BadUnexpectedError: 0x80010000,
  BadInternalError: 0x80020000,
  BadCommunicationError: 0x80050000,
  BadTimeout: 0x800a0000,
  BadServiceUnsupported: 0x800b0000,
  BadShutdown: 0x800c0000,
  BadServerNotConnected: 0x800d0000,
  BadNothingToDo: 0x800f0000,
  BadCertificateInvalid: 0x80120000,
  BadSecurityChecksFailed: 0x80130000,
  BadCertificateTimeInvalid: 0x80140000,
  BadCertificateHostNameInvalid: 0x80160000,
  BadCertificateUriInvalid: 0x80170000,
  BadCertificateUntrusted: 0x801a0000,
  BadCertificateRevoked: 0x801d0000,
  BadUserAccessDenied: 0x801f0000,
  BadIdentityTokenInvalid: 0x80200000,
  BadIdentityTokenRejected: 0x80210000,
  BadSessionIdInvalid: 0x80250000,
  BadSessionClosed: 0x80260000,
  BadSessionNotActivated: 0x80270000,
  BadSubscriptionIdInvalid: 0x80280000,
  BadNoCommunication: 0x80310000,
  BadWaitingForInitialData: 0x80320000,
  BadNodeIdInvalid: 0x80330000,
  BadNodeIdUnknown: 0x80340000,
  BadAttributeIdInvalid: 0x80350000,
  BadNotReadable: 0x803a0000,
  BadNotWritable: 0x803b0000,
  BadOutOfRange: 0x803c0000,
  BadNotSupported: 0x803d0000,
  BadNotFound: 0x803e0000,
  BadMonitoredItemIdInvalid: 0x80420000,
  BadMonitoredItemFilterInvalid: 0x80430000,
  BadMonitoredItemFilterUnsupported: 0x80440000,
  BadFilterNotAllowed: 0x80450000,
  BadSecurityModeRejected: 0x80540000,
  BadSecurityPolicyRejected: 0x80550000,
  BadTooManySessions: 0x80560000,
  BadBrowseNameInvalid: 0x80600000,
  BadNoMatch: 0x806f0000,
  BadTypeMismatch: 0x80740000,
  BadMethodInvalid: 0x80750000,
  BadArgumentsMissing: 0x80760000,
  BadTooManySubscriptions: 0x80770000,
  BadTcpEndpointUrlInvalid: 0x80830000,
  BadNotConnected: 0x808a0000,
  BadDeviceFailure: 0x808b0000,
  BadSensorFailure: 0x808c0000,
  BadOutOfService: 0x808d0000,
  BadDeadbandFilterInvalid: 0x808e0000,
  BadInvalidArgument: 0x80ab0000,
  BadConnectionRejected: 0x80ac0000,
  BadConnectionClosed: 0x80ae0000,
  BadInvalidState: 0x80af0000,
  BadTooManyMonitoredItems: 0x80db0000,
  BadNotExecutable: 0x81110000,
} as const;

/** Symbolic name of a StatusCode, e.g. `'BadNodeIdUnknown'`. */
export type UaStatusCode = keyof typeof UA_STATUS_CODES;

export type UaSeverity = 'good' | 'uncertain' | 'bad';

/** Severity from the top two bits of the numeric code. */
export function statusSeverity(code: UaStatusCode): UaSeverity {
  const top = UA_STATUS_CODES[code] >>> 30;
  return top === 0 ? 'good' : top === 1 ? 'uncertain' : 'bad';
}

export function isGood(code: UaStatusCode): boolean { return statusSeverity(code) === 'good'; }
export function isBad(code: UaStatusCode): boolean { return statusSeverity(code) === 'bad'; }
export function isUncertain(code: UaStatusCode): boolean { return statusSeverity(code) === 'uncertain'; }

/** Numeric value as clients print it: `statusCodeHex('BadNodeIdUnknown')` → `'0x80340000'`. */
export function statusCodeHex(code: UaStatusCode): string {
  return `0x${UA_STATUS_CODES[code].toString(16).toUpperCase().padStart(8, '0')}`;
}

/** `'BadNodeIdUnknown (0x80340000)'`. */
export function formatStatus(code: UaStatusCode): string { return `${code} (${statusCodeHex(code)})`; }

const ZH: Record<UaStatusCode, string> = {
  Good: '成功。用在讀取時，代表這個值可信。',
  Uncertain: '資料品質不確定。',
  UncertainLastUsableValue: '來源已經沒有更新，這是最後一筆可用的值。',
  UncertainSensorNotAccurate: '感測器讀值不準（例如超出校正範圍）。',
  UncertainEngineeringUnitsExceeded: '數值超出設定的工程量程（EURange）。',
  UncertainSubNormal: '數值由多個來源計算而來，其中有來源品質不佳。',
  Bad: '失敗，資料不可用。',
  BadUnexpectedError: '發生未預期的錯誤。',
  BadInternalError: 'Server 內部錯誤。',
  BadCommunicationError: '底層通訊發生錯誤。',
  BadTimeout: '逾時：請求送出後沒有回應。檢查 IP、port（預設 4840）、防火牆與 Server 是否啟動。',
  BadServiceUnsupported: 'Server 不支援這個服務。',
  BadShutdown: 'Server 正在關機。',
  BadServerNotConnected: 'Client 尚未連線到 Server。',
  BadNothingToDo: '請求裡沒有任何要處理的項目。',
  BadCertificateInvalid: '憑證格式不正確或已損毀。',
  BadSecurityChecksFailed: '安全檢查沒有通過。Server 不會告訴 Client 細節；通常是 Client 的憑證還沒被 Server 信任，請到 Server 的 rejected 清單把它移到 trusted。',
  BadCertificateTimeInvalid: '憑證已過期或尚未生效。檢查憑證有效期限，也檢查裝置的系統時間。',
  BadCertificateHostNameInvalid: '憑證裡的主機名稱與連線用的 Endpoint URL 不符。',
  BadCertificateUriInvalid: '憑證裡的 Application URI 與應用程式宣告的不一致。',
  BadCertificateUntrusted: '憑證不在信任清單內。這裡是 Client 不信任 Server 的憑證：確認指紋無誤後加入信任。',
  BadCertificateRevoked: '憑證已被撤銷。',
  BadUserAccessDenied: '使用者沒有權限執行這個動作（帳號密碼錯誤，或角色權限不足）。',
  BadIdentityTokenInvalid: '使用者身分資料（identity token）格式不正確。',
  BadIdentityTokenRejected: 'Server 不接受這種登入方式：這個 Endpoint 沒有提供所選的 user token（例如不允許 Anonymous）。',
  BadSessionIdInvalid: 'Session 已不存在（Server 重新啟動或 session 逾時），需要重新連線。',
  BadSessionClosed: 'Session 已經關閉。',
  BadSessionNotActivated: 'Session 尚未啟用（ActivateSession 還沒成功）。',
  BadSubscriptionIdInvalid: '這個 Subscription 已不存在。',
  BadNoCommunication: 'Server 與資料來源（例如底層 PLC）之間沒有通訊。',
  BadWaitingForInitialData: 'Server 還在等資料來源送來第一筆資料。',
  BadNodeIdInvalid: 'NodeId 的寫法不正確。正確格式如 ns=2;s=Line1.Filler.Speed 或 ns=3;i=1001。',
  BadNodeIdUnknown: '位址空間裡沒有這個 NodeId。檢查 namespace index 與識別碼（大小寫有差）。',
  BadAttributeIdInvalid: '這個節點沒有所要求的屬性（例如對 Object 讀 Value）。',
  BadNotReadable: '這個變數不允許讀取。',
  BadNotWritable: '這個變數是唯讀的（AccessLevel 沒有 CurrentWrite）。',
  BadOutOfRange: '寫入的數值超出允許範圍。',
  BadNotSupported: 'Server 不支援所要求的功能。',
  BadNotFound: '找不到所要求的項目。',
  BadMonitoredItemIdInvalid: '這個 Monitored Item 已不存在。',
  BadMonitoredItemFilterInvalid: 'Monitored Item 的 filter 設定不正確。',
  BadMonitoredItemFilterUnsupported: 'Server 無法對這個節點套用所要求的 filter（例如 Percent deadband 需要節點有 EURange）。',
  BadFilterNotAllowed: '這個節點不能使用 deadband filter（只適用於數值型變數）。',
  BadSecurityModeRejected: 'Server 沒有提供這個 Message Security Mode 的 Endpoint。',
  BadSecurityPolicyRejected: 'Server 沒有提供這個 Security Policy 的 Endpoint（例如 None 已被停用）。',
  BadTooManySessions: 'Server 的 session 數量已達上限。關掉沒在用的 Client，或檢查是否有程式不斷重連卻沒有關閉 session。',
  BadBrowseNameInvalid: 'Browse path 裡有空白或不合法的名稱。',
  BadNoMatch: 'Browse path 找不到對應的節點。沒寫 namespace 前綴的名稱會被當成 namespace 0，例如要寫 2:Line1。',
  BadTypeMismatch: '寫入值的資料型別與變數的 DataType 不符。',
  BadMethodInvalid: '這個物件沒有這個 Method。',
  BadArgumentsMissing: '呼叫 Method 時少給了輸入參數。',
  BadTooManySubscriptions: '這個 session 的 Subscription 數量已達 Server 上限。',
  BadTcpEndpointUrlInvalid: 'Endpoint URL 格式不正確。OPC UA 的二進位通訊要寫成 opc.tcp://主機:4840。',
  BadNotConnected: '變數尚未連接到資料來源。',
  BadDeviceFailure: '提供這個數值的裝置故障。',
  BadSensorFailure: '感測器故障（例如斷線），數值不可信。',
  BadOutOfService: '資料來源被設定為停用（out of service）。',
  BadDeadbandFilterInvalid: 'Deadband 數值不合法（不可為負；Percent 需在 0–100 之間）。',
  BadInvalidArgument: '參數不正確。',
  BadConnectionRejected: 'TCP 連線被對方拒絕（port 沒有服務在聽）。',
  BadConnectionClosed: '連線已被關閉（Server 關機或網路中斷）。',
  BadInvalidState: '物件目前的狀態不允許這個動作（例如故障尚未復歸就要求啟動）。',
  BadTooManyMonitoredItems: 'Monitored Item 的數量已達 Server 上限。',
  BadNotExecutable: '這個 Method 目前不允許執行。',
};

/** Learner-facing (zh-TW) meaning of a StatusCode, with the usual remedy where there is one. */
export function describeStatus(code: UaStatusCode): string { return ZH[code]; }
