/**
 * BPC Business Process Flows at runtime: process instances and their activity instances.
 *
 * Same repository service as the templates, with `What` INST or ACTY. An instance stays on the
 * template version it was created with: a version released later takes effect for new instances
 * only, which is why reads and the activation of a template say so when instances lag behind.
 */
import {
  type BpfClient,
  type Json,
  ci,
  identityDimensions,
  ina,
  listVersions,
  readTemplate,
  releasedVersion,
  rowsOf,
  templateKey,
  text,
  upper,
} from './bpf.js';

type Format = 'text' | 'raw';

export const INSTANCE_STATUS: Record<string, string> = { IN: 'created or suspended', AC: 'active', WF: 'all activities completed, waiting to be finalized', FI: 'finalized' };
export const ACTIVITY_STATUS: Record<string, string> = { OP: 'open', PE: 'pending, a predecessor is open', CO: 'completed' };

// ── Request forms ────────────────────────────────────────────────────────────

export interface ContextValue {
  dimension: string;
  member: string;
}

/** `Data` of CREATE: one context entry per identity dimension with the internal value, the owners and the version. */
export function instanceCreateData(templateId: string, version: string, context: ContextValue[], owners: string[]): Json {
  return {
    Context: context.map((c) => ({
      DimName: c.dimension,
      Member: {
        HierarchyMemberSet: { HierName: '', HierVersion: '', InfoObject: c.dimension, Member: { MemberName: c.member } },
        MemberName: c.member,
      },
    })),
    PeopleAssignments: owners.map((o) => ({ UserId: upper(o) })),
    TemplateId: upper(templateId),
    TemplateVersion: version,
  };
}

export const instancesData = (instanceIds: string[]): Json => ({ Instances: instanceIds });
export const activityInstsData = (activityInstIds: string[]): Json => ({ ActivityInsts: activityInstIds });

/** Role of a person on an activity instance: O performs it. */
export const PERFORMER_ROLE = 'O';

/**
 * `Data` of change_assignment on ACTY: per activity instance the complete list of its performers,
 * users and teams, as the assignment dialog of the web client sends it.
 */
export function activityAssignmentData(activityInstIds: string[], users: string[], teams: string[] = []): Json {
  const people = [
    ...users.map((u) => ({ HumanRole: PERFORMER_ROLE, IsTeam: false, UserTeamId: upper(u) })),
    ...teams.map((t) => ({ HumanRole: PERFORMER_ROLE, IsTeam: true, UserTeamId: upper(t) })),
  ];
  return { ActivityInsts: activityInstIds.map((id) => ({ ActivityInstId: id, PeopleAssignments: people })) };
}

// ── Reading an answer ────────────────────────────────────────────────────────

function memberText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'object') return String(value);
  const name = ci(value, 'MemberName');
  if (name !== undefined && typeof name !== 'object') return String(name);
  return memberText(ci(value, 'Member') ?? ci(value, 'HierarchyMemberSet'));
}

export function instanceOf(data: unknown): Json {
  const inner = ci(data, 'Instance');
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner as Json;
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Json) : {};
}

export function activityInstances(instance: Json): Json[] {
  const list = ci(instance, 'ActivityInsts');
  const rows = Array.isArray(list) ? (list as Json[]) : [];
  return [...rows].sort((a, b) => Number(ci(a, 'ActivityOrdinal') ?? 0) - Number(ci(b, 'ActivityOrdinal') ?? 0));
}

const idOf = (row: Json): string => text(ci(row, 'InstanceId', 'Id')).trim();
const templateOf = (row: Json): string => text(ci(row, 'TemplateId')).split('//').pop()?.trim() ?? '';
const versionOf = (row: Json): string => text(ci(row, 'TemplateVersion', 'Version')).trim();
const statusOf = (row: Json): string => text(ci(row, 'Status')).trim().toUpperCase();

function contextOf(row: Json): string {
  const list = ci(row, 'Context');
  if (!Array.isArray(list)) return '';
  return (list as Json[]).map((c) => `${text(ci(c, 'DimName'))}=${memberText(ci(c, 'Member'))}`).join(', ');
}

function ownersOf(row: Json): string {
  const list = ci(row, 'PeopleAssignments', 'Owners');
  if (!Array.isArray(list)) return text(ci(row, 'Owner'));
  return (list as unknown[]).map((p) => (typeof p === 'object' ? text(ci(p, 'UserId', 'UserTeamId')) : text(p))).filter(Boolean).join(', ');
}

const labelled = (status: string, labels: Record<string, string>): string => `${status || '?'}${labels[status] ? ` (${labels[status]})` : ''}`;

function describeInstanceRow(row: Json): string {
  const parts = [
    idOf(row) || '(no id)',
    templateOf(row) && `template ${templateOf(row)}`,
    versionOf(row) && `version ${versionOf(row)}`,
    `status ${labelled(statusOf(row), INSTANCE_STATUS)}`,
    contextOf(row) && `context ${contextOf(row)}`,
    ownersOf(row) && `owner ${ownersOf(row)}`,
  ];
  return `- ${parts.filter(Boolean).join(' · ')}`;
}

const activityNameOf = (row: Json): string => text(ci(row, 'ActivityName', 'Name')) || text(ci(ci(row, 'Activity'), 'ActivityName'));

/** The people assigned to an activity instance, by role. `undefined` when the row carries no assignment list at all. */
export function activityPeople(row: Json): { performers: string[]; others: string[] } | undefined {
  const list = ci(row, 'PeopleAssignments');
  if (!Array.isArray(list)) return undefined;
  const performers: string[] = [];
  const others: string[] = [];
  for (const p of list as Json[]) {
    const id = text(ci(p, 'UserTeamId', 'UserId')).trim();
    if (!id) continue;
    const label = ci(p, 'IsTeam') === true ? `team ${id}` : id;
    const role = text(ci(p, 'HumanRole')).trim().toUpperCase();
    if (!role || role === PERFORMER_ROLE) performers.push(label);
    else others.push(`${label} (role ${role})`);
  }
  return { performers, others };
}

function describeActivityRow(row: Json): string {
  const status = statusOf(row);
  const dimRaw = ci(row, 'Dim', 'DimName');
  const dim = dimRaw && typeof dimRaw === 'object' ? text(ci(dimRaw, 'DimName')) : text(dimRaw);
  const name = activityNameOf(row);
  const member = memberText(ci(row, 'Member'));
  const people = activityPeople(row);
  const parts = [
    `[${text(ci(row, 'ActivityOrdinal')) || '?'}] ${name || '(no name)'}`,
    (dim || member) && `${dim || 'driving dimension'}=${member || '?'}`,
    `status ${labelled(status, ACTIVITY_STATUS)}`,
    people && `performer ${people.performers.join(', ') || 'none'}`,
    people && people.others.length > 0 && people.others.join(', '),
    `id ${text(ci(row, 'ActivityInstId')) || '?'}`,
  ];
  return parts.filter(Boolean).join(' · ');
}

/** The note for activity instances nobody is assigned to: they are in no to-do list and cannot be completed. */
export function missingPerformerNote(instance: Json): string | undefined {
  const without = activityInstances(instance).filter((a) => activityPeople(a)?.performers.length === 0);
  if (without.length === 0) return undefined;
  return (
    `${without.length} activity instance(s) have no performer: ${without.map((a) => `[${text(ci(a, 'ActivityOrdinal'))}] ${activityNameOf(a)}`).join(', ')}. ` +
    "Such an activity is in nobody's to-do list and cannot be completed; assign performers with set_activity_performers (bw_set_bpf_activity_performers)."
  );
}

export function formatInstance(environment: string, instance: Json, extraNotes: string[] = []): string {
  const activities = activityInstances(instance);
  const missing = missingPerformerNote(instance);
  const notes = [...extraNotes, ...(missing ? [missing] : [])];
  return [
    `BPF process instance ${idOf(instance) || '?'} in environment ${upper(environment)}`,
    `Template: ${templateOf(instance) || '?'}, template version ${versionOf(instance) || '?'}`,
    `Status: ${labelled(statusOf(instance), INSTANCE_STATUS)}`,
    `Context: ${contextOf(instance) || 'none'}`,
    `Owner: ${ownersOf(instance) || 'none'}`,
    '',
    `Activity instances (${activities.length}):`,
    ...activities.map((a) => `- ${describeActivityRow(a)}`),
    ...(notes.length ? ['', ...notes.map((n) => `NOTE: ${n}`)] : []),
  ].join('\n');
}

export async function readInstance(client: BpfClient, environment: string, instanceId: string): Promise<Json> {
  const { data } = await ina(client, environment, 'GET', { What: 'INST', InstanceId: instanceId.trim() });
  const instance = instanceOf(data);
  if (!idOf(instance) && Object.keys(instance).length === 0) throw new Error(`Instance ${instanceId} was not found in environment ${upper(environment)}.`);
  return instance;
}

/**
 * The note for an instance that runs on an older template version than the released one.
 * Best effort: a template that cannot be read leaves the note out.
 */
export async function olderVersionNote(client: BpfClient, environment: string, instance: Json): Promise<string | undefined> {
  const template = templateOf(instance);
  const version = versionOf(instance);
  if (!template || !version) return undefined;
  try {
    const released = releasedVersion(await listVersions(client, environment, template))?.version;
    if (released && released !== version) {
      return (
        `This instance runs on version ${version} of template ${template}; the released version is ${released}. ` +
        'A released version takes effect for new instances only, so this instance keeps the activities and actions of its version.'
      );
    }
  } catch {
    // The instance itself was read; the comparison is an addition.
  }
  return undefined;
}

/** After a template was released: the instances that stay on an earlier version. */
export async function instancesOnOlderVersions(client: BpfClient, environment: string, templateId: string, released: string): Promise<string | undefined> {
  try {
    const { data } = await ina(client, environment, 'LIST', { What: 'INST', IfSystemReport: false, TemplateId: upper(templateId), Version: '' });
    const older = rowsOf(data).filter((r) => (!templateOf(r) || templateOf(r).toUpperCase() === upper(templateId)) && versionOf(r) && versionOf(r) !== released);
    if (older.length === 0) return undefined;
    const shown = older.slice(0, 10).map((r) => `${idOf(r)} (version ${versionOf(r)}, status ${statusOf(r) || '?'})`);
    return (
      `${older.length} instance(s) of this template run on an earlier version and keep its activities and actions; ` +
      `version ${released} takes effect for new instances only: ${shown.join(', ')}${older.length > 10 ? ', …' : ''}.`
    );
  } catch {
    return undefined;
  }
}

// ── Read tools ───────────────────────────────────────────────────────────────

function formatInstanceRows(title: string, data: unknown, empty: string): string {
  const rows = rowsOf(data);
  if (rows.length === 0) return empty;
  return [`${title} (${rows.length}):`, ...rows.map(describeInstanceRow)].join('\n');
}

export async function bwGetBpfMonitor(client: BpfClient, args: { environment: string; format?: Format }): Promise<string> {
  const { data } = await ina(client, args.environment, 'get_monitor', { What: 'INST' });
  if (args.format === 'raw') return JSON.stringify(data, null, 2);
  return formatInstanceRows(`Process monitor of environment ${upper(args.environment)}`, data, `No process instance is visible in environment ${upper(args.environment)}.`);
}

export async function bwListBpfInstances(
  client: BpfClient,
  args: { environment: string; template_id: string; version?: string; format?: Format },
): Promise<string> {
  const version = args.version?.trim() ? args.version.trim().padStart(4, '0') : '';
  const { data } = await ina(client, args.environment, 'LIST', {
    What: 'INST',
    IfSystemReport: false,
    TemplateId: upper(args.template_id),
    Version: version,
  });
  if (args.format === 'raw') return JSON.stringify(data, null, 2);
  const key = templateKey(args.environment, args.template_id);
  // The service returns the instances of every template regardless of TemplateId and Version.
  const own = rowsOf(data).filter(
    (r) =>
      (!templateOf(r) || templateOf(r).toUpperCase() === upper(args.template_id)) &&
      (!version || !versionOf(r) || versionOf(r) === version),
  );
  return formatInstanceRows(`Instances of BPF template ${key}${version ? ` version ${version}` : ''}`, own,`Template ${key} has no instances${version ? ` on version ${version}` : ''}.`);
}

export async function bwGetBpfInstance(client: BpfClient, args: { environment: string; instance_id: string; format?: Format }): Promise<string> {
  const instance = await readInstance(client, args.environment, args.instance_id);
  if (args.format === 'raw') return JSON.stringify(instance, null, 2);
  const note = await olderVersionNote(client, args.environment, instance);
  return formatInstance(args.environment, instance, note ? [note] : []);
}

function formatActivityRows(title: string, data: unknown, empty: string): string {
  const rows = rowsOf(data);
  if (rows.length === 0) return empty;
  return [`${title} (${rows.length}):`, ...rows.map((r) => `- ${describeActivityRow(r)}`)].join('\n');
}

export async function bwListBpfTodo(client: BpfClient, args: { environment: string; instance_id?: string; format?: Format }): Promise<string> {
  if (args.instance_id?.trim()) {
    const id = args.instance_id.trim();
    const { data } = await ina(client, args.environment, 'get_todolist', { What: 'ACTY', InstanceId: id });
    if (args.format === 'raw') return JSON.stringify(data, null, 2);
    return formatActivityRows(`Activities of instance ${id} to be done by the calling user`, data, `Instance ${id} has no activity for the calling user to do.`);
  }
  const { data } = await ina(client, args.environment, 'get_todolist', { What: 'INST' });
  if (args.format === 'raw') return JSON.stringify(data, null, 2);
  return formatInstanceRows(
    `Instances with activities for the calling user in environment ${upper(args.environment)}`,
    data,
    `The calling user has nothing to do in environment ${upper(args.environment)}.`,
  );
}

export async function bwListBpfReopenActivities(client: BpfClient, args: { environment: string; instance_id: string; format?: Format }): Promise<string> {
  const id = args.instance_id.trim();
  const { data } = await ina(client, args.environment, 'get_reopen_list', { What: 'ACTY', InstanceId: id, Page: '1', RecordsPerPage: '-1' });
  if (args.format === 'raw') return JSON.stringify(data, null, 2);
  return formatActivityRows(`Activities of instance ${id} that can be reopened`, data, `Instance ${id} has no activity that can be reopened.`);
}

// ── Write tools ──────────────────────────────────────────────────────────────

async function reread(client: BpfClient, environment: string, instanceId: string, headline: string, extra: string[] = []): Promise<string> {
  const instance = await readInstance(client, environment, instanceId);
  const note = await olderVersionNote(client, environment, instance);
  return `${headline}\n\n${formatInstance(environment, instance, [...extra, ...(note ? [note] : [])])}`;
}

export interface CreateInstanceArgs {
  environment: string;
  template_id: string;
  context: ContextValue[];
  owners: string[];
  template_version?: string;
  start?: boolean;
  performers?: string[];
  performer_teams?: string[];
}

export async function bwCreateBpfInstance(client: BpfClient, args: CreateInstanceArgs): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  if (!args.owners?.length) throw new Error('owners is required: at least one user who owns the instance.');
  const rows = await listVersions(client, args.environment, args.template_id);
  const released = releasedVersion(rows)?.version;
  const version = args.template_version?.trim() ? args.template_version.trim().padStart(4, '0') : released;
  if (!version) {
    throw new Error(`Template ${key} has no released version, so no instance can be created. Activate the template first.`);
  }

  const template = await readTemplate(client, args.environment, args.template_id, version);
  const dims = identityDimensions(template);
  const given = new Map((args.context ?? []).map((c) => [upper(c.dimension), c]));
  const missing = dims.filter((d) => !given.has(upper(d)) || !text(given.get(upper(d))?.member).trim());
  const unknown = [...given.keys()].filter((d) => !dims.some((x) => upper(x) === d));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `Nothing was created. An instance needs one context value per identity dimension of template ${key} version ${version} ` +
        `(${dims.join(', ') || 'none'}).` +
        (missing.length ? ` Missing: ${missing.join(', ')}.` : '') +
        (unknown.length ? ` Not an identity dimension: ${unknown.join(', ')}.` : ''),
    );
  }
  const context = dims.map((d) => ({ dimension: d, member: text(given.get(upper(d))?.member).trim() }));

  const { data } = await ina(client, args.environment, 'CREATE', {
    What: 'INST',
    Data: instanceCreateData(args.template_id, version, context, args.owners),
  });
  const instanceId = idOf(instanceOf(data));
  const validation = ci(data, 'Validation');
  if (!instanceId) {
    throw new Error(`CREATE answered without an instance id, so the instance cannot be confirmed. Validation: ${JSON.stringify(validation ?? data ?? null).slice(0, 400)}`);
  }
  let headline = `Created instance ${instanceId} of template ${key} version ${version}.`;
  if (args.performers?.length || args.performer_teams?.length) {
    const created = await readInstance(client, args.environment, instanceId);
    const ids = activityInstances(created).map((a) => text(ci(a, 'ActivityInstId')).trim()).filter(Boolean);
    if (ids.length > 0) {
      await ina(client, args.environment, 'change_assignment', {
        What: 'ACTY',
        Data: activityAssignmentData(ids, args.performers ?? [], args.performer_teams ?? []),
      });
      headline += ` Assigned the performers to ${ids.length} activity instance(s).`;
    }
  }
  if (args.start) {
    await ina(client, args.environment, 'start', { What: 'INST', Data: instancesData([instanceId]) });
    headline += ' Started it.';
  }
  const extra = version !== released && released ? [`The instance was created on version ${version}; the released version is ${released}.`] : [];
  return reread(client, args.environment, instanceId, headline, extra);
}

const LIST_ACTIONS: Record<string, string> = { start: 'Started', suspend: 'Suspended', resume: 'Resumed' };
const ID_ACTIONS: Record<string, string> = { reset: 'Reset', finalize: 'Finalized', ARCHIVE: 'Archived' };

/** start, suspend, resume (instance list in `Data`) and reset, finalize, ARCHIVE (instance id). */
export async function bwBpfInstanceAction(
  client: BpfClient,
  action: 'start' | 'suspend' | 'resume' | 'reset' | 'finalize' | 'ARCHIVE',
  args: { environment: string; instance_id: string },
): Promise<string> {
  const id = args.instance_id.trim();
  if (action in LIST_ACTIONS) {
    await ina(client, args.environment, action, { What: 'INST', Data: instancesData([id]) });
  } else {
    await ina(client, args.environment, action, { What: 'INST', InstanceId: id });
  }
  const done = `${LIST_ACTIONS[action] ?? ID_ACTIONS[action]} instance ${id}.`;
  try {
    return await reread(client, args.environment, id, done);
  } catch (error) {
    if (action !== 'ARCHIVE') throw error;
    return `${done} The instance is no longer returned by a read.`;
  }
}

export async function bwDeleteBpfInstance(client: BpfClient, args: { environment: string; instance_id: string; suspend_first?: boolean }): Promise<string> {
  const id = args.instance_id.trim();
  const before = await readInstance(client, args.environment, id);
  const steps: string[] = [];
  if (statusOf(before) === 'AC') {
    if (!args.suspend_first) {
      throw new Error(`Instance ${id} is active and nothing was deleted: an instance is deleted while suspended. Pass suspend_first: true to suspend it and delete it in one call.`);
    }
    await ina(client, args.environment, 'suspend', { What: 'INST', Data: instancesData([id]) });
    steps.push(`Suspended instance ${id}.`);
  }
  await ina(client, args.environment, 'DELETE', { What: 'INST', InstanceId: id });
  steps.push(`Deleted instance ${id}.`);
  try {
    const after = await readInstance(client, args.environment, id);
    if (idOf(after)) return `${steps.join(' ')} WARNING: a read still returns the instance, with status ${labelled(statusOf(after), INSTANCE_STATUS)}.`;
  } catch {
    // Gone, as intended.
  }
  return `${steps.join(' ')} A read no longer returns it.`;
}

export async function bwChangeBpfInstanceOwner(client: BpfClient, args: { environment: string; instance_id: string; owners: string[] }): Promise<string> {
  const id = args.instance_id.trim();
  if (!args.owners?.length) throw new Error('owners is required: the users who own the instance from now on.');
  await ina(client, args.environment, 'change_assignment', {
    What: 'INST',
    InstanceId: id,
    Data: { PeopleAssignments: args.owners.map((o) => ({ UserId: upper(o) })) },
  });
  return reread(client, args.environment, id, `Changed the owner of instance ${id}.`);
}

export interface SetPerformersArgs {
  environment: string;
  instance_id: string;
  performers?: string[];
  performer_teams?: string[];
  activity?: string | number;
  member?: string;
  activity_instance_id?: string;
}

/**
 * Set the performers of the activity instances of an instance: of all of them, or of the one that
 * activity_instance_id or activity (with member) names. The list given replaces the one in place.
 */
export async function bwSetBpfActivityPerformers(client: BpfClient, args: SetPerformersArgs): Promise<string> {
  const id = args.instance_id?.trim();
  if (!id) throw new Error('instance_id is required.');
  const users = (args.performers ?? []).map((u) => u.trim()).filter(Boolean);
  const teams = (args.performer_teams ?? []).map((t) => t.trim()).filter(Boolean);
  if (users.length + teams.length === 0) throw new Error('Nothing was changed: pass performers (users) or performer_teams.');
  const instance = await readInstance(client, args.environment, id);
  const all = activityInstances(instance);
  let targets: Json[];
  if (args.activity_instance_id?.trim()) {
    const wanted = args.activity_instance_id.trim().toUpperCase();
    targets = all.filter((a) => text(ci(a, 'ActivityInstId')).trim().toUpperCase() === wanted);
    if (targets.length === 0) throw new Error(`Nothing was changed: instance ${id} has no activity instance ${wanted}.`);
  } else if (args.activity !== undefined && String(args.activity).trim() !== '') {
    targets = [findActivityInstance(instance, args.activity, args.member)];
  } else {
    targets = all;
  }
  const ids = targets.map((a) => text(ci(a, 'ActivityInstId')).trim()).filter(Boolean);
  if (ids.length === 0) throw new Error(`Nothing was changed: instance ${id} has no activity instances.`);
  await ina(client, args.environment, 'change_assignment', { What: 'ACTY', Data: activityAssignmentData(ids, users, teams) });
  return reread(client, args.environment, id, `Set the performers of ${ids.length} activity instance(s) of instance ${id}.`);
}

export interface ActivityActionArgs {
  environment: string;
  activity_instance_id?: string;
  instance_id?: string;
  activity?: string | number;
  member?: string;
}

/** The activity instance of an instance that an activity (name or ordinal) and a driving dimension value name. */
export function findActivityInstance(instance: Json, activity: string | number, member?: string): Json {
  const all = activityInstances(instance);
  const wanted = String(activity).trim();
  const byActivity = all.filter((a) =>
    /^\d+$/.test(wanted)
      ? Number(ci(a, 'ActivityOrdinal')) === Number(wanted)
      : activityNameOf(a).trim().toLowerCase() === wanted.toLowerCase(),
  );
  const hits = member === undefined ? byActivity : byActivity.filter((a) => memberText(ci(a, 'Member')).trim().toUpperCase() === member.trim().toUpperCase());
  if (hits.length === 1) return hits[0];
  const listed = (hits.length > 1 ? hits : all).map((a) => describeActivityRow(a)).join('; ') || 'none';
  throw new Error(
    hits.length > 1
      ? `Activity ${wanted} has several activity instances; name the value of the driving dimension in member: ${listed}.`
      : `No activity instance matches activity ${wanted}${member !== undefined ? ` with member ${member}` : ''}. The instance has: ${listed}.`,
  );
}

const ACTIVITY_ACTIONS: Record<string, string> = { complete: 'Completed', reopen: 'Reopened', approve: 'Approved', reject: 'Rejected' };

export async function bwBpfActivityAction(
  client: BpfClient,
  action: 'complete' | 'reopen' | 'approve' | 'reject',
  args: ActivityActionArgs,
): Promise<string> {
  const instanceId = args.instance_id?.trim();
  let activityInstId = args.activity_instance_id?.trim();
  if (!activityInstId) {
    if (!instanceId || args.activity === undefined) {
      throw new Error('Pass activity_instance_id, or instance_id with activity (name or ordinal) and, where the activity has several values of the driving dimension, member.');
    }
    const instance = await readInstance(client, args.environment, instanceId);
    activityInstId = text(ci(findActivityInstance(instance, args.activity, args.member), 'ActivityInstId')).trim();
    if (!activityInstId) throw new Error('The matching activity instance carries no id.');
  }
  await ina(client, args.environment, action, { What: 'ACTY', Data: activityInstsData([activityInstId]) });
  const done = `${ACTIVITY_ACTIONS[action]} activity instance ${activityInstId}.`;
  if (!instanceId) return `${done} Pass instance_id as well to have the instance read back with the new status.`;
  return reread(client, args.environment, instanceId, done);
}
