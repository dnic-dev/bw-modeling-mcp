/**
 * BPC Business Process Flows: process templates and the workspaces of their activities, as the
 * BPC web client reads and writes them.
 *
 * A template is stored in two parts that are saved separately. The template itself (header,
 * identity dimensions, process owners, activities with their driving dimension) goes through the
 * InA repository service; the workspace of an activity (context bar and the actions a performer
 * is offered) goes through the persistence service and is referenced from the activity by its
 * resource id. Nothing spans the two, so a change writes the workspaces first and the template
 * after them.
 *
 * Both services answer HTTP 200 whatever happened, so every answer is judged by its body.
 *
 * This file holds the protocol, the builders that have no I/O, and the reads. The operations
 * that change a template are in bpf_write.ts.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

/** What the BPF tools need of the HTTP client; a stand-in with these members serves in tests. */
export interface BpfClient {
  language?: string;
  sapClient?: string;
  rawGet(url: string, headers: Record<string, string>): Promise<{ body: string }>;
  postRaw(path: string, body: string, contentType: string, extraHeaders?: Record<string, string>): Promise<string>;
  rawPut(url: string, body: string, headers: Record<string, string>): Promise<{ body: string }>;
  getCsrfToken(): Promise<string>;
}

const INA_PATH = '/sap/bw/ina/GetResponse';
const SUBREST_PATH = '/sap/bw/cs/subrest?conn_type=pak';
const JSON_TYPE = 'application/json;charset=UTF-8';

export const STATUS_LABELS: Record<string, string> = {
  A: 'released',
  I: 'earlier version',
  E: 'draft in editing',
  V: 'archived',
};

// ── Small helpers ────────────────────────────────────────────────────────────

const enc = encodeURIComponent;

export function upper(value: string): string {
  return value.trim().toUpperCase();
}

/** The value of a property whatever its capitalisation; the services do not agree on one. */
export function ci(obj: unknown, ...names: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const entries = Object.entries(obj as Json);
  for (const name of names) {
    const hit = entries.find(([k]) => k.toLowerCase() === name.toLowerCase());
    if (hit && hit[1] !== undefined) return hit[1];
  }
  return undefined;
}

export function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

function truthy(value: unknown): boolean {
  return value === true || value === 1 || /^(x|true|1)$/i.test(text(value).trim());
}

function excerpt(value: string, max = 300): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Every array of objects below a value for which the test holds on its first element. */
function findArrays(value: unknown, test: (first: Json) => boolean, out: Json[][] = []): Json[][] {
  if (Array.isArray(value)) {
    if (value.length > 0 && value[0] && typeof value[0] === 'object' && !Array.isArray(value[0]) && test(value[0])) {
      out.push(value as Json[]);
    }
    for (const v of value) findArrays(v, test, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) findArrays(v, test, out);
  }
  return out;
}

/** The rows of an answer whose list sits either directly in `Data` or one property below it. */
export function rowsOf(data: unknown): Json[] {
  if (Array.isArray(data)) return data.filter((r) => r && typeof r === 'object') as Json[];
  if (data && typeof data === 'object') {
    for (const v of Object.values(data as Json)) {
      if (Array.isArray(v) && v.every((r) => r && typeof r === 'object')) return v as Json[];
    }
  }
  return [];
}

function withLogon(client: BpfClient, path: string): string {
  const params: string[] = [];
  if (client.sapClient) params.push(`sap-client=${enc(client.sapClient)}`);
  if (client.language) params.push(`sap-language=${enc(client.language)}`);
  if (params.length === 0) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${params.join('&')}`;
}

// ── InA repository service ───────────────────────────────────────────────────

/**
 * The same value with the keys of every object in code point order.
 *
 * The server reads the request with a transformation that expects the elements in the order the
 * web client serialises them, which is sorted; anything else is refused as a malformed object,
 * even when only `Data` follows `What`.
 */
export function sortKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => sortKeys(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Json = {};
    for (const key of Object.keys(value as Json).sort()) out[key] = sortKeys((value as Json)[key]);
    return out as T;
  }
  return value;
}

export function templateKey(environment: string, templateId: string): string {
  return `${upper(environment)}//${upper(templateId)}`;
}

export function inaBody(environment: string, action: string, fields: Json = {}): string {
  return JSON.stringify({
    // `What` names the object kind: TMPL unless the caller passes INST or ACTY.
    Analytics: { Modeling: sortKeys({ What: 'TMPL', ...fields, Action: action, Appset_id: upper(environment) }) },
  });
}

export const DELETE_REPORT_HINT =
  'A released template cannot be deleted through this API. Only the report RSBPCB_DELETE_BPF_TMPL ' +
  '(transaction SE38, parameters environment and template) deletes it.';

export interface InaResult {
  data: unknown;
  messages: string[];
}

/**
 * Judge an answer of the repository service, which is HTTP 200 for failures too.
 *
 * A failure is either a bare `Messages` list or an `Error` with `ErrorDetails`. Unlocking and
 * deleting a draft answer with `Messages` and an `Error` on success as well, so an `Error` whose
 * code is 0 is a success and the message type says nothing.
 */
export function evaluateInaResponse(body: string, label: string): InaResult {
  let json: Json;
  try {
    json = JSON.parse(body) as Json;
  } catch {
    throw new Error(`${label}: the answer is not JSON: ${excerpt(body)}`);
  }
  if (!json || typeof json !== 'object') throw new Error(`${label}: unexpected answer: ${excerpt(body)}`);

  const messages = (Array.isArray(json.Messages) ? json.Messages : [])
    .map((m: unknown) => text(ci(m, 'Text')).trim())
    .filter(Boolean);
  const details = (Array.isArray(json.ErrorDetails) ? json.ErrorDetails : []) as Json[];
  const error = json.Error as Json | undefined | null;

  const fail = (): never => {
    const detailTexts = new Set(details.map((d) => text(ci(d, 'Message')).trim()));
    const parts = [
      ...details.map((d) => [text(ci(d, 'Code')), text(ci(d, 'Message')).trim()].filter(Boolean).join(': ')),
      ...messages.filter((m) => !detailTexts.has(m)),
    ].filter(Boolean);
    if (parts.length === 0 && error) parts.push(excerpt(JSON.stringify(error)));
    const hint = details.some((d) => text(ci(d, 'Code')) === 'RSBPCB_EXCEPTION754') ? ` ${DELETE_REPORT_HINT}` : '';
    throw new Error(`${label} failed: ${[...new Set(parts)].join('; ') || 'no message'}.${hint}`);
  };

  if (error !== undefined && error !== null) {
    if (Number(ci(error, 'Code')) === 0 && details.every((d) => !text(ci(d, 'Code')).trim())) return { data: json.Data, messages };
    return fail();
  }
  if (details.length > 0) return fail();
  if (json.Data === undefined && Array.isArray(json.Messages) && json.Messages.length > 0) return fail();
  return { data: json.Data, messages };
}

export async function ina(client: BpfClient, environment: string, action: string, fields: Json = {}): Promise<InaResult> {
  const kind = fields.What && fields.What !== 'TMPL' ? `${fields.What} ` : '';
  const label = `${kind}${fields.SubAction ? `${action}/${fields.SubAction}` : action}`;
  const answer = await client.postRaw(withLogon(client, INA_PATH), inaBody(environment, action, fields), JSON_TYPE, {
    Accept: 'application/json',
  });
  return evaluateInaResponse(answer, label);
}

// ── Template: versions, read, write form ─────────────────────────────────────

export interface VersionRow {
  version: string;
  status: string;
  lockUser: string;
  raw: Json;
}

export function versionRows(data: unknown): VersionRow[] {
  return rowsOf(data).map((raw) => ({
    version: text(ci(raw, 'TemplateVersion', 'Version', 'TmplVersion')).trim(),
    status: text(ci(raw, 'Status')).trim().toUpperCase(),
    lockUser: text(ci(raw, 'LockUser', 'LockedBy')).trim(),
    raw,
  }));
}

export function releasedVersion(rows: VersionRow[]): VersionRow | undefined {
  return rows.find((r) => r.status === 'A');
}

/** The draft: the version in editing, or the only state of a template that was never released. */
export function draftVersion(rows: VersionRow[]): VersionRow | undefined {
  const editing = rows.find((r) => r.status === 'E');
  if (editing) return editing;
  if (rows.length === 0 || releasedVersion(rows)) return undefined;
  return [...rows].sort((a, b) => b.version.localeCompare(a.version))[0];
}

export async function listVersions(client: BpfClient, environment: string, templateId: string): Promise<VersionRow[]> {
  const { data } = await ina(client, environment, 'get_version_list', {
    Id: templateKey(environment, templateId),
    IfSystemReport: false,
  });
  return versionRows(data);
}

function namedList(data: unknown, property: string, key: string): Json[] | undefined {
  const list = Array.isArray(data) ? data : ci(data, property);
  if (!Array.isArray(list)) return undefined;
  return list.map((entry) => (entry && typeof entry === 'object' ? (entry as Json) : { [key]: entry }));
}

/** One version of a template as the service returns it, with identity dimensions and owners. */
export async function readTemplate(client: BpfClient, environment: string, templateId: string, version: string): Promise<Json> {
  const id = templateKey(environment, templateId);
  const { data } = await ina(client, environment, 'get_version_info', { Id: id, Version: version });
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Template ${id} version ${version}: the answer carries no template.`);
  }
  const template = data as Json;
  if (!Array.isArray(template.IdentityDims)) {
    const answer = await ina(client, environment, 'get_version_identity_dim', { Id: id, Version: version });
    const dims = namedList(answer.data, 'IdentityDims', 'DimName');
    if (dims) template.IdentityDims = dims;
  }
  if (!Array.isArray(template.PeopleAssignments)) {
    const answer = await ina(client, environment, 'get_version_assignment', { Id: id, Version: version });
    const owners = namedList(answer.data, 'PeopleAssignments', 'UserTeamId');
    if (owners) template.PeopleAssignments = owners;
  }
  return template;
}

export function ordinalOf(activity: Json): number {
  const n = Number(activity.ActivityOrdinal);
  return Number.isFinite(n) ? n : 0;
}

export function sortedActivities(template: Json): Json[] {
  const list = Array.isArray(template.Activities) ? (template.Activities as Json[]) : [];
  return [...list].sort((a, b) => ordinalOf(a) - ordinalOf(b));
}

export function formatOrdinal(n: number): string {
  return String(n).padStart(5, '0');
}

export function drivingDimensions(activity: Json): string[] {
  return (Array.isArray(activity.DriverDims) ? (activity.DriverDims as Json[]) : [])
    .map((d) => text(d?.DriverDim?.DimName).trim())
    .filter(Boolean);
}

export function identityDimensions(template: Json): string[] {
  return (Array.isArray(template.IdentityDims) ? (template.IdentityDims as Json[]) : [])
    .map((d) => text(d?.DimName).trim())
    .filter(Boolean);
}

export function buildDriverDim(dimension: string, members: string[]): Json {
  return {
    AttributeMemberSets: [],
    DriverDim: { DimName: dimension },
    HierarchyMemberSets: members.map((member) => ({
      Formula: 'F',
      HierDateFrom: '0000-00-00',
      HierDateTo: '0000-00-00',
      HierKeyDate: '0000-00-00',
      HierName: '',
      HierVersion: '',
      InfoObject: '',
      Member: { MemberHierSID: '0', MemberName: member },
    })),
    IsCompounding: false,
    PerformerProperty: '',
    PerformerPropertyTeam: '',
    PerformerPropertyType: '',
    ReviewerProperty: '',
    ReviewerPropertyTeam: '',
    ReviewerPropertyType: '',
  };
}

function reduceMemberSet(set: Json): Json {
  return {
    Formula: text(set.Formula) || 'F',
    HierDateFrom: text(set.HierDateFrom) || '0000-00-00',
    HierDateTo: text(set.HierDateTo) || '0000-00-00',
    HierKeyDate: text(set.HierKeyDate) || '0000-00-00',
    HierName: text(set.HierName),
    HierVersion: text(set.HierVersion),
    InfoObject: text(set.InfoObject),
    Member: {
      MemberHierSID: text(set.Member?.MemberHierSID) || '0',
      MemberName: text(set.Member?.MemberName),
    },
  };
}

function reduceDriverDim(dim: Json): Json {
  return {
    AttributeMemberSets: Array.isArray(dim.AttributeMemberSets) ? dim.AttributeMemberSets : [],
    DriverDim: { DimName: text(dim.DriverDim?.DimName) },
    HierarchyMemberSets: (Array.isArray(dim.HierarchyMemberSets) ? (dim.HierarchyMemberSets as Json[]) : []).map(reduceMemberSet),
    IsCompounding: dim.IsCompounding === true,
    PerformerProperty: text(dim.PerformerProperty),
    PerformerPropertyTeam: text(dim.PerformerPropertyTeam),
    PerformerPropertyType: text(dim.PerformerPropertyType),
    ReviewerProperty: text(dim.ReviewerProperty),
    ReviewerPropertyTeam: text(dim.ReviewerPropertyTeam),
    ReviewerPropertyType: text(dim.ReviewerPropertyType),
  };
}

function reduceActivity(activity: Json): Json {
  const out: Json = {
    ActivityInstruction: text(activity.ActivityInstruction),
    ActivityMaps: Array.isArray(activity.ActivityMaps) ? activity.ActivityMaps : [],
    ActivityName: text(activity.ActivityName),
    ActivityOrdinal: text(activity.ActivityOrdinal),
    ActivityRoles: (Array.isArray(activity.ActivityRoles) ? (activity.ActivityRoles as Json[]) : []).map((r) => ({
      HumanRole: text(r.HumanRole),
      ResourceId: text(r.ResourceId),
    })),
    AllowReopen: activity.AllowReopen === true,
    DriverDims: (Array.isArray(activity.DriverDims) ? (activity.DriverDims as Json[]) : []).map(reduceDriverDim),
    OpenCriteria: text(activity.OpenCriteria),
    OwnerDeadlineActionD: text(activity.OwnerDeadlineActionD),
    RequireReview: activity.RequireReview === true,
    ReviewerDeadlineActionD: text(activity.ReviewerDeadlineActionD),
  };
  // A new activity carries no id; the server assigns one.
  if (text(activity.ActivityId).trim()) out.ActivityId = text(activity.ActivityId);
  return out;
}

/**
 * The form of a template the service accepts in `Data`.
 *
 * What a read returns cannot be sent back: fields the web client does not send (authorisations,
 * change time, driver id, dimension and member texts) make the server refuse the request. Only
 * the fields the web client sends are kept, and the keys are sorted.
 */
export function reduceTemplate(template: Json): Json {
  if (!Array.isArray(template.IdentityDims) || !Array.isArray(template.PeopleAssignments)) {
    throw new Error(
      'The identity dimensions or the process owners of the template could not be read, so nothing was saved: ' +
        'a save without them would remove them.',
    );
  }
  return sortKeys({
    Activities: (Array.isArray(template.Activities) ? (template.Activities as Json[]) : []).map(reduceActivity),
    CheckCurrentStepOnly: template.CheckCurrentStepOnly !== false,
    Description: text(template.Description),
    IdentityDims: (template.IdentityDims as Json[]).map((d) => ({ DimName: text(d.DimName) })),
    OnlyPOReopen: template.OnlyPOReopen === true,
    PeopleAssignments: (template.PeopleAssignments as Json[]).map((p) => ({
      IsTeam: p.IsTeam === true,
      UserTeamId: text(p.UserTeamId),
    })),
  });
}

// ── Workspace: persistence service ───────────────────────────────────────────

function workspacePath(environment: string, action: string, resourceId?: string): string {
  const id = resourceId ? `/${enc(resourceId)}` : '';
  return `/sap/bw/cs/ps/${enc(upper(environment))}${id}?conn_type=pak&action=${action}`;
}

function evaluateWorkspaceResponse(body: string, label: string): Json {
  if (!body.trim()) return {};
  let json: Json;
  try {
    json = JSON.parse(body) as Json;
  } catch {
    throw new Error(`${label}: the answer is not JSON: ${excerpt(body)}`);
  }
  if (!json || typeof json !== 'object') return {};
  const error = json.Error ?? json.error ?? json.exception;
  const failed =
    (error !== undefined && error !== null && error !== '' && Number(ci(error, 'Code')) !== 0) ||
    (Array.isArray(json.ErrorDetails) && json.ErrorDetails.length > 0) ||
    (json.resource === undefined && json.resourceId === undefined && Array.isArray(json.Messages) && json.Messages.length > 0);
  if (failed) throw new Error(`${label} failed: ${excerpt(body)}`);
  return json;
}

export async function readWorkspace(client: BpfClient, environment: string, resourceId: string): Promise<Json> {
  const label = `Workspace ${resourceId} get_details`;
  const { body } = await client.rawGet(withLogon(client, workspacePath(environment, 'get_details', resourceId)), {
    Accept: 'application/json',
  });
  const json = evaluateWorkspaceResponse(body, label);
  if (!json.resource || typeof json.resource !== 'object') throw new Error(`${label}: the answer carries no resource: ${excerpt(body)}`);
  return json.resource as Json;
}

/** Save a workspace that was read before: the whole resource goes back, with the counter it was read with. */
export async function updateWorkspace(client: BpfClient, environment: string, resourceId: string, resource: Json): Promise<void> {
  const answer = await client.postRaw(
    withLogon(client, workspacePath(environment, 'update_details', resourceId)),
    JSON.stringify({ resource }),
    JSON_TYPE,
    { Accept: 'application/json' },
  );
  evaluateWorkspaceResponse(answer, `Workspace ${resourceId} update_details`);
}

function findResourceId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const direct = ci(value, 'resourceId');
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  for (const v of Object.values(value as Json)) {
    const nested = findResourceId(v);
    if (nested) return nested;
  }
  return undefined;
}

/** Create a workspace and return the id the server gave it. */
export async function createWorkspace(client: BpfClient, environment: string, resource: Json): Promise<string> {
  const { body } = await client.rawPut(withLogon(client, workspacePath(environment, 'create')), JSON.stringify({ resource }), {
    'Content-Type': JSON_TYPE,
    Accept: 'application/json',
    'X-CSRF-Token': await client.getCsrfToken(),
  });
  const json = evaluateWorkspaceResponse(body, 'Workspace create');
  const id = findResourceId(json);
  if (!id) throw new Error(`Workspace create: the answer names no resource id, so the activity cannot refer to it: ${excerpt(body)}`);
  return id;
}

interface Level {
  value: Json;
  wasString: boolean;
}

function level(value: unknown, what: string): Level {
  if (typeof value === 'string') {
    if (!value.trim()) return { value: {}, wasString: true };
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { value: parsed as Json, wasString: true };
    } catch {
      // Reported below.
    }
    throw new Error(`The ${what} of the workspace is not a JSON object.`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return { value: value as Json, wasString: false };
  return { value: {}, wasString: true };
}

const unlevel = (l: Level): unknown => (l.wasString ? JSON.stringify(l.value) : l.value);

export function actionOrdinal(action: Json): number {
  const n = Number(action.ORDINAL);
  return Number.isFinite(n) ? n : 0;
}

interface OpenWorkspace {
  body: Level;
  payload: Level;
  views: Json[];
  viewIndex: number;
  viewBody?: Level;
  viewPayload?: Level;
  actions: Json[];
}

function openWorkspace(resource: Json): OpenWorkspace {
  const body = level(resource.body, 'body');
  const payload = level(body.value.payload, 'payload');
  const views = Array.isArray(payload.value.views) ? (payload.value.views as Json[]) : [];
  const viewIndex = views.findIndex((v) => v?.viewType === 'HYPERLINK');
  if (viewIndex < 0) return { body, payload, views, viewIndex, actions: [] };
  const viewBody = level(views[viewIndex].body, 'view body');
  const viewPayload = level(viewBody.value.payload, 'view payload');
  const actions = Array.isArray(viewPayload.value.ACTIONS) ? (viewPayload.value.ACTIONS as Json[]) : [];
  return { body, payload, views, viewIndex, viewBody, viewPayload, actions };
}

/**
 * The actions of a workspace, in their order.
 *
 * They sit three levels down, and the two inner levels are JSON carried as strings: the payload
 * of the resource body holds the views, and the payload of the task view holds the actions.
 */
export function workspaceActions(resource: Json): Json[] {
  return [...openWorkspace(resource).actions].sort((a, b) => actionOrdinal(a) - actionOrdinal(b));
}

/** The dimensions of the context bar of a workspace. */
export function workspaceContextItems(resource: Json): Json[] {
  const context = level(resource.body, 'body').value.context;
  return Array.isArray(context?.itemList) ? (context.itemList as Json[]) : [];
}

/** A copy of the workspace with these actions, every level packed again the way it was read. */
export function withWorkspaceActions(resource: Json, actions: Json[]): Json {
  const copy = structuredClone(resource);
  const open = openWorkspace(copy);
  if (open.viewIndex < 0 || !open.viewBody || !open.viewPayload) {
    throw new Error('The workspace has no task view (viewType HYPERLINK) that could hold actions.');
  }
  open.viewPayload.value.ACTIONS = actions;
  open.viewBody.value.payload = unlevel(open.viewPayload);
  open.views[open.viewIndex] = { ...open.views[open.viewIndex], body: unlevel(open.viewBody) };
  open.payload.value.views = open.views;
  open.body.value.payload = unlevel(open.payload);
  copy.body = unlevel(open.body);
  return copy;
}

/** The actions numbered 1..n in the order given, as the ordinal the service stores. */
export function renumberActions(actions: Json[]): Json[] {
  return actions.map((a, i) => ({ ...a, ORDINAL: String(i + 1) }));
}

function replaceContextItems(resource: Json, items: Json[]): void {
  const body = level(resource.body, 'body');
  body.value.context = { ...(body.value.context ?? {}), itemList: items };
  resource.body = unlevel(body);
}

function renameViews(resource: Json): void {
  const open = openWorkspace(resource);
  open.views = open.views.map((v) => ({ ...v, viewId: '' }));
  open.payload.value.views = open.views;
  open.body.value.payload = unlevel(open.payload);
  resource.body = unlevel(open.body);
}

export interface WorkspacePattern {
  resource: Json;
  /** The activity the pattern workspace belongs to. */
  activityName: string;
  drivingDimension?: string;
}

/** The context bar entries for these dimensions, each taken from an entry an existing workspace has. */
export function buildContextItems(pool: Json[], dimensions: string[], renameFrom?: string): { items: Json[]; notes: string[] } {
  const notes: string[] = [];
  const items: Json[] = [];
  for (const dimension of dimensions) {
    const same = pool.find((item) => upper(text(item.dimension)) === upper(dimension));
    if (same) {
      items.push(structuredClone(same));
      continue;
    }
    const base = renameFrom ? pool.find((item) => upper(text(item.dimension)) === upper(renameFrom)) : undefined;
    if (!base || !renameFrom) {
      throw new Error(
        `No existing workspace has a context bar entry for dimension ${dimension}, and its content cannot be built ` +
          'without one. Name a pattern activity whose workspace shows that dimension (pattern_template_id, pattern_activity).',
      );
    }
    items.push(JSON.parse(JSON.stringify(base).split(renameFrom).join(dimension)) as Json);
    notes.push(
      `The context bar entry for ${dimension} was derived from the entry for ${renameFrom} of an existing workspace by ` +
        'exchanging the dimension name. Check it in the web client.',
    );
  }
  return { items, notes };
}

/** A copy of the workspace with this context bar. */
export function withContextItems(resource: Json, items: Json[]): Json {
  const copy = structuredClone(resource);
  replaceContextItems(copy, items);
  return copy;
}

/**
 * A new workspace for an activity, built after a workspace that exists.
 *
 * The entries of the context bar are opaque to this server (each carries its member selection
 * as a JSON string), so every dimension takes the entry an existing workspace has for it. A
 * driving dimension no pattern has an entry for takes the entry of the pattern's own driving
 * dimension with the name exchanged, and the result says so.
 */
export function workspaceFromPattern(
  pattern: WorkspacePattern,
  others: Json[],
  activityName: string,
  dimensions: string[],
): { resource: Json; notes: string[] } {
  const pool = [pattern.resource, ...others].flatMap((r) => workspaceContextItems(r));
  const { items, notes } = buildContextItems(pool, dimensions, pattern.drivingDimension);

  const resource = withWorkspaceActions(pattern.resource, []);
  delete resource.resourceId;
  if ('updateCounter' in resource) resource.updateCounter = typeof resource.updateCounter === 'number' ? 0 : '0';
  const oldName = text(resource.name);
  if (pattern.activityName && oldName.startsWith(pattern.activityName)) {
    resource.name = `${activityName}${oldName.slice(pattern.activityName.length)}`;
  } else {
    const suffix = oldName.includes('-') ? oldName.slice(oldName.lastIndexOf('-') + 1) : 'Bearbeiter';
    resource.name = `${activityName}-${suffix}`;
  }
  replaceContextItems(resource, items);
  renameViews(resource);
  return { resource, notes };
}

// ── Actions ──────────────────────────────────────────────────────────────────

export type ActionType = 'open_workbook' | 'open_query' | 'open_web_application' | 'open_url';

export const ACTION_TYPES: Record<ActionType, { TASK_ID: string; TASK_NAME: string; GROUP_ID: string }> = {
  open_query: { TASK_ID: 'A1301', TASK_NAME: 'AO_OPEN_QUERY', GROUP_ID: 'P03' },
  open_workbook: { TASK_ID: 'A1303', TASK_NAME: 'AO_OPEN_WORKBOOK', GROUP_ID: 'P03' },
  open_url: { TASK_ID: 'A1501', TASK_NAME: 'OPEN_URL', GROUP_ID: 'P05' },
  open_web_application: { TASK_ID: 'A1502', TASK_NAME: 'OPEN_WEB_APPLICATION', GROUP_ID: 'P05' },
};

export function actionTypeOf(action: Json): ActionType | undefined {
  const task = text(action.TASK_NAME);
  return (Object.keys(ACTION_TYPES) as ActionType[]).find((t) => ACTION_TYPES[t].TASK_NAME === task);
}

export interface Property {
  PROPERTY_NAME: string;
  PROPERTY_VALUE: string;
}

export function actionProperties(action: Json): Property[] {
  const list = action?.BODY?.T_PROPERTY;
  return Array.isArray(list)
    ? (list as Json[]).map((p) => ({ PROPERTY_NAME: text(p.PROPERTY_NAME), PROPERTY_VALUE: text(p.PROPERTY_VALUE) }))
    : [];
}

/** A new action. The server assigns the id on save, so it is left empty. */
export function buildAction(type: ActionType, name: string, description: string, properties: Property[], environment: string): Json {
  const kind = ACTION_TYPES[type];
  return {
    ACTION_ID: '',
    TASK_ID: kind.TASK_ID,
    TASK_NAME: kind.TASK_NAME,
    GROUP_ID: kind.GROUP_ID,
    ORDINAL: '',
    NAME: name,
    DESCRIPTION: description,
    BODY: {
      T_TEXT: [],
      T_PROPERTY: properties,
      // Workbook and query actions name the environment here; external resources leave it empty.
      S_CONTEXT: { DATASOURCE_TYPE: '', DATASOURCE: kind.GROUP_ID === 'P03' ? upper(environment) : '', T_ITEM_LIST: [] },
      RELATED_ACTIONS: [],
    },
  };
}

// ── Variables of a workbook or query ─────────────────────────────────────────

export interface ReportVariable {
  name: string;
  text: string;
  type: string;
  selection: string;
  referenceCharacteristic: string;
  mandatory: boolean;
}

export interface ReportVariableGroup {
  groupId: string;
  query: string;
  variables: ReportVariable[];
}

/** The data sources of a workbook (or the one of a query) with their variables. */
export function parseReportVariables(json: unknown): ReportVariableGroup[] {
  const sources = findArrays(json, (first) => Array.isArray(ci(first, 'VARIABLE'))).flat();
  return sources.map((source) => ({
    groupId: text(ci(source, 'group_id')),
    query: text(ci(source, 'query_techname')),
    variables: ((ci(source, 'VARIABLE') as Json[]) ?? []).map((v) => ({
      name: text(ci(v, 'name')),
      text: text(ci(v, 'text')),
      type: text(ci(v, 'vartyp')),
      selection: text(ci(v, 'vparsel')),
      referenceCharacteristic: text(ci(v, 'reference_char')),
      mandatory: truthy(ci(v, 'mandatory')),
    })),
  }));
}

export async function readReportVariables(client: BpfClient, objectName: string, kind: 'workbook' | 'query'): Promise<{ groups: ReportVariableGroup[]; raw: string }> {
  const path = `${SUBREST_PATH}&subrest=aoreport&action=get_variables&object_name=${enc(upper(objectName))}&type=${kind === 'query' ? '01' : '00'}`;
  const { body } = await client.rawGet(withLogon(client, path), { Accept: 'application/json' });
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error(`Variables of ${upper(objectName)}: the answer is not JSON: ${excerpt(body)}`);
  }
  return { groups: parseReportVariables(json), raw: body };
}

export interface FixedValue {
  internal: string;
  external?: string;
  display?: string;
  compoundings?: Array<{ infoobject: string; internal: string; external?: string }>;
}

export interface VariableAssignment {
  name: string;
  source?: string;
  values?: FixedValue[];
}

const FORMAT_VERSION = 'SP07';

const emptyAttributeValue = (): Json => ({ attributeName: '', sign: '', operator: '', low: '', high: '' });

function variableValue(infoObject: string, useContext: boolean, attributeValue: Json): Json {
  return {
    version: FORMAT_VERSION,
    infoObjName: infoObject,
    infoObjDisplayName: '',
    useContext,
    hierarchyInfo: { hierarchyName: '', hierarchyDisplayName: '', hierarchyVersion: '', dateFrom: '', dateTo: '', keyDate: '' },
    attributeValue,
  };
}

/** One member as a fixed value. A compounded value passes its composed internal name and its parts. */
export function buildMember(infoObject: string, value: FixedValue): Json {
  return {
    version: FORMAT_VERSION,
    internalName: value.internal,
    externalName: value.external ?? value.internal,
    uniqueName: value.internal,
    displayName: value.display ?? value.external ?? value.internal,
    infoObjName: infoObject,
    isParent: false,
    isLink: false,
    compoundings: (value.compoundings ?? []).map((c) => ({
      infoObjName: c.infoobject,
      internalName: c.internal,
      externalName: c.external ?? c.internal,
      uniqueName: '',
    })),
  };
}

export type VariableSource = { kind: 'context' } | { kind: 'fixed'; values: FixedValue[] } | { kind: 'none' };

export function buildVariableEntry(variable: ReportVariable, source: VariableSource): Json {
  const iobj = variable.referenceCharacteristic;
  const values =
    source.kind === 'context'
      ? [variableValue(iobj, true, emptyAttributeValue())]
      : source.kind === 'fixed'
        ? source.values.map((v) =>
            variableValue(iobj, false, { attributeName: 'id', sign: 'include', operator: 'equal', low: buildMember(iobj, v), high: '' }),
          )
        : [variableValue(iobj, false, emptyAttributeValue())];
  return {
    version: FORMAT_VERSION,
    name: variable.name,
    displayName: variable.text,
    variableType: variable.type,
    variableSelectionType: variable.selection,
    infoObjName: iobj,
    isMandatory: variable.mandatory,
    supportsValueHelp: true,
    values,
  };
}

export type Prefill =
  | { kind: 'context' }
  | { kind: 'fixed'; values: string[] }
  | { kind: 'none' };

function describeLow(attributeValue: Json): string {
  const low = attributeValue.low;
  const name = (m: unknown): string => {
    if (m && typeof m === 'object') {
      const internal = text(ci(m, 'internalName', 'name', 'uniqueName'));
      const shown = text(ci(m, 'displayName'));
      return shown && shown !== internal ? `${internal} (${shown})` : internal;
    }
    return text(m);
  };
  const operator = text(attributeValue.operator);
  const sign = text(attributeValue.sign);
  const high = attributeValue.high;
  let out = name(low);
  if (high !== '' && high !== undefined && high !== null) out += ` … ${name(high)}`;
  if (operator && operator !== 'equal') out = `${operator} ${out}`;
  if (sign && sign !== 'include') out = `${sign} ${out}`;
  return out;
}

/** How a stored variable entry is prefilled. Neither context nor a value means the workbook asks. */
export function prefillOf(entry: Json): Prefill {
  const values = Array.isArray(entry?.values) ? (entry.values as Json[]) : [];
  if (values.some((v) => v?.useContext === true)) return { kind: 'context' };
  const fixed = values.filter((v) => {
    const low = v?.attributeValue?.low;
    return low !== undefined && low !== null && low !== '';
  });
  if (fixed.length > 0) return { kind: 'fixed', values: fixed.map((v) => describeLow(v.attributeValue as Json)) };
  return { kind: 'none' };
}

export interface StoredGroup {
  groupId: string;
  groupName: string;
  /** The property of the group object that holds the variable entries. */
  arrayKey: string;
  variables: Json[];
  raw: Json;
}

/** The variable groups stored on a workbook or query action. */
export function storedGroups(properties: Property[]): StoredGroup[] {
  const groups: StoredGroup[] = [];
  for (const p of properties) {
    if (!p.PROPERTY_NAME.trim().startsWith('{')) continue;
    let name: Json;
    let value: Json;
    try {
      name = JSON.parse(p.PROPERTY_NAME) as Json;
      value = JSON.parse(p.PROPERTY_VALUE) as Json;
    } catch {
      continue;
    }
    if (!name || typeof name !== 'object' || !('groupId' in name) || !value || typeof value !== 'object') continue;
    const arrayKey = Object.keys(value).find(
      (k) => Array.isArray(value[k]) && (value[k] as unknown[]).every((e) => e && typeof e === 'object' && 'name' in (e as Json)),
    );
    if (!arrayKey) continue;
    groups.push({
      groupId: text(name.groupId),
      groupName: text(value.groupName),
      arrayKey,
      variables: value[arrayKey] as Json[],
      raw: value,
    });
  }
  return groups;
}

export interface GroupShape {
  arrayKey: string;
  /** Fields of a group besides its id, name and entries, taken over from a stored group. */
  extra: Json;
  mergedName?: string;
  /** True when no stored group was at hand and the documented field names were used. */
  assumed: boolean;
}

export const MERGED_GROUP_NAME = 'Zusammengeführte Variablen';

export function groupShapeFrom(groups: StoredGroup[]): GroupShape {
  const pattern = groups[0];
  if (!pattern) return { arrayKey: 'variables', extra: {}, assumed: true };
  const extra: Json = {};
  for (const [k, v] of Object.entries(pattern.raw)) {
    if (k !== 'groupId' && k !== 'groupName' && k !== pattern.arrayKey) extra[k] = v;
  }
  return { arrayKey: pattern.arrayKey, extra, mergedName: groups.find((g) => g.groupId === '')?.groupName || undefined, assumed: false };
}

function groupProperty(groupId: string, groupName: string, entries: Json[], shape: GroupShape): Property {
  return {
    PROPERTY_NAME: JSON.stringify({ groupId }),
    PROPERTY_VALUE: JSON.stringify({ ...shape.extra, groupId, groupName, [shape.arrayKey]: entries }),
  };
}

export interface ReportPropertiesInput {
  objectName: string;
  merge: boolean;
  groups: ReportVariableGroup[];
  assignments: VariableAssignment[];
  /** Identity dimensions and the driving dimension of the activity, upper case. */
  contextDimensions: Set<string>;
  shape: GroupShape;
  /** Entries stored on the action so far, by variable name: a variable not named keeps its entry. */
  existing?: Map<string, Json>;
}

export interface NotPrefilled {
  name: string;
  mandatory: boolean;
}

/**
 * The properties of a workbook or query action: the object name, one property per variable
 * group, and the merge switch, in that order.
 */
export function buildReportProperties(input: ReportPropertiesInput): { properties: Property[]; notPrefilled: NotPrefilled[] } {
  const known = new Map<string, ReportVariable>();
  for (const g of input.groups) for (const v of g.variables) if (!known.has(upper(v.name))) known.set(upper(v.name), v);

  const assignments = new Map<string, VariableAssignment>();
  for (const a of input.assignments) {
    const key = upper(a.name);
    if (!known.has(key)) {
      throw new Error(
        `${upper(input.objectName)} has no variable ${a.name}. Its variables are: ${[...known.values()].map((v) => v.name).join(', ') || 'none'}.`,
      );
    }
    assignments.set(key, a);
  }

  const notPrefilled: NotPrefilled[] = [];
  const noted = new Set<string>();
  const note = (v: ReportVariable): void => {
    if (noted.has(upper(v.name))) return;
    noted.add(upper(v.name));
    notPrefilled.push({ name: v.name, mandatory: v.mandatory });
  };

  const entryFor = (v: ReportVariable): Json => {
    const a = assignments.get(upper(v.name));
    if (a?.source !== undefined) {
      if (a.source !== 'context') throw new Error(`Variable ${v.name}: source must be "context"; a fixed value is passed in values.`);
      if (a.values?.length) throw new Error(`Variable ${v.name}: pass either source "context" or values, not both.`);
      const ref = upper(v.referenceCharacteristic);
      if (!ref || !input.contextDimensions.has(ref)) {
        throw new Error(
          `Variable ${v.name} cannot be filled from the context: its reference characteristic ` +
            `${v.referenceCharacteristic || '(none)'} is neither an identity dimension of the template nor the driving ` +
            `dimension of the activity (${[...input.contextDimensions].join(', ') || 'none'}). The workspace context only ` +
            'carries those dimensions, so the variable would stay empty. Pass a fixed value instead, or add the dimension.',
        );
      }
      return buildVariableEntry(v, { kind: 'context' });
    }
    if (a) {
      if (!a.values?.length) throw new Error(`Variable ${v.name}: pass source "context" or at least one value.`);
      return buildVariableEntry(v, { kind: 'fixed', values: a.values });
    }
    const kept = input.existing?.get(upper(v.name));
    if (kept) {
      if (prefillOf(kept).kind === 'none') note(v);
      return kept;
    }
    note(v);
    return buildVariableEntry(v, { kind: 'none' });
  };

  const properties: Property[] = [{ PROPERTY_NAME: 'name', PROPERTY_VALUE: upper(input.objectName) }];
  if (input.merge) {
    const entries = [...known.values()].map(entryFor);
    properties.push(groupProperty('', input.shape.mergedName ?? MERGED_GROUP_NAME, entries, input.shape));
  } else {
    for (const g of input.groups) properties.push(groupProperty(g.groupId, g.query, g.variables.map(entryFor), input.shape));
  }
  properties.push({ PROPERTY_NAME: 'merge', PROPERTY_VALUE: input.merge ? 'true' : 'false' });
  return { properties, notPrefilled };
}

// ── Web applications ─────────────────────────────────────────────────────────

export interface WebParameter {
  name: string;
  referenceType: string;
  referenceValue: string;
}

export interface WebAssignment {
  name: string;
  source?: string;
  value?: string;
  member?: Json;
}

export const CONTEXT_MARKER = '###';

const MEMBER_KEYS = ['dimensionName', 'iobjnm', 'name', 'uniqueName', 'extId', 'displayName', 'noCompoundedValue', 'compounding'];

function aliasOf(entry: Json): string {
  const key = Object.keys(entry).find((k) => /alias/i.test(k) && typeof entry[k] === 'string');
  return key ? text(entry[key]) : '';
}

/** The registered web applications: the entries a web application action can point at. */
export function parseWebApplications(json: unknown): Json[] {
  return findArrays(json, (first) => ci(first, 'role') !== undefined && ci(first, 'instance') !== undefined)[0] ?? [];
}

export function findWebApplication(entries: Json[], want: { role?: string; instance?: string; alias?: string }): Json {
  const same = (a: unknown, b?: string): boolean => b === undefined || upper(text(a)) === upper(b);
  const hits = entries.filter(
    (e) => same(ci(e, 'role'), want.role) && same(ci(e, 'instance'), want.instance) && (want.alias === undefined || upper(aliasOf(e)) === upper(want.alias)),
  );
  const asked = [want.role && `role ${want.role}`, want.instance && `instance ${want.instance}`, want.alias && `alias ${want.alias}`]
    .filter(Boolean)
    .join(', ');
  const listed = (list: Json[]): string =>
    list.map((e) => `${text(ci(e, 'role'))}/${text(ci(e, 'instance'))}${aliasOf(e) ? ` (alias ${aliasOf(e)})` : ''}`).join('; ') || 'none';
  if (hits.length === 0) {
    throw new Error(
      `No registered web application matches ${asked || 'the request'}. Registered: ${listed(entries)}. ` +
        'An application is offered only once its launchpad role is registered for BPC in this system.',
    );
  }
  if (hits.length > 1) throw new Error(`${asked} matches several registered web applications: ${listed(hits)}. Name role, instance and alias.`);
  return hits[0];
}

export function parseWebParameters(json: unknown): WebParameter[] {
  const direct = ci(json, 'params');
  const list = Array.isArray(direct) ? (direct as Json[]) : (findArrays(json, (first) => ci(first, 'paramName') !== undefined)[0] ?? []);
  return list.map((p) => ({
    name: text(ci(p, 'paramName')),
    referenceType: text(ci(p, 'refType')),
    referenceValue: text(ci(p, 'refValue')),
  }));
}

const hasReference = (p: WebParameter): boolean => upper(p.referenceType) === 'INFOOBJECT' && p.referenceValue.trim() !== '';

export function webPropertyName(p: WebParameter): string {
  return hasReference(p) ? `${p.name}.${p.referenceValue}` : p.name;
}

async function subrestJson(client: BpfClient, query: string, label: string): Promise<{ json: unknown; raw: string }> {
  const { body } = await client.rawGet(withLogon(client, `${SUBREST_PATH}&subrest=web_application&${query}`), { Accept: 'application/json' });
  try {
    return { json: JSON.parse(body), raw: body };
  } catch {
    throw new Error(`${label}: the answer is not JSON: ${excerpt(body)}`);
  }
}

export async function readWebApplications(client: BpfClient): Promise<{ entries: Json[]; raw: string }> {
  const { json, raw } = await subrestJson(client, 'action=get_sem_alias', 'Registered web applications');
  return { entries: parseWebApplications(json), raw };
}

export async function readWebParameters(client: BpfClient, entry: Json): Promise<{ parameters: WebParameter[]; raw: string }> {
  const query =
    `action=get_alias_params&role=${enc(text(ci(entry, 'role')))}&instance=${enc(text(ci(entry, 'instance')))}` +
    `&contentKey=${enc(text(ci(entry, 'contentKey')))}`;
  const { json, raw } = await subrestJson(client, query, 'Parameters of the web application');
  return { parameters: parseWebParameters(json), raw };
}

/**
 * The properties of a web application action: the registered entry as `linkId`, then one
 * property per parameter that is given something. A parameter that refers to an InfoObject is
 * named `<parameter>.<InfoObject>` and takes the context marker or a member; one without a
 * reference takes a text.
 */
export function buildWebApplicationProperties(
  entry: Json,
  parameters: WebParameter[],
  assignments: WebAssignment[],
  contextDimensions: Set<string>,
  existing: Map<string, string> = new Map(),
): { properties: Property[]; notPrefilled: string[] } {
  const byName = new Map(parameters.map((p) => [upper(p.name), p]));
  for (const a of assignments) {
    if (!byName.has(upper(a.name))) {
      throw new Error(`The web application has no parameter ${a.name}. Its parameters are: ${parameters.map((p) => p.name).join(', ') || 'none'}.`);
    }
  }
  const given = new Map(assignments.map((a) => [upper(a.name), a]));
  const properties: Property[] = [{ PROPERTY_NAME: 'linkId', PROPERTY_VALUE: JSON.stringify(entry) }];
  const notPrefilled: string[] = [];

  for (const p of parameters) {
    const a = given.get(upper(p.name));
    if (!a) {
      // A parameter that is not named keeps what the action stores for it.
      const kept = existing.get(webPropertyName(p));
      if (kept !== undefined && kept.trim() !== '') properties.push({ PROPERTY_NAME: webPropertyName(p), PROPERTY_VALUE: kept });
      else notPrefilled.push(p.name);
      continue;
    }
    const set = [a.source !== undefined, a.value !== undefined, a.member !== undefined].filter(Boolean).length;
    if (set !== 1) throw new Error(`Parameter ${p.name}: pass exactly one of source "context", value or member.`);
    let value: string;
    if (a.source !== undefined) {
      if (a.source !== 'context') throw new Error(`Parameter ${p.name}: source must be "context".`);
      if (!hasReference(p)) {
        throw new Error(`Parameter ${p.name} refers to no InfoObject, so the workspace context has nothing to fill it with. Pass a value.`);
      }
      if (!contextDimensions.has(upper(p.referenceValue))) {
        throw new Error(
          `Parameter ${p.name} cannot be filled from the context: ${p.referenceValue} is neither an identity dimension of the ` +
            `template nor the driving dimension of the activity (${[...contextDimensions].join(', ') || 'none'}). Pass a member instead.`,
        );
      }
      value = CONTEXT_MARKER;
    } else if (a.member !== undefined) {
      if (!hasReference(p)) throw new Error(`Parameter ${p.name} refers to no InfoObject and takes a text: pass value, not member.`);
      const missing = MEMBER_KEYS.filter((k) => !(k in (a.member as Json)));
      if (missing.length > 0) {
        throw new Error(`Parameter ${p.name}: the member lacks ${missing.join(', ')}. A member is the object the value help returns, with at least ${MEMBER_KEYS.join(', ')}.`);
      }
      value = JSON.stringify(a.member);
    } else {
      if (hasReference(p)) {
        throw new Error(`Parameter ${p.name} refers to InfoObject ${p.referenceValue}: pass source "context" or a member, not a text.`);
      }
      value = text(a.value);
    }
    properties.push({ PROPERTY_NAME: webPropertyName(p), PROPERTY_VALUE: value });
  }
  return { properties, notPrefilled };
}

// ── Text output ──────────────────────────────────────────────────────────────

export interface ActionDescription {
  lines: string[];
  /** One entry per variable or parameter that is given neither the context nor a value. */
  notPrefilled: string[];
}

const TYPE_TITLES: Record<string, string> = {
  AO_OPEN_WORKBOOK: 'Open workbook',
  AO_OPEN_QUERY: 'Open query',
  OPEN_WEB_APPLICATION: 'Open web application',
  OPEN_URL: 'Open URL',
  WORKSTATUS_SET: 'Set work status',
};

/** One action resolved: what it opens and where each variable or parameter gets its value from. */
export function describeAction(action: Json): ActionDescription {
  const task = text(action.TASK_NAME);
  const properties = actionProperties(action);
  const value = (name: string): string => properties.find((p) => p.PROPERTY_NAME === name)?.PROPERTY_VALUE ?? '';
  const title = `${TYPE_TITLES[task] ?? task} "${text(action.NAME)}"`;
  const lines: string[] = [];
  const notPrefilled: string[] = [];

  if (task === 'AO_OPEN_WORKBOOK' || task === 'AO_OPEN_QUERY') {
    lines.push(`${title} → ${value('name') || '(no object)'} (merge variables: ${value('merge') || 'not set'})`);
    const groups = storedGroups(properties);
    for (const g of groups) {
      if (groups.length > 1 || g.groupId) lines.push(`  Group ${g.groupId || '(merged)'}${g.groupName ? ` — ${g.groupName}` : ''}`);
      for (const v of g.variables) {
        const prefill = prefillOf(v);
        const facts = [text(v.infoObjName), v.isMandatory === true ? 'mandatory' : ''].filter(Boolean).join(', ');
        const label = `${text(v.name)}${facts ? ` [${facts}]` : ''}`;
        if (prefill.kind === 'context') lines.push(`    ${label}: from context`);
        else if (prefill.kind === 'fixed') lines.push(`    ${label}: fixed value ${prefill.values.join(', ')}`);
        else {
          lines.push(`    ${label}: NOT PREFILLED — neither context nor a value, the user is asked on opening`);
          notPrefilled.push(`variable ${text(v.name)}${v.isMandatory === true ? ' (mandatory)' : ''}`);
        }
      }
    }
    if (groups.length === 0) lines.push('    (no variables stored)');
  } else if (task === 'OPEN_WEB_APPLICATION') {
    let link: Json = {};
    try {
      link = JSON.parse(value('linkId')) as Json;
    } catch {
      // Shown as missing below.
    }
    const alias = aliasOf(link);
    lines.push(`${title} → role ${text(ci(link, 'role')) || '?'} / instance ${text(ci(link, 'instance')) || '?'}${alias ? ` / alias ${alias}` : ''}`);
    for (const p of properties.filter((x) => x.PROPERTY_NAME !== 'linkId')) {
      const raw = p.PROPERTY_VALUE;
      if (raw === CONTEXT_MARKER) lines.push(`    ${p.PROPERTY_NAME}: from context`);
      else if (!raw.trim()) {
        lines.push(`    ${p.PROPERTY_NAME}: NOT PREFILLED — no value stored`);
        notPrefilled.push(`parameter ${p.PROPERTY_NAME}`);
      } else {
        let shown = `"${raw}"`;
        if (raw.trim().startsWith('{')) {
          try {
            const member = JSON.parse(raw) as Json;
            const key = text(ci(member, 'extId', 'name', 'uniqueName'));
            const display = text(ci(member, 'displayName'));
            shown = display && display !== key ? `${key} (${display})` : key || shown;
          } catch {
            // Shown as the stored text.
          }
        }
        lines.push(`    ${p.PROPERTY_NAME}: fixed value ${shown}`);
      }
    }
  } else {
    lines.push(title);
    for (const p of properties) lines.push(`    ${p.PROPERTY_NAME} = ${excerpt(p.PROPERTY_VALUE, 200)}`);
  }
  if (text(action.DESCRIPTION).trim()) lines.splice(1, 0, `    Description: ${text(action.DESCRIPTION).trim()}`);
  return { lines, notPrefilled };
}

const ROLE_LABELS: Record<string, string> = { O: 'performer', R: 'reviewer' };

export interface LoadedTemplate {
  environment: string;
  templateId: string;
  version: VersionRow | undefined;
  template: Json;
  /** Workspace resources by resource id; an Error where one could not be read. */
  workspaces: Map<string, Json | Error>;
}

export function formatTemplate(loaded: LoadedTemplate): string {
  const t = loaded.template;
  const status = loaded.version?.status || text(t.Status).toUpperCase();
  const lock = loaded.version?.lockUser || text(t.LockUser);
  const lines: string[] = [
    `BPF template ${templateKey(loaded.environment, loaded.templateId)} — ${text(t.Description) || '(no description)'}`,
    `Version ${loaded.version?.version || text(t.Version) || '?'}, status ${status || '?'}${STATUS_LABELS[status] ? ` (${STATUS_LABELS[status]})` : ''}` +
      (lock ? `, locked by ${lock}` : ''),
    `Identity dimensions: ${identityDimensions(t).join(', ') || 'none'}`,
    `Process owners: ${
      (Array.isArray(t.PeopleAssignments) ? (t.PeopleAssignments as Json[]) : [])
        .map((p) => `${text(p.UserTeamId)}${p.IsTeam === true ? ' (team)' : ''}`)
        .join(', ') || 'none'
    }`,
    `Options: CheckCurrentStepOnly=${t.CheckCurrentStepOnly !== false}, OnlyPOReopen=${t.OnlyPOReopen === true}`,
    '',
  ];
  const warnings: string[] = [];
  const activities = sortedActivities(t);
  lines.push(`Activities (${activities.length}):`);
  for (const a of activities) {
    const name = text(a.ActivityName);
    lines.push(`${ordinalOf(a)}. [${text(a.ActivityOrdinal)}] ${name}`);
    if (text(a.ActivityInstruction).trim()) lines.push(`   Instruction: ${text(a.ActivityInstruction).trim()}`);
    for (const d of Array.isArray(a.DriverDims) ? (a.DriverDims as Json[]) : []) {
      const members = (Array.isArray(d.HierarchyMemberSets) ? (d.HierarchyMemberSets as Json[]) : []).map((m) => text(m?.Member?.MemberName)).filter(Boolean);
      lines.push(`   Driving dimension: ${text(d?.DriverDim?.DimName)} — members: ${members.join(', ') || 'none'}`);
    }
    if (drivingDimensions(a).length === 0) lines.push('   Driving dimension: none');
    lines.push(`   AllowReopen: ${a.AllowReopen === true} · OpenCriteria: ${text(a.OpenCriteria) || '(empty)'} · RequireReview: ${a.RequireReview === true}`);
    if (text(a.ActivityId)) lines.push(`   Activity id: ${text(a.ActivityId)}`);
    for (const role of Array.isArray(a.ActivityRoles) ? (a.ActivityRoles as Json[]) : []) {
      const id = text(role.ResourceId);
      const who = ROLE_LABELS[text(role.HumanRole)] ?? `role ${text(role.HumanRole)}`;
      const workspace = loaded.workspaces.get(id);
      if (workspace === undefined) {
        lines.push(`   Workspace of the ${who}: ${id || '(none)'}`);
        continue;
      }
      if (workspace instanceof Error) {
        lines.push(`   Workspace of the ${who}: ${id} — could not be read: ${workspace.message}`);
        continue;
      }
      const context = workspaceContextItems(workspace).map((i) => text(i.dimension)).filter(Boolean);
      lines.push(`   Workspace of the ${who}: ${id}${text(workspace.name) ? ` "${text(workspace.name)}"` : ''} — context bar: ${context.join(', ') || 'none'}`);
      const actions = workspaceActions(workspace);
      if (actions.length === 0) lines.push('     (no actions)');
      actions.forEach((action, index) => {
        const described = describeAction(action);
        lines.push(`     ${actionOrdinal(action) || index + 1}. ${described.lines[0]}`);
        for (const l of described.lines.slice(1)) lines.push(`      ${l}`);
        for (const n of described.notPrefilled) warnings.push(`Activity "${name}", action "${text(action.NAME)}": ${n} is not prefilled.`);
      });
    }
  }
  if (warnings.length > 0) {
    lines.push('', `WARNINGS (${warnings.length}) — an action with a variable or parameter that is not prefilled looks complete but passes no context:`);
    for (const w of warnings) lines.push(`- ${w}`);
  }
  return lines.join('\n');
}

export async function loadWorkspaces(client: BpfClient, environment: string, template: Json): Promise<Map<string, Json | Error>> {
  const workspaces = new Map<string, Json | Error>();
  for (const a of sortedActivities(template)) {
    for (const role of Array.isArray(a.ActivityRoles) ? (a.ActivityRoles as Json[]) : []) {
      const id = text(role.ResourceId).trim();
      if (!id || workspaces.has(id)) continue;
      try {
        workspaces.set(id, await readWorkspace(client, environment, id));
      } catch (error) {
        workspaces.set(id, error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
  return workspaces;
}

export async function loadTemplate(
  client: BpfClient,
  environment: string,
  templateId: string,
  want: { version?: string; draft?: boolean; resolveActions?: boolean } = {},
): Promise<LoadedTemplate> {
  const rows = await listVersions(client, environment, templateId);
  const key = templateKey(environment, templateId);
  let row: VersionRow | undefined;
  if (want.version) {
    const padded = want.version.trim().padStart(4, '0');
    row = rows.find((r) => r.version === padded) ?? { version: padded, status: '', lockUser: '', raw: {} };
  } else if (want.draft) {
    row = draftVersion(rows);
    if (!row) throw new Error(`Template ${key} has no draft. Its versions: ${rows.map((r) => `${r.version} (${r.status})`).join(', ') || 'none'}.`);
  } else {
    row = releasedVersion(rows) ?? draftVersion(rows);
    if (!row) throw new Error(`Template ${key} was not found in environment ${upper(environment)}.`);
  }
  const template = await readTemplate(client, environment, templateId, row.version);
  const workspaces = want.resolveActions === false ? new Map<string, Json | Error>() : await loadWorkspaces(client, environment, template);
  return { environment: upper(environment), templateId: upper(templateId), version: row, template, workspaces };
}

// ── Read tools ───────────────────────────────────────────────────────────────

type Format = 'text' | 'raw';

function scalarRest(row: Json, shown: string[]): string {
  const rest = Object.entries(row)
    .filter(([k, v]) => !shown.includes(k.toLowerCase()) && v !== '' && v !== null && typeof v !== 'object')
    .map(([k, v]) => `${k}=${String(v)}`);
  return rest.length ? ` · ${rest.join(', ')}` : '';
}

export function formatTemplateList(environment: string, data: unknown): string {
  const rows = rowsOf(data);
  if (rows.length === 0) return `No BPF templates in environment ${upper(environment)}.`;
  const lines = [`BPF templates of environment ${upper(environment)} (${rows.length}):`];
  for (const row of rows) {
    const id = text(ci(row, 'Id', 'TemplateId', 'TmplId', 'Name')).split('//').pop() ?? '';
    const status = text(ci(row, 'Status')).toUpperCase();
    const valid = ci(row, 'Valid', 'IsValid');
    const lock = text(ci(row, 'LockUser', 'LockedBy'));
    lines.push(
      `- ${id} — ${text(ci(row, 'Description')) || '(no description)'} · status ${status || '?'}` +
        `${STATUS_LABELS[status] ? ` (${STATUS_LABELS[status]})` : ''} · version ${text(ci(row, 'TemplateVersion', 'Version', 'TmplVersion')) || '?'}` +
        `${valid !== undefined ? ` · valid: ${String(valid)}` : ''}${lock ? ` · locked by ${lock}` : ''}` +
        scalarRest(row, ['id', 'templateid', 'tmplid', 'name', 'description', 'status', 'version', 'templateversion', 'tmplversion', 'valid', 'isvalid', 'lockuser', 'lockedby']),
    );
  }
  return lines.join('\n');
}

export async function bwListBpfTemplates(client: BpfClient, args: { environment: string; format?: Format }): Promise<string> {
  const { data } = await ina(client, args.environment, 'LIST', { IfActive: false, IfSystemReport: false });
  if (args.format === 'raw') return JSON.stringify(data, null, 2);
  return formatTemplateList(args.environment, data);
}

export async function bwListBpfTemplateVersions(
  client: BpfClient,
  args: { environment: string; template_id: string; format?: Format },
): Promise<string> {
  const rows = await listVersions(client, args.environment, args.template_id);
  if (args.format === 'raw') return JSON.stringify(rows.map((r) => r.raw), null, 2);
  const key = templateKey(args.environment, args.template_id);
  if (rows.length === 0) return `Template ${key} has no versions, or does not exist.`;
  return [
    `Versions of BPF template ${key} (${rows.length}):`,
    ...rows.map(
      (r) =>
        `- ${r.version || '?'} · status ${r.status || '?'}${STATUS_LABELS[r.status] ? ` (${STATUS_LABELS[r.status]})` : ''}` +
        `${r.lockUser ? ` · locked by ${r.lockUser}` : ''}${scalarRest(r.raw, ['version', 'tmplversion', 'status', 'lockuser', 'lockedby'])}`,
    ),
  ].join('\n');
}

export async function bwGetBpfTemplate(
  client: BpfClient,
  args: { environment: string; template_id: string; version?: string; draft?: boolean; resolve_actions?: boolean; format?: Format },
): Promise<string> {
  const loaded = await loadTemplate(client, args.environment, args.template_id, {
    version: args.version,
    draft: args.draft,
    resolveActions: args.resolve_actions,
  });
  if (args.format === 'raw') {
    const workspaces: Json = {};
    for (const [id, w] of loaded.workspaces) {
      workspaces[id] = w instanceof Error ? { error: w.message } : { resource: w, actions: workspaceActions(w) };
    }
    return JSON.stringify({ version: loaded.version?.raw ?? null, template: loaded.template, workspaces }, null, 2);
  }
  return formatTemplate(loaded);
}

const SELECTION_LABELS: Record<string, string> = { P: 'single value', S: 'selection option', M: 'multiple values', I: 'interval' };

export async function bwGetBpfReportVariables(
  client: BpfClient,
  args: { object_name: string; object_type?: 'workbook' | 'query'; format?: Format },
): Promise<string> {
  const kind = args.object_type ?? 'workbook';
  const { groups, raw } = await readReportVariables(client, args.object_name, kind);
  if (args.format === 'raw') return raw;
  const name = upper(args.object_name);
  if (groups.length === 0) return `No data source with variables was returned for ${kind} ${name}.`;
  const lines = [`Variables of ${kind} ${name}:`];
  for (const g of groups) {
    lines.push(`Data source ${g.groupId || '?'} — query ${g.query || '?'}`);
    if (g.variables.length === 0) lines.push('  (no variables)');
    for (const v of g.variables) {
      lines.push(
        `  ${v.name} — ${v.text || '(no text)'} · ${SELECTION_LABELS[v.selection] ?? `selection ${v.selection || '?'}`}` +
          ` · reference characteristic ${v.referenceCharacteristic || '(none)'}${v.mandatory ? ' · mandatory' : ''}`,
      );
    }
  }
  return lines.join('\n');
}

export async function bwListBpfWebApplications(
  client: BpfClient,
  args: { role?: string; instance?: string; alias?: string; format?: Format },
): Promise<string> {
  const { entries, raw } = await readWebApplications(client);
  const one = args.role !== undefined || args.instance !== undefined || args.alias !== undefined;
  if (!one) {
    if (args.format === 'raw') return raw;
    if (entries.length === 0) return 'No web application is registered for BPC in this system.';
    return [
      `Registered web applications (${entries.length}):`,
      ...entries.map(
        (e) =>
          `- role ${text(ci(e, 'role'))} / instance ${text(ci(e, 'instance'))}${aliasOf(e) ? ` / alias ${aliasOf(e)}` : ''}` +
          scalarRest(e, ['role', 'instance', ...Object.keys(e).filter((k) => /alias/i.test(k)).map((k) => k.toLowerCase())]),
      ),
      'Pass role and instance (or alias) to see the parameters of one.',
    ].join('\n');
  }
  const entry = findWebApplication(entries, args);
  const { parameters, raw: paramsRaw } = await readWebParameters(client, entry);
  if (args.format === 'raw') return JSON.stringify({ entry, parameters: JSON.parse(paramsRaw) as unknown }, null, 2);
  return [
    `Web application role ${text(ci(entry, 'role'))} / instance ${text(ci(entry, 'instance'))}${aliasOf(entry) ? ` / alias ${aliasOf(entry)}` : ''}`,
    `Parameters (${parameters.length}):`,
    ...parameters.map((p) =>
      hasReference(p)
        ? `- ${p.name} — refers to InfoObject ${p.referenceValue}: takes source "context" or a member (property ${webPropertyName(p)})`
        : `- ${p.name} — no reference: takes a text value`,
    ),
  ].join('\n');
}
