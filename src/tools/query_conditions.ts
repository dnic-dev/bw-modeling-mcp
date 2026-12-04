import { BwClient } from '../bw-client.js';
import {
  withQueryDocument,
  escapeXml,
  unescapeXml,
  allocateVirtualId,
  locateMainComponentRegion,
  matchDimensionElement,
  resolveVariable,
  embedVariableDefinitions,
  removeSubComponentById,
  escapeRegex,
  ResolvedVariable,
} from './query_update.js';
import { listStructures, resolveStructureMember, Structure } from './query_cells.js';

/**
 * bw_update_query_conditions — conditions of a BW Query.
 *
 * A condition restricts the rows or columns shown to those whose key figure values meet
 * its parameters, such as the ten largest or everything above a threshold. It is a
 * Qry:conditions element of the mainComponent, after the axes:
 *
 *   Qry:tokens                one SelectionTokenForCondition per parameter: the operator, a
 *                             fromValue (Value, or VariableCIN with the variable embedded
 *                             as a subComponent), a toValue for the two interval operators,
 *                             and firstMember / secondMember naming the structure members
 *                             the parameter looks at
 *   assignment                which characteristics the condition applies to; "individual"
 *                             lists them in Qry:assignedCharacteristics
 *   active / ignoreNulls      attributes
 *
 * "First" and "second" structure follow firstCustomDimension, as for cells and exceptions.
 */

export const CONDITION_OPERATORS = [
  'Equal', 'NotEqualTo', 'LessThan', 'GreaterThan', 'LessEqual', 'GreaterEqual', 'Between', 'NotBetween',
  'TopN', 'BottomN', 'Top%', 'Bottom%', 'TopSUM', 'BottomSUM',
] as const;
export type ConditionOperator = typeof CONDITION_OPERATORS[number];

export const CONDITION_ASSIGNMENTS = ['allIndependently', 'mostDetailedAlongRows', 'mostDetailedAlongColumns', 'individual'] as const;
export type ConditionAssignment = typeof CONDITION_ASSIGNMENTS[number];

export interface ConditionParameter {
  /** The structure member(s) the parameter looks at, by description or id: one per structure. */
  members: string[];
  operator: ConditionOperator;
  value?: string | number;
  /** Formula variable supplying the value instead. */
  variable?: string;
  /** Upper bound for Between and NotBetween. */
  to_value?: string | number;
  to_variable?: string;
}

export interface ConditionOperation {
  action: 'add_condition' | 'update_condition' | 'remove_condition';
  /** Id or description of an existing condition (update_condition, remove_condition). */
  condition?: string;
  description?: string;
  parameters?: ConditionParameter[];
  active?: boolean;
  ignore_nulls?: boolean;
  assignment?: ConditionAssignment;
  /** Characteristics of the rows or columns the condition applies to; implies assignment "individual". */
  characteristics?: string[];
}

export interface UpdateQueryConditionsArgs {
  query_name: string;
  operations: ConditionOperation[];
  transport?: string;
}

export interface ConditionElement {
  id: string;
  description: string;
  start: number;
  end: number;
  full: string;
}

interface ConditionReport {
  action: string;
  condition: string;
  id: string;
  changes: string[];
}

const CONDITION_RE = /<Qry:conditions\b[^>]*?(\/>|>[\s\S]*?<\/Qry:conditions>)/g;
const TOKEN_RE = /<Qry:tokens\b[^>]*?(\/>|>[\s\S]*?<\/Qry:tokens>)/g;
const INTERVAL_OPERATORS: readonly string[] = ['Between', 'NotBetween'];

export function findConditions(doc: string): ConditionElement[] {
  const region = locateMainComponentRegion(doc, 'condition lookup');
  const sub = doc.slice(region.start, region.end);
  const out: ConditionElement[] = [];
  CONDITION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CONDITION_RE.exec(sub)) !== null) {
    const full = m[0];
    const openTag = full.match(/^<Qry:conditions\b[^>]*?\/?>/)?.[0] ?? full;
    out.push({
      id: openTag.match(/\bid="([^"]+)"/)?.[1] ?? '',
      description: unescapeXml(full.match(/<Qry:description\b[^>]*\bvalue="([^"]*)"/)?.[1] ?? ''),
      start: region.start + m.index,
      end: region.start + m.index + full.length,
      full,
    });
  }
  return out;
}

function resolveCondition(doc: string, ref: string, context: string): ConditionElement {
  const all = findConditions(doc);
  const byId = all.filter((c) => c.id === ref);
  const hits = byId.length > 0 ? byId : all.filter((c) => c.description === ref);
  if (hits.length === 0) {
    const known = all.map((c) => `'${c.description}'`).join(', ') || 'none';
    throw new Error(`${context}: no condition with id or description '${ref}' (conditions: ${known}).`);
  }
  if (hits.length > 1) {
    throw new Error(`${context}: '${ref}' matches ${hits.length} conditions (${hits.map((h) => h.id).join(', ')}). Use the id.`);
  }
  return hits[0];
}

function checkParameters(parameters: ConditionParameter[], context: string): void {
  if (!Array.isArray(parameters) || parameters.length === 0) throw new Error(`${context}: parameters must name at least one.`);
  parameters.forEach((p, i) => {
    const where = `${context}, parameter ${i + 1}`;
    if (!(CONDITION_OPERATORS as readonly string[]).includes(p.operator)) {
      throw new Error(`${where}: operator '${p.operator}' is not valid; use one of ${CONDITION_OPERATORS.join(', ')}.`);
    }
    if (!Array.isArray(p.members) || p.members.length === 0) {
      throw new Error(`${where}: members must name the structure member the parameter looks at.`);
    }
    const number = (value: string | number | undefined, name: string) => {
      if (value === undefined || value === '') return false;
      if (!Number.isFinite(Number(value))) throw new Error(`${where}: ${name} '${value}' is not a number.`);
      return true;
    };
    const hasValue = number(p.value, 'value');
    if (hasValue === Boolean(p.variable)) throw new Error(`${where}: give either value or variable.`);
    const hasTo = number(p.to_value, 'to_value');
    if (INTERVAL_OPERATORS.includes(p.operator)) {
      if (hasTo === Boolean(p.to_variable)) throw new Error(`${where}: ${p.operator} needs either to_value or to_variable.`);
    } else if (hasTo || p.to_variable) {
      throw new Error(`${where}: to_value and to_variable belong to Between and NotBetween only.`);
    }
  });
}

function valueEl(tag: 'fromValue' | 'toValue', value: string | number | undefined, variableName: string | undefined, variables: Map<string, ResolvedVariable>): string {
  if (variableName) {
    const name = variableName.toUpperCase();
    const variable = variables.get(name);
    if (!variable) throw new Error(`Variable '${name}' was not resolved.`);
    return `<Qry:${tag}>\n      <Qry:type>VariableCIN</Qry:type>\n      <Qry:value>${escapeXml(name)}</Qry:value>\n` +
      `      <Qry:variable>${variable.componentId}</Qry:variable>\n    </Qry:${tag}>`;
  }
  return `<Qry:${tag}>\n      <Qry:type>Value</Qry:type>\n      <Qry:value>${escapeXml(String(value).trim())}</Qry:value>\n    </Qry:${tag}>`;
}

function buildTokens(structures: Structure[], parameters: ConditionParameter[], variables: Map<string, ResolvedVariable>, context: string): string {
  return parameters.map((p, i) => {
    const where = `${context}, parameter ${i + 1}`;
    const byOrdinal = new Map<1 | 2, string>();
    for (const ref of p.members) {
      const hit = resolveStructureMember(structures, ref, where);
      if (byOrdinal.has(hit.ordinal)) {
        throw new Error(`${where}: '${ref}' is the second member of the same structure; give one member per structure.`);
      }
      byOrdinal.set(hit.ordinal, hit.id);
    }
    if (byOrdinal.size !== structures.length) {
      throw new Error(`${where}: the query has ${structures.length} structures; give one member of each.`);
    }
    const reference = (tag: string, ordinal: 1 | 2) => {
      const member = byOrdinal.get(ordinal);
      const structure = structures.find((s) => s.ordinal === ordinal);
      return member && structure ? `\n    <Qry:${tag} customDimension="${structure.id}" member="${member}"/>` : '';
    };
    const to = INTERVAL_OPERATORS.includes(p.operator) ? '\n    ' + valueEl('toValue', p.to_value, p.to_variable, variables) : '';
    return `<Qry:tokens xsi:type="Qry:SelectionTokenForCondition" operator="${escapeXml(p.operator)}">` +
      `${reference('firstMember', 1)}${reference('secondMember', 2)}\n    ${valueEl('fromValue', p.value, p.variable, variables)}${to}\n  </Qry:tokens>`;
  }).join('\n  ');
}

/** The characteristics of an individual assignment, checked against the rows and columns. */
function checkCharacteristics(doc: string, characteristics: string[], context: string): string[] {
  const out: string[] = [];
  for (const raw of characteristics) {
    const iobj = raw.toUpperCase();
    const dim = matchDimensionElement(doc, iobj);
    if (!dim || dim.container === 'free') {
      throw new Error(`${context}: '${iobj}' is not in the rows or columns; a condition applies to characteristics of the drilldown.`);
    }
    if (!out.includes(iobj)) out.push(iobj);
  }
  return out;
}

function buildCondition(
  id: string,
  description: string,
  tokens: string,
  flags: { active: boolean; ignoreNulls: boolean },
  assignment: ConditionAssignment,
  characteristics: string[],
): string {
  const assigned = characteristics.map((c) => `\n  <Qry:assignedCharacteristics>${escapeXml(c)}</Qry:assignedCharacteristics>`).join('');
  return `<Qry:conditions id="${id}" infoObject="1CONDITION" active="${flags.active}" ignoreNulls="${flags.ignoreNulls}" assignment="${assignment}">
  <Qry:defaultHint/>
  <Qry:description default="false" value="${escapeXml(description)}"/>${assigned}
  ${tokens}
</Qry:conditions>`;
}

/** After the last condition, or else right after the axes. */
function insertCondition(doc: string, xml: string): string {
  const existing = findConditions(doc);
  let at: number;
  if (existing.length > 0) {
    at = existing[existing.length - 1].end;
  } else {
    const region = locateMainComponentRegion(doc, 'condition insertion');
    const sub = doc.slice(region.start, region.end);
    const axisRe = /<Qry:(rows|columns|free)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
    let axisEnd = -1;
    let m: RegExpExecArray | null;
    while ((m = axisRe.exec(sub)) !== null) axisEnd = m.index + m[0].length;
    if (axisEnd < 0) throw new Error('The query has no axes; a condition needs a key figure in the layout.');
    at = region.start + axisEnd;
  }
  return doc.slice(0, at) + '\n' + xml + doc.slice(at);
}

function parameterVariables(parameters: ConditionParameter[] | undefined): string[] {
  return (parameters ?? []).flatMap((p) => [p.variable, p.to_variable]).filter((v): v is string => Boolean(v)).map((v) => v.toUpperCase());
}

/** Drop variable subComponents the removed XML referenced and nothing references any more. */
function dropUnusedVariables(doc: string, removedXml: string): string {
  let out = doc;
  for (const m of removedXml.matchAll(/<Qry:variable>([^<]+)<\/Qry:variable>/g)) {
    const id = m[1];
    const stillUsed = new RegExp(`<Qry:variable>${escapeRegex(id)}</Qry:variable>|\\bvariable="${escapeRegex(id)}"`).test(
      out.replace(/<Qry:subComponents\b[^>]*?(\/>|>[\s\S]*?<\/Qry:subComponents>)/g, '')
    );
    if (!stillUsed) out = removeSubComponentById(out, id);
  }
  return out;
}

function assignmentOf(op: ConditionOperation, current: { assignment: ConditionAssignment; characteristics: string[] }, doc: string, context: string) {
  if (op.assignment !== undefined && !(CONDITION_ASSIGNMENTS as readonly string[]).includes(op.assignment)) {
    throw new Error(`${context}: assignment '${op.assignment}' is not valid; use one of ${CONDITION_ASSIGNMENTS.join(', ')}.`);
  }
  const given = op.characteristics && op.characteristics.length > 0 ? checkCharacteristics(doc, op.characteristics, context) : undefined;
  const assignment = op.assignment ?? (given ? 'individual' : current.assignment);
  if (assignment !== 'individual') {
    if (given) throw new Error(`${context}: characteristics belong to the assignment "individual", not to "${assignment}".`);
    return { assignment, characteristics: [] as string[] };
  }
  const characteristics = given ?? current.characteristics;
  if (characteristics.length === 0) throw new Error(`${context}: the assignment "individual" needs characteristics.`);
  return { assignment, characteristics };
}

function applyOperation(
  state: { doc: string },
  op: ConditionOperation,
  variables: Map<string, ResolvedVariable>,
  reports: ConditionReport[],
): void {
  const structures = listStructures(state.doc);
  switch (op.action) {
    case 'add_condition': {
      if (!op.description) throw new Error('description is required.');
      if (!op.parameters) throw new Error('parameters are required.');
      checkParameters(op.parameters, 'add_condition');
      if (structures.length === 0) {
        throw new Error('The query has no structure; a condition is evaluated on the members of the key figure structure.');
      }
      if (findConditions(state.doc).some((c) => c.description === op.description)) {
        throw new Error(`A condition named '${op.description}' already exists; change it with update_condition.`);
      }
      const { assignment, characteristics } = assignmentOf(op, { assignment: 'allIndependently', characteristics: [] }, state.doc, 'add_condition');
      const id = allocateVirtualId(state.doc);
      const xml = buildCondition(
        id,
        op.description,
        buildTokens(structures, op.parameters, variables, 'add_condition'),
        { active: op.active ?? true, ignoreNulls: op.ignore_nulls ?? true },
        assignment,
        characteristics,
      );
      state.doc = insertCondition(state.doc, xml);
      reports.push({
        action: 'add_condition',
        condition: op.description,
        id,
        changes: [...op.parameters.map(formatParameter), `applies to ${describeAssignment(assignment, characteristics)}`],
      });
      return;
    }
    case 'update_condition': {
      if (!op.condition) throw new Error('condition is required.');
      const target = resolveCondition(state.doc, op.condition, 'update_condition');
      const openTag = target.full.match(/^<Qry:conditions\b[^>]*?\/?>/)?.[0] ?? '';
      const changes: string[] = [];
      const description = op.description ?? target.description;
      if (op.description !== undefined && op.description !== target.description) changes.push(`description '${op.description}'`);
      let tokens = (target.full.match(TOKEN_RE) ?? []).join('\n  ');
      if (op.parameters) {
        checkParameters(op.parameters, 'update_condition');
        tokens = buildTokens(structures, op.parameters, variables, 'update_condition');
        changes.push(...op.parameters.map(formatParameter));
      }
      const current = {
        assignment: (openTag.match(/\bassignment="([^"]+)"/)?.[1] ?? 'allIndependently') as ConditionAssignment,
        characteristics: [...target.full.matchAll(/<Qry:assignedCharacteristics>([^<]+)<\/Qry:assignedCharacteristics>/g)].map((m) => unescapeXml(m[1])),
      };
      const { assignment, characteristics } = assignmentOf(op, current, state.doc, 'update_condition');
      if (op.assignment !== undefined || op.characteristics !== undefined) {
        changes.push(`applies to ${describeAssignment(assignment, characteristics)}`);
      }
      const flags = {
        active: op.active ?? !/\bactive="false"/.test(openTag),
        ignoreNulls: op.ignore_nulls ?? /\bignoreNulls="true"/.test(openTag),
      };
      if (op.active !== undefined) changes.push(op.active ? 'active' : 'inactive');
      if (op.ignore_nulls !== undefined) changes.push(op.ignore_nulls ? 'ignores empty values' : 'evaluates empty values');
      if (changes.length === 0) throw new Error('Nothing to change: pass description, parameters, assignment, characteristics or a flag.');
      const xml = buildCondition(target.id, description, tokens, flags, assignment, characteristics);
      let doc = state.doc.slice(0, target.start) + xml + state.doc.slice(target.end);
      if (op.parameters) doc = dropUnusedVariables(doc, target.full);
      state.doc = doc;
      reports.push({ action: 'update_condition', condition: description, id: target.id, changes });
      return;
    }
    case 'remove_condition': {
      if (!op.condition) throw new Error('condition is required.');
      const target = resolveCondition(state.doc, op.condition, 'remove_condition');
      const before = state.doc.slice(0, target.start).replace(/\n[ \t]*$/, '');
      state.doc = dropUnusedVariables(before + state.doc.slice(target.end), target.full);
      reports.push({ action: 'remove_condition', condition: target.description, id: target.id, changes: ['removed'] });
      return;
    }
    default:
      throw new Error(`Unknown condition action '${String((op as { action?: string }).action)}'.`);
  }
}

function describeAssignment(assignment: ConditionAssignment, characteristics: string[]): string {
  switch (assignment) {
    case 'individual': return characteristics.join(', ');
    case 'mostDetailedAlongRows': return 'the most detailed characteristic along the rows';
    case 'mostDetailedAlongColumns': return 'the most detailed characteristic along the columns';
    default: return 'all characteristics of the drilldown independently';
  }
}

function formatParameter(p: ConditionParameter): string {
  const low = p.variable ? `variable ${p.variable.toUpperCase()}` : String(p.value);
  const high = p.to_variable ? `variable ${p.to_variable.toUpperCase()}` : p.to_value !== undefined && p.to_value !== '' ? String(p.to_value) : undefined;
  return `${p.members.join(' / ')} ${p.operator} ${low}${high !== undefined ? ` and ${high}` : ''}`;
}

/** Apply all operations to a query document; exported for offline tests. */
export function applyConditionOperations(
  doc: string,
  operations: ConditionOperation[],
  variables: Map<string, ResolvedVariable> = new Map(),
): { doc: string; reports: ConditionReport[] } {
  const state = { doc: embedVariableDefinitions(doc, [...variables.values()]) };
  const reports: ConditionReport[] = [];
  operations.forEach((op, i) => {
    try {
      applyOperation(state, op, variables, reports);
    } catch (err) {
      throw new Error(`Operation ${i + 1} (${op.action}): ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  return { doc: state.doc, reports };
}

export async function bwUpdateQueryConditions(client: BwClient, args: UpdateQueryConditionsArgs): Promise<string> {
  if (!args.query_name) throw new Error('query_name is required.');
  if (!Array.isArray(args.operations) || args.operations.length === 0) throw new Error('operations must be a non-empty array.');
  const variables = new Map<string, ResolvedVariable>();
  for (const name of new Set(args.operations.flatMap((op) => parameterVariables(op.parameters)))) {
    const resolved = await resolveVariable(client, name);
    if (resolved.characteristic !== '1FORMULA') {
      throw new Error(`Variable '${name}' is not a formula variable; a condition parameter takes a formula variable.`);
    }
    variables.set(name, resolved);
  }
  let reports: ConditionReport[] = [];
  const { messages } = await withQueryDocument(client, args.query_name, (xml) => {
    const result = applyConditionOperations(xml, args.operations, variables);
    reports = result.reports;
    return result.doc;
  }, args.transport);
  return JSON.stringify({
    success: true,
    query_name: args.query_name.toUpperCase(),
    operations: reports,
    note: 'Ids starting with !VIRTUAL- are placeholders the server replaced on save; bw_get_query shows the final ids.',
    check_messages: messages,
  });
}
