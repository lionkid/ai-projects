/**
 * OPC UA address space: nodes connected by references, plus the namespace array.
 *
 * Everything a server exposes is a node with a NodeId. Clients do not need to know addresses in
 * advance: they start at Root (`i=84`) and follow references (Browse). A Variable node carries
 * the value; Objects and folders only organise.
 */
import type { UaStatusCode } from './status';
import { UA_IDS, namespaceOf, nodeId as makeNodeId, normalizeNodeId, parseNodeId } from './nodeId';

/** URI of namespace 0, always the first entry of the NamespaceArray. */
export const UA_NAMESPACE_URI = 'http://opcfoundation.org/UA/';

/** The task-defined six node classes plus `ReferenceType`, needed for an honest Types folder. (`View` is not modelled.) */
export type UaNodeClass = 'Object' | 'Variable' | 'Method' | 'ObjectType' | 'VariableType' | 'ReferenceType' | 'DataType';

/** Numeric value of the NodeClass attribute (a bit mask in the standard). */
export const NODE_CLASS_VALUES: Record<UaNodeClass, number> = { Object: 1, Variable: 2, Method: 4, ObjectType: 8, VariableType: 16, ReferenceType: 32, DataType: 64 };

/**
 * Reference types. The first three (and `HasSubtype`, used in the Types folder) are hierarchical:
 * Browse follows them to show a tree. `HasTypeDefinition` points from an instance to its type.
 */
export type UaReferenceType = 'Organizes' | 'HasComponent' | 'HasProperty' | 'HasTypeDefinition' | 'HasSubtype';

export const HIERARCHICAL_REFERENCES: readonly UaReferenceType[] = ['Organizes', 'HasComponent', 'HasProperty', 'HasSubtype'];

/** Built-in data types this simulation can store. `Structure` marks a value that is not modelled (read its components). */
export type UaDataType = 'Boolean' | 'SByte' | 'Byte' | 'Int16' | 'UInt16' | 'Int32' | 'UInt32' | 'Int64' | 'UInt64' | 'Float' | 'Double' | 'String' | 'DateTime' | 'Structure';

/** NodeId of each data type in namespace 0 (the value of the DataType attribute). */
export const DATA_TYPE_IDS: Record<UaDataType, string> = {
  Boolean: UA_IDS.Boolean, SByte: UA_IDS.SByte, Byte: UA_IDS.Byte, Int16: UA_IDS.Int16, UInt16: UA_IDS.UInt16, Int32: UA_IDS.Int32, UInt32: UA_IDS.UInt32,
  Int64: UA_IDS.Int64, UInt64: UA_IDS.UInt64, Float: UA_IDS.Float, Double: UA_IDS.Double, String: UA_IDS.String, DateTime: UA_IDS.DateTime, Structure: UA_IDS.Structure,
};

/** Roles of this simulation's simple user model (real servers map users to OPC UA roles such as Observer, Operator, Engineer). */
export type UaRole = 'observer' | 'operator' | 'engineer';

/** A value: scalars, a string array (NamespaceArray) or null. DateTime values are ISO 8601 strings. */
export type UaValue = boolean | number | string | string[] | null;

export interface UaReference {
  type: UaReferenceType;
  /** NodeId of the target node. */
  target: string;
}

export interface UaNode {
  /** Canonical NodeId string, e.g. `ns=2;s=Line1.Filler.Speed`. */
  nodeId: string;
  /** Name used in browse paths, without the namespace prefix (the prefix is the NodeId's namespace index in this simulation). */
  browseName: string;
  /** Text shown to people. */
  displayName: string;
  nodeClass: UaNodeClass;
  description?: string;
  /** Variables only. */
  dataType?: UaDataType;
  /** Variables only: the current value. */
  value?: UaValue;
  /** Variables only. `read` = CurrentRead, `readwrite` = CurrentRead | CurrentWrite. Default `read`. */
  accessLevel?: 'read' | 'readwrite';
  /** Roles that may write a `readwrite` variable or call a method. Default operator and engineer. */
  writeRoles?: UaRole[];
  /** Unit text of an analog value, e.g. `bottles/min`. */
  engineeringUnits?: string;
  /** Normal operating range of an analog value (the EURange property). Needed for a percent deadband. */
  euRange?: { low: number; high: number };
  /** Limits the server enforces on writes; outside them a write returns `BadOutOfRange`. */
  writeRange?: { min: number; max: number };
  /** Forward references from this node. */
  references: UaReference[];
  /** Variables only, maintained by the server: quality of the value. Default `Good`. */
  status?: UaStatusCode;
  /** Variables only, maintained by the server: when the value last changed at its source (epoch ms). */
  sourceTimestamp?: number;
}

/** A row of a Browse result. */
export interface UaReferenceDescription {
  referenceType: UaReferenceType;
  /** False for an inverse reference (the other node points here). */
  isForward: boolean;
  nodeId: string;
  /** Qualified name: `2:Speed`; names of namespace 0 have no prefix (`Objects`). */
  browseName: string;
  displayName: string;
  nodeClass: UaNodeClass;
  /** NodeId of the type definition of an Object or Variable. */
  typeDefinition?: string;
}

export interface UaNodeSpec {
  browseName: string;
  /** Default: the browse name. */
  displayName?: string;
  description?: string;
  /** Explicit NodeId, e.g. `ns=3;i=1001`. Default: a string id built from the parent's id and the browse name. */
  nodeId?: string;
  /** Namespace index for the generated NodeId. Default: the parent's namespace, or the last registered one below a namespace-0 parent. */
  ns?: number;
}

export interface UaVariableSpec extends UaNodeSpec {
  dataType: UaDataType;
  value: UaValue;
  accessLevel?: 'read' | 'readwrite';
  writeRoles?: UaRole[];
  engineeringUnits?: string;
  euRange?: { low: number; high: number };
  writeRange?: { min: number; max: number };
}

export interface UaMethodSpec extends UaNodeSpec {
  /** Roles that may call the method. Default operator and engineer. */
  roles?: UaRole[];
}

export interface BrowseOptions {
  /** Default `forward`. */
  direction?: 'forward' | 'inverse' | 'both';
  /** Only hierarchical references (what a tree view shows). Default true; false also returns HasTypeDefinition. */
  hierarchicalOnly?: boolean;
}

export interface PathResolution {
  status: 'Good' | 'BadNoMatch' | 'BadNodeIdUnknown' | 'BadNothingToDo' | 'BadBrowseNameInvalid';
  /** The target node when status is Good. */
  nodeId?: string;
  /** NodeIds matched so far, starting node first. */
  matched: string[];
  /** The path element that could not be matched. */
  failedElement?: string;
}

const INT_RANGES: Partial<Record<UaDataType, [number, number]>> = {
  SByte: [-128, 127], Byte: [0, 255], Int16: [-32768, 32767], UInt16: [0, 65535], Int32: [-2147483648, 2147483647], UInt32: [0, 4294967295],
  // JavaScript numbers are exact only up to 2^53; good enough for counters in a lesson.
  Int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], UInt64: [0, Number.MAX_SAFE_INTEGER],
};

/**
 * Does a JavaScript value fit a data type? OPC UA does no implicit conversion: the string `"120"`
 * does not fit a Double, 1.5 does not fit an Int16, 70000 does not fit a UInt16.
 */
export function valueMatchesDataType(dataType: UaDataType, value: UaValue): boolean {
  if (dataType === 'Boolean') return typeof value === 'boolean';
  if (dataType === 'String') return typeof value === 'string';
  if (dataType === 'DateTime') return typeof value === 'string' && !Number.isNaN(Date.parse(value));
  if (dataType === 'Float' || dataType === 'Double') return typeof value === 'number';
  const range = INT_RANGES[dataType];
  if (!range) return false;
  return typeof value === 'number' && Number.isInteger(value) && value >= range[0] && value <= range[1];
}

/** Size of a value as a UA Binary Variant (encoding byte + body), used by the traffic estimates. */
export function variantBytes(dataType: UaDataType | undefined, value: UaValue): number {
  if (value === null || dataType === undefined) return 1;
  if (Array.isArray(value)) return 1 + 4 + value.reduce((n, s) => n + 4 + new TextEncoder().encode(s).length, 0);
  switch (dataType) {
    case 'Boolean': case 'SByte': case 'Byte': return 2;
    case 'Int16': case 'UInt16': return 3;
    case 'Int32': case 'UInt32': case 'Float': return 5;
    case 'String': return 1 + 4 + new TextEncoder().encode(String(value)).length;
    default: return 9; // Int64, UInt64, Double, DateTime
  }
}

/** `2:Speed` for a node outside namespace 0, plain `Objects` inside it. */
export function qualifiedName(node: Pick<UaNode, 'nodeId' | 'browseName'>): string {
  const ns = namespaceOf(node.nodeId);
  return ns === 0 ? node.browseName : `${ns}:${node.browseName}`;
}

export class AddressSpace {
  /** NamespaceArray: index → namespace URI. Index 0 is the OPC UA namespace, index 1 the local server. */
  readonly namespaceArray: string[];
  private readonly map = new Map<string, UaNode>();
  private readonly inverse = new Map<string, { source: string; type: UaReferenceType }[]>();

  constructor(namespaceUris: string[] = [UA_NAMESPACE_URI]) {
    this.namespaceArray = namespaceUris.slice();
  }

  /** Add a namespace URI (or find it) and return its index, the `ns=` number of NodeIds in it. */
  registerNamespace(uri: string): number {
    const k = this.namespaceArray.indexOf(uri);
    if (k >= 0) return k;
    this.namespaceArray.push(uri);
    const arr = this.map.get(UA_IDS.Server_NamespaceArray);
    if (arr) arr.value = this.namespaceArray.slice();
    return this.namespaceArray.length - 1;
  }

  /** Index of a namespace URI, or -1. */
  namespaceIndex(uri: string): number { return this.namespaceArray.indexOf(uri); }

  get size(): number { return this.map.size; }
  has(id: string): boolean { return this.get(id) !== undefined; }
  /** Look a node up by NodeId (any accepted spelling). */
  get(id: string): UaNode | undefined {
    return this.map.get(id) ?? this.map.get(normalizeNodeId(id) ?? '');
  }
  /** All nodes in insertion order. */
  nodes(): UaNode[] { return [...this.map.values()]; }

  /**
   * Add a fully specified node, optionally hanging it below a parent. Throws on programming
   * errors (duplicate or malformed NodeId, unknown namespace index or parent).
   */
  add(node: Omit<UaNode, 'references'> & { references?: UaReference[] }, parent?: { nodeId: string; reference: UaReferenceType }): UaNode {
    const id = normalizeNodeId(node.nodeId);
    if (!id) throw new Error(`Malformed NodeId "${node.nodeId}"`);
    if (this.map.has(id)) throw new Error(`NodeId ${id} already exists`);
    if (namespaceOf(id) >= this.namespaceArray.length) throw new Error(`NodeId ${id} uses a namespace index that is not in the NamespaceArray; call registerNamespace() first`);
    if (parent && !this.get(parent.nodeId)) throw new Error(`Parent node ${parent.nodeId} does not exist`);
    const created: UaNode = { ...node, nodeId: id, references: [] };
    this.map.set(id, created);
    for (const r of node.references ?? []) this.addReference(id, r.type, r.target);
    if (parent) this.addReference(parent.nodeId, parent.reference, id);
    return created;
  }

  /** Add a reference between two nodes (the target may be added later). */
  addReference(sourceId: string, type: UaReferenceType, targetId: string): void {
    const source = this.get(sourceId);
    const target = normalizeNodeId(targetId);
    if (!source || !target) throw new Error(`Cannot add reference ${sourceId} -${type}-> ${targetId}`);
    if (source.references.some((r) => r.type === type && r.target === target)) return;
    source.references.push({ type, target });
    const list = this.inverse.get(target) ?? [];
    list.push({ source: source.nodeId, type });
    this.inverse.set(target, list);
  }

  /** Remove a node and every reference to it (its children stay, unreachable unless referenced elsewhere). */
  remove(id: string): boolean {
    const node = this.get(id);
    if (!node) return false;
    for (const r of node.references) {
      const inv = this.inverse.get(r.target);
      if (inv) this.inverse.set(r.target, inv.filter((x) => x.source !== node.nodeId));
    }
    for (const inv of this.inverse.get(node.nodeId) ?? []) {
      const src = this.map.get(inv.source);
      if (src) src.references = src.references.filter((r) => r.target !== node.nodeId);
    }
    this.inverse.delete(node.nodeId);
    this.map.delete(node.nodeId);
    return true;
  }

  /** A folder: an Object of FolderType, attached with Organizes. */
  addFolder(parentId: string, spec: UaNodeSpec): UaNode {
    return this.add({ ...this.base(parentId, spec), nodeClass: 'Object', references: [{ type: 'HasTypeDefinition', target: UA_IDS.FolderType }] }, { nodeId: parentId, reference: 'Organizes' });
  }

  /** An Object (a machine, a module…): attached with Organizes below a folder, with HasComponent below another object. */
  addObject(parentId: string, spec: UaNodeSpec): UaNode {
    const parent = this.get(parentId);
    const underFolder = !!parent?.references.some((r) => r.type === 'HasTypeDefinition' && r.target === UA_IDS.FolderType);
    return this.add({ ...this.base(parentId, spec), nodeClass: 'Object', references: [{ type: 'HasTypeDefinition', target: UA_IDS.BaseObjectType }] }, { nodeId: parentId, reference: underFolder ? 'Organizes' : 'HasComponent' });
  }

  /** A data variable, attached with HasComponent. */
  addVariable(parentId: string, spec: UaVariableSpec): UaNode {
    return this.add({ ...this.base(parentId, spec), ...variableFields(spec), nodeClass: 'Variable', references: [{ type: 'HasTypeDefinition', target: UA_IDS.BaseDataVariableType }] }, { nodeId: parentId, reference: 'HasComponent' });
  }

  /** A property (a characteristic of its parent rather than process data), attached with HasProperty. */
  addProperty(parentId: string, spec: UaVariableSpec): UaNode {
    return this.add({ ...this.base(parentId, spec), ...variableFields(spec), nodeClass: 'Variable', references: [{ type: 'HasTypeDefinition', target: UA_IDS.PropertyType }] }, { nodeId: parentId, reference: 'HasProperty' });
  }

  /** A method of an object, attached with HasComponent. Give it behaviour with `UaServer.setMethod()`. */
  addMethod(parentId: string, spec: UaMethodSpec): UaNode {
    return this.add({ ...this.base(parentId, spec), nodeClass: 'Method', writeRoles: spec.roles?.slice() }, { nodeId: parentId, reference: 'HasComponent' });
  }

  /** References of a node as a Browse service returns them. Unknown node → empty list. */
  browse(id: string, o: BrowseOptions = {}): UaReferenceDescription[] {
    const node = this.get(id);
    if (!node) return [];
    const direction = o.direction ?? 'forward';
    const hierarchicalOnly = o.hierarchicalOnly ?? true;
    const out: UaReferenceDescription[] = [];
    const push = (type: UaReferenceType, otherId: string, isForward: boolean): void => {
      if (hierarchicalOnly && !HIERARCHICAL_REFERENCES.includes(type)) return;
      const other = this.map.get(otherId);
      if (!other) return;
      out.push({
        referenceType: type, isForward, nodeId: other.nodeId, browseName: qualifiedName(other), displayName: other.displayName, nodeClass: other.nodeClass,
        typeDefinition: other.references.find((r) => r.type === 'HasTypeDefinition')?.target,
      });
    };
    if (direction !== 'inverse') for (const r of node.references) push(r.type, r.target, true);
    if (direction !== 'forward') for (const r of this.inverse.get(node.nodeId) ?? []) push(r.type, r.source, false);
    return out;
  }

  /** The node that references this one hierarchically (the first, when there are several). */
  parentOf(id: string): UaNode | undefined {
    const node = this.get(id);
    if (!node) return undefined;
    const inv = (this.inverse.get(node.nodeId) ?? []).find((r) => HIERARCHICAL_REFERENCES.includes(r.type));
    return inv ? this.map.get(inv.source) : undefined;
  }

  /** Browse path from Root, e.g. `/Objects/2:Line1/2:Filler/2:Speed`; undefined when the node is not reachable from Root. */
  browsePathOf(id: string): string | undefined {
    const parts: string[] = [];
    let node = this.get(id);
    for (let guard = 0; node && guard < 64; guard++) {
      if (node.nodeId === UA_IDS.RootFolder) return `/${parts.join('/')}`;
      parts.unshift(qualifiedName(node));
      node = this.parentOf(node.nodeId);
    }
    return undefined;
  }

  /**
   * Follow a browse path such as `/Objects/2:Line1/2:Filler/2:Speed` from a starting node
   * (default Root). Each element is `[ns:]BrowseName`; as in the standard's RelativePath text
   * format, a name without prefix is in namespace 0. Only `/` (any hierarchical reference) is
   * supported as separator.
   */
  resolvePath(path: string, startId: string = UA_IDS.RootFolder): PathResolution {
    const start = this.get(startId);
    if (!start) return { status: 'BadNodeIdUnknown', matched: [] };
    const trimmed = path.trim().replace(/^\//, '');
    if (trimmed === '') return { status: 'BadNothingToDo', matched: [start.nodeId] };
    const matched = [start.nodeId];
    let current = start;
    for (const element of trimmed.split('/')) {
      const m = /^(?:(\d+):)?([\s\S]+)$/.exec(element);
      if (!m) return { status: 'BadBrowseNameInvalid', matched, failedElement: element };
      const ns = m[1] === undefined ? 0 : Number(m[1]);
      const name = m[2];
      let next: UaNode | undefined;
      for (const r of current.references) {
        if (!HIERARCHICAL_REFERENCES.includes(r.type)) continue;
        const target = this.map.get(r.target);
        if (target && target.browseName === name && namespaceOf(target.nodeId) === ns) { next = target; break; }
      }
      if (!next) return { status: 'BadNoMatch', matched, failedElement: element };
      matched.push(next.nodeId);
      current = next;
    }
    return { status: 'Good', nodeId: current.nodeId, matched };
  }

  private base(parentId: string, spec: UaNodeSpec): Pick<UaNode, 'nodeId' | 'browseName' | 'displayName' | 'description'> {
    const parent = this.get(parentId);
    if (!parent) throw new Error(`Parent node ${parentId} does not exist`);
    let id = spec.nodeId;
    if (!id) {
      const p = parseNodeId(parent.nodeId)!;
      const ns = spec.ns ?? (p.namespaceIndex > 0 ? p.namespaceIndex : this.namespaceArray.length - 1);
      id = makeNodeId(ns, p.namespaceIndex === ns && p.kind === 'string' ? `${p.identifier}.${spec.browseName}` : spec.browseName);
    }
    return { nodeId: id, browseName: spec.browseName, displayName: spec.displayName ?? spec.browseName, description: spec.description };
  }
}

function variableFields(spec: UaVariableSpec): Partial<UaNode> {
  return {
    dataType: spec.dataType, value: Array.isArray(spec.value) ? spec.value.slice() : spec.value, accessLevel: spec.accessLevel ?? 'read',
    writeRoles: spec.writeRoles?.slice(), engineeringUnits: spec.engineeringUnits, euRange: spec.euRange, writeRange: spec.writeRange, status: 'Good',
  };
}

export interface StandardAddressSpaceOptions {
  /** URI of the local server, entry 1 of the NamespaceArray, e.g. `urn:plant:line1:opcua-server`. */
  applicationUri: string;
  productName?: string;
  manufacturerName?: string;
  softwareVersion?: string;
  /** Server start time (epoch ms) for ServerStatus.StartTime. */
  startTimeMs?: number;
}

/**
 * The skeleton every OPC UA server has: Root (`i=84`) with Objects (`i=85`), Types (`i=86`) and
 * Views (`i=87`); the Server object (`i=2253`) with NamespaceArray and ServerStatus; and a small
 * but correctly shaped part of the type hierarchy. Add your own namespace with
 * `registerNamespace()` and your nodes below Objects.
 */
export function createStandardAddressSpace(o: StandardAddressSpaceOptions): AddressSpace {
  const space = new AddressSpace([UA_NAMESPACE_URI, o.applicationUri]);
  const I = UA_IDS;
  const iso = new Date(o.startTimeMs ?? 0).toISOString();
  type Ref = UaReferenceType;
  const obj = (id: string, name: string, type: string, parent?: [string, Ref], description?: string): void => {
    space.add({ nodeId: id, browseName: name, displayName: name, nodeClass: 'Object', description, references: [{ type: 'HasTypeDefinition', target: type }] }, parent && { nodeId: parent[0], reference: parent[1] });
  };
  const type = (id: string, name: string, nodeClass: UaNodeClass, parent: [string, Ref]): void => {
    space.add({ nodeId: id, browseName: name, displayName: name, nodeClass }, { nodeId: parent[0], reference: parent[1] });
  };
  const variable = (id: string, name: string, dataType: UaDataType, value: UaValue, parent: [string, Ref], typeDef: string, description?: string): void => {
    space.add({ nodeId: id, browseName: name, displayName: name, nodeClass: 'Variable', dataType, value, accessLevel: 'read', status: 'Good', sourceTimestamp: o.startTimeMs ?? 0, description, references: [{ type: 'HasTypeDefinition', target: typeDef }] }, { nodeId: parent[0], reference: parent[1] });
  };

  obj(I.RootFolder, 'Root', I.FolderType, undefined, 'The entry point of the address space.');
  obj(I.ObjectsFolder, 'Objects', I.FolderType, [I.RootFolder, 'Organizes'], 'Entry point for the objects (machines, data) of this server.');
  obj(I.TypesFolder, 'Types', I.FolderType, [I.RootFolder, 'Organizes'], 'Entry point for type definitions.');
  obj(I.ViewsFolder, 'Views', I.FolderType, [I.RootFolder, 'Organizes'], 'Entry point for views (not used here).');
  obj(I.ObjectTypesFolder, 'ObjectTypes', I.FolderType, [I.TypesFolder, 'Organizes']);
  obj(I.VariableTypesFolder, 'VariableTypes', I.FolderType, [I.TypesFolder, 'Organizes']);
  obj(I.DataTypesFolder, 'DataTypes', I.FolderType, [I.TypesFolder, 'Organizes']);
  obj(I.ReferenceTypesFolder, 'ReferenceTypes', I.FolderType, [I.TypesFolder, 'Organizes']);

  type(I.BaseObjectType, 'BaseObjectType', 'ObjectType', [I.ObjectTypesFolder, 'Organizes']);
  type(I.FolderType, 'FolderType', 'ObjectType', [I.BaseObjectType, 'HasSubtype']);
  type(I.ServerType, 'ServerType', 'ObjectType', [I.BaseObjectType, 'HasSubtype']);
  type(I.BaseVariableType, 'BaseVariableType', 'VariableType', [I.VariableTypesFolder, 'Organizes']);
  type(I.BaseDataVariableType, 'BaseDataVariableType', 'VariableType', [I.BaseVariableType, 'HasSubtype']);
  type(I.PropertyType, 'PropertyType', 'VariableType', [I.BaseVariableType, 'HasSubtype']);
  type(I.ServerStatusType, 'ServerStatusType', 'VariableType', [I.BaseDataVariableType, 'HasSubtype']);
  type(I.BuildInfoType, 'BuildInfoType', 'VariableType', [I.BaseDataVariableType, 'HasSubtype']);
  type(I.BaseDataType, 'BaseDataType', 'DataType', [I.DataTypesFolder, 'Organizes']);
  for (const n of ['Boolean', 'String', 'DateTime', 'Number', 'Structure'] as const) type(I[n], n, 'DataType', [I.BaseDataType, 'HasSubtype']);
  for (const n of ['Float', 'Double', 'Integer', 'UInteger'] as const) type(I[n], n, 'DataType', [I.Number, 'HasSubtype']);
  for (const n of ['SByte', 'Int16', 'Int32', 'Int64'] as const) type(I[n], n, 'DataType', [I.Integer, 'HasSubtype']);
  for (const n of ['Byte', 'UInt16', 'UInt32', 'UInt64'] as const) type(I[n], n, 'DataType', [I.UInteger, 'HasSubtype']);
  type(I.References, 'References', 'ReferenceType', [I.ReferenceTypesFolder, 'Organizes']);
  type(I.HierarchicalReferences, 'HierarchicalReferences', 'ReferenceType', [I.References, 'HasSubtype']);
  type(I.NonHierarchicalReferences, 'NonHierarchicalReferences', 'ReferenceType', [I.References, 'HasSubtype']);
  type(I.HasChild, 'HasChild', 'ReferenceType', [I.HierarchicalReferences, 'HasSubtype']);
  type(I.Organizes, 'Organizes', 'ReferenceType', [I.HierarchicalReferences, 'HasSubtype']);
  type(I.Aggregates, 'Aggregates', 'ReferenceType', [I.HasChild, 'HasSubtype']);
  type(I.HasSubtype, 'HasSubtype', 'ReferenceType', [I.HasChild, 'HasSubtype']);
  type(I.HasProperty, 'HasProperty', 'ReferenceType', [I.Aggregates, 'HasSubtype']);
  type(I.HasComponent, 'HasComponent', 'ReferenceType', [I.Aggregates, 'HasSubtype']);
  type(I.HasTypeDefinition, 'HasTypeDefinition', 'ReferenceType', [I.NonHierarchicalReferences, 'HasSubtype']);

  obj(I.Server, 'Server', I.ServerType, [I.ObjectsFolder, 'Organizes'], 'Information about the server itself.');
  variable(I.Server_ServerArray, 'ServerArray', 'String', [o.applicationUri], [I.Server, 'HasProperty'], I.PropertyType, 'URIs of the servers known here; entry 0 is this server.');
  variable(I.Server_NamespaceArray, 'NamespaceArray', 'String', space.namespaceArray.slice(), [I.Server, 'HasProperty'], I.PropertyType, 'Namespace URIs; the position in this array is the ns= index of a NodeId.');
  variable(I.Server_ServiceLevel, 'ServiceLevel', 'Byte', 255, [I.Server, 'HasProperty'], I.PropertyType, '255 = fully operational.');
  variable(I.Server_ServerStatus, 'ServerStatus', 'Structure', null, [I.Server, 'HasComponent'], I.ServerStatusType, 'Structured status; read the components below.');
  const ss: [string, Ref] = [I.Server_ServerStatus, 'HasComponent'];
  variable(I.Server_ServerStatus_StartTime, 'StartTime', 'DateTime', iso, ss, I.BaseDataVariableType);
  variable(I.Server_ServerStatus_CurrentTime, 'CurrentTime', 'DateTime', iso, ss, I.BaseDataVariableType, 'Server clock; changes continuously, handy as a heartbeat.');
  variable(I.Server_ServerStatus_State, 'State', 'Int32', 0, ss, I.BaseDataVariableType, 'ServerState enumeration: 0 = Running.');
  variable(I.Server_ServerStatus_BuildInfo, 'BuildInfo', 'Structure', null, ss, I.BuildInfoType);
  const bi: [string, Ref] = [I.Server_ServerStatus_BuildInfo, 'HasComponent'];
  variable(I.Server_ServerStatus_BuildInfo_ProductName, 'ProductName', 'String', o.productName ?? 'OPC UA Server', bi, I.BaseDataVariableType);
  variable(I.Server_ServerStatus_BuildInfo_ManufacturerName, 'ManufacturerName', 'String', o.manufacturerName ?? 'Factory Automation Lab', bi, I.BaseDataVariableType);
  variable(I.Server_ServerStatus_BuildInfo_SoftwareVersion, 'SoftwareVersion', 'String', o.softwareVersion ?? '1.0.0', bi, I.BaseDataVariableType);
  return space;
}
