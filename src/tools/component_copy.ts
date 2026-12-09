import { BwClient, MEDIA_TYPES, createClientFromEnv, bwSeg, lockSessionHeader } from '../bw-client.js';
import {
  ckfAccept,
  rkfAccept,
  rkfWriteMediaType,
  structureAccept,
  variableAccept,
  variableWriteMediaType,
  queryWriteMediaType,
  QUERY_ACCEPT_LIST,
} from './query.js';
import { escapeXml, escapeRegex } from './query_update.js';
import { resolveLogonUser } from './logon_user.js';
import { dropOrphanedSubComponents } from './query_cleanup.js';
import { withElementDocument } from './elem_write.js';
import { bwDelete } from './delete.js';

/**
 * Save a reusable query component under a new name.
 *
 * The backend copies queries only. For every other component the modeling tools build the copy
 * themselves: the definition of the source with a new component id, fresh ids for everything
 * that belongs to the component alone, and the result posted as a new component. Components the
 * source merely refers to (variables, other key figures) keep their identity.
 */

export type CopyComponentType = 'rkf' | 'ckf' | 'structure' | 'variable' | 'filter';

interface Kind {
  segment: string;
  transportObject: string;
  xsiTypes: string[];
  accept: () => string;
  contentType: () => string;
  label: string;
}

const FILTER_ACCEPT =
  'application/vnd.sap.bw.modeling.filter-v1_8_0+xml, application/vnd.sap.bw.modeling.filter-v1_9_0+xml';
const filterMediaType = () => MEDIA_TYPES['filter'] ?? 'application/vnd.sap.bw.modeling.filter-v1_9_0+xml';

const KINDS: Record<CopyComponentType, Kind> = {
  rkf: {
    segment: 'rkf',
    transportObject: 'RKF',
    xsiTypes: ['Qry:RestrictedMeasure'],
    accept: rkfAccept,
    contentType: () => `application/xml, ${rkfWriteMediaType()}`,
    label: 'restricted key figure',
  },
  ckf: {
    segment: 'ckf',
    transportObject: 'CKF',
    xsiTypes: ['Qry:CalculatedMeasure'],
    accept: ckfAccept,
    contentType: () => `application/xml, ${ckfAccept().split(',')[0].trim()}`,
    label: 'calculated key figure',
  },
  structure: {
    segment: 'structure',
    transportObject: 'STR',
    xsiTypes: ['Qry:CustomDimension'],
    accept: structureAccept,
    contentType: () => `application/xml, ${structureAccept().split(',')[0].trim()}`,
    label: 'structure',
  },
  variable: {
    segment: 'variable',
    transportObject: 'VAR',
    xsiTypes: ['Qry:Variable'],
    accept: variableAccept,
    contentType: () => `application/xml, ${variableWriteMediaType()}`,
    label: 'variable',
  },
  filter: {
    segment: 'filter',
    transportObject: 'SOB',
    xsiTypes: ['Qry:Filter'],
    accept: () => FILTER_ACCEPT,
    contentType: filterMediaType,
    label: 'filter',
  },
};

function header(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`(?:^|\\s)${escapeRegex(name)}="([^"]*)"`))?.[1];

function setAttr(tag: string, name: string, value: string): string {
  const re = new RegExp(`(\\s${escapeRegex(name)}=")[^"]*(")`);
  return re.test(tag) ? tag.replace(re, `$1${value}$2`) : tag;
}

const replaceId = (doc: string, from: string, to: string) =>
  doc.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegex(from)}(?![A-Za-z0-9])`, 'g'), to);

/** The member of a key figure component is identified by the component id with this suffix. */
const SELF = 'self';

export interface CopyRewrite {
  targetName: string;
  targetId: string;
  description?: string;
  user: string;
  timestamp: string;
}

/**
 * Turn the document of a component into the document of its copy. Exported so the rewrite can be
 * checked without a system.
 */
export function rewriteForCopy(doc: string, kind: CopyComponentType, r: CopyRewrite): string {
  const mainOpen = doc.match(/<Qry:mainComponent\b[^>]*>/);
  if (!mainOpen || mainOpen.index === undefined) throw new Error('The source document has no main component.');
  const sourceId = attr(mainOpen[0], 'id');
  const xsiType = attr(mainOpen[0], 'xsi:type') ?? '';
  if (!sourceId) throw new Error('The main component of the source carries no id.');
  if (!KINDS[kind].xsiTypes.includes(xsiType)) {
    throw new Error(`The source is not a ${KINDS[kind].label} (found ${xsiType.replace(/^Qry:/, '') || 'no type'}).`);
  }

  let out = replaceId(replaceId(doc, sourceId + SELF, r.targetId + SELF), sourceId, r.targetId);

  // Everything inside the main component that has an id of its own belongs to this component
  // alone and gets a fresh one; references to it follow.
  const mainStart = out.indexOf('<Qry:mainComponent');
  const mainEnd = out.lastIndexOf('</Qry:mainComponent>');
  const inner = out.slice(mainStart, mainEnd < 0 ? out.length : mainEnd);
  const ownIds = new Set<string>();
  for (const m of inner.matchAll(/\sid="([^"]+)"/g)) {
    if (m[1] !== r.targetId && m[1] !== r.targetId + SELF && !m[1].startsWith('!VIRTUAL-')) ownIds.add(m[1]);
  }
  let next = 0;
  for (const m of out.matchAll(/!VIRTUAL-(\d+)/g)) next = Math.max(next, parseInt(m[1], 10));
  for (const id of ownIds) out = replaceId(out, id, `!VIRTUAL-${++next}`);

  const open = out.match(/<Qry:mainComponent\b[^>]*>/)!;
  out = out.slice(0, open.index!) + setAttr(open[0], 'technicalName', r.targetName) + out.slice(open.index! + open[0].length);

  const start = out.indexOf('<Qry:mainComponent');
  let head = out.slice(start);
  const propsMatch = head.match(/<Qry:entityProperties\b[^>]*?\/?>/);
  const propsOpenEnd = propsMatch ? propsMatch.index! + propsMatch[0].length : 0;
  const propsClose = propsMatch && !propsMatch[0].endsWith('/>') ? head.indexOf('</Qry:entityProperties>', propsOpenEnd) : -1;
  const headEnd = propsClose >= 0 ? propsClose + '</Qry:entityProperties>'.length : propsOpenEnd;
  let headPart = head.slice(0, headEnd);
  if (propsMatch) {
    let props = propsMatch[0];
    // The prefix is written adtCore by the backend and adtcore by the modeling tools.
    for (const ns of ['adtcore', 'adtCore']) {
      props = setAttr(props, ns + ':name', r.targetName);
      for (const a of ['changedBy', 'createdBy', 'responsible']) props = setAttr(props, ns + ':' + a, r.user);
      for (const a of ['changedAt', 'createdAt']) props = setAttr(props, ns + ':' + a, r.timestamp);
      if (r.description !== undefined) props = setAttr(props, ns + ':description', escapeXml(r.description));
    }
    headPart = headPart.slice(0, propsMatch.index!) + props + headPart.slice(propsOpenEnd);
  }
  if (r.description !== undefined) {
    // The description of the component itself: the ones before its entity properties. Members
    // and selections further down keep their own texts.
    headPart = headPart.replace(
      /(<Qry:description\b[^>]*?\bvalue=")[^"]*(")/g,
      `$1${escapeXml(r.description)}$2`,
    );
    const after = head.slice(headEnd);
    const trailing = after.match(/^\s*<Qry:description\b[^>]*?\/>/);
    if (trailing) {
      head =
        headPart +
        trailing[0].replace(/(\bvalue=")[^"]*(")/, `$1${escapeXml(r.description)}$2`) +
        after.slice(trailing[0].length);
    } else {
      head = headPart + after;
    }
  } else {
    head = headPart + head.slice(headEnd);
  }
  out = out.slice(0, start) + head;

  if (kind === 'rkf' || kind === 'ckf') out = retitleOwnMember(out, r);
  return dropOrphanedSubComponents(out).doc;
}

/** A key figure component repeats its name and text on its single member. */
function retitleOwnMember(doc: string, r: CopyRewrite): string {
  const m = doc.match(/<Qry:member\b[^>]*>/);
  if (!m || m.index === undefined) return doc;
  const from = m.index + m[0].length;
  const stops = ['<Qry:groups', '<Qry:formulaDefinition', '</Qry:member>']
    .map((t) => doc.indexOf(t, from))
    .filter((i) => i >= 0);
  const to = stops.length ? Math.min(...stops) : doc.length;
  let part = doc.slice(from, to).replace(/(<Qry:mapName>)[^<]*(<\/Qry:mapName>)/, `$1${r.targetName}$2`);
  if (r.description !== undefined) {
    part = part.replace(/(<Qry:description\b[^>]*?\bvalue=")[^"]*(")/, `$1${escapeXml(r.description)}$2`);
  }
  return doc.slice(0, from) + part + doc.slice(to);
}

const subComponentBlocks = (doc: string) => {
  const main = doc.indexOf('<Qry:mainComponent');
  return [...doc.slice(0, main < 0 ? 0 : main).matchAll(/<Qry:subComponents\b[^>]*>[\s\S]*?<\/Qry:subComponents>/g)].map((m) => ({
    id: m[0].match(/^<Qry:subComponents\b[^>]*?\sid="([^"]+)"/)?.[1] ?? '',
    xml: m[0],
  }));
};

const memberBlock = (doc: string) => doc.match(/<Qry:member\b[^>]*>[\s\S]*<\/Qry:member>/);

/**
 * The creation of a key figure component keeps the component and drops what it selects or
 * calculates. This puts the definition of the copy into the document the backend created.
 * Exported so the merge can be checked without a system.
 */
export function fillCreatedKeyFigure(created: string, copy: string): string {
  const target = memberBlock(created);
  const source = memberBlock(copy);
  if (!target || target.index === undefined || !source) {
    throw new Error('The created key figure or its source has no member to take the definition from.');
  }
  let out = created.slice(0, target.index) + source[0] + created.slice(target.index + target[0].length);
  const present = new Set(subComponentBlocks(out).map((b) => b.id));
  const missing = subComponentBlocks(copy).filter((b) => !present.has(b.id)).map((b) => b.xml).join('');
  const main = out.indexOf('<Qry:mainComponent');
  return out.slice(0, main) + missing + out.slice(main);
}

function feed(body: string): { errors: string[]; messages: string[] } {
  const errors: string[] = [];
  const messages: string[] = [];
  for (const e of body.matchAll(/<atom:entry>([\s\S]*?)<\/atom:entry>/g)) {
    const type = e[1].match(/messageType="([^"]*)"/)?.[1] ?? '';
    const title = e[1].match(/<atom:title\b[^>]*>([\s\S]*?)<\/atom:title>/)?.[1]?.trim() ?? '';
    if (!title) continue;
    if (type === 'Error') errors.push(title);
    else messages.push(type ? `${type}: ${title}` : title);
  }
  return { errors, messages };
}

export interface CopyComponentArgs {
  type: CopyComponentType;
  source_name: string;
  target_name: string;
  description?: string;
  package?: string;
  transport_request?: string;
}

/** bw_copy_query_component — save a reusable component under a new name. */
export async function bwCopyQueryComponent(client: BwClient, args: CopyComponentArgs): Promise<string> {
  const kind = KINDS[args.type];
  if (!kind) throw new Error(`Unknown type "${args.type}". Use rkf, ckf, structure, variable or filter.`);
  if (!args.source_name) throw new Error('source_name is required.');
  if (!args.target_name) throw new Error('target_name is required.');
  const source = args.source_name.toUpperCase();
  const target = args.target_name.toUpperCase();
  if (source === target) throw new Error('target_name must differ from source_name.');
  const lower = target.toLowerCase();
  const pkg = args.package ?? '$TMP';
  const transport = args.transport_request?.toUpperCase();

  const read = await client
    .rawGet(`/sap/bw/modeling/${kind.segment}/${bwSeg(source.toLowerCase())}/a?forceCacheUpdate=true`, {
      Accept: kind.accept(),
    })
    .catch((err: Error) => {
      if (!/HTTP 404/.test(err.message)) throw err;
      throw new Error(`${source} was not found as a ${kind.label}. Check the name and the type.`);
    });
  const user = await resolveLogonUser(client);

  const exist = await client.rawGet(
    `/sap/bw/modeling/queryint?action=compexist&compid=${encodeURIComponent(lower)}&type=ELEM`,
    { 'bwmt-level': '50' },
  );
  if (header(exist.headers, 'compexist') === 'true') throw new Error(`A component named '${target}' already exists.`);
  const uid = header(exist.headers, 'elemuid');
  if (!uid) throw new Error(`compexist did not return an ELEMUID header for '${target}'.`);

  const body = rewriteForCopy(read.body, args.type, {
    targetName: target,
    targetId: uid,
    description: args.description,
    user,
    timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  });

  const basePath = `/sap/bw/modeling/${kind.segment}/${bwSeg(lower)}/a`;
  const enqPath = `/sap/bw/modeling/comp/enq/${bwSeg(lower)}`;
  const lock = await client.rawPost(`${enqPath}?action=lock&compuid=${uid}`, '', {
    activity_context: 'CREA',
    Accept: `${queryWriteMediaType()}, ${QUERY_ACCEPT_LIST}`,
    'bwmt-level': '50',
    'x-csrf-token': await client.getCsrfToken(),
    ...lockSessionHeader(),
  });
  const handle = lock.body.match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/)?.[1];
  if (!handle) throw new Error(`No <LOCK_HANDLE> in the creation lock response:\n${lock.body}`);

  let messages: string[] = [];
  try {
    const transportBody = `<?xml version="1.0" encoding="UTF-8" ?>
<asx:abap version="1.0" xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA>
  <PGMID></PGMID>
  <OBJECT>${kind.transportObject}</OBJECT>
  <OBJECTNAME>${uid}</OBJECTNAME>
  <DEVCLASS>${escapeXml(pkg)}</DEVCLASS>
  <SUPER_PACKAGE></SUPER_PACKAGE>
  <RECORD_CHANGES></RECORD_CHANGES>
  <OPERATION>I</OPERATION>
  <URI>${escapeXml(basePath)}?compuid=${uid}&amp;lockHandle=${handle}</URI>
</DATA></asx:values></asx:abap>`;
    const check = await client.rawPost('/sap/bc/adt/cts/transportchecks', transportBody, {
      'Content-Type': 'application/vnd.sap.as+xml; charset=UTF-8; dataname=com.sap.adt.transport.service.checkData',
      'x-csrf-token': await client.getCsrfToken(),
      ...lockSessionHeader(),
    });
    if (check.body.match(/<RESULT>([^<]*)<\/RESULT>/)?.[1] === 'E') {
      throw new Error(`transportchecks failed for package '${pkg}':\n${check.body}`);
    }

    const fresh = createClientFromEnv();
    const corr = transport ? `corrNr=${transport}&` : '';
    const created = await fresh.rawPost(`${basePath}?compuid=${uid}&${corr}lockHandle=${handle}`, body, {
      'Development-Class': pkg,
      ELEMUID: uid,
      'Content-Type': kind.contentType(),
      Accept: kind.accept(),
      'bwmt-level': '50',
      'x-csrf-token': await fresh.getCsrfToken(),
    });
    const result = feed(created.body);
    if (result.errors.length > 0) {
      throw new Error(`Copying ${source} to ${target} reported errors: ${result.errors.join('; ')}`);
    }
    messages = result.messages;
  } finally {
    try {
      await client.rawPost(`${enqPath}?action=unlock&compuid=${uid}`, '', {
        'bwmt-level': '50',
        'x-csrf-token': await client.getCsrfToken(),
      });
    } catch (unlockErr) {
      process.stderr.write(`Warning: failed to release the creation lock for ${kind.segment}/${lower}: ${unlockErr}\n`);
    }
  }

  if (args.type === 'rkf' || args.type === 'ckf') {
    try {
      const saved = await withElementDocument(
        createClientFromEnv(),
        args.type,
        lower,
        (created) => fillCreatedKeyFigure(created, body),
        transport,
      );
      messages = saved.messages;
    } catch (err) {
      // Without its definition the copy is an empty key figure under the new name.
      const removed = await bwDelete(createClientFromEnv(), 'elem', target).then(() => true, () => false);
      throw new Error(
        `${(err as Error).message}
` +
          (removed
            ? `${target} was removed again, nothing is left behind.`
            : `${target} exists without its definition and could not be removed; delete it before trying again.`),
      );
    }
  }

  return JSON.stringify(
    {
      status: 'ok',
      type: args.type,
      source_name: source,
      technical_name: target,
      package: pkg,
      ...(transport ? { transport_request: transport } : {}),
      check_messages: messages,
    },
    null,
    2,
  );
}

export interface GenerateQueryArgs {
  query_name: string;
}

/** bw_generate_query — regenerate the runtime object of a query. */
export async function bwGenerateQuery(client: BwClient, args: GenerateQueryArgs): Promise<string> {
  if (!args.query_name) throw new Error('query_name is required.');
  const name = args.query_name.toUpperCase();
  const res = await client.rawPost(
    `/sap/bw/modeling/comp/generate?compid=${encodeURIComponent(name)}&mode=5`,
    '',
    {
      versionLevel: '1',
      Accept: 'application/atom+xml;type=feed',
      'x-csrf-token': await client.getCsrfToken(),
    },
  );
  const entries: { type: string; text: string }[] = [];
  for (const e of String(res.body).matchAll(/<atom:entry>([\s\S]*?)<\/atom:entry>/g)) {
    const type = e[1].match(/messageType="([^"]*)"/)?.[1] ?? '';
    const text = e[1].match(/<atom:title\b[^>]*>([\s\S]*?)<\/atom:title>/)?.[1]?.trim() ?? '';
    if (text) entries.push({ type, text });
  }
  const failed = entries.filter((e) => e.type === 'Error' || e.type === 'Warning');
  if (failed.length > 0 || entries.length === 0) {
    throw new Error(
      `Query ${name} was not generated: ` +
        (failed.length > 0 ? failed.map((e) => e.text).join('; ') : 'the generation service returned no message.'),
    );
  }
  return JSON.stringify({ status: 'ok', query_name: name, messages: entries.map((e) => e.text) }, null, 2);
}
