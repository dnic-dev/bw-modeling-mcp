import { BwClient, createClientFromEnv } from '../bw-client.js';
import { queryTable, sqlLiteral } from './metadata_sql.js';

// The manage datastore endpoints answer HTTP 415 to Accept: application/json; they
// serve a vendor type and need the wildcard.
const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: '*/*' };

interface DatastoreField {
  fieldname: string;
  fieldnameInTable: string;
  datatype?: string;
  isKey?: boolean;
  isKeyfigure?: boolean;
  description?: string;
  availForSelectiveDeletion?: boolean;
  conversionExit?: string;
}

interface DatastoreInfo {
  datastore: string;
  description?: string;
  planningMode?: boolean;
  writeChangelog?: boolean;
  temperatureSchema?: string;
  tables?: Record<string, string>;
  fields?: DatastoreField[];
}

interface ManageMessage {
  message?: string;
  severity?: string;
}

interface ManageResponse {
  success?: boolean;
  messages?: ManageMessage[];
  count?: number;
}

function datastoreUrl(adsoName: string): string {
  return `/sap/bc/http/sap/bw4/v1/manage/datastores/${encodeURIComponent(adsoName.toLowerCase())}`;
}

async function readDatastore(client: BwClient, adsoName: string): Promise<DatastoreInfo> {
  const res = await client.rawGet(datastoreUrl(adsoName), JSON_HEADERS);
  return JSON.parse(res.body) as DatastoreInfo;
}

function formatMessages(messages: ManageMessage[] | undefined): string[] {
  return (messages ?? [])
    .filter((m) => m.message)
    .map((m) => `${m.severity ?? 'info'}: ${m.message}`);
}

async function postManage(
  client: BwClient,
  url: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<ManageResponse> {
  const csrfToken = await client.getCsrfToken();
  const res = await client.rawPost(url, JSON.stringify(body), {
    ...JSON_HEADERS,
    'x-csrf-token': csrfToken,
    ...extraHeaders,
  });
  const parsed = (res.body ? JSON.parse(res.body) : {}) as ManageResponse;
  // BW answers HTTP 200 with success:false when it refuses the action.
  if (parsed.success === false) {
    const lines = formatMessages(parsed.messages);
    throw new Error(`BW refused the request.${lines.length ? '\n' + lines.join('\n') : ''}`);
  }
  return parsed;
}

export type PlanningMode = 'planning' | 'loading';

/**
 * Current runtime mode of a planning-enabled aDSO, read in a new session (the shared one may
 * still buffer an earlier state). Undefined where the manage API is missing (classic BW) or
 * does not answer.
 */
export async function readPlanningMode(adsoName: string): Promise<PlanningMode | undefined> {
  try {
    const info = await readDatastore(createClientFromEnv(), adsoName);
    if (info.planningMode === undefined) return undefined;
    return info.planningMode ? 'planning' : 'loading';
  } catch {
    return undefined;
  }
}

/**
 * bw_set_adso_planning_mode — switch a planning-enabled aDSO between interactive planning and
 * loading (the cockpit's "Planung | Staging" toggle).
 *
 * POST .../manage/datastores/{adso}/switchplanningmode with {"mode":"planning"|"loading"}; the
 * current state is the planningMode flag of GET .../manage/datastores/{adso}, read before and
 * after so the result reports the verified state rather than the HTTP status. The read after
 * the switch has to come from a new session (verified on BW/4HANA).
 */
export async function bwSetAdsoPlanningMode(adsoName: string, mode: PlanningMode): Promise<string> {
  if (mode !== 'planning' && mode !== 'loading') {
    throw new Error(`mode must be "planning" or "loading", got "${mode}".`);
  }
  const client = createClientFromEnv();
  const before = await readDatastore(client, adsoName);
  const res = await postManage(client, `${datastoreUrl(adsoName)}/switchplanningmode`, { mode });
  // The session that switched keeps serving the old datastore metadata; only a new session
  // sees the new mode.
  const after = await readDatastore(createClientFromEnv(), adsoName);

  const wanted = mode === 'planning';
  if (after.planningMode !== wanted) {
    throw new Error(
      `BW accepted the switch but ${adsoName.toUpperCase()} still reports planningMode=` +
      `${String(after.planningMode)}. Check that the aDSO is planning-enabled.`,
    );
  }

  return JSON.stringify({
    success: true,
    adso: adsoName.toUpperCase(),
    previous_mode: before.planningMode ? 'planning' : 'loading',
    mode: after.planningMode ? 'planning' : 'loading',
    messages: formatMessages(res.messages),
  });
}

export interface SelectiveDeletionCondition {
  field: string;
  sign?: 'I' | 'E';
  option?: string;
  low: string;
  high?: string;
}

export interface SelectiveDeletionOptions {
  simulate?: boolean;
  propagateDeletion?: boolean;
  forceDeletion?: boolean;
  jobName?: string;
}

const RANGE_OPTIONS = new Set(['EQ', 'NE', 'LT', 'LE', 'GT', 'GE', 'BT', 'CP']);

interface FilterRange {
  sign: string;
  option: string;
  low: string;
  high?: string;
  keyfl?: string;
}

/**
 * bw_delete_adso_data_selective — delete the rows of an aDSO that match a set of conditions, or
 * simulate it. BW picks the tables by aDSO type and reports a count per table; the returned
 * count is their sum.
 *
 * POST .../manage/datastores/{adso}/deletedata, mode "Z" simulates and only counts, mode "D"
 * deletes. Conditions are select-option rows per field; the field metadata the body needs
 * (table field name, key figure flag, CP restriction) comes from the datastore GET, so the caller
 * only names the field. Only key characteristics are accepted when the aDSO has a key, and an
 * empty condition list is rejected because the backend reads it as "no restriction".
 * Values must be in external format: an internal value (e.g. a period without separator) is
 * accepted by BW but silently matches nothing (verified on BW/4HANA).
 */
export async function bwDeleteAdsoDataSelective(
  adsoName: string,
  conditions: SelectiveDeletionCondition[],
  options: SelectiveDeletionOptions = {},
): Promise<string> {
  if (!Array.isArray(conditions) || conditions.length === 0) {
    throw new Error(
      'conditions must contain at least one condition. To empty the aDSO completely use ' +
      'bw_delete_adso_data_all.',
    );
  }
  const simulate = options.simulate ?? true;
  const client = createClientFromEnv();
  const info = await readDatastore(client, adsoName);
  const fields = info.fields ?? [];

  // availForSelectiveDeletion is also true for non-key characteristics, but BW refuses them
  // when the aDSO has a key ("filter object does not belong to the key").
  const hasKey = fields.some((f) => f.isKey);
  const isAllowed = (f: DatastoreField) =>
    Boolean(f.availForSelectiveDeletion) && !f.isKeyfigure && (!hasKey || Boolean(f.isKey));
  const allowed = fields.filter(isAllowed).map((f) => f.fieldname);

  const grouped = new Map<string, { field: DatastoreField; ranges: FilterRange[] }>();
  for (const cond of conditions) {
    const wanted = (cond.field ?? '').toUpperCase();
    const field = fields.find(
      (f) => f.fieldname.toUpperCase() === wanted || f.fieldnameInTable.toUpperCase() === wanted,
    );
    if (!field) {
      throw new Error(
        `Field "${cond.field}" does not exist in ${adsoName.toUpperCase()}. ` +
        `Allowed: ${allowed.join(', ')}.`,
      );
    }
    if (!isAllowed(field)) {
      throw new Error(
        `Field "${field.fieldname}" is not available for selective deletion. ` +
        `Allowed: ${allowed.join(', ')}.`,
      );
    }

    const sign = (cond.sign ?? 'I').toUpperCase();
    if (sign !== 'I' && sign !== 'E') {
      throw new Error(`sign must be "I" or "E", got "${cond.sign}".`);
    }
    const option = (cond.option ?? 'EQ').toUpperCase();
    if (!RANGE_OPTIONS.has(option)) {
      throw new Error(`option must be one of ${[...RANGE_OPTIONS].join(', ')}, got "${cond.option}".`);
    }
    const noCp = Boolean(field.conversionExit) || field.datatype === 'DATS' || field.datatype === 'TIMS';
    if (option === 'CP' && noCp) {
      throw new Error(
        `Field "${field.fieldname}" has a conversion exit or is a date/time field; BW does not ` +
        `accept the pattern option CP there. Use EQ or BT.`,
      );
    }
    if (option === 'BT' && (cond.high === undefined || cond.high === '')) {
      throw new Error(`option BT on field "${field.fieldname}" needs high.`);
    }
    if (cond.low === undefined || cond.low === null) {
      throw new Error(`Condition on field "${field.fieldname}" needs low.`);
    }

    const range: FilterRange = { sign, option, low: String(cond.low) };
    if (option === 'BT') range.high = String(cond.high);
    if (range.low || range.high) range.keyfl = 'X';

    const entry = grouped.get(field.fieldname) ?? { field, ranges: [] };
    entry.ranges.push(range);
    grouped.set(field.fieldname, entry);
  }

  const body = {
    operation: 2,
    propagateDeletion: options.propagateDeletion ?? false,
    forceDeletion: options.forceDeletion ?? false,
    fields: [...grouped.values()].map(({ field, ranges }) => ({
      fieldname: field.fieldname,
      fieldnameInTable: field.fieldnameInTable,
      isKeyfigure: false,
      noCpOperator: Boolean(field.conversionExit) || field.datatype === 'DATS' || field.datatype === 'TIMS',
      filterRanges: ranges,
    })),
    jobName: options.jobName ? options.jobName.trim().toUpperCase() : '',
    mode: simulate ? 'Z' : 'D',
  };

  const res = await postManage(client, `${datastoreUrl(adsoName)}/deletedata`, body, {
    'sap-bw4-no-validation': 'true',
  });

  return JSON.stringify({
    success: true,
    adso: adsoName.toUpperCase(),
    mode: simulate ? 'simulation' : 'deletion',
    records: res.count ?? 0,
    conditions: body.fields.map((f) => ({ field: f.fieldname, ranges: f.filterRanges })),
    messages: formatMessages(res.messages),
    note:
      (simulate
        ? 'Simulation only, nothing was deleted. Run again with simulate=false to delete these records. '
        : 'The records were deleted. ') +
      'BW picks the tables by aDSO type; records is the sum over the tables named in the messages.',
  });
}

interface StorageCount {
  storage: string;
  requests: number;
  records: number;
}

interface AdsoContent {
  /** Requests per storage that are not deleted; undefined when the tables could not be read. */
  requests?: StorageCount[];
  /** Rows per database table; null where a table could not be counted. */
  tables: Record<string, number | null>;
  /** Requests a load, an activation or a deletion is working on. */
  inProcess: number;
  /** Requests left in status "deleting", by a running or an interrupted deletion. */
  deleting: number;
  /** Whether the manage API lists a request, and why the counts are missing. */
  hasRequests?: boolean;
  countError?: string;
}

/**
 * Requests and rows an aDSO holds, counted in the database.
 *
 * The request list of the manage API is no alternative: it enriches every row, about half a
 * second each (verified on BW/4HANA), which is minutes for the number of requests that makes
 * emptying an aDSO worthwhile. It is only asked, for a single row, when the ADT data preview
 * does not answer, for lack of authorization above all.
 * A request in status "M" (moved) has been activated and is counted by its activation request.
 */
async function readContent(adsoName: string, info: DatastoreInfo): Promise<AdsoContent> {
  const client = createClientFromEnv();
  const content: AdsoContent = { tables: {}, inProcess: 0, deleting: 0 };
  const name = adsoName.toUpperCase();

  try {
    // One line per clause: the service cuts a line at 255 characters.
    const rows = await queryTable(
      client,
      `SELECT storage, request_status, request_is_in_process, COUNT(*) AS n, SUM( records ) AS rec\n` +
      `FROM rspmrequest WHERE tlogo = 'ADSO' AND datatarget = '${sqlLiteral(name)}'\n` +
      `AND request_status <> 'D' AND request_status <> 'M'\n` +
      `GROUP BY storage, request_status, request_is_in_process`,
    );
    const byStorage = new Map<string, StorageCount>();
    for (const row of rows) {
      const n = Number(row['N']);
      const entry = byStorage.get(row['STORAGE']) ?? { storage: row['STORAGE'], requests: 0, records: 0 };
      entry.requests += n;
      entry.records += Number(row['REC']);
      byStorage.set(row['STORAGE'], entry);
      if (row['REQUEST_STATUS'] === 'X') content.deleting += n;
      else if (row['REQUEST_IS_IN_PROCESS'] === 'Y') content.inProcess += n;
    }
    content.requests = [...byStorage.values()].sort((a, b) => a.storage.localeCompare(b.storage));
  } catch (err) {
    content.countError = (err as Error).message.slice(0, 300);
    const res = await client.rawGet(
      `/sap/bc/http/sap/bw4/v1/manage/requests?tlogo=adso` +
      `&datatarget=${encodeURIComponent(adsoName.toLowerCase())}&storage=AQ,AX,AT` +
      `&latestrequests=1&top=1&status=N,GG,GR,YG,RR,YR,RG,U,Y,X`,
      JSON_HEADERS,
    );
    content.hasRequests = (JSON.parse(res.body) as unknown[]).length > 0;
    return content;
  }

  for (const table of Object.values(info.tables ?? {})) {
    if (!/^[A-Z0-9_/]+$/i.test(table)) continue;
    try {
      const rows = await queryTable(client, `SELECT COUNT(*) AS n FROM ${table}`);
      content.tables[table] = Number(rows[0]?.['N'] ?? 0);
    } catch {
      content.tables[table] = null;
    }
  }
  return content;
}

function describeContent(content: AdsoContent): Record<string, unknown> {
  if (!content.requests) {
    return {
      has_requests: content.hasRequests,
      counts_unavailable: content.countError,
    };
  }
  return {
    requests: content.requests,
    rows_per_table: content.tables,
    ...(content.inProcess > 0 ? { requests_in_process: content.inProcess } : {}),
    ...(content.deleting > 0 ? { requests_being_deleted: content.deleting } : {}),
  };
}

function isEmptied(content: AdsoContent): boolean {
  if (!content.requests) return content.hasRequests === false;
  return content.requests.length === 0 && Object.values(content.tables).every((n) => !n);
}

/**
 * bw_delete_adso_data_all — empty an aDSO: every table and every request, the cockpit's "delete
 * data from all tables". Without confirm it only reports what would go.
 *
 * POST .../manage/datastores/{adso}/deletedata with operation 1. The backend schedules a
 * background job and answers when it has finished, so the call takes as long as the deletion and
 * the job goes on when the connection does not last that long. It starts about a minute after the
 * request, whatever the aDSO holds (verified on BW/4HANA). An aDSO that stores data in a
 * cold tier loses that data with or without deleteArchive; the flag only adds the archive of a
 * data archiving process.
 */
export async function bwDeleteAdsoDataAll(
  adsoName: string,
  options: { confirm?: boolean; deleteArchive?: boolean } = {},
): Promise<string> {
  const name = adsoName.toUpperCase();
  const deleteArchive = options.deleteArchive ?? false;
  const client = createClientFromEnv();
  const info = await readDatastore(client, adsoName);
  const before = await readContent(adsoName, info);
  const cold = /C/.test(info.temperatureSchema ?? '');
  const coldNote = cold
    ? ' This aDSO has a cold data tier; BW deletes the data in it as well.'
    : '';

  const planningNote =
    `${name} is in planning mode, where BW refuses the deletion. Switch it to loading with ` +
    `bw_set_adso_planning_mode first, and back to planning afterwards.`;

  if (options.confirm !== true) {
    return JSON.stringify({
      success: true,
      adso: name,
      mode: 'preview',
      content: describeContent(before),
      delete_archive: deleteArchive,
      note:
        'Preview only, nothing was deleted. With confirm=true all data of the aDSO and all its ' +
        'requests are deleted, which cannot be undone.' + coldNote +
        (info.planningMode ? ` ${planningNote}` : '') +
        (before.deleting > 0
          ? ' Requests in deletion come from a deletion that is running or was interrupted: ' +
            'preview again after a while, and confirm only if their number no longer changes.'
          : '') +
        (before.inProcess > 0 ? ' Requests are in process; wait until they have finished.' : ''),
    });
  }

  // BW itself reports an active streaming process here, which the open planning request is.
  if (info.planningMode) throw new Error(`Nothing was deleted. ${planningNote}`);

  let res: ManageResponse;
  try {
    res = await postManage(client, `${datastoreUrl(adsoName)}/deletedata`, { operation: 1, deleteArchive });
  } catch (err) {
    const message = (err as Error).message;
    // BW answered and refused: nothing is running.
    if (/^BW refused/.test(message) || /HTTP 4\d\d/.test(message)) throw err;
    throw new Error(
      `The connection ended before BW reported the result of emptying ${name}: ${message}\n` +
      `BW deletes in a background job that goes on without the connection and can take about a ` +
      `minute to start; until then the content looks unchanged. Do not repeat the deletion yet: ` +
      `wait at least two minutes, then call bw_delete_adso_data_all without confirm to see what ` +
      `is left.`,
    );
  }

  let after: AdsoContent;
  try {
    after = await readContent(adsoName, info);
  } catch (err) {
    return JSON.stringify({
      success: true,
      adso: name,
      mode: 'deletion',
      deleted: describeContent(before),
      messages: formatMessages(res.messages),
      note:
        `BW reported the deletion as finished, but reading the aDSO back failed: ` +
        `${(err as Error).message}. Call again without confirm to check that it is empty.`,
    });
  }

  const empty = isEmptied(after);
  return JSON.stringify({
    success: empty,
    adso: name,
    mode: 'deletion',
    deleted: describeContent(before),
    ...(empty ? {} : { remaining: describeContent(after) }),
    delete_archive: deleteArchive,
    messages: formatMessages(res.messages),
    note: empty
      ? (after.requests
          ? `${name} is empty: no rows and no requests are left.`
          : `No requests are left in ${name}; the rows could not be counted.`) + coldNote
      : 'BW reported the deletion as finished, but the aDSO is not empty. Something may have ' +
        'loaded into it in the meantime; check with bw_list_requests.',
  });
}
