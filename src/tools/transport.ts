import { BwClient, decodeXmlEntities } from '../bw-client.js';
import { escapeXml } from './query_update.js';

export interface CreateTransportTaskArgs {
  transportRequest: string;
  user: string;
}

const TM_MEDIA_TYPE = 'application/vnd.sap.adt.transportorganizer.v1+xml';

/**
 * bw_create_transport_task — add a task (sub-request) for a user to a transport request.
 * Endpoint, body and response shape: see payloads/create_transport_task.md.
 */
export async function bwCreateTransportTask(
  client: BwClient,
  args: CreateTransportTaskArgs
): Promise<string> {
  const trUpper = args.transportRequest.toUpperCase();
  const userUpper = args.user.toUpperCase();

  const path = `/sap/bc/adt/cts/transportrequests/${encodeURIComponent(trUpper)}/tasks`;

  const body = `<?xml version="1.0" encoding="ASCII"?>
<tm:root xmlns:tm="http://www.sap.com/cts/adt/tm" tm:number="${trUpper}" tm:targetuser="${userUpper}" tm:useraction="newtask"/>`;

  // Content-Type is text/plain even though the body is XML; Accept differs from Content-Type.
  const response = await client.postRaw(path, body, 'text/plain', { Accept: TM_MEDIA_TYPE });

  const taskMatch = response.match(/tm:number="([^"]+)"/);
  const taskNumber = taskMatch ? taskMatch[1] : '';

  return JSON.stringify({
    success: taskNumber !== '',
    transport_request: trUpper,
    user: userUpper,
    task: taskNumber || null,
  }, null, 2);
}

const TM_BASE = '/sap/bc/adt/cts/transportrequests';

export interface TransportEntry {
  pgmid: string;
  type: string;
  name: string;
  position: string;
}

export interface TransportNode {
  number: string;
  owner: string;
  description: string;
  type: string;
  status: string;
  statusText: string;
  /** The entries recorded on this node itself, not those of the tasks below it. */
  objects: TransportEntry[];
}

export interface TransportTree {
  request: TransportNode;
  tasks: TransportNode[];
  /** The last path segments of the actions the system links, such as "moveobjects". */
  actions: Set<string>;
}

function tmAttr(attrs: string, name: string): string {
  return decodeXmlEntities(attrs.match(new RegExp(`\\btm:${name}="([^"]*)"`))?.[1] ?? '');
}

function parseNode(attrs: string, inner: string): TransportNode {
  return {
    number: tmAttr(attrs, 'number'),
    owner: tmAttr(attrs, 'owner'),
    description: tmAttr(attrs, 'desc'),
    type: tmAttr(attrs, 'type'),
    status: tmAttr(attrs, 'status'),
    statusText: tmAttr(attrs, 'status_text'),
    objects: [...inner.matchAll(/<tm:abap_object\b([^>]*)>/g)].map((m) => ({
      pgmid: tmAttr(m[1], 'pgmid'),
      type: tmAttr(m[1], 'type'),
      name: tmAttr(m[1], 'name'),
      position: tmAttr(m[1], 'position'),
    })),
  };
}

/**
 * Parse a transport organizer document. Read for a task it holds that task and its request,
 * read for a request all tasks; the tasks stand inside or behind the request element.
 */
export function parseTransport(xml: string): TransportTree {
  // all_objects repeats the entries of every task.
  const body = xml.replace(/<tm:all_objects\b[^>]*\/>|<tm:all_objects\b[^>]*>[\s\S]*?<\/tm:all_objects>/g, '');
  const taskRe = /<tm:task\b([^>]*?)(?:\/>|>([\s\S]*?)<\/tm:task>)/g;
  const tasks = [...body.matchAll(taskRe)].map((m) => parseNode(m[1], m[2] ?? ''));
  const rest = body.replace(taskRe, '');
  const request = rest.match(/<tm:request\b([^>]*?)(?:\/>|>([\s\S]*?)<\/tm:request>)/);
  if (!request) throw new Error('The transport organizer returned no transport request.');
  const actions = new Set([...body.matchAll(/rel="http:\/\/www\.sap\.com\/cts\/relations\/([^"]+)"/g)].map((m) => m[1]));
  return { request: parseNode(request[1], request[2] ?? ''), tasks, actions };
}

async function readTransport(client: BwClient, number: string): Promise<TransportTree> {
  const { body } = await client.rawGet(`${TM_BASE}/${encodeURIComponent(number)}`, { Accept: TM_MEDIA_TYPE });
  return parseTransport(body);
}

function nodeOf(tree: TransportTree, number: string): TransportNode {
  const node = [tree.request, ...tree.tasks].find((n) => n.number === number);
  if (!node) throw new Error(`Transport request or task ${number} was not found.`);
  return node;
}

// D = modifiable, L = modifiable and protected.
function assertModifiable(node: TransportNode): void {
  if (node.status !== 'D' && node.status !== 'L') {
    throw new Error(`${node.number} is not modifiable (status ${node.status}${node.statusText ? `, ${node.statusText}` : ''}). Nothing was changed.`);
  }
}

// Some names are compound and padded to a fixed width; callers type a single blank.
const normalizeName = (name: string): string => name.trim().replace(/\s+/g, ' ').toUpperCase();

const label = (o: { pgmid?: string; type: string; name: string }): string =>
  [o.pgmid, o.type, normalizeName(o.name)].filter(Boolean).join(' ');

export interface TransportObjectRef {
  type: string;
  name: string;
  pgmid?: string;
}

/** Pick the requested entries from a task; any that is missing or ambiguous refuses the whole call. */
export function selectEntries(source: TransportNode, wanted: TransportObjectRef[]): TransportEntry[] {
  const picked = new Set<TransportEntry>();
  const missing: string[] = [];
  for (const ref of wanted) {
    if (!ref?.type || !ref?.name) throw new Error('Every entry of objects needs type and name.');
    const hits = source.objects.filter(
      (o) =>
        o.type === ref.type.trim().toUpperCase() &&
        normalizeName(o.name) === normalizeName(ref.name) &&
        (!ref.pgmid || o.pgmid === ref.pgmid.trim().toUpperCase())
    );
    if (hits.length === 0) missing.push(label(ref));
    const pgmids = [...new Set(hits.map((h) => h.pgmid))];
    if (pgmids.length > 1) {
      throw new Error(`${label(ref)} is recorded on ${source.number} under ${pgmids.join(' and ')}; pass pgmid. Nothing was moved.`);
    }
    hits.forEach((h) => picked.add(h));
  }
  if (missing.length > 0) {
    throw new Error(
      `Not recorded on ${source.number}: ${missing.join(', ')}. Nothing was moved. ` +
      'bw_list_changeable_transports with include_objects shows which task holds an object.'
    );
  }
  return [...picked];
}

export interface MoveTransportObjectsArgs {
  source: string;
  target: string;
  objects?: TransportObjectRef[];
  allObjects?: boolean;
}

/**
 * bw_move_transport_objects — move recorded objects from one task to another.
 *
 * The server takes all entries in one POST and moves all or none. Moves within one request
 * (message TR 717) and entries recorded twice (TR 718) are refused here: the server raises
 * both as plain dialog messages, which reach the client as a bare HTTP 500.
 */
export async function bwMoveTransportObjects(client: BwClient, args: MoveTransportObjectsArgs): Promise<string> {
  const sourceNo = args.source.trim().toUpperCase();
  let targetNo = args.target.trim().toUpperCase();
  const wanted = args.objects ?? [];
  if (args.allObjects ? wanted.length > 0 : wanted.length === 0) {
    throw new Error('Pass either objects or all_objects: true.');
  }

  const sourceTree = await readTransport(client, sourceNo);
  const source = nodeOf(sourceTree, sourceNo);
  const sourceIsTask = source !== sourceTree.request;
  assertModifiable(source);
  if (source.objects.length === 0) {
    const holders = sourceIsTask ? [] : sourceTree.tasks.filter((t) => t.objects.length > 0);
    throw new Error(
      `${sourceNo} holds no objects itself.` +
      (holders.length > 0 ? ` Its objects are recorded on ${holders.map((t) => `${t.number} (${t.owner})`).join(', ')}; pass the task as source.` : '')
    );
  }
  const entries = args.allObjects ? source.objects : selectEntries(source, wanted);
  if (!sourceTree.actions.has('moveobjects')) {
    throw new Error('This system does not offer moving objects between transports; the action came with SAP_BASIS 7.56. Use transaction SE09.');
  }

  const targetTree = await readTransport(client, targetNo);
  let target = nodeOf(targetTree, targetNo);
  if (sourceTree.request.number === targetTree.request.number) {
    throw new Error(
      `${sourceNo} and ${targetNo} belong to the same request ${sourceTree.request.number}. ` +
      'SAP moves objects between different requests only (message TR 717). Nothing was moved.'
    );
  }
  // The server moves between nodes of the same kind only: from a task into a task.
  if (sourceIsTask && target === targetTree.request) {
    const own = targetTree.tasks.filter((t) => (t.status === 'D' || t.status === 'L') && t.owner === source.owner);
    if (own.length !== 1) {
      const open = targetTree.tasks.filter((t) => t.status === 'D' || t.status === 'L');
      throw new Error(
        `${targetNo} is a request, and objects of a task can only be moved into a task. ` +
        `It has ${own.length === 0 ? 'no modifiable task' : 'several modifiable tasks'} of ${source.owner}; ` +
        (open.length > 0 ? `its modifiable tasks are ${open.map((t) => `${t.number} (${t.owner})`).join(', ')}. ` : '') +
        'Pass a task as target, or create one with bw_create_transport_task. Nothing was moved.'
      );
    }
    target = own[0];
    targetNo = target.number;
  } else if (!sourceIsTask && target !== targetTree.request) {
    throw new Error(`The objects are recorded on the request ${sourceNo} itself and can only be moved into a request, not into the task ${targetNo}. Nothing was moved.`);
  }
  assertModifiable(target);

  const keys = entries.map(label);
  const twice = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  if (twice.length > 0) {
    throw new Error(`Recorded more than once on ${sourceNo}: ${twice.join(', ')}. Sort and compress the task first (message TR 718). Nothing was moved.`);
  }

  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<tm:root xmlns:tm="http://www.sap.com/cts/adt/tm" tm:number="${escapeXml(targetNo)}" tm:useraction="moveobjects"><tm:request>` +
    entries
      .map((e) => `<tm:abap_object tm:pgmid="${escapeXml(e.pgmid)}" tm:type="${escapeXml(e.type)}" tm:name="${escapeXml(e.name)}" tm:position="${escapeXml(e.position)}"/>`)
      .join('') +
    `</tm:request></tm:root>`;
  await client.postRaw(`${TM_BASE}/${encodeURIComponent(sourceNo)}/moveobjects`, body, 'text/plain', { Accept: TM_MEDIA_TYPE });

  const sourceAfter = nodeOf(await readTransport(client, sourceNo), sourceNo);
  const afterTree = await readTransport(client, targetNo);
  const targetAfter = nodeOf(afterTree, targetNo);
  const has = (node: TransportNode, e: TransportEntry): boolean =>
    node.objects.some((o) => o.pgmid === e.pgmid && o.type === e.type && o.name === e.name);
  const notMoved = entries.filter((e) => !has(targetAfter, e) || has(sourceAfter, e));

  return JSON.stringify({
    success: notMoved.length === 0,
    source: sourceNo,
    target: targetNo,
    target_request: afterTree.request.number,
    target_owner: targetAfter.owner,
    moved: entries.filter((e) => !notMoved.includes(e)).map(label),
    ...(notMoved.length > 0 ? { not_moved: notMoved.map(label) } : {}),
    remaining_on_source: sourceAfter.objects.length,
    // An unclassified task gets its type from the first object moved into it.
    ...(targetAfter.type !== target.type ? { target_task_type: targetAfter.type } : {}),
  }, null, 2);
}

export interface ReassignTransportTaskArgs {
  task: string;
  targetRequest: string;
}

/** bw_reassign_transport_task — hang a task with all its objects under another request. */
export async function bwReassignTransportTask(client: BwClient, args: ReassignTransportTaskArgs): Promise<string> {
  const taskNo = args.task.trim().toUpperCase();
  const targetNo = args.targetRequest.trim().toUpperCase();

  const tree = await readTransport(client, taskNo);
  const task = nodeOf(tree, taskNo);
  if (task === tree.request) {
    throw new Error(
      `${taskNo} is a request, not a task.` +
      (tree.tasks.length > 0 ? ` Its tasks are ${tree.tasks.map((t) => `${t.number} (${t.owner})`).join(', ')}.` : '') +
      ' Nothing was changed.'
    );
  }
  const previous = tree.request.number;
  if (previous === targetNo) throw new Error(`${taskNo} already belongs to ${targetNo}. Nothing was changed.`);
  assertModifiable(task);
  if (!tree.actions.has('reassign')) {
    throw new Error('This system does not offer reassigning this task. Use transaction SE09.');
  }

  const targetTree = await readTransport(client, targetNo);
  const target = nodeOf(targetTree, targetNo);
  if (target !== targetTree.request) {
    throw new Error(`${targetNo} is a task; pass its request ${targetTree.request.number} as target_request. Nothing was changed.`);
  }
  assertModifiable(target);

  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<tm:root xmlns:tm="http://www.sap.com/cts/adt/tm" tm:number="${escapeXml(targetNo)}" tm:useraction="reassign"/>`;
  await client.postRaw(`${TM_BASE}/${encodeURIComponent(taskNo)}/reassign`, body, 'text/plain', { Accept: TM_MEDIA_TYPE });

  const after = await readTransport(client, taskNo);
  return JSON.stringify({
    success: after.request.number === targetNo,
    task: taskNo,
    owner: task.owner,
    previous_request: previous,
    request: after.request.number,
    request_description: after.request.description,
    object_count: nodeOf(after, taskNo).objects.length,
  }, null, 2);
}
