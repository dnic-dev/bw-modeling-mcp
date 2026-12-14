import { BwClient, createClientFromEnv, MEDIA_TYPES, bwSeg } from '../bw-client.js';
import { parseInfoObjectProps } from './infoobject.js';

/**
 * Characteristic hierarchies through the BW/4HANA data API (/sap/bc/http/sap/bw4/v1/data),
 * the service behind the hierarchy maintenance app. Neither the modeling API nor a classic
 * release has a resource for hierarchy content.
 *
 * Two details of that API decide whether a write works:
 *   - It answers 415 unless every request, a GET included, carries Content-Type
 *     application/json and Accept *slash*.
 *   - The node content is written as the app's change log, not as the finished tree: each node
 *     is inserted ("I") with no links, then changed ("C") to its final child and next links,
 *     node ids as plain numbers. A tree sent as finished rows kept a work process busy until
 *     it was cancelled.
 *   - Where the hierarchy structure of the characteristic is time-dependent, every record
 *     carries the validity of its node (DATEFROM, DATETO as YYYY-MM-DD), a delete record
 *     included; the server refuses a record without one. Where it is not, the server ignores
 *     the two fields.
 */

const BASE = '/sap/bc/http/sap/bw4/v1';
const JSON_HEADERS = { Accept: '*/*', 'Content-Type': 'application/json' };
export const TEXT_NODE = '0HIER_NODE';

async function apiToken(client: BwClient): Promise<string> {
  const { headers } = await client.rawGet(`${BASE}/system/ping`, { ...JSON_HEADERS, 'x-csrf-token': 'Fetch' });
  const token = headers['x-csrf-token'];
  if (!token || token.toLowerCase() === 'required') {
    throw new Error('The BW/4HANA data API issued no CSRF token.');
  }
  return token;
}

/**
 * Run a write in a logon of its own and end that logon afterwards.
 *
 * Creating a hierarchy leaves an enqueue on it that the data API does not release, and that
 * closing the session context does not release either; only the end of the logon does. Left
 * in place, the hierarchy stays locked for every other session — the maintenance app, the
 * modeling tools, the next call of this server — until the logon times out. A logon of its
 * own keeps the logoff from ending the one the modeling calls of this client run in.
 */
async function inApiSession<T>(fn: (session: BwClient, headers: Record<string, string>) => Promise<T>): Promise<T> {
  const session = createClientFromEnv();
  try {
    const headers = { ...JSON_HEADERS, 'x-csrf-token': await apiToken(session) };
    return await fn(session, headers);
  } finally {
    await session.logoff();
  }
}

async function getJson<T>(client: BwClient, path: string): Promise<{ data: T; etag?: string }> {
  const { body, headers } = await client.rawGet(`${BASE}${path}`, JSON_HEADERS);
  return { data: (body.trim() ? JSON.parse(body) : null) as T, etag: headers['etag'] };
}

/** The messages of an answer, success or not, as one line each. */
function messagesOf(answer: unknown): string[] {
  const a = answer as { messages?: Array<{ message?: string }>; message?: { message?: string }; log?: Array<{ message?: string }> };
  const list = [...(a?.messages ?? []), ...(a?.log ?? []), ...(a?.message ? [a.message] : [])];
  return [...new Set(list.map((m) => m?.message ?? '').filter(Boolean))];
}

const MESSAGE_LIMIT = 10;

/** At most MESSAGE_LIMIT messages, then how many were left out: one message per node adds up to megabytes. */
function capMessages(messages: string[]): string[] {
  return messages.length <= MESSAGE_LIMIT
    ? messages
    : [...messages.slice(0, MESSAGE_LIMIT), `… and ${messages.length - MESSAGE_LIMIT} more message(s).`];
}

/** A failed write as a short error: the messages of the answer instead of its whole body. */
function writeError(what: string, err: unknown): Error {
  const text = err instanceof Error ? err.message : String(err);
  const split = text.indexOf('\n');
  const status = split < 0 ? text : text.slice(0, split);
  let messages: string[] = [];
  if (split >= 0) {
    try { messages = messagesOf(JSON.parse(text.slice(split + 1))); } catch { /* not a JSON answer */ }
  }
  const detail = messages.length ? capMessages(messages).join(' ') : text.slice(split + 1, split + 1 + 1000);
  return new Error(split < 0 ? `${what}: ${status.slice(0, 1000)}` : `${what}: ${detail} (${status})`);
}

// ── Reading ──────────────────────────────────────────────────────────────────

export interface HierarchyHeader {
  hieid: string;
  objvers: string;
  hienm: string;
  version: string;
  datefrom: string;
  dateto: string;
  iobjnm: string;
  txtsh?: string;
  txtlg?: string;
  numberlevel?: string;
  maxnodeid?: string;
  owner?: string;
}

export interface HierarchyNodeRow {
  NODEID: string;
  IOBJNM: string;
  NODENAME: string;
  NODEDESCRIPTION?: string;
  TLEVEL: string;
  PARENTID: string;
  CHILDID: string;
  NEXTID: string;
  LINK?: boolean;
  INTERVL?: string;
  DATEFROM?: string;
  DATETO?: string;
}

export async function listHierarchies(client: BwClient, characteristic: string): Promise<HierarchyHeader[]> {
  const { data } = await getJson<HierarchyHeader[]>(
    client,
    `/data/infoobjects/${encodeURIComponent(characteristic.toUpperCase())}/hierarchies`,
  );
  return data ?? [];
}

/** The one hierarchy of the characteristic with that name, preferring the active version. */
async function findHierarchy(
  client: BwClient,
  characteristic: string,
  name: string,
  version?: 'A' | 'M',
): Promise<HierarchyHeader | undefined> {
  const matches = (await listHierarchies(client, characteristic)).filter(
    (h) => h.hienm.toUpperCase() === name.toUpperCase() && (!version || h.objvers === version),
  );
  return matches.find((h) => h.objvers === 'A') ?? matches[0];
}

/**
 * The nodes of a hierarchy by node name, or undefined when the characteristic has no
 * hierarchy of that name. Reads the active version, the one a query evaluates.
 */
export async function hierarchyNodesByName(
  client: BwClient,
  characteristic: string,
  name: string,
): Promise<Map<string, HierarchyNodeRow> | undefined> {
  const header = await findHierarchy(client, characteristic, name);
  if (!header) return undefined;
  const { data: rows } = await getJson<HierarchyNodeRow[]>(
    client,
    `/data/hierarchies/${encodeURIComponent(header.hieid)}/versions/${header.objvers}/content?depth=99`,
  );
  return new Map((rows ?? []).map((r) => [r.NODENAME, r]));
}

/** Children of each node in sibling order, from the parent/child/next links. */
export function buildTree(rows: HierarchyNodeRow[]): { roots: HierarchyNodeRow[]; children: Map<string, HierarchyNodeRow[]> } {
  const byId = new Map(rows.map((r) => [Number(r.NODEID), r]));
  const ordered = (firstId: number) => {
    const out: HierarchyNodeRow[] = [];
    const seen = new Set<number>();
    for (let id = firstId; id && byId.has(id) && !seen.has(id); id = Number(byId.get(id)!.NEXTID)) {
      seen.add(id);
      out.push(byId.get(id)!);
    }
    return out;
  };
  const children = new Map<string, HierarchyNodeRow[]>();
  for (const r of rows) if (Number(r.CHILDID)) children.set(String(Number(r.NODEID)), ordered(Number(r.CHILDID)));
  // Roots are the nodes without a parent; the first root is the one no root points to as next.
  const rootRows = rows.filter((r) => !Number(r.PARENTID));
  const pointedTo = new Set(rootRows.map((r) => Number(r.NEXTID)));
  const first = rootRows.find((r) => !pointedTo.has(Number(r.NODEID)));
  const roots = first ? ordered(Number(first.NODEID)) : rootRows;
  return { roots, children };
}

export const VALID_FROM = '1000-01-01';
export const VALID_TO = '9999-12-31';
const isDate = (d: string | undefined): d is string => !!d && !/^0{4}-?0{2}-?0{2}$/.test(d);
/** Whether the node carries a validity of its own, as it does under a time-dependent hierarchy structure. */
const hasValidity = (r: HierarchyNodeRow) => isDate(r.DATEFROM) || isDate(r.DATETO);

function renderTree(rows: HierarchyNodeRow[], characteristic: string): string[] {
  const { roots, children } = buildTree(rows);
  const lines: string[] = [];
  const walk = (nodes: HierarchyNodeRow[], depth: number) => {
    for (const n of nodes) {
      const kind = n.IOBJNM === TEXT_NODE ? `text node ${TEXT_NODE}` : n.IOBJNM === characteristic ? 'value' : n.IOBJNM;
      const text = n.NODEDESCRIPTION ? `  ${n.NODEDESCRIPTION}` : '';
      const link = n.LINK ? '  (link)' : '';
      // A name with a blank at either end is quoted, since the blank is part of the value.
      const name = n.NODENAME !== n.NODENAME.trim() ? JSON.stringify(n.NODENAME) : n.NODENAME;
      const valid = hasValidity(n) && !(n.DATEFROM === VALID_FROM && n.DATETO === VALID_TO)
        ? `  valid ${n.DATEFROM} – ${n.DATETO}`
        : '';
      lines.push(`${'  '.repeat(depth + 1)}${name}  [${kind}]${text}${link}${valid}  id=${Number(n.NODEID)}`);
      walk(children.get(String(Number(n.NODEID))) ?? [], depth + 1);
    }
  };
  walk(roots, 0);
  return lines;
}

export interface GetHierarchyArgs {
  characteristic: string;
  hierarchy_name?: string;
  version?: 'A' | 'M';
  format?: 'text' | 'raw';
}

const titleOf = (h: HierarchyHeader & { txtmd?: string }) => h.txtlg || h.txtmd || h.txtsh || '';
const date = (d: string | undefined) => (!d || /^0{4}-0{2}-0{2}$/.test(d) ? '' : d);

export async function bwGetHierarchy(client: BwClient, args: GetHierarchyArgs): Promise<string> {
  if (!args.characteristic) throw new Error('characteristic is required.');
  const cha = args.characteristic.toUpperCase();

  if (!args.hierarchy_name) {
    const list = await listHierarchies(client, cha);
    if (args.format === 'raw') return JSON.stringify(list, null, 2);
    if (list.length === 0) return `Characteristic ${cha} has no hierarchies.`;
    const lines = [`Hierarchies of ${cha} (${list.length}):`, ''];
    for (const h of list) {
      const validity = date(h.datefrom) || h.dateto !== '9999-12-31' ? `  valid ${date(h.datefrom) || '…'} – ${h.dateto}` : '';
      lines.push(
        `  ${h.hienm.padEnd(30)} ${h.objvers === 'A' ? 'active' : 'revised (M)'}${h.version ? `  version ${h.version}` : ''}` +
          `${validity}  levels ${Number(h.numberlevel ?? 0)}  nodes ${Number(h.maxnodeid ?? 0)}  ${titleOf(h)}`,
      );
    }
    return lines.join('\n');
  }

  const header = await findHierarchy(client, cha, args.hierarchy_name, args.version);
  if (!header) throw new Error(`Characteristic ${cha} has no hierarchy named ${args.hierarchy_name.toUpperCase()}.`);
  const { data: rows } = await getJson<HierarchyNodeRow[]>(
    client,
    `/data/hierarchies/${encodeURIComponent(header.hieid)}/versions/${header.objvers}/content?depth=99`,
  );
  if (args.format === 'raw') return JSON.stringify({ header, nodes: rows }, null, 2);

  const nodes = rows ?? [];
  const lines = [
    `Hierarchy:      ${header.hienm}${titleOf(header) ? ` — ${titleOf(header)}` : ''}`,
    `Characteristic: ${cha}`,
    `Version:        ${header.objvers === 'A' ? 'active' : 'revised (M)'}${header.version ? `, hierarchy version ${header.version}` : ''}`,
    ...(date(header.datefrom) || header.dateto !== '9999-12-31' ? [`Valid:          ${date(header.datefrom) || '…'} – ${header.dateto}`] : []),
    `Nodes:          ${nodes.length}`,
    ...(nodes.some(hasValidity)
      ? [`Structure:      time-dependent; a node is valid ${VALID_FROM} – ${VALID_TO} unless stated`]
      : []),
    `Hierarchy id:   ${header.hieid}`,
    '',
    ...renderTree(nodes, cha),
  ];
  lines.push(
    '',
    'A text node is selected in bw_query_data with nodeType "0HIER_NODE", a value node with the characteristic; ' +
      'pass the node name as low (or its key as lowInt) with nodeId 1.',
  );
  return lines.join('\n');
}


// ── Writing ──────────────────────────────────────────────────────────────────

export interface HierarchyNodeInput {
  /** A text node: its name (unique in the hierarchy). */
  text_node?: string;
  /** Text of a text node; defaults to its name. */
  text?: string;
  /** A characteristic value node: the value. */
  value?: string;
  /** Time-dependent hierarchy structure: first day the node is valid (YYYY-MM-DD), default 1000-01-01. */
  date_from?: string;
  /** Time-dependent hierarchy structure: last day the node is valid (YYYY-MM-DD), default 9999-12-31. */
  date_to?: string;
  children?: HierarchyNodeInput[];
}

export interface ChangeRecord {
  ACTION: 'I' | 'C' | 'D';
  HIEID: string;
  OBJVERS: 'M';
  NODEID: string;
  NODENAME: string;
  IOBJNM: string;
  NODEDESCRIPTION: string;
  TXTSH: string;
  TXTMD: string;
  TXTLG: string;
  LINK: boolean;
  SIGNCH: string;
  TLEVEL: number;
  PARENTID: number;
  CHILDID: number;
  NEXTID: number;
  DATEFROM?: string;
  DATETO?: string;
}

/** How the values of a characteristic are keyed: conversion routine, data type and length. */
export interface NodeKeyFormat {
  conversionRoutine: string;
  dataType: string;
  length: number;
}

// Text nodes are values of 0HIER_NODE, which converts with ALPHA at 32 characters.
const TEXT_NODE_FORMAT: NodeKeyFormat = { conversionRoutine: 'ALPHA', dataType: 'CHAR', length: 32 };

/**
 * A node name in the internal form the hierarchy stores. A name of digits only is filled with
 * leading zeros under ALPHA (and for NUMC); the activation refuses it otherwise. Any other
 * name, and a name already at full length, is kept.
 */
export function internalNodeName(name: string, format?: NodeKeyFormat): string {
  if (!format || !/^\d+$/.test(name) || name.length >= format.length) return name;
  return format.conversionRoutine === 'ALPHA' || format.dataType === 'NUMC' ? name.padStart(format.length, '0') : name;
}

/** What a write needs to know about the characteristic; a part that could not be read is undefined. */
interface CharacteristicFacts {
  format?: NodeKeyFormat;
  /** Whether the hierarchy structure is time-dependent, so that every node has a validity. */
  timeDependent?: boolean;
}

async function readCharacteristicFacts(client: BwClient, characteristic: string): Promise<CharacteristicFacts> {
  try {
    const { body } = await client.get(`/sap/bw/modeling/iobj/${bwSeg(characteristic.toLowerCase())}/a`, MEDIA_TYPES['iobj']);
    const props = parseInfoObjectProps(body);
    const length = Number(props.length);
    const hierarchyTag = /<(?:[\w.-]+:)?hierarchyProperties\b[^>]*>/.exec(body)?.[0];
    return {
      format: Number.isFinite(length) && length > 0
        ? { conversionRoutine: props.conversionRoutine.toUpperCase(), dataType: props.dataType.toUpperCase(), length }
        : undefined,
      timeDependent: hierarchyTag ? /\btimeDependency="TIME_DEPENDENT_STRUCTURE"/.test(hierarchyTag) : undefined,
    };
  } catch {
    return {};
  }
}

function isoDate(value: unknown, parameter: string): string {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(String(value).trim());
  const iso = m ? `${m[1]}-${m[2]}-${m[3]}` : '';
  const parsed = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : undefined;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) {
    throw new Error(`${parameter} must be a date in the form YYYY-MM-DD, got ${JSON.stringify(value)}.`);
  }
  return iso;
}

/**
 * The change log the maintenance app writes for a tree: every node inserted without links,
 * then every node with a child or a next sibling changed to its final links. Node ids start at
 * `firstId`, so a replacement tree does not reuse the ids of the nodes it removes.
 *
 * `timeDependent` says whether the hierarchy structure of the characteristic is time-dependent:
 * true gives every node a validity, false refuses one, and undefined (not known) sends the
 * validity, which the server ignores where the structure is not time-dependent.
 *
 * A value is sent as given, blanks included: a characteristic can hold a value with a leading
 * blank next to the same value without it, and both can be nodes of one hierarchy.
 */

export function buildChangeLog(
  hieid: string,
  characteristic: string,
  roots: HierarchyNodeInput[],
  firstId = 1,
  valueFormat?: NodeKeyFormat,
  timeDependent?: boolean,
): ChangeRecord[] {
  const nameOf = (input: HierarchyNodeInput): string =>
    input.text_node !== undefined
      ? internalNodeName(String(input.text_node).trim().toUpperCase(), TEXT_NODE_FORMAT)
      : internalNodeName(String(input.value), valueFormat);
  const validityOf = (input: HierarchyNodeInput, name: string): { from: string; to: string } => {
    if (timeDependent === false && (input.date_from !== undefined || input.date_to !== undefined)) {
      throw new Error(
        `Node ${JSON.stringify(name)} has date_from/date_to, but the hierarchy structure of ${characteristic} is not time-dependent.`,
      );
    }
    const from = input.date_from !== undefined ? isoDate(input.date_from, 'date_from') : VALID_FROM;
    const to = input.date_to !== undefined ? isoDate(input.date_to, 'date_to') : VALID_TO;
    if (from > to) throw new Error(`Node ${JSON.stringify(name)}: date_from ${from} is after date_to ${to}.`);
    return { from, to };
  };
  interface Flat {
    id: number; input: HierarchyNodeInput; name: string; from: string; to: string;
    level: number; parent: number; child: number; next: number;
  }
  const flat: Flat[] = [];
  const names = new Map<string, Array<{ from: string; to: string }>>();
  let nextId = firstId;
  const add = (nodes: HierarchyNodeInput[], level: number, parent: number): number[] => {
    const ids: number[] = [];
    for (const input of nodes) {
      const isText = input.text_node !== undefined;
      if (isText === (input.value !== undefined)) {
        throw new Error('Each node needs exactly one of text_node or value.');
      }
      const name = nameOf(input);
      if (!name.trim()) throw new Error('A node name or value may not be empty.');
      const validity = validityOf(input, name);
      // Under a time-dependent structure a node may occur again for another period.
      const key = `${isText ? TEXT_NODE : characteristic}/${name}`;
      const seen = names.get(key) ?? [];
      if (seen.some((v) => timeDependent === false || (v.from <= validity.to && validity.from <= v.to))) {
        throw new Error(
          `Node ${JSON.stringify(name)} occurs twice; a node may appear only once in a hierarchy` +
            (timeDependent === false
              ? '.'
              : ' (under a time-dependent hierarchy structure: once at a time, with date_from/date_to that do not overlap).'),
        );
      }
      names.set(key, [...seen, validity]);
      const f: Flat = { id: nextId++, input, name, ...validity, level, parent, child: 0, next: 0 };
      flat.push(f);
      ids.push(f.id);
      f.child = add(input.children ?? [], level + 1, f.id)[0] ?? 0;
    }
    ids.forEach((id, i) => { flat.find((f) => f.id === id)!.next = ids[i + 1] ?? 0; });
    return ids;
  };
  add(roots, 1, 0);
  if (flat.length === 0) throw new Error('nodes must contain at least one node.');

  const record = (f: Flat, action: 'I' | 'C'): ChangeRecord => {
    const isText = f.input.text_node !== undefined;
    const name = f.name;
    const text = isText ? (f.input.text ?? String(f.input.text_node).trim().toUpperCase()) : '';
    return {
      ACTION: action,
      HIEID: hieid,
      OBJVERS: 'M',
      NODEID: String(f.id),
      NODENAME: name,
      IOBJNM: isText ? TEXT_NODE : characteristic,
      NODEDESCRIPTION: text,
      TXTSH: text.slice(0, 20),
      TXTMD: text.slice(0, 40),
      TXTLG: text.slice(0, 60),
      LINK: false,
      SIGNCH: '',
      TLEVEL: f.level,
      PARENTID: f.parent,
      CHILDID: action === 'I' ? 0 : f.child,
      NEXTID: action === 'I' ? 0 : f.next,
      ...(timeDependent !== false ? { DATEFROM: f.from, DATETO: f.to } : {}),
    };
  };
  return [
    ...flat.map((f) => record(f, 'I')),
    ...flat.filter((f) => f.child || f.next).map((f) => record(f, 'C')),
  ];
}

/** Delete records for the nodes a hierarchy has now, as the app writes them when a node is cut. */
export function deleteRecords(hieid: string, rows: HierarchyNodeRow[]): ChangeRecord[] {
  // The server repairs the sibling chain around every node it removes and dumps when a link
  // leads to a node that is already gone, so nodes go bottom-up: children before their parent,
  // the last sibling first.
  const { roots, children } = buildTree(rows);
  const ordered: HierarchyNodeRow[] = [];
  const visit = (nodes: HierarchyNodeRow[]) => {
    for (const n of [...nodes].reverse()) {
      visit(children.get(String(Number(n.NODEID))) ?? []);
      ordered.push(n);
    }
  };
  visit(roots);
  const reached = new Set(ordered);
  return [...rows.filter((r) => !reached.has(r)), ...ordered].map((r) => ({
    ACTION: 'D' as const,
    HIEID: hieid,
    OBJVERS: 'M' as const,
    NODEID: String(Number(r.NODEID)),
    NODENAME: r.NODENAME,
    IOBJNM: r.IOBJNM,
    NODEDESCRIPTION: r.NODEDESCRIPTION ?? '',
    TXTSH: '',
    TXTMD: '',
    TXTLG: '',
    LINK: r.LINK ?? false,
    SIGNCH: '',
    TLEVEL: Number(r.TLEVEL),
    PARENTID: Number(r.PARENTID),
    CHILDID: Number(r.CHILDID),
    NEXTID: Number(r.NEXTID),
    // The validity as read: the server checks it on a delete record as well.
    ...(hasValidity(r) ? { DATEFROM: r.DATEFROM, DATETO: r.DATETO } : {}),
  }));
}

const descriptionTexts = (d: string) => ({ txtsh: d.slice(0, 20), txtmd: d.slice(0, 40), txtlg: d.slice(0, 60) });

function parseAnswer(body: string): { success?: boolean; hieid?: string; objvers?: string } & Record<string, unknown> {
  try { return body.trim() ? JSON.parse(body) : {}; } catch { return { success: false, raw: body.slice(0, 500) }; }
}

async function activate(session: BwClient, headers: Record<string, string>, hieid: string): Promise<{ ok: boolean; messages: string[] }> {
  const { body } = await session.rawPost(`${BASE}/data/hierarchies/${encodeURIComponent(hieid)}/versions/M/activate`, '', headers);
  const answer = parseAnswer(body);
  return { ok: answer.success === true, messages: capMessages(messagesOf(answer)) };
}

export interface CreateHierarchyArgs {
  characteristic: string;
  hierarchy_name: string;
  description: string;
  nodes: HierarchyNodeInput[];
  activate?: boolean;
}

export async function bwCreateHierarchy(client: BwClient, args: CreateHierarchyArgs): Promise<string> {
  if (!args.characteristic) throw new Error('characteristic is required.');
  if (!args.hierarchy_name) throw new Error('hierarchy_name is required.');
  if (!args.description) throw new Error('description is required.');
  if (!Array.isArray(args.nodes) || args.nodes.length === 0) throw new Error('nodes must be a non-empty array.');
  const cha = args.characteristic.toUpperCase();
  const name = args.hierarchy_name.toUpperCase();
  buildChangeLog('PENDING', cha, args.nodes);

  if (await findHierarchy(client, cha, name)) {
    throw new Error(`Characteristic ${cha} already has a hierarchy named ${name}. Change it with bw_update_hierarchy.`);
  }

  return inApiSession(async (session, write) => {
    const created = await session.rawPost(`${BASE}/data/hierarchies`, JSON.stringify({
      oHiesel: { hietype: '1', hienm: name, objvers: 'M', version: '', datefrom: '0000-00-00', dateto: '9999-12-31', iobjnm: cha },
      aHietext: [descriptionTexts(args.description)],
      oHiedir: { owner: '' },
    }), write);
    const head = parseAnswer(created.body);
    if (!head.success || !head.hieid) {
      throw new Error(`The hierarchy was not created: ${messagesOf(head).join(' ') || created.body.slice(0, 500)}`);
    }
    const hieid = head.hieid;
    const base = `${BASE}/data/hierarchies/${encodeURIComponent(hieid)}/versions/M`;
    // A failed node write leaves an empty revised hierarchy behind; it is removed again.
    const discard = () => session.rawDelete(base, write).catch(() => {/* best effort */});

    let log: ChangeRecord[];
    let saved;
    try {
      const facts = await readCharacteristicFacts(session, cha);
      log = buildChangeLog(hieid, cha, args.nodes, 1, facts.format, facts.timeDependent);
      saved = await session.rawPut(`${base}/content`, JSON.stringify(log), write);
    } catch (err) {
      await discard();
      throw writeError('The nodes were not saved', err);
    }
    const savedAnswer = parseAnswer(saved.body);
    if (!savedAnswer.success) {
      await discard();
      throw new Error(`The nodes were not saved: ${capMessages(messagesOf(savedAnswer)).join(' ') || saved.body.slice(0, 500)}`);
    }

    const result: Record<string, unknown> = {
      success: true,
      characteristic: cha,
      hierarchy_name: name,
      hierarchy_id: hieid,
      node_count: log.filter((r) => r.ACTION === 'I').length,
    };
    if (args.activate === false) {
      return JSON.stringify({ ...result, version: 'M', message: `Hierarchy ${name} saved as revised version, not activated.` }, null, 2);
    }
    const activation = await activate(session, write, hieid);
    return JSON.stringify({
      ...result,
      success: activation.ok,
      version: activation.ok ? 'A' : 'M',
      messages: activation.messages,
      message: activation.ok
        ? `Hierarchy ${name} created and active.`
        : `Hierarchy ${name} was saved but not activated; it exists as revised version.`,
    }, null, 2);
  });
}

export interface UpdateHierarchyArgs {
  characteristic: string;
  hierarchy_name: string;
  /** New description. */
  description?: string;
  /** The complete new tree; replaces every node the hierarchy has now. */
  nodes?: HierarchyNodeInput[];
  activate?: boolean;
}

/**
 * Change a hierarchy: its description and/or its whole tree. The tree is replaced, not merged:
 * every current node is removed and the new tree inserted with fresh node ids, in one change
 * log. Read the current tree with bw_get_hierarchy, edit it, and pass it back whole.
 */
export async function bwUpdateHierarchy(client: BwClient, args: UpdateHierarchyArgs): Promise<string> {
  if (!args.characteristic) throw new Error('characteristic is required.');
  if (!args.hierarchy_name) throw new Error('hierarchy_name is required.');
  if (args.description === undefined && args.nodes === undefined) throw new Error('Nothing to do: pass description and/or nodes.');
  if (args.nodes !== undefined && (!Array.isArray(args.nodes) || args.nodes.length === 0)) {
    throw new Error('nodes must be a non-empty array (the complete new tree).');
  }
  const cha = args.characteristic.toUpperCase();
  if (args.nodes) buildChangeLog('PENDING', cha, args.nodes);
  const header = await findHierarchy(client, cha, args.hierarchy_name);
  if (!header) throw new Error(`Characteristic ${cha} has no hierarchy named ${args.hierarchy_name.toUpperCase()}.`);

  return inApiSession(async (session, write) => {
    const hieid = header.hieid;
    const id = encodeURIComponent(hieid);
    const revisedExists = async () =>
      (await listHierarchies(session, cha)).some((h) => h.hieid === hieid && h.objvers === 'M');
    const headerOf = (v: string) => getJson<Record<string, unknown>>(session, `/data/hierarchies/${id}/versions/${v}`);
    const putHeader = async (v: string, description?: string) => {
      const { data, etag } = await headerOf(v);
      const texts = (data?.['aHiedirT'] as Array<Record<string, unknown>> | undefined) ?? [];
      const aHiedirT = description === undefined
        ? texts
        : [{ ...(texts[0] ?? { langu: '', hieid }), objvers: v, ...descriptionTexts(description) }];
      const put = await session.rawPut(`${BASE}/data/hierarchies/${id}/versions/${v}`, JSON.stringify({
        aHiedirT,
        aLevel: data?.['aLevel'] ?? [],
        oHiedir: data?.['oHiedir'] ?? header,
      }), etag ? { ...write, 'If-Match': etag } : write);
      const answer = parseAnswer(put.body);
      if (answer.success === false) throw new Error(`The hierarchy header was not saved: ${messagesOf(answer).join(' ')}`);
    };

    // Changes go to the revised version. An active hierarchy without one gets it the way the
    // maintenance app does: saving the header of the active version copies it to a revised one.
    let opened = false;
    if (!(await revisedExists())) {
      await putHeader('A');
      if (!(await revisedExists())) throw new Error('No revised version of the hierarchy could be opened for the change.');
      opened = true;
    }
    const applied: string[] = [];

    try {
      if (args.description !== undefined) {
        await putHeader('M', args.description);
        applied.push('description changed');
      }

      if (args.nodes) {
        const { data: rows } = await getJson<HierarchyNodeRow[]>(session, `/data/hierarchies/${id}/versions/M/content?depth=99`);
        const old = rows ?? [];
        const firstId = old.reduce((m, r) => Math.max(m, Number(r.NODEID)), 0) + 1;
        const facts = await readCharacteristicFacts(session, cha);
        // Without the properties of the characteristic, the nodes it has now tell: they carry a validity or not.
        const timeDependent = facts.timeDependent ?? (old.length ? old.some(hasValidity) : undefined);
        const log = [...deleteRecords(hieid, old), ...buildChangeLog(hieid, cha, args.nodes, firstId, facts.format, timeDependent)];
        const { etag } = await headerOf('M');
        let put;
        try {
          put = await session.rawPut(`${BASE}/data/hierarchies/${id}/versions/M/content`, JSON.stringify(log),
            etag ? { ...write, 'If-Match': etag } : write);
        } catch (err) {
          throw writeError('The nodes were not saved', err);
        }
        const answer = parseAnswer(put.body);
        if (!answer.success) {
          throw new Error(`The nodes were not saved: ${capMessages(messagesOf(answer)).join(' ') || put.body.slice(0, 500)}`);
        }
        applied.push(`tree replaced: ${old.length} node(s) removed, ${log.filter((r) => r.ACTION === 'I').length} inserted`);
      }
    } catch (err) {
      // A revised version this call opened is a plain copy of the active one; it goes again.
      // One that was there before holds changes of its own and stays.
      if (opened) await session.rawDelete(`${BASE}/data/hierarchies/${id}/versions/M`, write).catch(() => {/* best effort */});
      throw err;
    }

    const result: Record<string, unknown> = { success: true, characteristic: cha, hierarchy_name: header.hienm, hierarchy_id: hieid, applied };
    if (args.activate === false) return JSON.stringify({ ...result, version: 'M', message: 'Saved as revised version, not activated.' }, null, 2);
    const activation = await activate(session, write, hieid);
    return JSON.stringify({ ...result, success: activation.ok, version: activation.ok ? 'A' : 'M', messages: activation.messages }, null, 2);
  });
}

export interface DeleteHierarchyArgs {
  characteristic: string;
  hierarchy_name: string;
  version?: 'A' | 'M';
}

export async function bwDeleteHierarchy(client: BwClient, args: DeleteHierarchyArgs): Promise<string> {
  if (!args.characteristic) throw new Error('characteristic is required.');
  if (!args.hierarchy_name) throw new Error('hierarchy_name is required.');
  const cha = args.characteristic.toUpperCase();
  const header = await findHierarchy(client, cha, args.hierarchy_name, args.version);
  if (!header) throw new Error(`Characteristic ${cha} has no hierarchy named ${args.hierarchy_name.toUpperCase()}.`);
  return inApiSession(async (session, write) => {
    const { body } = await session.rawDelete(
      `${BASE}/data/hierarchies/${encodeURIComponent(header.hieid)}/versions/${header.objvers}`,
      write,
    );
    const answer = parseAnswer(body);
    if (answer.success === false) throw new Error(`The hierarchy was not deleted: ${messagesOf(answer).join(' ')}`);
    return JSON.stringify({ success: true, characteristic: cha, hierarchy_name: header.hienm, version: header.objvers, messages: messagesOf(answer) }, null, 2);
  });
}
