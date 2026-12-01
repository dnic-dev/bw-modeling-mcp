/**
 * Changing BPF process templates: header, activities, and the actions in the workspace of an
 * activity.
 *
 * Every change works on the draft. A released template is read-only, so a change either stops
 * with that message or, when asked to, creates the next version as a draft first. That copies
 * every activity and workspace under new ids, which is why nothing here keeps an id across a
 * call: each operation reads the draft, changes it, and answers with what a fresh read returns.
 *
 * Template and workspace are saved separately and nothing spans the two: the workspace is
 * written first, the template after it.
 */
import type { BwClient } from '../bw-client.js';
import { bwChangePackage } from './cto.js';
import {
  type ActionType,
  type BpfClient,
  type Json,
  type Property,
  type VariableAssignment,
  type VersionRow,
  type WebAssignment,
  ACTION_TYPES,
  DELETE_REPORT_HINT,
  actionOrdinal,
  actionProperties,
  actionTypeOf,
  buildAction,
  buildContextItems,
  buildDriverDim,
  buildReportProperties,
  buildWebApplicationProperties,
  ci,
  createWorkspace,
  draftVersion,
  drivingDimensions,
  findWebApplication,
  formatOrdinal,
  formatTemplate,
  groupShapeFrom,
  identityDimensions,
  ina,
  listVersions,
  loadTemplate,
  loadWorkspaces,
  ordinalOf,
  readReportVariables,
  readTemplate,
  readWebApplications,
  readWebParameters,
  readWorkspace,
  reduceTemplate,
  releasedVersion,
  renumberActions,
  sortedActivities,
  storedGroups,
  templateKey,
  text,
  updateWorkspace,
  upper,
  withContextItems,
  withWorkspaceActions,
  workspaceActions,
  workspaceContextItems,
  workspaceFromPattern,
} from './bpf.js';
import { instancesOnOlderVersions } from './bpf_instance.js';

export interface TemplateTarget {
  environment: string;
  template_id: string;
  auto_new_version?: boolean;
}

interface Draft {
  template: Json;
  version: VersionRow;
  notes: string[];
}

const describeVersions = (rows: VersionRow[]): string =>
  rows.map((r) => `${r.version} (${r.status || '?'}${r.lockUser ? `, locked by ${r.lockUser}` : ''})`).join(', ') || 'none';

/** The draft of a template, ready to be changed; created from the released version when asked to. */
async function openDraft(client: BpfClient, target: TemplateTarget): Promise<Draft> {
  const key = templateKey(target.environment, target.template_id);
  const rows = await listVersions(client, target.environment, target.template_id);
  if (rows.length === 0) throw new Error(`Template ${key} was not found.`);
  const notes: string[] = [];
  let draft = draftVersion(rows);
  if (!draft) {
    const released = releasedVersion(rows);
    if (!target.auto_new_version) {
      throw new Error(
        `Template ${key} is released${released ? ` (version ${released.version})` : ''} and has no draft, so nothing was changed. ` +
          'A released template is read-only: create the next version as a draft with operation new_version, or pass ' +
          'auto_new_version: true to have this call do it.',
      );
    }
    await ina(client, target.environment, 'UPDATE', { Id: key, SaveOnly: true, SubAction: 'NEW_VERSION' });
    draft = draftVersion(await listVersions(client, target.environment, target.template_id));
    if (!draft) throw new Error(`NEW_VERSION on ${key} was accepted, but no draft is listed afterwards.`);
    notes.push(`Created version ${draft.version} as a draft from the released version; its activities and workspaces carry new ids.`);
  } else if (draft.status === 'E' && !draft.lockUser) {
    await ina(client, target.environment, 'UPDATE', { Id: key, SaveOnly: true, SubAction: 'EDIT' });
    notes.push('Took the draft into editing.');
  }
  const template = await readTemplate(client, target.environment, target.template_id, draft.version);
  // The service takes an activity without an id for a new one, and deletes the stored activity
  // and its workspaces in the same save.
  const withoutId = sortedActivities(template).filter((a) => !text(a.ActivityId).trim());
  if (withoutId.length > 0) {
    throw new Error(
      `Nothing was changed: the read of ${key} version ${draft.version} returned ${withoutId.length} activity(ies) without an id ` +
        `(${withoutId.map((a) => `"${text(a.ActivityName)}"`).join(', ')}). Saving them would recreate them and delete their workspaces.`,
    );
  }
  return { template, version: draft, notes };
}

async function saveDraft(client: BpfClient, target: TemplateTarget, template: Json): Promise<void> {
  await ina(client, target.environment, 'UPDATE', {
    Data: reduceTemplate(template),
    Id: templateKey(target.environment, target.template_id),
    SaveOnly: true,
    SubAction: 'UPDATE_VERSION',
  });
}

/** The answer of a change: what was done, then the draft as a fresh read returns it. */
async function answer(client: BpfClient, target: TemplateTarget, headline: string, notes: string[] = []): Promise<string> {
  const loaded = await loadTemplate(client, target.environment, target.template_id, { draft: true });
  return [headline, ...notes.map((n) => `NOTE: ${n}`), '', formatTemplate(loaded)].join('\n');
}

const cleanList = (list?: string[]): string[] => (list ?? []).map((v) => v.trim()).filter(Boolean);

/** A template id longer than the key field is cut off by the service without a message. */
export function checkNewTemplateId(templateId: string): void {
  const id = upper((templateId.split('//').pop() ?? '').trim());
  if (!id) throw new Error('template_id is required.');
  if (id.length > 20) throw new Error(`Nothing was created: template id ${id} has ${id.length} characters, and the service keeps 20 and drops the rest without a message.`);
}

function people(owners?: string[], teams?: string[]): Json[] {
  return [
    ...cleanList(owners).map((o) => ({ IsTeam: false, UserTeamId: upper(o) })),
    ...cleanList(teams).map((t) => ({ IsTeam: true, UserTeamId: t })),
  ];
}

// ── Template ─────────────────────────────────────────────────────────────────

export interface CreateTemplateArgs {
  environment: string;
  template_id: string;
  description: string;
  identity_dimensions: string[];
  owners: string[];
  owner_teams?: string[];
  check_current_step_only?: boolean;
  only_process_owner_reopen?: boolean;
}

export async function bwCreateBpfTemplate(client: BpfClient, args: CreateTemplateArgs): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  const dims = cleanList(args.identity_dimensions).map(upper);
  const owners = people(args.owners, args.owner_teams);
  if (dims.length === 0) throw new Error('identity_dimensions is required: at least one InfoObject.');
  if (owners.length === 0) throw new Error('owners is required: at least one process owner (owners or owner_teams).');
  checkNewTemplateId(args.template_id);
  await ina(client, args.environment, 'CREATE', {
    Data: reduceTemplate({
      Activities: [],
      CheckCurrentStepOnly: args.check_current_step_only !== false,
      Description: args.description,
      IdentityDims: dims.map((d) => ({ DimName: d })),
      OnlyPOReopen: args.only_process_owner_reopen === true,
      PeopleAssignments: owners,
    }),
    Id: key,
    SaveOnly: true,
  });
  return answer(client, args, `Created template ${key} as a draft.`);
}

export async function bwCopyBpfTemplate(
  client: BpfClient,
  args: { environment: string; template_id: string; source_template_id: string; description: string },
): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  const source = (args.source_template_id.split('//').pop() ?? '').trim().toUpperCase();
  checkNewTemplateId(args.template_id);
  await ina(client, args.environment, 'CREATE', {
    Description: args.description,
    Id: key,
    SaveOnly: true,
    SourceTemplateId: source,
    SubAction: 'COPY',
  });
  return answer(client, args, `Copied template ${source} to ${key}.`);
}

export async function bwNewBpfTemplateVersion(client: BpfClient, args: TemplateTarget): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  const rows = await listVersions(client, args.environment, args.template_id);
  const existing = draftVersion(rows);
  if (existing) {
    throw new Error(`Template ${key} already has a draft (version ${existing.version}${existing.lockUser ? `, locked by ${existing.lockUser}` : ''}); no new version was created. Change that draft, or delete it first.`);
  }
  await ina(client, args.environment, 'UPDATE', { Id: key, SaveOnly: true, SubAction: 'NEW_VERSION' });
  return answer(client, args, `Created a new version of ${key} as a draft.`, [
    'Activities and workspaces of the draft carry new ids. The draft stays locked for the calling user until it is activated, deleted or unlocked.',
  ]);
}

export async function bwEditBpfTemplate(client: BpfClient, args: TemplateTarget): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  await ina(client, args.environment, 'UPDATE', { Id: key, SaveOnly: true, SubAction: 'EDIT' });
  return answer(client, args, `Took template ${key} into editing; it is locked for the calling user.`);
}

export async function bwUnlockBpfTemplate(client: BpfClient, args: TemplateTarget): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  await ina(client, args.environment, 'UPDATE', { Id: key, SaveOnly: true, SubAction: 'UNLOCK' });
  const rows = await listVersions(client, args.environment, args.template_id);
  return `Unlocked template ${key}. Versions now: ${describeVersions(rows)}.`;
}

export async function bwDeleteBpfTemplateDraft(client: BpfClient, args: TemplateTarget): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  const rows = await listVersions(client, args.environment, args.template_id);
  if (rows.length === 0) throw new Error(`Template ${key} was not found.`);
  const draft = draftVersion(rows);
  if (!draft) {
    throw new Error(`Template ${key} has no draft, only released versions (${describeVersions(rows)}), so nothing was deleted. ${DELETE_REPORT_HINT}`);
  }
  await ina(client, args.environment, 'UPDATE', { Id: key, SubAction: 'DELETE_VERSION' });
  const after = await listVersions(client, args.environment, args.template_id);
  if (after.length === 0) return `Deleted the draft (version ${draft.version}) of template ${key}. It was the only version, so the template no longer exists.`;
  return `Deleted the draft (version ${draft.version}) of template ${key} with its workspaces. Versions now: ${describeVersions(after)}.`;
}

function checkResult(data: unknown): { success: boolean; messages: string[] } {
  const messages = (Array.isArray(ci(data, 'Messages')) ? (ci(data, 'Messages') as unknown[]) : [])
    .map((m) => (typeof m === 'object' ? text(ci(m, 'Text', 'Message')) : text(m)).trim())
    .filter(Boolean);
  return { success: ci(data, 'Success') !== false, messages };
}

export async function bwValidateBpfTemplate(client: BpfClient, args: TemplateTarget): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  const { data } = await ina(client, args.environment, 'VALIDATE_BPF_TEMPLATE', { Id: key });
  const result = checkResult(data);
  const rows = await listVersions(client, args.environment, args.template_id);
  const loaded = await loadTemplate(client, args.environment, args.template_id, draftVersion(rows) ? { draft: true } : {});
  return [
    `Validation of template ${key}: ${result.success ? 'no errors' : 'FAILED'}.`,
    ...result.messages.map((m) => `- ${m}`),
    '',
    formatTemplate(loaded),
  ].join('\n');
}

export function transportObjectName(environment: string, templateId: string): string {
  const env = upper(environment);
  if (env.length > 20) throw new Error(`Environment ${env} is longer than the 20 characters of the transport key.`);
  return `${env.padEnd(20, ' ')}${upper(templateId)}`;
}

export async function bwActivateBpfTemplate(client: BpfClient, args: TemplateTarget): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  const before = await listVersions(client, args.environment, args.template_id);
  if (before.length === 0) throw new Error(`Template ${key} was not found.`);
  if (!draftVersion(before)) throw new Error(`Template ${key} has no draft to activate. Versions: ${describeVersions(before)}.`);
  // ACTIVATE saves and activates the object header even when its own check fails, so the check runs first.
  const checked = checkResult((await ina(client, args.environment, 'VALIDATE_BPF_TEMPLATE', { Id: key })).data);
  if (!checked.success) throw new Error(`Template ${key} was not activated, the validation failed: ${checked.messages.join('; ') || 'no message'}.`);
  const { data } = await ina(client, args.environment, 'UPDATE', { Id: key, SubAction: 'ACTIVATE' });
  const result = checkResult(data);
  if (!result.success) throw new Error(`Template ${key} was not activated: ${result.messages.join('; ') || 'the check failed without a message'}.`);

  const loaded = await loadTemplate(client, args.environment, args.template_id);
  const released = loaded.version?.status === 'A' ? loaded.version.version : undefined;
  const notes = [
    ...result.messages,
    released
      ? await instancesOnOlderVersions(client, args.environment, args.template_id, released)
      : 'A read after the activation does not show a released version; check the versions.',
    `The activation is not recorded on a transport request. The transport object is R3TR BBPF "${transportObjectName(args.environment, args.template_id)}" ` +
      '(environment padded to 20 characters, then the template); operation add_to_transport writes it to a request.',
  ].filter((n): n is string => Boolean(n));
  return [`Activated template ${key}${released ? ` as version ${released}` : ''}.`, ...notes.map((n) => `NOTE: ${n}`), '', formatTemplate(loaded)].join('\n');
}

export interface UpdateTemplateArgs extends TemplateTarget {
  description?: string;
  identity_dimensions?: string[];
  owners?: string[];
  owner_teams?: string[];
  check_current_step_only?: boolean;
  only_process_owner_reopen?: boolean;
}

export async function bwUpdateBpfTemplate(client: BpfClient, args: UpdateTemplateArgs): Promise<string> {
  const draft = await openDraft(client, args);
  const t = draft.template;
  const changed: string[] = [];
  if (args.description !== undefined) {
    t.Description = args.description;
    changed.push('description');
  }
  if (args.identity_dimensions !== undefined) {
    const dims = cleanList(args.identity_dimensions).map(upper);
    if (dims.length === 0) throw new Error('identity_dimensions must name at least one InfoObject.');
    t.IdentityDims = dims.map((d) => ({ DimName: d }));
    changed.push('identity dimensions');
    draft.notes.push('The context bars of the existing workspaces were not changed; they still show the previous identity dimensions.');
  }
  if (args.owners !== undefined || args.owner_teams !== undefined) {
    const current = Array.isArray(t.PeopleAssignments) ? (t.PeopleAssignments as Json[]) : [];
    const users = args.owners !== undefined ? people(args.owners) : current.filter((p) => p.IsTeam !== true);
    const teams = args.owner_teams !== undefined ? people([], args.owner_teams) : current.filter((p) => p.IsTeam === true);
    if (users.length + teams.length === 0) throw new Error('A template needs at least one process owner.');
    t.PeopleAssignments = [...users, ...teams];
    changed.push('process owners');
  }
  if (args.check_current_step_only !== undefined) {
    t.CheckCurrentStepOnly = args.check_current_step_only;
    changed.push('CheckCurrentStepOnly');
  }
  if (args.only_process_owner_reopen !== undefined) {
    t.OnlyPOReopen = args.only_process_owner_reopen;
    changed.push('OnlyPOReopen');
  }
  if (changed.length === 0) throw new Error('Nothing to change: pass description, identity_dimensions, owners, owner_teams, check_current_step_only or only_process_owner_reopen.');
  await saveDraft(client, args, t);
  return answer(client, args, `Changed ${changed.join(', ')} of template ${templateKey(args.environment, args.template_id)}.`, draft.notes);
}

/** Write R3TR BBPF of a template to a transport request, through the BW transport connection. */
export async function bwAddBpfTemplateToTransport(
  client: BwClient,
  args: { environment: string; template_id: string; transport: string; package: string },
): Promise<string> {
  const objectName = transportObjectName(args.environment, args.template_id);
  const result = JSON.parse(
    await bwChangePackage(client, { objectName, objectType: 'BBPF', package: args.package, transport: args.transport }),
  ) as Json;
  delete result.next_step;
  result.transport_object = `R3TR BBPF ${objectName}`;
  result.verify =
    'The transport connection reports success for an object key it could not resolve as well, and it is not verified for BBPF. ' +
    'Confirm the entry in the object list of the request (table E071: PGMID R3TR, OBJECT BBPF, OBJ_NAME as above) before releasing it.';
  return JSON.stringify(result, null, 2);
}

// ── Activities ───────────────────────────────────────────────────────────────

export function findActivity(activities: Json[], ref: string | number): Json {
  const wanted = String(ref).trim();
  const hits = /^\d+$/.test(wanted)
    ? activities.filter((a) => ordinalOf(a) === Number(wanted))
    : activities.filter((a) => text(a.ActivityName).trim().toLowerCase() === wanted.toLowerCase());
  if (hits.length === 1) return hits[0];
  const listed = activities.map((a) => `${ordinalOf(a)} "${text(a.ActivityName)}"`).join(', ') || 'none';
  throw new Error(
    hits.length > 1
      ? `Several activities are called "${wanted}"; address the activity by its ordinal. Activities: ${listed}.`
      : `The template has no activity ${/^\d+$/.test(wanted) ? `with ordinal ${Number(wanted)}` : `called "${wanted}"`}. Activities: ${listed}.`,
  );
}

/** The activities numbered 1..n in the order given: validation refuses any other numbering as out of order. */
export function renumberActivities(activities: Json[]): Json[] {
  activities.forEach((a, i) => {
    a.ActivityOrdinal = formatOrdinal(i + 1);
  });
  return activities;
}

/**
 * Why OpenCriteria "M" (opens when the matching member of the preceding activity is completed)
 * cannot hold for an activity placed after `previous`, or undefined when it can or cannot be told.
 */
export function matchedCriteriaProblem(previous: Json | undefined, dimension: string, members: string[]): string | undefined {
  if (!previous) return undefined;
  const name = text(previous.ActivityName);
  const previousDimension = drivingDimensions(previous)[0] ?? '';
  if (upper(previousDimension) !== upper(dimension)) {
    return `the preceding activity "${name}" has the driving dimension ${previousDimension || '(none)'}, not ${upper(dimension)}`;
  }
  const first = (Array.isArray(previous.DriverDims) ? (previous.DriverDims as Json[]) : [])[0] ?? {};
  const sets = Array.isArray(first.HierarchyMemberSets) ? (first.HierarchyMemberSets as Json[]) : [];
  const attributeSets = Array.isArray(first.AttributeMemberSets) ? first.AttributeMemberSets.length : 0;
  if (attributeSets > 0 || sets.some((s) => (text(s.Formula) || 'F') !== 'F' || text(s.HierName))) return undefined;
  const known = new Set(sets.map((s) => text(s.Member?.MemberName).trim().toUpperCase()));
  const missing = members.filter((m) => !known.has(m.trim().toUpperCase()));
  return missing.length > 0 ? `the preceding activity "${name}" has no member ${missing.join(', ')}` : undefined;
}

function insertAt<T>(list: T[], item: T, position: number | undefined): T[] {
  const index = position === undefined ? list.length : Math.min(Math.max(Math.trunc(position), 1), list.length + 1) - 1;
  return [...list.slice(0, index), item, ...list.slice(index)];
}

const roleResource = (activity: Json, humanRole: string): string =>
  text((Array.isArray(activity.ActivityRoles) ? (activity.ActivityRoles as Json[]) : []).find((r) => text(r.HumanRole) === humanRole)?.ResourceId).trim();

async function readableWorkspaces(client: BpfClient, environment: string, template: Json): Promise<Json[]> {
  return [...(await loadWorkspaces(client, environment, template)).values()].filter((w): w is Json => !(w instanceof Error));
}

export interface AddActivityArgs extends TemplateTarget {
  name: string;
  instruction?: string;
  position?: number;
  driving_dimension: string;
  members: string[];
  allow_reopen?: boolean;
  require_review?: boolean;
  open_criteria?: string;
  pattern_template_id?: string;
  pattern_activity?: string | number;
}

export async function bwAddBpfActivity(client: BpfClient, args: AddActivityArgs): Promise<string> {
  const key = templateKey(args.environment, args.template_id);
  const name = args.name.trim();
  const dimension = upper(args.driving_dimension);
  const members = cleanList(args.members);
  if (!name) throw new Error('name is required.');
  if (members.length === 0) throw new Error('members is required: at least one value of the driving dimension, in internal format.');

  const draft = await openDraft(client, args);
  const activities = sortedActivities(draft.template);
  if (activities.some((a) => text(a.ActivityName).trim().toLowerCase() === name.toLowerCase())) {
    throw new Error(`Template ${key} already has an activity called "${name}"; nothing was added.`);
  }

  // The workspace is built after one that exists: its context bar entries cannot be built from nothing.
  let patternTemplate = draft.template;
  if (args.pattern_template_id && upper(args.pattern_template_id) !== upper(args.template_id)) {
    patternTemplate = (await loadTemplate(client, args.environment, args.pattern_template_id, { resolveActions: false })).template;
  }
  const candidates = sortedActivities(patternTemplate).filter((a) => roleResource(a, 'O'));
  const patternActivity =
    args.pattern_activity !== undefined
      ? findActivity(sortedActivities(patternTemplate), args.pattern_activity)
      : (candidates.find((a) => drivingDimensions(a).some((d) => upper(d) === dimension)) ?? candidates[0]);
  const patternId = patternActivity ? roleResource(patternActivity, 'O') : '';
  if (!patternActivity || !patternId) {
    throw new Error(
      `Nothing was added: template ${key} has no activity with a workspace to build the new workspace after. ` +
        'Name one of another template of the environment with pattern_template_id and pattern_activity.',
    );
  }
  const patternResource = await readWorkspace(client, args.environment, patternId);
  const others = (await readableWorkspaces(client, args.environment, draft.template)).filter((w) => w !== patternResource);
  const dims = [...identityDimensions(draft.template)];
  if (!dims.some((d) => upper(d) === dimension)) dims.push(dimension);
  const built = workspaceFromPattern(
    { resource: patternResource, activityName: text(patternActivity.ActivityName), drivingDimension: drivingDimensions(patternActivity)[0] },
    others,
    name,
    dims,
  );

  const draftActivity: Json = {};
  const placed = insertAt(activities, draftActivity, args.position);
  let openCriteria = args.open_criteria ?? (text(patternActivity.OpenCriteria) || 'M');
  const criteriaNotes: string[] = [];
  if (openCriteria === 'M') {
    const problem = matchedCriteriaProblem(placed[placed.indexOf(draftActivity) - 1], dimension, members);
    if (problem && args.open_criteria !== undefined) {
      throw new Error(`Nothing was added: open_criteria "M" opens an activity member by member after the preceding activity, and ${problem}. Use "A" (opens when all preceding activities are completed).`);
    }
    if (problem) {
      openCriteria = 'A';
      criteriaNotes.push(`OpenCriteria was set to A (opens when all preceding activities are completed): M is not possible here, because ${problem}.`);
    }
  }

  const resourceId = await createWorkspace(client, args.environment, built.resource);
  const activity: Json = Object.assign(draftActivity, {
    ActivityInstruction: args.instruction ?? '',
    ActivityMaps: [],
    ActivityName: name,
    ActivityOrdinal: '',
    ActivityRoles: [{ HumanRole: 'O', ResourceId: resourceId }],
    AllowReopen: args.allow_reopen === true,
    DriverDims: [buildDriverDim(dimension, members)],
    OpenCriteria: openCriteria,
    OwnerDeadlineActionD: '',
    RequireReview: args.require_review === true,
    ReviewerDeadlineActionD: '',
  });
  draft.template.Activities = renumberActivities(placed);
  try {
    await saveDraft(client, args, draft.template);
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} The workspace ${resourceId} was created before the template was saved and is not referenced by any activity.`,
    );
  }
  return answer(client, args, `Added activity "${name}" to template ${key} with workspace ${resourceId}, built after the workspace of "${text(patternActivity.ActivityName)}".`, [
    ...draft.notes,
    ...built.notes,
    ...criteriaNotes,
  ]);
}

export interface UpdateActivityArgs extends TemplateTarget {
  activity: string | number;
  new_name?: string;
  instruction?: string;
  driving_dimension?: string;
  members?: string[];
  allow_reopen?: boolean;
  require_review?: boolean;
  open_criteria?: string;
}

export async function bwUpdateBpfActivity(client: BpfClient, args: UpdateActivityArgs): Promise<string> {
  const draft = await openDraft(client, args);
  const activity = findActivity(sortedActivities(draft.template), args.activity);
  const was = text(activity.ActivityName);
  const changed: string[] = [];
  if (args.new_name !== undefined && args.new_name.trim()) {
    activity.ActivityName = args.new_name.trim();
    changed.push('name');
  }
  if (args.instruction !== undefined) {
    activity.ActivityInstruction = args.instruction;
    changed.push('instruction');
  }
  if (args.allow_reopen !== undefined) {
    activity.AllowReopen = args.allow_reopen;
    changed.push('AllowReopen');
  }
  if (args.require_review !== undefined) {
    activity.RequireReview = args.require_review;
    changed.push('RequireReview');
  }
  if (args.open_criteria !== undefined) {
    activity.OpenCriteria = args.open_criteria;
    changed.push('OpenCriteria');
  }

  const oldDimension = drivingDimensions(activity)[0];
  const newDimension = args.driving_dimension !== undefined ? upper(args.driving_dimension) : oldDimension;
  const dimensionChanges = newDimension !== undefined && upper(newDimension) !== upper(oldDimension ?? '');
  if (dimensionChanges || args.members !== undefined) {
    const members = cleanList(args.members);
    if (members.length === 0) throw new Error('members is required with a new driving dimension, and must not be empty: the values of the driving dimension in internal format.');
    if (!newDimension) throw new Error('The activity has no driving dimension; pass driving_dimension with members.');
    const current = Array.isArray(activity.DriverDims) ? (activity.DriverDims as Json[]) : [];
    const replaced = current.flatMap((d) => [
      ...(Array.isArray(d.HierarchyMemberSets) ? (d.HierarchyMemberSets as Json[]) : []).filter((s) => (text(s.Formula) || 'F') !== 'F' || text(s.HierName)),
      ...(Array.isArray(d.AttributeMemberSets) && dimensionChanges ? (d.AttributeMemberSets as Json[]) : []),
    ]);
    if (replaced.length > 0) {
      draft.notes.push(`The activity selected its members through ${replaced.length} hierarchy or attribute selection(s); these were replaced by the single values given.`);
    }
    const fresh = buildDriverDim(newDimension, members);
    activity.DriverDims = dimensionChanges || current.length === 0 ? [fresh] : [{ ...current[0], HierarchyMemberSets: fresh.HierarchyMemberSets }, ...current.slice(1)];
    changed.push(dimensionChanges ? 'driving dimension and members' : 'members');
  }
  if (changed.length === 0) throw new Error('Nothing to change: pass new_name, instruction, driving_dimension, members, allow_reopen, require_review or open_criteria.');

  if (dimensionChanges && newDimension) {
    // The context bar of the workspaces shows the driving dimension, so it follows the change.
    const pool = (await readableWorkspaces(client, args.environment, draft.template)).flatMap((w) => workspaceContextItems(w));
    const dims = [...identityDimensions(draft.template)];
    if (!dims.some((d) => upper(d) === upper(newDimension))) dims.push(newDimension);
    const { items, notes } = buildContextItems(pool, dims, oldDimension);
    for (const role of Array.isArray(activity.ActivityRoles) ? (activity.ActivityRoles as Json[]) : []) {
      const id = text(role.ResourceId).trim();
      if (!id) continue;
      await updateWorkspace(client, args.environment, id, withContextItems(await readWorkspace(client, args.environment, id), items));
    }
    draft.notes.push(...notes);
  }
  await saveDraft(client, args, draft.template);
  return answer(client, args, `Changed ${changed.join(', ')} of activity "${was}".`, draft.notes);
}

export async function bwRemoveBpfActivity(client: BpfClient, args: TemplateTarget & { activity: string | number }): Promise<string> {
  const draft = await openDraft(client, args);
  const activities = sortedActivities(draft.template);
  const activity = findActivity(activities, args.activity);
  const workspaces = (Array.isArray(activity.ActivityRoles) ? (activity.ActivityRoles as Json[]) : []).map((r) => text(r.ResourceId)).filter(Boolean);
  draft.template.Activities = renumberActivities(activities.filter((a) => a !== activity));
  await saveDraft(client, args, draft.template);
  return answer(client, args, `Removed activity "${text(activity.ActivityName)}".`, [
    ...draft.notes,
    ...(workspaces.length ? [`The service deletes the workspace(s) of a removed activity with it: ${workspaces.join(', ')}, with their actions.`] : []),
  ]);
}

export async function bwMoveBpfActivity(client: BpfClient, args: TemplateTarget & { activity: string | number; position: number }): Promise<string> {
  const draft = await openDraft(client, args);
  const activities = sortedActivities(draft.template);
  const activity = findActivity(activities, args.activity);
  const moved = insertAt(activities.filter((a) => a !== activity), activity, args.position);
  draft.template.Activities = renumberActivities(moved);
  await saveDraft(client, args, draft.template);
  return answer(client, args, `Moved activity "${text(activity.ActivityName)}" to position ${moved.indexOf(activity) + 1}.`, draft.notes);
}

// ── Actions ──────────────────────────────────────────────────────────────────

export interface ActionSpec {
  action_type?: ActionType;
  workbook?: string;
  query?: string;
  merge_variables?: boolean;
  variables?: VariableAssignment[];
  role?: string;
  instance?: string;
  alias?: string;
  parameters?: WebAssignment[];
  properties?: Array<{ name: string; value: string }>;
}

export interface ActionTarget extends TemplateTarget {
  activity: string | number;
  human_role?: 'performer' | 'reviewer';
}

interface ActionContext {
  draft: Draft;
  activity: Json;
  resourceId: string;
  resource: Json;
  actions: Json[];
}

async function openActions(client: BpfClient, args: ActionTarget): Promise<ActionContext> {
  const draft = await openDraft(client, args);
  const activity = findActivity(sortedActivities(draft.template), args.activity);
  const role = args.human_role === 'reviewer' ? 'R' : 'O';
  const resourceId = roleResource(activity, role);
  if (!resourceId) {
    throw new Error(`Activity "${text(activity.ActivityName)}" has no workspace for the ${args.human_role ?? 'performer'}; nothing was changed.`);
  }
  const resource = await readWorkspace(client, args.environment, resourceId);
  return { draft, activity, resourceId, resource, actions: workspaceActions(resource) };
}

export function findAction(actions: Json[], ref: string | number): Json {
  const wanted = String(ref).trim();
  const hits = /^\d+$/.test(wanted)
    ? actions.filter((a, i) => (actionOrdinal(a) || i + 1) === Number(wanted))
    : actions.filter((a) => text(a.NAME).trim().toLowerCase() === wanted.toLowerCase());
  if (hits.length === 1) return hits[0];
  const listed = actions.map((a, i) => `${actionOrdinal(a) || i + 1} "${text(a.NAME)}"`).join(', ') || 'none';
  throw new Error(
    hits.length > 1
      ? `Several actions are called "${wanted}"; address the action by its ordinal. Actions: ${listed}.`
      : `The workspace has no action ${/^\d+$/.test(wanted) ? `with ordinal ${Number(wanted)}` : `called "${wanted}"`}. Actions: ${listed}.`,
  );
}

const targetGiven = (spec: ActionSpec): boolean =>
  ['workbook', 'query', 'merge_variables', 'variables', 'role', 'instance', 'alias', 'parameters', 'properties'].some(
    (k) => (spec as Json)[k] !== undefined,
  );

function refuseForeign(type: ActionType, spec: ActionSpec): void {
  const allowed: Record<ActionType, string[]> = {
    open_workbook: ['workbook', 'merge_variables', 'variables'],
    open_query: ['query', 'merge_variables', 'variables'],
    open_web_application: ['role', 'instance', 'alias', 'parameters'],
    open_url: ['properties'],
  };
  const all = ['workbook', 'query', 'merge_variables', 'variables', 'role', 'instance', 'alias', 'parameters', 'properties'];
  const foreign = all.filter((k) => (spec as Json)[k] !== undefined && !allowed[type].includes(k));
  if (foreign.length > 0) {
    throw new Error(`An action of type ${type} does not take ${foreign.join(', ')}; it takes ${allowed[type].join(', ')}. Nothing was changed.`);
  }
}

/** The properties of an action from the convenience parameters, with what stays without a value. */
async function resolveProperties(
  client: BpfClient,
  environment: string,
  ctx: ActionContext,
  type: ActionType,
  spec: ActionSpec,
  existing?: Json,
): Promise<{ properties: Property[]; notes: string[] }> {
  refuseForeign(type, spec);
  const notes: string[] = [];
  const stored = existing ? actionProperties(existing) : [];
  const storedValue = (name: string): string | undefined => stored.find((p) => p.PROPERTY_NAME === name)?.PROPERTY_VALUE;
  const contextDimensions = new Set([...identityDimensions(ctx.draft.template), ...drivingDimensions(ctx.activity)].map(upper));

  if (type === 'open_workbook' || type === 'open_query') {
    const kind = type === 'open_query' ? 'query' : 'workbook';
    const objectName = (type === 'open_query' ? spec.query : spec.workbook) ?? storedValue('name');
    if (!objectName?.trim()) throw new Error(`${kind} is required: the technical name of the ${kind} the action opens.`);
    const { groups } = await readReportVariables(client, objectName, kind);
    const merge = spec.merge_variables ?? storedValue('merge') !== 'false';

    // The layout of a variable group is taken from a stored one: this action, this workspace, the template.
    let patterns = [...storedGroups(stored), ...ctx.actions.flatMap((a) => storedGroups(actionProperties(a)))];
    if (patterns.length === 0) {
      patterns = (await readableWorkspaces(client, environment, ctx.draft.template)).flatMap((w) =>
        workspaceActions(w).flatMap((a) => storedGroups(actionProperties(a))),
      );
    }
    const shape = groupShapeFrom(patterns);
    if (shape.assumed) {
      notes.push(
        'No workbook or query action is stored in this template to take the layout of a variable group from, so the group was ' +
          'written with the documented field names (groupId, groupName, variables). Check the action in the web client.',
      );
    }
    const sameObject = upper(storedValue('name') ?? '') === upper(objectName);
    const kept = new Map<string, Json>();
    if (sameObject) for (const g of storedGroups(stored)) for (const v of g.variables) kept.set(upper(text(v.name)), v);

    const built = buildReportProperties({
      objectName,
      merge,
      groups,
      assignments: spec.variables ?? [],
      contextDimensions,
      shape,
      existing: kept,
    });
    for (const v of built.notPrefilled) {
      notes.push(
        `WARNING: variable ${v.name}${v.mandatory ? ' is MANDATORY and' : ''} gets neither the context nor a value. ` +
          `The ${kind} asks for it on opening; name it in variables to prefill it.`,
      );
    }
    return { properties: built.properties, notes };
  }

  if (type === 'open_web_application') {
    let want = { role: spec.role, instance: spec.instance, alias: spec.alias };
    if (want.role === undefined && want.instance === undefined && want.alias === undefined) {
      let link: Json | undefined;
      try {
        link = JSON.parse(storedValue('linkId') ?? '') as Json;
      } catch {
        // No application stored.
      }
      if (!link) throw new Error('role and instance (or alias) are required: the registered web application the action opens.');
      want = { role: text(ci(link, 'role')), instance: text(ci(link, 'instance')), alias: undefined };
    }
    const { entries } = await readWebApplications(client);
    const entry = findWebApplication(entries, want);
    const { parameters } = await readWebParameters(client, entry);
    const kept = new Map(stored.filter((p) => p.PROPERTY_NAME !== 'linkId').map((p) => [p.PROPERTY_NAME, p.PROPERTY_VALUE]));
    const built = buildWebApplicationProperties(entry, parameters, spec.parameters ?? [], contextDimensions, kept);
    for (const p of built.notPrefilled) notes.push(`WARNING: parameter ${p} gets neither the context nor a value; name it in parameters to prefill it.`);
    return { properties: built.properties, notes };
  }

  if (spec.properties === undefined) {
    if (existing) return { properties: stored, notes };
    throw new Error(
      'properties is required for an action of type open_url: its property names are not part of the documented protocol, ' +
        'so they are passed as they are stored. Read a template that has such an action in raw format to see them.',
    );
  }
  return { properties: spec.properties.map((p) => ({ PROPERTY_NAME: p.name, PROPERTY_VALUE: p.value })), notes };
}

async function saveActions(client: BpfClient, args: ActionTarget, ctx: ActionContext, actions: Json[]): Promise<void> {
  await updateWorkspace(client, args.environment, ctx.resourceId, withWorkspaceActions(ctx.resource, renumberActions(actions)));
}

export interface AddActionArgs extends ActionTarget, ActionSpec {
  action_type: ActionType;
  name: string;
  description?: string;
  position?: number;
}

export async function bwAddBpfAction(client: BpfClient, args: AddActionArgs): Promise<string> {
  if (!(args.action_type in ACTION_TYPES)) throw new Error(`action_type must be one of ${Object.keys(ACTION_TYPES).join(', ')}.`);
  if (!args.name?.trim()) throw new Error('name is required: the text the action shows in the workspace.');
  const ctx = await openActions(client, args);
  const { properties, notes } = await resolveProperties(client, args.environment, ctx, args.action_type, args);
  const action = buildAction(args.action_type, args.name.trim(), args.description ?? '', properties, args.environment);
  await saveActions(client, args, ctx, insertAt(ctx.actions, action, args.position));
  return answer(client, args, `Added action "${args.name.trim()}" (${args.action_type}) to activity "${text(ctx.activity.ActivityName)}".`, [...ctx.draft.notes, ...notes]);
}

export interface UpdateActionArgs extends ActionTarget, ActionSpec {
  action: string | number;
  new_name?: string;
  description?: string;
}

export async function bwUpdateBpfAction(client: BpfClient, args: UpdateActionArgs): Promise<string> {
  const ctx = await openActions(client, args);
  const action = findAction(ctx.actions, args.action);
  const was = text(action.NAME);
  const type = actionTypeOf(action);
  const notes: string[] = [];
  const next: Json = structuredClone(action);
  if (args.action_type !== undefined && args.action_type !== type) {
    throw new Error(`Action "${was}" is of type ${type ?? text(action.TASK_NAME)}; the type of an action cannot be changed. Remove it and add one of type ${args.action_type}.`);
  }
  if (args.new_name !== undefined && args.new_name.trim()) next.NAME = args.new_name.trim();
  if (args.description !== undefined) next.DESCRIPTION = args.description;
  if (targetGiven(args)) {
    if (!type) throw new Error(`Action "${was}" is of type ${text(action.TASK_NAME)}, whose properties this tool cannot build; only its name and description can be changed.`);
    const resolved = await resolveProperties(client, args.environment, ctx, type, args, action);
    next.BODY = { ...(next.BODY ?? {}), T_PROPERTY: resolved.properties };
    notes.push(...resolved.notes);
  } else if (args.new_name === undefined && args.description === undefined) {
    throw new Error('Nothing to change: pass new_name, description, or the parameters of the action type.');
  }
  await saveActions(client, args, ctx, ctx.actions.map((a) => (a === action ? next : a)));
  return answer(client, args, `Changed action "${was}" of activity "${text(ctx.activity.ActivityName)}".`, [...ctx.draft.notes, ...notes]);
}

export async function bwRemoveBpfAction(client: BpfClient, args: ActionTarget & { action: string | number }): Promise<string> {
  const ctx = await openActions(client, args);
  const action = findAction(ctx.actions, args.action);
  await saveActions(client, args, ctx, ctx.actions.filter((a) => a !== action));
  return answer(client, args, `Removed action "${text(action.NAME)}" from activity "${text(ctx.activity.ActivityName)}".`, ctx.draft.notes);
}

export async function bwMoveBpfAction(client: BpfClient, args: ActionTarget & { action: string | number; position: number }): Promise<string> {
  const ctx = await openActions(client, args);
  const action = findAction(ctx.actions, args.action);
  const moved = insertAt(ctx.actions.filter((a) => a !== action), action, args.position);
  await saveActions(client, args, ctx, moved);
  return answer(client, args, `Moved action "${text(action.NAME)}" to position ${moved.indexOf(action) + 1} in activity "${text(ctx.activity.ActivityName)}".`, ctx.draft.notes);
}
