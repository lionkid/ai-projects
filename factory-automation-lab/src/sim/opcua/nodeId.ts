/**
 * NodeIds in the OPC UA string notation (IEC 62541-6 §5.3.1.10):
 *
 *   ns=<namespace index>;<type>=<identifier>      type: i numeric, s string, g GUID, b opaque (base64)
 *
 *   ns=2;s=Line1.Filler.Speed      ns=3;i=1001      i=85 (namespace 0, "ns=0;" is left out)
 *
 * The namespace index points into the server's NamespaceArray; index 0 is always the OPC UA
 * namespace itself. This module keeps NodeIds as canonical strings.
 */

export type NodeIdKind = 'numeric' | 'string' | 'guid' | 'opaque';

export interface ParsedNodeId {
  namespaceIndex: number;
  kind: NodeIdKind;
  /** A number for `i=`, otherwise the text after `=`. */
  identifier: number | string;
}

const SHAPE = /^(?:ns=(\d{1,5});)?([isgb])=([\s\S]*)$/;
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const KIND: Record<string, NodeIdKind> = { i: 'numeric', s: 'string', g: 'guid', b: 'opaque' };
const LETTER: Record<NodeIdKind, string> = { numeric: 'i', string: 's', guid: 'g', opaque: 'b' };

/** Parse a NodeId string. Returns null when it is malformed (a server answers `BadNodeIdInvalid`). */
export function parseNodeId(text: string): ParsedNodeId | null {
  const m = SHAPE.exec(text);
  if (!m) return null;
  const namespaceIndex = m[1] === undefined ? 0 : Number(m[1]);
  if (namespaceIndex > 0xffff) return null;
  const kind = KIND[m[2]];
  const raw = m[3];
  if (kind === 'numeric') {
    if (!/^\d{1,10}$/.test(raw)) return null;
    const n = Number(raw);
    return n > 0xffffffff ? null : { namespaceIndex, kind, identifier: n };
  }
  if (raw === '') return null;
  if (kind === 'guid' && !GUID.test(raw)) return null;
  if (kind === 'opaque' && !BASE64.test(raw)) return null;
  return { namespaceIndex, kind, identifier: kind === 'guid' ? raw.toUpperCase() : raw };
}

/** Canonical text of a parsed NodeId (`ns=0;` is omitted). */
export function formatNodeId(id: ParsedNodeId): string {
  const body = `${LETTER[id.kind]}=${id.identifier}`;
  return id.namespaceIndex === 0 ? body : `ns=${id.namespaceIndex};${body}`;
}

/**
 * Build a NodeId: a number gives a numeric identifier, a string a string identifier.
 *
 *   nodeId(2, 'Line1.Filler.Speed') → 'ns=2;s=Line1.Filler.Speed'
 *   nodeId(3, 1001)                 → 'ns=3;i=1001'
 *   nodeId(0, 85)                   → 'i=85'
 */
export function nodeId(namespaceIndex: number, identifier: number | string): string {
  return formatNodeId({ namespaceIndex, kind: typeof identifier === 'number' ? 'numeric' : 'string', identifier });
}

/** Canonical form of any accepted spelling (`ns=0;i=85` → `i=85`), or null when malformed. */
export function normalizeNodeId(text: string): string | null {
  const p = parseNodeId(text);
  return p ? formatNodeId(p) : null;
}

/** Namespace index of a NodeId string (0 when malformed). */
export function namespaceOf(text: string): number {
  return parseNodeId(text)?.namespaceIndex ?? 0;
}

/** Size of the NodeId in the UA Binary encoding, used by the traffic estimates. */
export function nodeIdBytes(text: string): number {
  const p = parseNodeId(text);
  if (!p) return 2;
  if (p.kind === 'numeric') {
    const n = p.identifier as number;
    if (p.namespaceIndex === 0 && n <= 0xff) return 2; // TwoByte encoding
    if (p.namespaceIndex <= 0xff && n <= 0xffff) return 4; // FourByte encoding
    return 7;
  }
  if (p.kind === 'guid') return 19;
  return 7 + new TextEncoder().encode(String(p.identifier)).length;
}

/** Well-known NodeIds of namespace 0 that this simulation uses (numeric values from the standard). */
export const UA_IDS = {
  // data types
  Boolean: 'i=1', SByte: 'i=2', Byte: 'i=3', Int16: 'i=4', UInt16: 'i=5', Int32: 'i=6', UInt32: 'i=7', Int64: 'i=8', UInt64: 'i=9',
  Float: 'i=10', Double: 'i=11', String: 'i=12', DateTime: 'i=13', Structure: 'i=22', BaseDataType: 'i=24', Number: 'i=26', Integer: 'i=27', UInteger: 'i=28',
  // reference types
  References: 'i=31', NonHierarchicalReferences: 'i=32', HierarchicalReferences: 'i=33', HasChild: 'i=34', Organizes: 'i=35',
  HasTypeDefinition: 'i=40', Aggregates: 'i=44', HasSubtype: 'i=45', HasProperty: 'i=46', HasComponent: 'i=47',
  // object and variable types
  BaseObjectType: 'i=58', FolderType: 'i=61', BaseVariableType: 'i=62', BaseDataVariableType: 'i=63', PropertyType: 'i=68',
  ServerType: 'i=2004', ServerStatusType: 'i=2138', BuildInfoType: 'i=3051',
  // the standard folders
  RootFolder: 'i=84', ObjectsFolder: 'i=85', TypesFolder: 'i=86', ViewsFolder: 'i=87',
  ObjectTypesFolder: 'i=88', VariableTypesFolder: 'i=89', DataTypesFolder: 'i=90', ReferenceTypesFolder: 'i=91',
  // the Server object
  Server: 'i=2253', Server_ServerArray: 'i=2254', Server_NamespaceArray: 'i=2255', Server_ServerStatus: 'i=2256',
  Server_ServerStatus_StartTime: 'i=2257', Server_ServerStatus_CurrentTime: 'i=2258', Server_ServerStatus_State: 'i=2259',
  Server_ServerStatus_BuildInfo: 'i=2260', Server_ServerStatus_BuildInfo_ProductName: 'i=2261',
  Server_ServerStatus_BuildInfo_ManufacturerName: 'i=2263', Server_ServerStatus_BuildInfo_SoftwareVersion: 'i=2264',
  Server_ServiceLevel: 'i=2267',
} as const;
