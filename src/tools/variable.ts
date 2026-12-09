import { BwClient, createClientFromEnv, bwSeg, lockSessionHeader, resolveMasterSystem } from '../bw-client.js';
import { resolveLogonUser } from './logon_user.js';
import { readAttributes } from './query_characteristic.js';
import { queryTable } from './metadata_sql.js';
import {
  QUERY_ACCEPT_LIST,
  queryWriteMediaType,
  variableAccept,
  variableWriteMediaType,
} from './query.js';

export const FORMULA_DIMENSIONS = ['Number', 'Amount', 'Quantity', 'Price', 'Quota', 'Date', 'Time'] as const;
export type FormulaDimension = (typeof FORMULA_DIMENSIONS)[number];

/** Pseudo InfoObject every formula variable is defined on. */
export const FORMULA_IOBJ = '1FORMULA';

/** Pseudo InfoObject of a text variable that is not replaced from a characteristic. */
export const TEXT_IOBJ = '1TEXT';

export const TEXT_REPLACEMENT_TYPES = ['Key', 'ExternalCharacteristic', 'Name'] as const;
export const TEXT_REPLACEMENT_INTERVALS = ['FromValue', 'ToValue', 'Difference'] as const;

export interface CreateVariableArgs {
  variable_name: string;
  iobj_name?: string;
  description: string;
  development_class?: string;
  ready_for_input?: boolean;
  reusable?: boolean;
  represents?: 'Interval' | 'SingleValue' | 'SeveralSingleValues' | 'SelectionOption';
  processing_type?: 'UserEntry' | 'CustomerExit' | 'Authorization' | 'ReplacementPath';
  variable_type?: 'CharacteristicValue' | 'Hierarchy' | 'HierarchyNodes' | 'Formula' | 'Text';
  input_type?: 'Optional' | 'MandatoryWithInitial' | 'MandatoryWithoutInitial';
  /** Formula variables only: what the value stands for. */
  dimension?: FormulaDimension;
  /** Formula variables only: the value proposed on the variable screen. */
  default_value?: number;
  /** Characteristic value variables: the values proposed on the variable screen. */
  default_values?: VariableDefaultValue[];
  /** Hierarchy variables: the hierarchy proposed on the variable screen. */
  default_hierarchy?: string;
  /** Hierarchy node variables: the node proposed on the variable screen. */
  default_node?: VariableDefaultNode;
  /** Formula variables of dimension Amount or Price: the currency key. */
  currency?: string;
  /** Formula variables of dimension Quantity or Price: the unit of measure. */
  unit?: string;
  /** Text variables by replacement path: what of the characteristic value the text shows. */
  replacement_type?: (typeof TEXT_REPLACEMENT_TYPES)[number];
  /** Text variables by replacement path: which bound of the value is shown. */
  replacement_interval?: (typeof TEXT_REPLACEMENT_INTERVALS)[number];
  /** Text variables by replacement path: first character shown, counted from 0. */
  offset_start?: number;
  /** Text variables by replacement path: number of characters shown; 0 shows the rest. */
  offset_length?: number;
  /** Text variables by replacement path: a characteristic variable on the same characteristic to read the value from. */
  replacement_variable?: string;
  /** Formula variables by replacement path: the attribute of the characteristic the number is read from; the key when left out. */
  replacement_attribute?: string;
  master_language?: string;
  package?: string;
  transport?: string;
}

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
 * Parse the atom feed the create POST returns. Every entry carries a messageType
 * and an atom:title. A messageType of "Error" is a failure (thrown); Information
 * and Warning entries are collected and returned.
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
      messages.push(`${messageType || 'Message'}: ${title}`);
    }
  }
  if (errorTitles.length > 0) {
    throw new Error(`${what} failed:\n${errorTitles.join('\n')}`);
  }
  return messages;
}

/** Decimal separator of a USR01-DCPFM setting: "X" is 1,234,567.89, blank and "Y" use a comma. */
export function decimalSeparatorOf(dcpfm: string): '.' | ',' {
  return dcpfm.trim().toUpperCase() === 'X' ? '.' : ',';
}

/**
 * The decimal notation of the logon user, or undefined when it cannot be read.
 *
 * A formula variable's default value is parsed in this notation on every write and shown in
 * it on every read; the `internalValue` attribute is ignored. With a comma notation "2.5"
 * is stored as 25 and still reported as consistent, so a fractional value must never be
 * sent without knowing it. `@sy-uname` makes the lookup work under principal propagation,
 * where the server has no configured user name.
 */
export async function userDecimalSeparator(client: BwClient): Promise<'.' | ',' | undefined> {
  try {
    const rows = await queryTable(client, 'SELECT bname, dcpfm FROM usr01 WHERE bname = @sy-uname', 1);
    return rows.length ? decimalSeparatorOf(rows[0].DCPFM ?? '') : undefined;
  } catch {
    return undefined;
  }
}

/** Render a number in the user's notation, without thousands separators. */
export function formatDecimal(value: number, separator: '.' | ','): string {
  if (!Number.isFinite(value)) throw new Error('default_value must be a finite number.');
  let text = String(value);
  if (/e/i.test(text)) text = value.toFixed(10).replace(/\.?0+$/, '');
  return separator === ',' ? text.replace('.', ',') : text;
}

/** Parse a value BW shows in the user's notation ("-3,75000", "2.50000", "1.234,5") back to a number. */
export function parseDecimal(text: string, separator: '.' | ','): number | undefined {
  let t = text.trim().replace(/\s/g, '');
  if (!t) return undefined;
  if (t.endsWith('-')) t = '-' + t.slice(0, -1);
  const thousands = separator === ',' ? '.' : ',';
  t = t.split(thousands).join('');
  if (separator === ',') t = t.replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** The default value as the backend must receive it, refusing a fraction it would misread. */
export async function formulaDefaultLiteral(client: BwClient, value: number): Promise<string> {
  if (Number.isInteger(value)) return formatDecimal(value, '.');
  const separator = await userDecimalSeparator(client);
  if (!separator) {
    throw new Error(
      'The decimal notation of the logon user could not be read (USR01 through ADT DataPreview), and ' +
        'BW parses a fractional default value in that notation — with the wrong separator 2.5 is ' +
        'stored as 25. Only whole-number defaults can be set without it.'
    );
  }
  return formatDecimal(value, separator);
}

/** One default value of a characteristic value variable. */
export interface VariableDefaultValue {
  value: string;
  /** Upper bound; makes the entry an interval. */
  high?: string;
  /** Comparison for a single value of a selection option; an interval is always Between. */
  operator?: (typeof DEFAULT_VALUE_OPERATORS)[number];
  /** Selection option only: exclude the value or interval. */
  exclude?: boolean;
}

export const DEFAULT_VALUE_OPERATORS = ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan'] as const;
export type VariableRepresents = 'Interval' | 'SingleValue' | 'SeveralSingleValues' | 'SelectionOption';

/**
 * The default values a variable can hold follow what it represents: one value, one interval,
 * several values, or any mix of values, comparisons, intervals and exclusions.
 */
export function checkDefaultValues(represents: string, values: VariableDefaultValue[]): void {
  if (!Array.isArray(values)) throw new Error('default_values must be a list.');
  const seen = new Set<string>();
  values.forEach((v, i) => {
    const where = `default_values, entry ${i + 1}`;
    if (v === null || typeof v !== 'object' || v.value === undefined || String(v.value) === '') {
      throw new Error(`${where}: value is required.`);
    }
    const isInterval = v.high !== undefined && String(v.high) !== '';
    if (v.operator !== undefined && !(DEFAULT_VALUE_OPERATORS as readonly string[]).includes(v.operator)) {
      throw new Error(`${where}: operator '${v.operator}' is not valid; use one of ${DEFAULT_VALUE_OPERATORS.join(', ')}.`);
    }
    if (isInterval && v.operator !== undefined) throw new Error(`${where}: an interval takes no operator.`);
    const plain = !isInterval && (v.operator ?? 'Equal') === 'Equal' && !v.exclude;
    if (represents === 'Interval') {
      if (!isInterval || v.exclude) throw new Error(`${where}: a variable representing an interval takes one interval (value and high).`);
    } else if (represents !== 'SelectionOption' && !plain) {
      throw new Error(`${where}: a variable representing ${represents === 'SingleValue' ? 'a single value' : 'several single values'} takes plain values; intervals, operators and exclusions need a selection option.`);
    }
    const key = `${v.exclude ? '!' : ''}${v.operator ?? ''}|${v.value}|${v.high ?? ''}`;
    if (seen.has(key)) throw new Error(`${where}: '${v.value}' is listed twice.`);
    seen.add(key);
  });
  if (values.length > 1 && (represents === 'SingleValue' || represents === 'Interval')) {
    throw new Error(`default_values: a variable representing ${represents === 'SingleValue' ? 'a single value' : 'an interval'} takes one entry, not ${values.length}.`);
  }
}

/** The defaultValues selection of a characteristic value variable. */
export function characteristicDefaultXml(iobjName: string, values: VariableDefaultValue[]): string {
  if (values.length === 0) return defaultSelectionXml(iobjName);
  const bound = (tag: string, value: string) => {
    const v = escapeXml(String(value));
    return `<Qry:${tag} internalValue="${v}"><Qry:type>Value</Qry:type><Qry:value>${v}</Qry:value></Qry:${tag}>`;
  };
  const tokens = values.map((v) => {
    const isInterval = v.high !== undefined && String(v.high) !== '';
    return `<Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter"${v.exclude ? ' exclude="true"' : ''} operator="${isInterval ? 'Between' : v.operator ?? 'Equal'}">` +
      bound('fromValue', v.value) +
      (isInterval ? bound('toValue', v.high!) : '') +
      `</Qry:tokens>`;
  }).join('');
  return `<Qry:selections infoObject="${iobjName}" paramSelectionType="Default" usageType="asFilter">${tokens}</Qry:selections>`;
}

/** The node a hierarchy node variable proposes. */
export interface VariableDefaultNode {
  hierarchy: string;
  node: string;
  /** Which node is meant where a text node and a characteristic value share the name. */
  node_type?: 'text' | 'value';
}

export type PreparedHierarchyDefault =
  | { kind: 'hierarchy'; hierarchy: string }
  | { kind: 'node'; hierarchy: string; node: string; text: string; nodeInfoObject: string };

const TEXT_NODE_INFOOBJECT = '0HIER_NODE';

/**
 * Check the default of a hierarchy or hierarchy node variable against the hierarchies of its
 * characteristic. The backend stores any name and reports the variable as consistent, so a
 * hierarchy or node that does not exist is refused here. Returns null to remove the default
 * and undefined when the arguments leave it alone.
 */
export async function prepareHierarchyDefault(
  client: BwClient,
  characteristic: string,
  variableType: string,
  args: { default_hierarchy?: string | null; default_node?: VariableDefaultNode | null },
): Promise<PreparedHierarchyDefault | null | undefined> {
  if (args.default_hierarchy === undefined && args.default_node === undefined) return undefined;
  if (args.default_hierarchy !== undefined && variableType !== 'Hierarchy') {
    throw new Error('default_hierarchy applies to hierarchy variables (variable_type "Hierarchy"). A hierarchy node variable takes default_node, with the hierarchy of the node in it.');
  }
  if (args.default_node !== undefined && variableType !== 'HierarchyNodes') {
    throw new Error('default_node applies to hierarchy node variables (variable_type "HierarchyNodes").');
  }
  const hierarchyApi = await import('./hierarchy.js');
  // The hierarchies are read through an interface a classic release does not have, and the
  // default cannot be checked without it.
  const reading = async <T>(read: () => Promise<T>): Promise<T> =>
    read().catch((err: Error) => {
      if (!/HTTP 404/.test(err.message)) throw err;
      throw new Error('A default hierarchy or node cannot be set on this release: its hierarchies cannot be read to check the default against.');
    });
  const listHierarchies = (cha: string) => reading(() => hierarchyApi.listHierarchies(client, cha));
  const hierarchyNodesByName = (cha: string, name: string) => reading(() => hierarchyApi.hierarchyNodesByName(client, cha, name));
  if (variableType === 'Hierarchy') {
    if (!args.default_hierarchy) return null;
    const wanted = args.default_hierarchy.trim().toUpperCase();
    const names = [...new Set((await listHierarchies(characteristic)).map((h) => h.hienm.toUpperCase()))];
    if (!names.includes(wanted)) {
      throw new Error(`Characteristic ${characteristic} has no hierarchy named ${wanted}.` + (names.length ? ` It has: ${names.join(', ')}.` : ' It has no hierarchy.'));
    }
    return { kind: 'hierarchy', hierarchy: wanted };
  }
  const spec = args.default_node;
  if (!spec) return null;
  if (!spec.hierarchy || !spec.node) throw new Error('default_node needs hierarchy and node.');
  const hierarchy = spec.hierarchy.trim().toUpperCase();
  const nodes = await hierarchyNodesByName(characteristic, hierarchy);
  if (!nodes) throw new Error(`Characteristic ${characteristic} has no hierarchy named ${hierarchy}.`);
  const row = nodes.get(spec.node) ?? nodes.get(spec.node.toUpperCase());
  if (!row) throw new Error(`Hierarchy ${hierarchy} of ${characteristic} has no node '${spec.node}'.`);
  const isText = row.IOBJNM === TEXT_NODE_INFOOBJECT;
  if (spec.node_type && (spec.node_type === 'text') !== isText) {
    throw new Error(`'${row.NODENAME}' is a ${isText ? 'text node' : 'characteristic value'} in hierarchy ${hierarchy}, not a ${spec.node_type === 'text' ? 'text node' : 'characteristic value'}.`);
  }
  return { kind: 'node', hierarchy, node: row.NODENAME, text: row.NODEDESCRIPTION ?? '', nodeInfoObject: row.IOBJNM || characteristic };
}

/** The defaultValues selection that proposes a hierarchy or a hierarchy node. */
export function hierarchyDefaultXml(iobjName: string, prepared: PreparedHierarchyDefault | null): string {
  if (!prepared) return defaultSelectionXml(iobjName);
  const h = escapeXml(prepared.hierarchy);
  const token =
    prepared.kind === 'hierarchy'
      ? `<Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter" selectionType="nodes" hierarchyName="${h}" hierarchyNameFlag="Constant" operator="Equal">` +
        `<Qry:fromValue><Qry:type>Constant</Qry:type><Qry:value>${h}</Qry:value></Qry:fromValue></Qry:tokens>`
      : `<Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter" selectionType="nodes" fromValueDesc="${escapeXml(prepared.text)}" hierarchyName="${h}" hierarchyNameFlag="Value" operator="Equal">` +
        `<Qry:fromValue><Qry:type>Value</Qry:type><Qry:value>${escapeXml(prepared.node)}</Qry:value></Qry:fromValue>` +
        `<Qry:toValue><Qry:type>InfoObject</Qry:type><Qry:value>${escapeXml(prepared.nodeInfoObject)}</Qry:value></Qry:toValue></Qry:tokens>`;
  return `<Qry:selections infoObject="${iobjName}" paramSelectionType="Default" usageType="asFilter">${token}</Qry:selections>`;
}

/** The default hierarchy or node a variable document carries, in the shape the arguments take. */
export function parseHierarchyDefault(body: string): { default_hierarchy?: string; default_node?: VariableDefaultNode & { description?: string } } {
  const block = body.match(/<Qry:defaultValues>([\s\S]*?)<\/Qry:defaultValues>/)?.[1] ?? '';
  const token = block.match(/<Qry:tokens\b([^>]*)>([\s\S]*?)<\/Qry:tokens>/);
  if (!token || !/\bselectionType="nodes"/.test(token[1])) return {};
  const hierarchy = token[1].match(/\bhierarchyName="([^"]*)"/)?.[1] ?? '';
  const valueOf = (tag: string) => token[2].match(new RegExp(`<Qry:${tag}\\b[^>]*>[\\s\\S]*?</Qry:${tag}>`))?.[0];
  const from = valueOf('fromValue') ?? '';
  const node = from.match(/<Qry:value>([^<]*)<\/Qry:value>/)?.[1] ?? '';
  if (/<Qry:type>Constant<\/Qry:type>/.test(from)) return { default_hierarchy: node || hierarchy };
  const kind = (valueOf('toValue') ?? '').match(/<Qry:value>([^<]*)<\/Qry:value>/)?.[1];
  const description = token[1].match(/\bfromValueDesc="([^"]*)"/)?.[1];
  return {
    default_node: {
      hierarchy,
      node,
      node_type: kind === TEXT_NODE_INFOOBJECT ? 'text' : 'value',
      ...(description ? { description } : {}),
    },
  };
}

/** The default values a variable document carries, in the shape default_values takes. */
export function parseDefaultValues(body: string): VariableDefaultValue[] {
  const block = body.match(/<Qry:defaultValues>([\s\S]*?)<\/Qry:defaultValues>/)?.[1] ?? '';
  const out: VariableDefaultValue[] = [];
  for (const m of block.matchAll(/<Qry:tokens\b([^>]*)>([\s\S]*?)<\/Qry:tokens>/g)) {
    const valueOf = (tag: string) => m[2].match(new RegExp(`<Qry:${tag}\\b[^>]*>[\\s\\S]*?<Qry:value>([^<]*)</Qry:value>`))?.[1];
    const value = valueOf('fromValue');
    if (value === undefined) continue;
    const high = valueOf('toValue');
    const operator = m[1].match(/\boperator="([^"]*)"/)?.[1] ?? 'Equal';
    const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    out.push({
      value: unescape(value),
      ...(high !== undefined && high !== '' ? { high: unescape(high) } : {}),
      ...(operator !== 'Equal' && operator !== 'Between' ? { operator: operator as VariableDefaultValue['operator'] } : {}),
      ...(/\bexclude="true"/.test(m[1]) ? { exclude: true } : {}),
    });
  }
  return out;
}

/**
 * What the backend made of the default values just written. It reads a value in the format the
 * characteristic is displayed in and stores one it cannot read as something else, without a
 * message, so the stored values are compared with the ones asked for.
 */
export async function defaultValuesReadBack(
  client: BwClient,
  variableName: string,
  requested: VariableDefaultValue[],
): Promise<{ default_values_stored?: VariableDefaultValue[]; default_values_note?: string }> {
  let stored: VariableDefaultValue[];
  try {
    const path = `/sap/bw/modeling/variable/${bwSeg(variableName.toLowerCase())}/a?forceCacheUpdate=true`;
    stored = parseDefaultValues((await client.get(path, variableAccept())).body);
  } catch {
    return { default_values_note: 'The default values could not be read back; check them with bw_get_variable.' };
  }
  const shape = (values: VariableDefaultValue[]) =>
    JSON.stringify(values.map((v) => [String(v.value), v.high !== undefined && String(v.high) !== '' ? String(v.high) : '', v.operator ?? 'Equal', Boolean(v.exclude)]));
  if (shape(stored) === shape(requested)) return {};
  return {
    default_values_stored: stored,
    default_values_note:
      'The backend stored other default values than the ones passed. It reads a value in the format the ' +
      'characteristic is displayed in (a calendar month as 01.2024, not 202401) and replaces a value it ' +
      'cannot read, with "#" for example, without a message.',
  };
}

export function defaultSelectionXml(iobjName: string, value?: string): string {
  if (value === undefined) {
    return `<Qry:selections infoObject="${iobjName}" paramSelectionType="Default" usageType="asFilter"/>`;
  }
  const v = escapeXml(value);
  return `<Qry:selections infoObject="${iobjName}" paramSelectionType="Default" usageType="asFilter">` +
    `<Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter" operator="Equal">` +
    `<Qry:fromValue internalValue="${v}"><Qry:type>Value</Qry:type><Qry:value>${v}</Qry:value></Qry:fromValue>` +
    `</Qry:tokens></Qry:selections>`;
}

/**
 * Currency and unit of a formula variable, as `key` attributes (RSZGLOBV-WAERS / MEEHT).
 * A text body in these elements is dropped without a message.
 */
export function unitCurrencyXml(currency?: string, unit?: string): string {
  const el = (tag: string, key?: string) =>
    key ? `<Qry:${tag} key="${escapeXml(key.toUpperCase())}"/>` : `<Qry:${tag}/>`;
  return el('currency', currency) + el('unit', unit);
}

/**
 * Which of currency and unit a dimension takes. A Quantity variable without a unit (and an
 * Amount variable without a currency) saves as consistent, but every query that computes with
 * it fails to generate; a Price takes either or both.
 */
export function checkUnitCurrency(dimension: string, currency?: string, unit?: string): void {
  const takesCurrency = dimension === 'Amount' || dimension === 'Price';
  const takesUnit = dimension === 'Quantity' || dimension === 'Price';
  if (currency && !takesCurrency) throw new Error(`A formula variable of dimension ${dimension} has no currency.`);
  if (unit && !takesUnit) throw new Error(`A formula variable of dimension ${dimension} has no unit.`);
  if (dimension === 'Amount' && !currency) {
    throw new Error('A formula variable of dimension Amount needs a currency: a query cannot be generated without it.');
  }
  if (dimension === 'Quantity' && !unit) {
    throw new Error('A formula variable of dimension Quantity needs a unit: a query cannot be generated without it.');
  }
}

/** The key of the characteristic, its reference value and its sign reversal: selectable like attributes. */
const SPECIAL_REPLACEMENT_ATTRIBUTES = ['1ATTRKEY', '1ATTRREF', '0SIGNCH'];
const FORMULA_FIELDS = ['dimension', 'default_value', 'currency', 'unit'] as const;
const CHARACTERISTIC_FIELDS = ['default_values'] as const;
const TEXT_FIELDS = ['replacement_type', 'replacement_interval', 'offset_start', 'offset_length', 'replacement_variable'] as const;

function refuseFields(args: CreateVariableArgs, fields: readonly (keyof CreateVariableArgs)[], owner: string): void {
  for (const field of fields) {
    if (args[field] !== undefined) throw new Error(`${field} applies to ${owner}.`);
  }
}

function validateCharacteristicArgs(args: CreateVariableArgs): void {
  if (!args.iobj_name) throw new Error('iobj_name is required for a characteristic variable.');
  refuseFields(args, FORMULA_FIELDS, 'formula variables only (variable_type "Formula")');
  if (replacesFromVariable(args)) {
    if (args.represents && args.represents !== 'SingleValue') {
      throw new Error('A variable replaced from another variable always represents a single value.');
    }
    if (args.ready_for_input) throw new Error('A variable replaced from another variable cannot be ready for input.');
    if (args.default_values && args.default_values.length > 0) {
      throw new Error('A variable replaced from another variable takes no default values.');
    }
    checkReplacementFields(args);
  } else {
    refuseFields(args, TEXT_FIELDS, 'text variables, and characteristic value variables replaced from a variable (processing_type "ReplacementPath" with replacement_variable)');
  }
  if (args.default_values !== undefined) {
    if ((args.variable_type ?? 'CharacteristicValue') !== 'CharacteristicValue') {
      throw new Error('default_values applies to characteristic value variables; a hierarchy variable takes default_hierarchy, a hierarchy node variable default_node.');
    }
    checkDefaultValues(args.represents ?? 'Interval', args.default_values);
  }
}

/** A characteristic value variable that takes its value from another variable. */
function replacesFromVariable(args: CreateVariableArgs): boolean {
  return (args.variable_type ?? 'CharacteristicValue') === 'CharacteristicValue' &&
    args.processing_type === 'ReplacementPath' && Boolean(args.replacement_variable);
}

function checkReplacementFields(args: CreateVariableArgs): void {
  if (args.replacement_type && !(TEXT_REPLACEMENT_TYPES as readonly string[]).includes(args.replacement_type)) {
    throw new Error(`replacement_type must be one of ${TEXT_REPLACEMENT_TYPES.join(', ')}.`);
  }
  if (args.replacement_interval && !(TEXT_REPLACEMENT_INTERVALS as readonly string[]).includes(args.replacement_interval)) {
    throw new Error(`replacement_interval must be one of ${TEXT_REPLACEMENT_INTERVALS.join(', ')}.`);
  }
  for (const field of ['offset_start', 'offset_length'] as const) {
    const v = args[field];
    if (v !== undefined && (!Number.isInteger(v) || v < 0 || v > 9999)) throw new Error(`${field} must be a whole number from 0 to 9999.`);
  }
}

/** The processing type of a text variable: by replacement path when it names a characteristic. */
export function textProcType(args: CreateVariableArgs): string {
  return args.processing_type ?? (args.iobj_name ? 'ReplacementPath' : 'UserEntry');
}

export function validateTextArgs(args: CreateVariableArgs): void {
  refuseFields(args, FORMULA_FIELDS, 'formula variables only (variable_type "Formula")');
  refuseFields(args, CHARACTERISTIC_FIELDS, 'characteristic value variables only');
  const procType = textProcType(args);
  if (procType !== 'ReplacementPath' && procType !== 'CustomerExit' && procType !== 'UserEntry') {
    throw new Error(`A text variable is filled by "ReplacementPath", "CustomerExit" or "UserEntry", not "${procType}".`);
  }
  if (args.represents && args.represents !== 'SingleValue') {
    throw new Error('A text variable always represents a single value.');
  }
  if (procType === 'ReplacementPath') {
    if (!args.iobj_name) throw new Error('A text variable by replacement path needs iobj_name: the characteristic whose value it shows.');
    // Saved as consistent, but the query generator then refuses every query using it.
    if (args.ready_for_input) throw new Error('A text variable by replacement path cannot be ready for input.');
    checkReplacementFields(args);
  } else {
    if (args.iobj_name && args.iobj_name.toUpperCase() !== TEXT_IOBJ) {
      throw new Error(`A text variable filled by ${procType} is not defined on a characteristic: leave iobj_name out.`);
    }
    refuseFields(args, TEXT_FIELDS, 'text variables by replacement path only');
  }
}

export interface SourceVariable {
  id: string;
  name: string;
  description: string;
}

/**
 * The replacement path of a text variable, as the backend stores it (RSZGLOBV FLAGR, FLAGLH,
 * FOFFSET, FLENGTH). A source variable goes on the same element as its id, name and
 * description (REFERENCE_UID), as the modeling tools write it.
 */
export function textReplacementPathXml(args: CreateVariableArgs, source?: SourceVariable): string {
  const pad = (n?: number) => String(n ?? 0).padStart(4, '0');
  const from = source
    ? ` id="${escapeXml(source.id)}" name="${escapeXml(source.name)}" description="${escapeXml(source.description)}"`
    : '';
  return `<Qry:replacementPath type="${args.replacement_type ?? 'Key'}" asBoolean="false"` +
    ` offsetStart="${pad(args.offset_start)}" offsetLength="${pad(args.offset_length)}"` +
    ` calculateBeforeNonCum="false" interval="${args.replacement_interval ?? 'FromValue'}"${from}/>`;
}

/**
 * The characteristic variable another variable reads its value from. For a text variable it
 * must sit on the same characteristic; a characteristic value variable can read from any.
 */
async function resolveSourceVariable(client: BwClient, name: string, iobjName?: string): Promise<SourceVariable> {
  const nameUpper = name.toUpperCase();
  const exist = await client.rawGet(
    `/sap/bw/modeling/queryint?action=compexist&compid=${name.toLowerCase()}&type=VAR`,
    { 'bwmt-level': '50' }
  );
  if (header(exist.headers, 'compexist') !== 'true') throw new Error(`Variable '${nameUpper}' does not exist.`);
  const { body } = await client.get(`/sap/bw/modeling/variable/${bwSeg(name.toLowerCase())}/a`, variableAccept());
  const open = body.match(/<Qry:mainComponent\b[^>]*>/)?.[0] ?? '';
  const id = open.match(/\bid="([^"]+)"/)?.[1] ?? header(exist.headers, 'elemuid');
  const iobj = open.match(/\binfoObject="([^"]+)"/)?.[1] ?? '';
  const type = body.match(/<Qry:type>([^<]*)<\/Qry:type>\s*<Qry:procType>/)?.[1] ?? '';
  if (!id) throw new Error(`Variable '${nameUpper}' has no id.`);
  if (type && type !== 'CharacteristicValue') {
    throw new Error(`Variable '${nameUpper}' is a ${type} variable; the value is read from a characteristic value variable.`);
  }
  if (iobjName !== undefined && iobj.toUpperCase() !== iobjName) {
    throw new Error(`Variable '${nameUpper}' is on ${iobj || 'no characteristic'}, not on ${iobjName}.`);
  }
  const description = body.match(/<Qry:description\b[^>]*\bvalue="([^"]*)"/)?.[1] ?? '';
  return { id, name: nameUpper, description: description.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') };
}

function validateFormulaArgs(args: CreateVariableArgs): void {
  const procType = args.processing_type ?? 'UserEntry';
  if (procType === 'ReplacementPath') {
    if (!args.iobj_name || args.iobj_name.toUpperCase() === FORMULA_IOBJ) {
      throw new Error('A formula variable by replacement path reads its number from a characteristic: pass it as iobj_name.');
    }
    if (args.ready_for_input) throw new Error('A formula variable by replacement path cannot be ready for input.');
    if (args.default_value !== undefined) throw new Error('A formula variable by replacement path takes no default_value.');
    refuseFields(args, ['replacement_type', 'replacement_variable'], 'text and characteristic value variables; a formula variable names the source with replacement_attribute');
    checkReplacementFields(args);
  } else {
    if (args.iobj_name && args.iobj_name.toUpperCase() !== FORMULA_IOBJ) {
      throw new Error(`A formula variable is defined on a characteristic only by replacement path: leave iobj_name out (it is then ${FORMULA_IOBJ}).`);
    }
    if (procType !== 'UserEntry' && procType !== 'CustomerExit') {
      throw new Error(`A formula variable is filled by "UserEntry", "CustomerExit" or "ReplacementPath", not "${procType}".`);
    }
    refuseFields(args, [...TEXT_FIELDS, 'replacement_attribute'], 'variables by replacement path');
  }
  if (args.represents && args.represents !== 'SingleValue') {
    throw new Error('A formula variable always represents a single value.');
  }
  if (args.dimension && !(FORMULA_DIMENSIONS as readonly string[]).includes(args.dimension)) {
    throw new Error(`dimension must be one of ${FORMULA_DIMENSIONS.join(', ')}.`);
  }
  if (args.default_value !== undefined && !Number.isFinite(args.default_value)) {
    throw new Error('default_value must be a finite number.');
  }
  checkUnitCurrency(args.dimension ?? 'Number', args.currency, args.unit);
}

/**
 * bw_create_variable — create a reusable BW Variable (TLOGO ELEM, xsi:type
 * Qry:Variable) of processing type CustomerExit on a characteristic.
 *
 * Wire protocol per payloads/bw_create_variable_customer_exit.md:
 *   1. compexist       → name check + server-generated ELEMUID
 *   2. lock (CREA)     → lockHandle, on the generic component enqueue endpoint
 *   3. transportchecks → package/transport handshake
 *   4. POST create     → full variable definition
 *   5. unlock
 *
 * Two details make or break this flow:
 *   - The enqueue endpoint is /comp/enq/<name>, not the generic /<type>/<name>
 *     lock that client.lock() builds, and it negotiates on the QUERY media type
 *     for every ELEM component — the variable media type yields HTTP 415 there.
 *   - Session isolation: the lock runs on a stateful enqueue session, the create
 *     POST on a fresh stateless one. The lockHandle itself is session-independent.
 *
 * Enum literals are unforgiving: the server silently coerces anything it does not
 * know back to the default and still reports the object as consistent, so a wrong
 * literal looks like success. The accepted values were read off existing variables
 * rather than guessed — the mandatory ones in particular are NOT "Mandatory" but
 * MandatoryWithInitial / MandatoryWithoutInitial. Mapping to the RSZGLOBV columns:
 *   procType   (VPROCTP): 1 ReplacementPath, 3 CustomerExit, 4 SAPExit,
 *                         5 UserEntry, 6 Authorization
 *   represents (VPARSEL): P SingleValue, I Interval, M SeveralSingleValues,
 *                         S SelectionOption, Q Query, T Precalculated
 *   inputType  (ENTRYTP): 0 Optional, 1 MandatoryWithInitial,
 *                         2 MandatoryWithoutInitial
 *   type       (VARTYP):  1 CharacteristicValue, 2 HierarchyNodes, 3 Text,
 *                         4 Formula, 5 Hierarchy
 *
 * Hierarchy and HierarchyNodes carry no extra payload — they differ from
 * CharacteristicValue in the type element alone; hierarchyName, version and dateTo
 * stay empty even on the SAP-delivered ones.
 *
 * A formula variable (type Formula, VARTYP 4) sits on the pseudo InfoObject 1FORMULA, carries
 * its dimension in dimIndicator (MWKZ: Number F, Amount W, Quantity M, Price P, Quota Q,
 * Date D, Time T) and a Constant default hint. Its default value is a selection on 1FORMULA
 * in defaultValues (RSZRANGE, I EQ value) — not defaultSelection, where a value is dropped —
 * and is parsed in the logon user's decimal notation (see userDecimalSeparator).
 *
 * A text variable (type Text, VARTYP 3) is a single value of up to 60 characters. By
 * replacement path it sits on the characteristic whose value it shows and is never ready for
 * input, and it can read the value from a characteristic variable on that characteristic instead
 * of from the characteristic itself; filled by a customer exit or user entry it sits on the
 * pseudo InfoObject 1TEXT with a Constant / 5 default hint, as on a formula variable.
 *
 * Deliberately not exposed: SAPExit (SAP-delivered, not something to create); and every
 * replacement-path variant of a characteristic variable except CurrentMember. QueryResult and HierarchyAttribute
 * need the internal UID of the donor query plus its InfoProvider, Key and Attribute
 * belong to text and formula variables. Always verify a new combination by reading
 * the object back before exposing it here.
 */
export async function bwCreateVariable(
  client: BwClient,
  args: CreateVariableArgs
): Promise<string> {
  const nameUpper = args.variable_name.toUpperCase();
  const nameLower = args.variable_name.toLowerCase();
  const variableType = args.variable_type ?? 'CharacteristicValue';
  const isFormula = variableType === 'Formula';
  const isText = variableType === 'Text';
  if (isFormula) validateFormulaArgs(args);
  else if (isText) validateTextArgs(args);
  else validateCharacteristicArgs(args);
  const procType = isText ? textProcType(args) : args.processing_type ?? 'UserEntry';
  const formulaPath = isFormula && procType === 'ReplacementPath';
  const iobjName = isFormula && !formulaPath
    ? FORMULA_IOBJ
    : isText && procType !== 'ReplacementPath'
      ? TEXT_IOBJ
      : args.iobj_name!.toUpperCase();
  const pkg = args.package ?? args.development_class ?? '$TMP';
  const transport = args.transport?.toUpperCase();
  const fromVariable = !isFormula && !isText && replacesFromVariable(args);
  const readyForInput = args.ready_for_input ?? (isText ? procType === 'UserEntry' : !fromVariable && !formulaPath);
  const reusable = args.reusable ?? true;
  const represents = isFormula || isText || fromVariable ? 'SingleValue' : args.represents ?? 'Interval';
  const inputType = args.input_type ?? 'Optional';
  const dimension = isFormula ? args.dimension ?? 'Number' : 'Blank';
  if ((isFormula || isText) && (args.default_hierarchy !== undefined || args.default_node !== undefined)) {
    throw new Error('default_hierarchy and default_node apply to hierarchy and hierarchy node variables.');
  }
  const hierarchyDefault = isFormula || isText ? undefined : await prepareHierarchyDefault(client, iobjName, variableType, args);
  // Formula variables carry the hint Eclipse writes (Constant / 5) and attribute 1ATTRKEY; with
  // the characteristic-style hint value 1FORMULA the variable saves as consistent, but every
  // query computing with it fails with "DEFAULTHINT: value 1FORMULA not supported".
  const constantHint = (isFormula && !formulaPath) || (isText && procType !== 'ReplacementPath');
  const hintType = constantHint ? 'Constant' : 'InfoObject';
  const hintValue = constantHint ? '5' : iobjName;
  if (formulaPath && args.replacement_attribute) {
    const attribute = args.replacement_attribute.toUpperCase();
    const known = SPECIAL_REPLACEMENT_ATTRIBUTES.includes(attribute) ? undefined : await readAttributes(client, iobjName);
    if (known && !known.has(attribute)) {
      throw new Error(
        `'${attribute}' is not an attribute of ${iobjName}. Attributes: ${[...known.keys()].join(', ') || '(none)'}. ` +
          'Leave replacement_attribute out to read the key of the characteristic.'
      );
    }
  }
  const attributeAttr = isFormula
    ? ` attribute="${escapeXml(formulaPath && args.replacement_attribute ? args.replacement_attribute.toUpperCase() : '1ATTRKEY')}"`
    : '';
  const defaultLiteral =
    isFormula && args.default_value !== undefined
      ? await formulaDefaultLiteral(client, args.default_value)
      : undefined;
  // Only the current-member variant is supported; it needs no donor object.
  const sourceVariable =
    isText && args.replacement_variable
      ? await resolveSourceVariable(client, args.replacement_variable, iobjName)
      : fromVariable
        ? await resolveSourceVariable(client, args.replacement_variable!)
        : undefined;
  const replacementPathXml =
    (isText && procType === 'ReplacementPath') || fromVariable
      ? textReplacementPathXml(args, sourceVariable)
      : formulaPath
      ? textReplacementPathXml({ ...args, replacement_type: 'Attribute' as never })
      : procType === 'ReplacementPath'
      ? '<Qry:replacementPath type="CurrentMember" asBoolean="false" offsetStart="0000"' +
        ' offsetLength="0000" calculateBeforeNonCum="false"/>'
      : '';
  const language = args.master_language?.toUpperCase() ?? process.env.BW_LANGUAGE?.toUpperCase() ?? 'EN';
  const masterSystem = await resolveMasterSystem(client);
  const responsible = await resolveLogonUser(client);
  const timestampIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const descEsc = escapeXml(args.description);

  const basePath = `/sap/bw/modeling/variable/${bwSeg(nameLower)}/a`;
  const enqPath = `/sap/bw/modeling/comp/enq/${bwSeg(nameLower)}`;

  // Step 1: compexist — name check + server-generated ELEMUID.
  const existResult = await client.rawGet(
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

  // Step 2: lock (CREA) on the enqueue endpoint.
  const lockResult = await client.rawPost(`${enqPath}?action=lock&compuid=${elemUid}`, '', {
    activity_context: 'CREA',
    Accept: `${queryWriteMediaType()}, ${QUERY_ACCEPT_LIST}`,
    'bwmt-level': '50',
    'x-csrf-token': await client.getCsrfToken(),
    ...lockSessionHeader(),
  });
  const lockHandle = lockResult.body.match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/)?.[1];
  if (!lockHandle) {
    throw new Error(`No <LOCK_HANDLE> in CREA lock response:\n${lockResult.body}`);
  }

  let messages: string[] = [];
  try {
    // Step 3: transportchecks.
    const transportBody = `<?xml version="1.0" encoding="UTF-8" ?>
<asx:abap version="1.0" xmlns:asx="http://www.sap.com/abapxml"><asx:values><DATA>
  <PGMID></PGMID>
  <OBJECT>VAR</OBJECT>
  <OBJECTNAME>${elemUid}</OBJECTNAME>
  <DEVCLASS>${escapeXml(pkg)}</DEVCLASS>
  <SUPER_PACKAGE></SUPER_PACKAGE>
  <RECORD_CHANGES></RECORD_CHANGES>
  <OPERATION>I</OPERATION>
  <URI>${escapeXml(basePath)}?compuid=${elemUid}&amp;lockHandle=${lockHandle}</URI>
</DATA></asx:values></asx:abap>`;
    const transportResult = await client.rawPost(
      '/sap/bc/adt/cts/transportchecks',
      transportBody,
      {
        'Content-Type':
          'application/vnd.sap.as+xml; charset=UTF-8; dataname=com.sap.adt.transport.service.checkData',
        'x-csrf-token': await client.getCsrfToken(),
        ...lockSessionHeader(),
      }
    );
    const transportRc = transportResult.body.match(/<RESULT>([^<]*)<\/RESULT>/)?.[1];
    if (transportRc === 'E') {
      throw new Error(`transportchecks failed for package '${pkg}':\n${transportResult.body}`);
    }

    // Step 4: POST create on a fresh session (the lockHandle is session-independent).
    const variableBody = `<?xml version="1.0" encoding="UTF-8"?>
<Qry:queryResource xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:Qry="http://www.sap.com/bw/Query.ecore" xmlns:adtcore="http://www.sap.com/adt/core">
  <Qry:schemaVersion>1.0</Qry:schemaVersion>
  <Qry:mainComponent xsi:type="Qry:Variable" id="${elemUid}" componentVersion="100" reusable="${reusable}" technicalName="${nameUpper}"${attributeAttr}${isText ? ' inputLength="0060"' : ` dimIndicator="${dimension}"`} infoObject="${iobjName}" readyForInput="${readyForInput}">
    <Qry:description default="false" value="${descEsc}"/>
    <Qry:defaultHint>
      <Qry:type>${hintType}</Qry:type>
      <Qry:value>${hintValue}</Qry:value>
    </Qry:defaultHint>
    <Qry:entityProperties adtcore:changedAt="${timestampIso}" adtcore:changedBy="${responsible}" adtcore:createdAt="${timestampIso}" adtcore:createdBy="${responsible}" adtcore:description="${descEsc}" adtcore:language="${language}" adtcore:name="${nameUpper}" adtcore:type="VAR" adtcore:masterLanguage="${language}" adtcore:masterSystem="${masterSystem}" adtcore:responsible="${responsible}">
      <adtcore:packageRef adtcore:packageName="${escapeXml(pkg)}" adtcore:type="VAR"/>
    </Qry:entityProperties>
    <Qry:defaultValues>
      ${args.default_values && !isFormula && !isText ? characteristicDefaultXml(iobjName, args.default_values) : defaultSelectionXml(iobjName, defaultLiteral)}
    </Qry:defaultValues>
    ${isFormula ? unitCurrencyXml(args.currency, args.unit) : ''}
    ${replacementPathXml}
    <Qry:type>${variableType}</Qry:type>
    <Qry:procType>${procType}</Qry:procType>
    <Qry:represents>${represents}</Qry:represents>
    <Qry:inputType>${inputType}</Qry:inputType>
  </Qry:mainComponent>
</Qry:queryResource>`;

    const corrNrPrefix = transport ? `corrNr=${transport}&` : '';
    const createClient = createClientFromEnv();
    const createResult = await createClient.rawPost(
      `${basePath}?compuid=${elemUid}&${corrNrPrefix}lockHandle=${lockHandle}`,
      variableBody,
      {
        'Development-Class': pkg,
        ELEMUID: elemUid,
        'Content-Type': `application/xml, ${variableWriteMediaType()}`,
        Accept: variableAccept(),
        'bwmt-level': '50',
        'x-csrf-token': await createClient.getCsrfToken(),
      }
    );
    messages = parseCheckResult(createResult.body, `Variable ${nameUpper} creation`);
  } finally {
    // Step 5: release the CREA lock — always, the create phase is over either way.
    try {
      await client.rawPost(`${enqPath}?action=unlock&compuid=${elemUid}`, '', {
        'bwmt-level': '50',
        'x-csrf-token': await client.getCsrfToken(),
      });
    } catch (unlockErr) {
      process.stderr.write(
        `Warning: failed to release CREA lock for variable/${nameLower}: ${unlockErr}\n`
      );
    }
  }

  const storedDefaults =
    args.default_values && args.default_values.length > 0 && !isFormula && !isText
      ? await defaultValuesReadBack(client, nameUpper, args.default_values)
      : {};

  // The hierarchy or node proposed is written with a save of its own: it also sets the
  // hierarchy of the variable, which the creation does not take.
  if (hierarchyDefault) {
    const { bwUpdateVariable } = await import('./elem_write.js');
    await bwUpdateVariable(createClientFromEnv(), {
      variable_name: nameUpper,
      default_hierarchy: args.default_hierarchy,
      default_node: args.default_node,
      transport_request: args.transport,
    });
  }

  return JSON.stringify(
    {
      success: true,
      variable_name: nameUpper,
      elemuid: elemUid,
      iobj_name: iobjName,
      description: args.description,
      package: pkg,
      processing_type: procType,
      variable_type: variableType,
      ...(isFormula ? { dimension } : {}),
      ...(defaultLiteral !== undefined ? { default_value: args.default_value } : {}),
      ...(args.default_values && args.default_values.length > 0 ? { default_values: args.default_values } : {}),
      ...storedDefaults,
      ...(hierarchyDefault?.kind === 'hierarchy' ? { default_hierarchy: hierarchyDefault.hierarchy } : {}),
      ...(hierarchyDefault?.kind === 'node' ? { default_node: { hierarchy: hierarchyDefault.hierarchy, node: hierarchyDefault.node } } : {}),
      ...(isFormula && args.currency ? { currency: args.currency.toUpperCase() } : {}),
      ...(isFormula && args.unit ? { unit: args.unit.toUpperCase() } : {}),
      ...(formulaPath
        ? {
            replacement_attribute: args.replacement_attribute?.toUpperCase() ?? '1ATTRKEY',
            replacement_interval: args.replacement_interval ?? 'FromValue',
            offset_start: args.offset_start ?? 0,
            offset_length: args.offset_length ?? 0,
          }
        : {}),
      ...((isText && procType === 'ReplacementPath') || fromVariable
        ? {
            replacement_type: args.replacement_type ?? 'Key',
            replacement_interval: args.replacement_interval ?? 'FromValue',
            offset_start: args.offset_start ?? 0,
            offset_length: args.offset_length ?? 0,
            ...(sourceVariable ? { replacement_variable: sourceVariable.name } : {}),
          }
        : {}),
      represents,
      input_type: inputType,
      ready_for_input: readyForInput,
      reusable,
      master_language: language,
      messages,
    },
    null,
    2
  );
}
