/**
 * Message-size estimates for OPC UA Binary over opc.tcp (IEC 62541-6), so that lessons can
 * compare "subscribe" with "poll every 100 ms" in bytes as well as in messages.
 *
 * These are estimates, not an encoder: the layouts below follow the binary encoding rules, but
 * real sizes vary by stack (length of the authentication token, which timestamps are returned,
 * padding). They are good to roughly ±20 %, which is enough to see a 10× difference.
 */
import type { UaSecurityMode } from './security';
import { nodeIdBytes } from './nodeId';

/** MSG chunk: message header 8 + secure channel id 4 + token id 4 + sequence number 4 + request id 4. */
const CHUNK_HEADER = 24;
/** Sign adds a 32-byte HMAC-SHA256 signature; SignAndEncrypt also pads to the AES block size (assumed: 16 more). */
const SECURITY_OVERHEAD: Record<UaSecurityMode, number> = { None: 0, Sign: 32, SignAndEncrypt: 48 };
/** NodeId of the request/response structure (FourByte encoding). */
const TYPE_ID = 4;
/** Authentication token (GUID NodeId, 19) + timestamp 8 + request handle 4 + return diagnostics 4 + audit entry id 4 + timeout hint 4 + additional header 3. */
const REQUEST_HEADER = 46;
/** Timestamp 8 + request handle 4 + service result 4 + diagnostics 1 + string table 4 + additional header 3. */
const RESPONSE_HEADER = 24;
/** DER size of a typical RSA-2048 application-instance certificate. */
const CERTIFICATE = 1200;
/** RSA-2048 signature. */
const SIGNATURE = 256;

const utf8 = (s: string): number => new TextEncoder().encode(s).length;

/** Whole message on the wire for a service body of `bodyBytes`. */
export function messageBytes(mode: UaSecurityMode, direction: 'request' | 'response', bodyBytes: number): number {
  return CHUNK_HEADER + SECURITY_OVERHEAD[mode] + TYPE_ID + (direction === 'request' ? REQUEST_HEADER : RESPONSE_HEADER) + bodyBytes;
}

/** DataValue: encoding mask 1 + Variant + StatusCode 4 (omitted when Good) + source timestamp 8 + server timestamp 8. */
export function dataValueBytes(variant: number, good: boolean, hasSourceTimestamp: boolean, hasServerTimestamp = true): number {
  return 1 + variant + (good ? 0 : 4) + (hasSourceTimestamp ? 8 : 0) + (hasServerTimestamp ? 8 : 0);
}

/** Service bodies (without headers); combine with `messageBytes`. */
export const UA_BODY = {
  /** maxAge 8 + timestampsToReturn 4 + array 4 + per node: NodeId + attributeId 4 + indexRange 4 + dataEncoding 6. */
  readRequest: (nodeIds: string[]): number => 16 + nodeIds.reduce((n, id) => n + nodeIdBytes(id) + 14, 0),
  /** results array 4 + DataValues + diagnosticInfos array 4. */
  readResponse: (dataValues: number[]): number => 8 + dataValues.reduce((a, b) => a + b, 0),
  /** array 4 + NodeId + attributeId 4 + indexRange 4 + DataValue (mask + Variant). */
  writeRequest: (nodeId: string, variant: number): number => 4 + nodeIdBytes(nodeId) + 8 + 1 + variant,
  /** results array 4 + StatusCode 4 + diagnosticInfos array 4. */
  writeResponse: (): number => 12,
  /** view 14 + max references 4 + array 4 + NodeId + direction 4 + reference type 2 + include subtypes 1 + node class mask 4 + result mask 4. */
  browseRequest: (nodeId: string): number => 22 + nodeIdBytes(nodeId) + 15,
  /** array 4 + status 4 + continuation point 4 + array 4 + per reference: type 2 + forward 1 + NodeId + browse name + display name + node class 4 + type definition 3; + diagnostics 4. */
  browseResponse: (refs: { nodeId: string; browseName: string; displayName: string }[]): number =>
    20 + refs.reduce((n, r) => n + 2 + 1 + nodeIdBytes(r.nodeId) + (6 + utf8(r.browseName)) + (5 + utf8(r.displayName)) + 4 + 3, 0),
  /** starting node + array 4 + per element: reference type 2 + flags 2 + qualified name. */
  translateRequest: (startId: string, elements: string[]): number => 4 + nodeIdBytes(startId) + 4 + elements.reduce((n, e) => n + 4 + 6 + utf8(e), 0),
  translateResponse: (targetId?: string): number => 16 + (targetId ? nodeIdBytes(targetId) + 4 : 0),
  /** array 4 + object id + method id + arguments array 4 + Variants. */
  callRequest: (objectId: string, methodId: string, argBytes: number): number => 8 + nodeIdBytes(objectId) + nodeIdBytes(methodId) + argBytes,
  callResponse: (outputBytes: number): number => 20 + outputBytes,
  /** publishing interval 8 + lifetime 4 + keep-alive 4 + max notifications 4 + enabled 1 + priority 1. */
  createSubscriptionRequest: (): number => 22,
  createSubscriptionResponse: (): number => 20,
  /** subscription id 4 + timestamps 4 + array 4 + per item: ReadValueId + mode 4 + client handle 4 + sampling 8 + filter (3, or 25 with a deadband) + queue size 4 + discard oldest 1. */
  createMonitoredItemsRequest: (nodeId: string, withFilter: boolean): number => 12 + nodeIdBytes(nodeId) + 14 + 21 + (withFilter ? 25 : 3),
  createMonitoredItemsResponse: (): number => 31,
  deleteRequest: (): number => 12,
  deleteResponse: (): number => 12,
  /** acknowledgements array 4 + 8 each (subscription id + sequence number). */
  publishRequest: (acks: number): number => 4 + 8 * acks,
  /**
   * subscription id 4 + available sequence numbers 4+4 + more 1 + NotificationMessage (sequence
   * number 4 + publish time 8 + array 4 [+ DataChangeNotification: header 9 + array 4 + per item
   * client handle 4 + DataValue, + diagnostics 4]) + ack results 4 + 4 each + diagnostics 4.
   */
  publishResponse: (dataValues: number[], acks: number): number =>
    13 + 16 + (dataValues.length ? 17 + dataValues.reduce((n, v) => n + 4 + v, 0) : 0) + 8 + 4 * acks,
};

/** Rough sizes of the connection handshake; certificates dominate. */
export const UA_HANDSHAKE = {
  getEndpointsRequest: (url: string): number => 100 + utf8(url),
  getEndpointsResponse: (endpoints: { secure: boolean; url: string }[]): number => 60 + endpoints.reduce((n, e) => n + 250 + utf8(e.url) + (e.secure ? CERTIFICATE : 0), 0),
  /** With security the asymmetric header carries the sender certificate and the message is signed with RSA. */
  openSecureChannel: (secure: boolean): number => 132 + (secure ? CERTIFICATE + 20 + SIGNATURE + 32 : 0),
  createSessionRequest: (secure: boolean, url: string): number => 250 + utf8(url) + (secure ? CERTIFICATE + 32 : 0),
  createSessionResponse: (secure: boolean, endpointBytes: number): number => 150 + endpointBytes + (secure ? CERTIFICATE + SIGNATURE + 32 : 0),
  activateSessionRequest: (secure: boolean, token: 'Anonymous' | 'UserName' | 'Certificate'): number =>
    120 + (secure ? SIGNATURE : 0) + (token === 'UserName' ? 60 + SIGNATURE : token === 'Certificate' ? CERTIFICATE + SIGNATURE : 20),
  activateSessionResponse: (): number => 96,
  closeSession: (): number => 75,
};

/**
 * Bytes of one Read request and its response for the Values of these nodes: the cost of one
 * polling cycle. `variantBytesEach` is the encoded value size (default 9, a Double); the values
 * are assumed Good with both time stamps. Multiply by the number of polls to compare with a
 * subscription's `stats.bytes`.
 */
export function estimateReadBytes(mode: UaSecurityMode, nodeIds: string[], variantBytesEach = 9): { request: number; response: number; total: number } {
  const request = messageBytes(mode, 'request', UA_BODY.readRequest(nodeIds));
  const response = messageBytes(mode, 'response', UA_BODY.readResponse(nodeIds.map(() => dataValueBytes(variantBytesEach, true, true))));
  return { request, response, total: request + response };
}
