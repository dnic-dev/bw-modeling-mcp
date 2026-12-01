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

export const INSTANCE_STATUS: Record<string, string> = {
  IN: 'inactive: not started yet, or suspended',
  AC: 'active',
  WF: 'all activities completed, waiting to be finalized',
  FI: 'finalized',
  SC: 'scheduled to start',
};
export const ACTIVITY_STATUS: Record<string, string> = {
  PE: 'pending',
  OP: 'open',
  SU: 'submitted, waiting for the reviewer',
  CO: 'completed',
  RO: 'reopened',
  RJ: 'rejected by the reviewer',
  DE: 'delayed, a preceding activity was reopened',
};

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

/** Roles of a person on an activity instance: O performs it, R reviews it. */
export const PERFORMER_ROLE = 'O';
export const REVIEWER_ROLE = 'R';

export function roleEntries(role: string, users: string[] = [], teams: string[] = []): Json[] {
  return [
    ...users.map((u) => ({ HumanRole: role, IsTeam: false, UserTeamId: upper(u) })),
    ...teams.map((t) => ({ HumanRole: role, IsTeam: true, UserTeamId: upper(t) })),
  ];
}

/**
 * `Data` of change_assignment on ACTY. The service replaces every assignment of an activity
 * instance, performers and reviewers alike, with the list sent for it, so each entry carries the
 * complete list of both roles.
 */
export function assignmentData(entries: Array<{ id: string; people: Json[] }>): Json {
  return { ActivityInsts: entries.map((e) => ({ ActivityInstId: e.id, PeopleAssignments: e.people })) };
}

/** The same performers, users and teams, for every activity instance named. */
export function activityAssignmentData(activityInstIds: string[], users: string[], teams: string[] = []): Json {
  const people = roleEntries(PERFORMER_ROLE, users, teams);
  return assignmentData(activityInstIds.map((id) => ({ id, people })));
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
export function activityPeople(row: Json): { performers: string[]; reviewers: string[]; others: string[] } | undefined {
  const list = ci(row, 'PeopleAssignments');
  if (!Array.isArray(list)) return undefined;
  const performers: string[] = [];
  const reviewers: string[] = [];
  const others: string[] = [];
  for (const p of list as Json[]) {
    const id = text(ci(p, 'UserTeamId', 'UserId')).trim();
    if (!id) continue;
    const label = ci(p, 'IsTeam') === true ? `team ${id}` : id;
    const role = text(ci(p, 'HumanRole')).trim().toUpperCase();
    if (!role || role === PERFORMER_ROLE) performers.push(label);
    else if (role === REVIEWER_ROLE) reviewers.push(label);
    else others.push(`${label} (role ${role})`);
  }
  return { performers, reviewers, others };
}

/** The assignments of an activity instance in one role, in the form change_assignment takes. */
export function storedRoleEntries(row: Json, role: string): Json[] {
  const list = ci(row, 'PeopleAssignments');
  if (!Array.isArray(list)) return [];
  return (list as Json[])
    .filter((p) => (text(ci(p, 'HumanRole')).trim().toUpperCase() || PERFORMER_ROLE) === role)
    .map((p) => ({ HumanRole: role, IsTeam: ci(p, 'IsTeam') === true, UserTeamId: text(ci(p, 'UserTeamId', 'UserId')).trim() }))
    .filter((p) => p.UserTeamId);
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
    people && people.reviewers.length > 0 && `reviewer ${people.reviewers.join(', ')}`,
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

/** The note for activity instances that wait for a review nobody is assigned to. */
export function missingReviewerNote(instance: Json): string | undefined {
  const stuck = activityInstances(instance).filter((a) => statusOf(a) === 'SU' && activityPeople(a)?.reviewers.length === 0);
  if (stuck.length === 0) return undefined;
  return (
    `${stuck.length} activity instance(s) are submitted and have no reviewer: ${stuck.map((a) => `[${text(ci(a, 'ActivityOrdinal'))}] ${activityNameOf(a)}`).join(', ')}. ` +
    'Nobody can approve or reject them; assign reviewers with set_activity_performers (reviewers, reviewer_teams).'
  );
}

export function formatInstance(environment: string, instance: Json, extraNotes: string[] = []): string {
  const activities = activityInstances(instance);
  const notes = [...extraNotes, missingPerformerNote(instance), missingReviewerNote(instance)].filter((n): n is string => Boolean(n));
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

export interface PeopleArgs {
  performers?: string[];
  performer_teams?: string[];
  reviewers?: string[];
  reviewer_teams?: string[];
}

const cleaned = (list?: string[]): string[] => (list ?? []).map((v) => v.trim()).filter(Boolean);

const activityLabel = (row: Json): string => `[${text(ci(row, 'ActivityOrdinal')) || '?'}] ${activityNameOf(row) || '(no name)'}`;

/** The ordinals of the activities of a template version that require a review. */
export function reviewOrdinals(template: Json): Set<number> {
  const activities = Array.isArray(template.Activities) ? (template.Activities as Json[]) : [];
  return new Set(activities.filter((a) => a.RequireReview === true).map((a) => Number(a.ActivityOrdinal)));
}

/** The same for the template version an instance runs on; undefined when that version cannot be read. */
async function reviewOrdinalsOf(client: BpfClient, environment: string, instance: Json): Promise<Set<number> | undefined> {
  const template = templateOf(instance);
  const version = versionOf(instance);
  if (!template || !version) return undefined;
  try {
    return reviewOrdinals(await readTemplate(client, environment, template, version));
  } catch {
    return undefined;
  }
}

/**
 * The assignment each target activity instance gets. A role that is not given keeps the people
 * it has, because the service replaces both roles at once. Throws before anything is sent when
 * an activity would be left without a performer, or without a reviewer although it requires one.
 */
export function plannedAssignments(targets: Json[], args: PeopleArgs, needsReview?: Set<number>): Array<{ id: string; people: Json[] }> {
  const performers = roleEntries(PERFORMER_ROLE, cleaned(args.performers), cleaned(args.performer_teams));
  const reviewers = roleEntries(REVIEWER_ROLE, cleaned(args.reviewers), cleaned(args.reviewer_teams));
  const performersGiven = args.performers !== undefined || args.performer_teams !== undefined;
  const reviewersGiven = args.reviewers !== undefined || args.reviewer_teams !== undefined;
  const noPerformer: string[] = [];
  const noReviewer: string[] = [];
  const entries = targets.map((row) => {
    const o = performersGiven ? performers : storedRoleEntries(row, PERFORMER_ROLE);
    const r = reviewersGiven ? reviewers : storedRoleEntries(row, REVIEWER_ROLE);
    if (o.length === 0) noPerformer.push(activityLabel(row));
    if (r.length === 0 && needsReview?.has(Number(ci(row, 'ActivityOrdinal')))) noReviewer.push(activityLabel(row));
    return { id: text(ci(row, 'ActivityInstId')).trim(), people: [...o, ...r] };
  });
  if (noPerformer.length > 0) {
    throw new Error(`Nothing was changed: ${noPerformer.join(', ')} would be left without a performer. Pass performers or performer_teams.`);
  }
  if (noReviewer.length > 0) {
    throw new Error(
      `Nothing was changed: ${noReviewer.join(', ')} require a review and would be left without a reviewer, which the service refuses. ` +
        'Pass reviewers or reviewer_teams as well.',
    );
  }
  return entries.filter((e) => e.id);
}

export interface CreateInstanceArgs extends PeopleArgs {
  environment: string;
  template_id: string;
  context: ContextValue[];
  owners: string[];
  template_version?: string;
  start?: boolean;
}

const hasPeople = (args: PeopleArgs): boolean =>
  cleaned(args.performers).length + cleaned(args.performer_teams).length + cleaned(args.reviewers).length + cleaned(args.reviewer_teams).length > 0;

export async function bwCreateBpfInstance(client: BpfClient, args: CreateInstanceArgs): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  if (!args.owners?.length) throw new Error('owners is required: at least one user who owns the instance.');
  const rows = await listVersions(client, args.environment, args.template_id);
  const version = releasedVersion(rows)?.version;
  if (!version) {
    throw new Error(`Template ${key} has no released version, so no instance can be created. Activate the template first.`);
  }
  const wanted = args.template_version?.trim() ? args.template_version.trim().padStart(4, '0') : version;
  if (wanted !== version) {
    throw new Error(`Nothing was created: an instance is created on the released version of a template only, which is ${version} for ${key}, not ${wanted}.`);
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
  try {
    if (hasPeople(args)) {
      const created = await readInstance(client, args.environment, instanceId);
      const entries = plannedAssignments(activityInstances(created), args, reviewOrdinals(template));
      if (entries.length > 0) {
        await ina(client, args.environment, 'change_assignment', { What: 'ACTY', Data: assignmentData(entries) });
        headline += ` Assigned the people to ${entries.length} activity instance(s).`;
      }
    }
    if (args.start) {
      await ina(client, args.environment, 'start', { What: 'INST', Data: instancesData([instanceId]) });
      headline += ' Started it.';
    }
  } catch (error) {
    throw new Error(`${headline} The next step failed, and the instance exists as it is: ${error instanceof Error ? error.message : String(error)}`);
  }
  return reread(client, args.environment, instanceId, headline);
}

export type InstanceAction = 'start' | 'suspend' | 'resume' | 'reset' | 'finalize' | 'ARCHIVE';

const LIST_ACTIONS: Record<string, string> = { start: 'Started', suspend: 'Suspended', resume: 'Resumed' };
const ID_ACTIONS: Record<string, string> = { reset: 'Reset', finalize: 'Finalized', ARCHIVE: 'Archived' };

/** The statuses an instance action is allowed in, and the statuses it leads to. */
const INSTANCE_RULES: Record<InstanceAction, { from: string[]; to: string[] }> = {
  start: { from: ['IN', 'SC'], to: ['AC'] },
  suspend: { from: ['AC', 'WF', 'SC'], to: ['IN'] },
  resume: { from: ['IN'], to: ['AC', 'WF'] },
  reset: { from: ['AC', 'WF'], to: ['AC'] },
  finalize: { from: ['WF'], to: ['FI'] },
  ARCHIVE: { from: ['IN', 'FI', 'WF', 'SC'], to: [] },
};

const NEXT_STEP: Partial<Record<InstanceAction, Record<string, string>>> = {
  start: { AC: 'It is running already.', WF: 'It is running already.', FI: 'A finalized instance cannot be started again.' },
  suspend: { IN: 'It is not running.', FI: 'A finalized instance cannot be suspended.' },
  resume: { AC: 'It is running already.', WF: 'It is running already.', SC: 'A scheduled instance is started with start_instance.', FI: 'A finalized instance cannot be resumed.' },
  reset: { IN: 'Resume or start it first.', SC: 'It has not started yet.', FI: 'A finalized instance cannot be reset.' },
  finalize: { AC: 'Activities are still open; an instance is finalized once all are completed.', IN: 'Resume it first.', SC: 'It has not started yet.', FI: 'It is finalized already.' },
  ARCHIVE: { AC: 'Suspend it first, or let it finish.' },
};

/** Why an instance action cannot run on the instance as read, or undefined when it can. */
export function instanceActionRefusal(action: InstanceAction, instance: Json): string | undefined {
  const status = statusOf(instance);
  if (!status) return undefined;
  const id = idOf(instance) || '?';
  if (!INSTANCE_RULES[action].from.includes(status)) {
    return `Instance ${id} has status ${labelled(status, INSTANCE_STATUS)}, so ${action.toLowerCase()} was not sent. ${NEXT_STEP[action]?.[status] ?? ''}`.trim();
  }
  const activities = activityInstances(instance);
  if (status !== 'IN' || activities.length === 0) return undefined;
  const neverStarted = activities.every((a) => statusOf(a) === 'PE');
  if (action === 'start' && !neverStarted) {
    return (
      `Instance ${id} was started before and is suspended, so nothing was done: start would set its first activities back to open, ` +
      'completed ones included, and reset its start date. Use resume_instance to continue it, and reset_instance after that to begin again.'
    );
  }
  if (action === 'resume' && neverStarted) {
    return `Instance ${id} was never started, so nothing was done: resume would set it to active without opening an activity. Use start_instance.`;
  }
  return undefined;
}

/** A read failed because the instance is gone, as after deleting or archiving it. */
export function isGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /RSBPCB_EXCEPTION101\b/.test(message) || /does not exist|existiert nicht|was not found/i.test(message);
}

/** start, suspend, resume (instance list in `Data`) and reset, finalize, ARCHIVE (instance id). */
export async function bwBpfInstanceAction(client: BpfClient, action: InstanceAction, args: { environment: string; instance_id: string }): Promise<string> {
  const id = args.instance_id.trim();
  const refusal = instanceActionRefusal(action, await readInstance(client, args.environment, id));
  if (refusal) throw new Error(refusal);
  if (action in LIST_ACTIONS) {
    await ina(client, args.environment, action, { What: 'INST', Data: instancesData([id]) });
  } else {
    await ina(client, args.environment, action, { What: 'INST', InstanceId: id });
  }
  const done = `${LIST_ACTIONS[action] ?? ID_ACTIONS[action]} instance ${id}.`;
  let after: Json;
  try {
    after = await readInstance(client, args.environment, id);
  } catch (error) {
    if (action !== 'ARCHIVE') throw error;
    if (isGone(error)) return `${done} It was moved to the archive and removed from the runtime tables; this service cannot bring it back.`;
    return `${done} The read after it failed, so the result is not confirmed: ${error instanceof Error ? error.message : String(error)}`;
  }
  const status = statusOf(after);
  if (action === 'ARCHIVE') {
    throw new Error(`The service accepted ARCHIVE without an error, but a read still returns instance ${id} with status ${labelled(status, INSTANCE_STATUS)}.`);
  }
  if (status && !INSTANCE_RULES[action].to.includes(status)) {
    throw new Error(
      `The service accepted ${action} without an error, but instance ${id} has status ${labelled(status, INSTANCE_STATUS)} afterwards, ` +
        `not ${INSTANCE_RULES[action].to.join(' or ')}. Nothing can be assumed to have changed.`,
    );
  }
  const note = await olderVersionNote(client, args.environment, after);
  return `${done}\n\n${formatInstance(args.environment, after, note ? [note] : [])}`;
}

export async function bwDeleteBpfInstance(client: BpfClient, args: { environment: string; instance_id: string; suspend_first?: boolean }): Promise<string> {
  const id = args.instance_id.trim();
  const before = await readInstance(client, args.environment, id);
  const status = statusOf(before);
  const steps: string[] = [];
  if (status === 'FI') {
    throw new Error(`Instance ${id} is finalized and nothing was deleted: a finalized instance can be neither suspended nor deleted. archive_instance removes it from the runtime tables.`);
  }
  if (status === 'AC' || status === 'WF') {
    if (!args.suspend_first) {
      throw new Error(
        `Instance ${id} has status ${labelled(status, INSTANCE_STATUS)} and nothing was deleted: an instance is deleted while suspended. ` +
          'Pass suspend_first: true to suspend it and delete it in one call.',
      );
    }
    await ina(client, args.environment, 'suspend', { What: 'INST', Data: instancesData([id]) });
    steps.push(`Suspended instance ${id}.`);
  }
  await ina(client, args.environment, 'DELETE', { What: 'INST', InstanceId: id });
  steps.push(`Deleted instance ${id}.`);
  try {
    const after = await readInstance(client, args.environment, id);
    if (idOf(after)) return `${steps.join(' ')} WARNING: a read still returns the instance, with status ${labelled(statusOf(after), INSTANCE_STATUS)}.`;
  } catch (error) {
    if (!isGone(error)) return `${steps.join(' ')} The read after it failed, so the result is not confirmed: ${error instanceof Error ? error.message : String(error)}`;
  }
  return `${steps.join(' ')} A read no longer returns it.`;
}

export async function bwChangeBpfInstanceOwner(client: BpfClient, args: { environment: string; instance_id: string; owners: string[] }): Promise<string> {
  const id = args.instance_id.trim();
  const owners = cleaned(args.owners).map(upper);
  if (owners.length === 0) throw new Error('owners is required: the users who own the instance from now on. The list replaces the owners in place; a team cannot own an instance.');
  await ina(client, args.environment, 'change_assignment', {
    What: 'INST',
    InstanceId: id,
    Data: { PeopleAssignments: owners.map((o) => ({ UserId: o })) },
  });
  return reread(client, args.environment, id, `Changed the owner of instance ${id}.`);
}

export interface SetPerformersArgs extends PeopleArgs {
  environment: string;
  instance_id: string;
  activity?: string | number;
  member?: string;
  activity_instance_id?: string;
}

/**
 * Set the performers and reviewers of the activity instances of an instance: of all of them, or
 * of the one that activity_instance_id or activity (with member) names. A role that is given
 * replaces the people in that role; a role that is not given keeps them.
 */
export async function bwSetBpfActivityPerformers(client: BpfClient, args: SetPerformersArgs): Promise<string> {
  const id = args.instance_id?.trim();
  if (!id) throw new Error('instance_id is required.');
  if (!hasPeople(args)) throw new Error('Nothing was changed: pass performers, performer_teams, reviewers or reviewer_teams.');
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
  const entries = plannedAssignments(targets, args, await reviewOrdinalsOf(client, args.environment, instance));
  if (entries.length === 0) throw new Error(`Nothing was changed: instance ${id} has no activity instances.`);
  await ina(client, args.environment, 'change_assignment', { What: 'ACTY', Data: assignmentData(entries) });
  return reread(client, args.environment, id, `Set the people of ${entries.length} activity instance(s) of instance ${id}.`);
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

/** The statuses an activity action leaves the activity instance in. */
const ACTIVITY_RESULT: Record<string, string[]> = { complete: ['CO', 'SU'], approve: ['CO'], reject: ['RJ'], reopen: ['RO'] };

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
  if (!instanceId) {
    return (
      `The service accepted ${action} for activity instance ${activityInstId} without an error. That is not confirmed: the service also answers ` +
      'without an error when it did nothing. Pass instance_id as well to have the new status read back and checked.'
    );
  }
  const wantedId = activityInstId.toUpperCase();
  const after = await readInstance(client, args.environment, instanceId);
  const row = activityInstances(after).find((a) => text(ci(a, 'ActivityInstId')).trim().toUpperCase() === wantedId);
  const status = row ? statusOf(row) : '';
  if (!row || (status && !ACTIVITY_RESULT[action].includes(status))) {
    const found = row
      ? `activity instance ${activityInstId} has status ${labelled(status, ACTIVITY_STATUS)} afterwards`
      : `instance ${instanceId} has no activity instance ${activityInstId}`;
    throw new Error(`The service accepted ${action} without an error, but ${found}. Nothing can be assumed to have changed.`);
  }
  const done =
    action === 'complete' && status === 'SU'
      ? `Submitted activity instance ${activityInstId} for review; it is completed once a reviewer approves it.`
      : `${ACTIVITY_ACTIONS[action]} activity instance ${activityInstId}.`;
  const note = await olderVersionNote(client, args.environment, after);
  return `${done}\n\n${formatInstance(args.environment, after, note ? [note] : [])}`;
}
