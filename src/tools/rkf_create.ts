import { BwClient, createClientFromEnv, bwSeg, lockSessionHeader, resolveMasterSystem } from '../bw-client.js';
import { resolveLogonUser } from './logon_user.js';
import { rkfAccept, rkfWriteMediaType, QUERY_ACCEPT_LIST, queryWriteMediaType } from './query.js';
import {
  recordedIn,
  withElementDocument,
  prepareRkfBase,
  prepareRkfRestrictions,
  prepareMeasureSettings,
  applyMeasureSettings,
  applyRkfSelection,
  type RkfRestrictionInput,
} from './elem_write.js';
import type { MemberProperties } from './query_update.js';

/**
 * bw_create_rkf — create one reusable Restricted Key Figure (TLOGO ELEM, xsi:type
 * Qry:RestrictedMeasure) on an InfoProvider. Designed for mass creation: one RKF
 * per call, the agent loops.
 *
 * Wire protocol per payloads/rkf_create.md. The flow is a two-phase create:
 *   1. compexist         → name check + server-generated ELEMUID
 *   2. lock (CREA)       → lockHandle for the create phase
 *   3. transportchecks   → package/transport handshake
 *   4. POST create       → skeleton carrying only the base key figure
 *   5. unlock
 *   6. read-modify-write → the member with base, restrictions and settings
 *
 * Everything that can fail on the input (restriction values, the base component,
 * variables, properties) is resolved before step 1: once the skeleton exists, a
 * failure would leave it behind without its definition.
 *
 * Session isolation (see payloads/rkf_create.md and the transformation/InfoObject
 * create tools): the create phase (steps 1-5) and the edit phase (step 6) run
 * on separate BwClient sessions, and the POST-create runs on yet another fresh
 * session using the (session-independent) lockHandle from the enqueue session —
 * the model buffer of the session that created the skeleton would otherwise serve
 * a stale document to the PUT.
 */

export type RkfOperator =
  | 'Equal'
  | 'Between'
  | 'LessThan'
  | 'GreaterThan'
  | 'LessEqual'
  | 'GreaterEqual'
  | 'Contains';

export interface RkfRestrictionValue {
  low: string;
  /** Upper bound; only used (and required) for operator Between. */
  high?: string;
}

export interface RkfRestriction {
  characteristic: string;
  operator?: RkfOperator;
  values: RkfRestrictionValue[];
  exclude?: boolean;
}

export interface CreateRkfArgs {
  provider_name: string;
  technical_name: string;
  description: string;
  /** Basic key figure the RKF restricts. One of base_key_figure and base_component. */
  base_key_figure?: string;
  /** Reusable RKF or CKF the RKF restricts. */
  base_component?: string;
  restrictions?: RkfRestrictionInput[];
  /** Display and planning properties of the key figure. */
  properties?: MemberProperties;
  /** Folder the key figure is filed under. */
  folder?: string;
  info_area?: string;
  package?: string;
  transport_request?: string;
}

/** Escape a string for use in an XML attribute value or text node. */
function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Case-insensitive header lookup (axios lowercases response header names). */
function header(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return undefined;
}

/**
 * Parse the atom feed a create POST / update PUT returns. Every entry carries a
 * messageType and an atom:title. A messageType of "Error" is a failure (thrown);
 * "Information" and "Warning" are success and returned as messages. This is a
 * structured check on messageType — no SAP message strings are matched.
 */
function parseCheckResult(body: string, what: string): string[] {
  const messages: string[] = [];
  const errorTitles: string[] = [];
  const entryRegex = /<atom:entry>([\s\S]*?)<\/atom:entry>/g;
  let entryMatch: RegExpExecArray | null;
  while ((entryMatch = entryRegex.exec(body)) !== null) {
    const entry = entryMatch[1];
    const messageType = entry.match(/messageType="([^"]*)"/)?.[1] ?? '';
    const title = entry.match(/<atom:title>([\s\S]*?)<\/atom:title>/)?.[1]?.trim() ?? '';
    if (messageType === 'Error') {
      errorTitles.push(title || '(no title)');
    } else if (title) {
      messages.push(title);
    }
  }
  if (errorTitles.length > 0) {
    throw new Error(`${what} reported errors: ${errorTitles.join('; ')}`);
  }
  return messages;
}

export async function bwCreateRkf(client: BwClient, args: CreateRkfArgs): Promise<string> {
  // ── Validate inputs ─────────────────────────────────────────────────────────
  if (!args.provider_name) throw new Error('provider_name is required.');
  if (!args.technical_name) throw new Error('technical_name is required.');
  if (!args.description) throw new Error('description is required.');
  if (!args.base_key_figure && !args.base_component) {
    throw new Error('base_key_figure or base_component is required.');
  }

  const provider = args.provider_name.toUpperCase();
  const nameUpper = args.technical_name.toUpperCase();
  const nameLower = args.technical_name.toLowerCase();
  const pkg = args.package ?? '$TMP';
  const transport = args.transport_request?.toUpperCase();
  const infoArea = args.info_area?.toUpperCase();

  const language = process.env.BW_LANGUAGE ?? 'DE';
  const masterSystem = await resolveMasterSystem(client);
  const responsible = await resolveLogonUser(client);
  const timestampIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const descEsc = escapeXml(args.description);

  const basePath = `/sap/bw/modeling/rkf/${bwSeg(nameLower)}/a`;
  const enqPath = `/sap/bw/modeling/comp/enq/${bwSeg(nameLower)}`;
  const rkfMedia = rkfWriteMediaType();

  const base = (await prepareRkfBase(client, args.base_key_figure, args.base_component))!;
  const restrictions = await prepareRkfRestrictions(client, provider, args.restrictions ?? []);
  const preparedSettings = await prepareMeasureSettings(client, 'rkf', async () => provider, {
    properties: args.properties,
    folder: args.folder,
  });

  // ── Phase A: create the skeleton (session A + a fresh POST session) ──────────
  const clientA = client;

  // Step 1: compexist — name check + server-generated ELEMUID.
  const existResult = await clientA.rawGet(
    `/sap/bw/modeling/queryint?action=compexist&compid=${nameLower}&type=ELEM`,
    { 'bwmt-level': '50' }
  );
  if (header(existResult.headers, 'compexist') === 'true') {
    throw new Error(`A component named '${nameUpper}' already exists.`);
  }
  const elemUid = header(existResult.headers, 'elemuid');
  if (!elemUid) {
    throw new Error(
      `compexist did not return an ELEMUID header. Headers: ${JSON.stringify(existResult.headers)}`
    );
  }
  const objUri = header(existResult.headers, 'objuri') ?? `${basePath.replace(/\/a$/, '')}/A`;

  // Step 2: lock (CREA) on the enqueue endpoint.
  const lockA = await clientA.rawPost(`${enqPath}?action=lock&compuid=${elemUid}`, '', {
    activity_context: 'CREA',
    // The generic comp/enq endpoint negotiates on the query media type for every ELEM
    // component (Query and RKF alike) — the rkf media type is only valid on the dedicated
    // /rkf/<name>/a resource and yields HTTP 415 here. Prefer the discovery-advertised
    // query type (queryWriteMediaType) with the static list as an SP-drift fallback.
    Accept: `${queryWriteMediaType()}, ${QUERY_ACCEPT_LIST}`,
    'bwmt-level': '50',
    'x-csrf-token': await clientA.getCsrfToken(),
    ...lockSessionHeader(),
  });
  const lockHandleA = lockA.body.match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/)?.[1];
  if (!lockHandleA) {
    throw new Error(`No <LOCK_HANDLE> in CREA lock response:\n${lockA.body}`);
  }

  const unlockCrea = async () => {
    await clientA.rawPost(`${enqPath}?action=unlock&compuid=${elemUid}`, '', {
      'bwmt-level': '50',
      'x-csrf-token': await clientA.getCsrfToken(),
    });
  };

  const corrNrPrefix = transport ? `corrNr=${transport}&` : '';

  try {
    // Step 3: transportchecks.
    const transportBody = `<?xml version="1.0" encoding="UTF-8" ?>
<asx:abap version="1.0" xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA>
  <PGMID></PGMID>
  <OBJECT>RKF</OBJECT>
  <OBJECTNAME>${elemUid}</OBJECTNAME>
  <DEVCLASS>${escapeXml(pkg)}</DEVCLASS>
  <SUPER_PACKAGE></SUPER_PACKAGE>
  <RECORD_CHANGES></RECORD_CHANGES>
  <OPERATION>I</OPERATION>
  <URI>${escapeXml(basePath)}?compuid=${elemUid}&amp;lockHandle=${lockHandleA}</URI>
</DATA></asx:values></asx:abap>`;
    const transportResult = await clientA.rawPost(
      '/sap/bc/adt/cts/transportchecks',
      transportBody,
      {
        'Content-Type':
          'application/vnd.sap.as+xml; charset=UTF-8; dataname=com.sap.adt.transport.service.checkData',
        'x-csrf-token': await clientA.getCsrfToken(),
        ...lockSessionHeader(),
      }
    );
    const transportRc = transportResult.body.match(/<RESULT>([^<]*)<\/RESULT>/)?.[1];
    if (transportRc === 'E') {
      throw new Error(`transportchecks failed for package '${pkg}':\n${transportResult.body}`);
    }

    // Step 4: POST create skeleton (fresh session, session-independent lockHandle).
    const skeletonBase = args.base_key_figure
      ? `      <Qry:groups infoObject="1KYFNM">
        <Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter" selectionType="keyFigure" operator="Equal">
          <Qry:fromValue>
            <Qry:type>Value</Qry:type>
            <Qry:value>${escapeXml(args.base_key_figure.toUpperCase())}</Qry:value>
          </Qry:fromValue>
        </Qry:tokens>
      </Qry:groups>`
      : '';
    const skeletonBody = `<?xml version="1.0" encoding="UTF-8"?>
<Qry:queryResource xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:Qry="http://www.sap.com/bw/Query.ecore" xmlns:adtcore="http://www.sap.com/adt/core">
  <Qry:schemaVersion>1.0</Qry:schemaVersion>
  <Qry:mainComponent xsi:type="Qry:RestrictedMeasure" id="${elemUid}" componentVersion="11" providerName="${provider}" reusable="true" technicalName="${nameUpper}">
    <Qry:description default="false" value="${descEsc}"/>
    <Qry:entityProperties adtcore:changedAt="${timestampIso}" adtcore:changedBy="${responsible}" adtcore:createdAt="${timestampIso}" adtcore:createdBy="${responsible}" adtcore:description="${descEsc}" adtcore:language="${language}" adtcore:name="${nameUpper}" adtcore:type="RKF" adtcore:masterLanguage="${language}" adtcore:masterSystem="${masterSystem}" adtcore:responsible="${responsible}"/>
    <Qry:member id="${elemUid}">
      <Qry:defaultHint/><Qry:hidden/><Qry:emphasize/><Qry:signInversion/>
      <Qry:scaling/><Qry:decimals/><Qry:calculation/>
      <Qry:planning><Qry:inputMode/><Qry:disaggregation/></Qry:planning>
      <Qry:currencyConversion/><Qry:unitConversion/>
${skeletonBase}
    </Qry:member>
  </Qry:mainComponent>
</Qry:queryResource>`;

    const clientCreate = createClientFromEnv();
    const createResult = await clientCreate.rawPost(
      `${basePath}?compuid=${elemUid}&${corrNrPrefix}lockHandle=${lockHandleA}`,
      skeletonBody,
      {
        'Development-Class': pkg,
        ELEMUID: elemUid,
        // The dedicated /rkf/<name>/a resource negotiates on a lower version than the
        // discovery-advertised collection (observed: resource speaks rkf-v1_9_0 while
        // discovery advertises rkf-v1_10_0). Send Accept as a version range (like the
        // read path) so the server can pick the version it actually speaks; a single
        // discovery-derived value yields HTTP 415 (message 024, Accept mismatch).
        'Content-Type': `application/xml, ${rkfMedia}`,
        Accept: rkfAccept(),
        'bwmt-level': '50',
        'x-csrf-token': await clientCreate.getCsrfToken(),
      }
    );
    parseCheckResult(createResult.body, 'RKF skeleton creation');
  } finally {
    // Step 5: release the CREA lock (always — the create phase is over either way).
    try {
      await unlockCrea();
    } catch (unlockErr) {
      process.stderr.write(`Warning: failed to release CREA lock for rkf/${nameLower}: ${unlockErr}\n`);
    }
  }

  // ── Phase B: the definition, on a separate session ───────────────────────────
  const infoAreaEl = infoArea ? `<infoArea>${escapeXml(infoArea)}</infoArea>` : '';
  const { messages: consistencyMessages } = await withElementDocument(
    createClientFromEnv(),
    'rkf',
    nameLower,
    (doc) => {
      // The skeleton member is replaced wholesale; its opening tag carries what the
      // server assigned (id, drillStateExec, flatPosition) and is kept.
      const mainStart = doc.indexOf('<Qry:mainComponent');
      const openMatch = /<Qry:member\b[^>]*>/.exec(doc.slice(mainStart));
      if (mainStart === -1 || !openMatch) throw new Error('Created RKF has no <Qry:member> element to fill.');
      const memberStart = mainStart + openMatch.index;
      const memberEnd = doc.indexOf('</Qry:member>', memberStart);
      if (memberEnd === -1) throw new Error('Created RKF has no </Qry:member> closing tag.');
      const newMember = `${openMatch[0]}
      <Qry:description default="false" value="${descEsc}"/>
      <Qry:mapName>${nameUpper}</Qry:mapName>
      <Qry:defaultHint/><Qry:hidden/><Qry:emphasize/><Qry:signInversion/>
      <Qry:scaling/><Qry:decimals/><Qry:calculation/>
      <Qry:planning><Qry:inputMode/><Qry:disaggregation/></Qry:planning>
      <Qry:currencyConversion/><Qry:unitConversion/>
    `;
      let next = applyRkfSelection(doc.slice(0, memberStart) + newMember + doc.slice(memberEnd), base, restrictions);
      if (infoAreaEl && !next.includes('<infoArea>')) {
        next = next.replace(/(<adtCore:packageRef\b[^>]*?(?:\/>|<\/adtCore:packageRef>))/, `$1${infoAreaEl}`);
      }
      return applyMeasureSettings(next, preparedSettings, []);
    },
    transport
  );

  // The consistency feed routinely says "no change recording required" even when the
  // object was recorded — the entry lands in the developer task belonging to the
  // request, not under the request number itself. Reporting where it actually landed
  // keeps that message from being read as "not in the transport, do it again".
  const recorded = transport ? await recordedIn(client, elemUid) : undefined;

  return JSON.stringify(
    {
      success: true,
      object_type: 'rkf',
      technical_name: nameUpper,
      provider_name: provider,
      ...(args.base_key_figure ? { base_key_figure: base.label } : { base_component: base.label }),
      restriction_count: restrictions.count,
      obj_uri: objUri,
      package: pkg,
      ...(infoArea ? { info_area: infoArea } : {}),
      ...(transport ? { transport_request: transport } : {}),
      ...(recorded ? { recorded_in: recorded } : {}),
      consistency_messages: consistencyMessages,
      message: `Restricted key figure '${nameUpper}' created on InfoProvider '${provider}' with ${restrictions.count} restriction(s).`,
      debug: { elem_uid: elemUid },
    },
    null,
    2
  );
}
