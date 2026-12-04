import { BwClient } from '../bw-client.js';
import { bwGetConversionType } from './conversion_type.js';
import { queryTable } from './metadata_sql.js';
import { removeSubComponentById, resolveVariable, type ResolvedVariable } from './query_update.js';

export type MemberConversionKind = 'currency' | 'unit';

/** Currency translation or unit conversion of one structure member. */
export interface MemberConversion {
  /** Currency translation type or unit conversion type. */
  type: string;
  /** Fixed target currency or unit, for a type that leaves the target open. */
  target?: string;
  /** Variable that supplies the target, for a type that leaves the target open. */
  target_variable?: string;
}

const TYPE_VARIABLES = ['target', 'source', 'exchangeRate', 'date', 'timeShift'] as const;
type TypeVariable = (typeof TYPE_VARIABLES)[number];

export interface ConversionTypeEntry {
  name: string;
  description: string;
  fixedTarget: string;
  /** Ids of the variables the type itself is defined with. */
  variables: Partial<Record<TypeVariable, string>>;
}

export interface PreparedConversions {
  /** Element per requested conversion, keyed by conversionKey. */
  elements: Map<string, string>;
  definitions: ResolvedVariable[];
}

const CATALOG_TABLE: Record<MemberConversionKind, { table: string; key: string }> = {
  currency: { table: 'currencyTranslations', key: 'transType' },
  unit: { table: 'unitConversions', key: 'convType' },
};
const CATALOG_VARIABLE: Record<TypeVariable, string> = {
  target: 'targetVarId',
  source: 'sourceVarId',
  exchangeRate: 'exRateVarId',
  date: 'dateVarId',
  timeShift: 'timeShiftVarId',
};
const ELEMENT: Record<MemberConversionKind, string> = { currency: 'currencyConversion', unit: 'unitConversion' };
const TARGET_INFOOBJECT: Record<MemberConversionKind, string> = { currency: '0CURRENCY', unit: '0UNIT' };
const TYPE_LABEL: Record<MemberConversionKind, string> = { currency: 'currency translation type', unit: 'unit conversion type' };
const TARGET_LABEL: Record<MemberConversionKind, string> = { currency: 'currency', unit: 'unit' };

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The conversion types the backend offers for a provider, with the variables each is defined with. */
export function parseConversionTypes(xml: string): Record<MemberConversionKind, ConversionTypeEntry[]> {
  const attr = (line: string, name: string) => unescapeXml(line.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '');
  const read = (kind: MemberConversionKind): ConversionTypeEntry[] => {
    const { table, key } = CATALOG_TABLE[kind];
    const body = xml.match(new RegExp(`<tableParam\\b[^>]*name="${table}"[^>]*>([\\s\\S]*?)</tableParam>`))?.[1] ?? '';
    return [...body.matchAll(/<line\b[^>]*\/?>/g)].map((m) => {
      const variables: Partial<Record<TypeVariable, string>> = {};
      for (const role of TYPE_VARIABLES) {
        const id = attr(m[0], CATALOG_VARIABLE[role]);
        if (id) variables[role] = id;
      }
      return {
        name: attr(m[0], key).toUpperCase(),
        description: attr(m[0], 'longDesc') || attr(m[0], 'desc'),
        fixedTarget: attr(m[0], 'fixTarget'),
        variables,
      };
    });
  };
  return { currency: read('currency'), unit: read('unit') };
}

export function conversionKey(kind: MemberConversionKind, spec: MemberConversion): string {
  return [kind, spec.type, spec.target ?? '', spec.target_variable ?? ''].map((s) => String(s).trim().toUpperCase()).join('|');
}

/** Check a requested conversion against its type: the type decides whether a target can be chosen. */
export function checkMemberConversion(kind: MemberConversionKind, spec: MemberConversion, types: ConversionTypeEntry[], provider: string): ConversionTypeEntry {
  const unknown = Object.keys(spec).filter((k) => !['type', 'target', 'target_variable'].includes(k));
  if (unknown.length > 0) throw new Error(`Unknown ${kind} conversion field(s): ${unknown.join(', ')}. Known: type, target, target_variable.`);
  if (!spec.type || !String(spec.type).trim()) throw new Error(`A ${kind} conversion needs the ${TYPE_LABEL[kind]} as type.`);
  const name = String(spec.type).trim().toUpperCase();
  const entry = types.find((t) => t.name === name);
  if (!entry) {
    throw new Error(
      `'${name}' is not a ${TYPE_LABEL[kind]} that can be used on ${provider}. Available: ${types.map((t) => t.name).join(', ') || '(none)'}.`
    );
  }
  const hasTarget = spec.target !== undefined || spec.target_variable !== undefined;
  if (entry.fixedTarget || entry.variables.target) {
    if (hasTarget) {
      throw new Error(
        `The ${TYPE_LABEL[kind]} ${name} defines its target itself (${entry.fixedTarget ? `fixed ${entry.fixedTarget}` : 'from a variable'}): leave target and target_variable out.`
      );
    }
    return entry;
  }
  if (spec.target !== undefined && spec.target_variable !== undefined) throw new Error('Pass either target or target_variable, not both.');
  if (!hasTarget) {
    throw new Error(`The ${TYPE_LABEL[kind]} ${name} leaves the target open: pass the target ${TARGET_LABEL[kind]} as target, or a variable as target_variable.`);
  }
  if (spec.target !== undefined && !/^[A-Za-z0-9%]{1,5}$/.test(String(spec.target).trim())) {
    throw new Error(`'${spec.target}' is not a ${TARGET_LABEL[kind]} key.`);
  }
  return entry;
}

const ID_ATTRIBUTE: Record<TypeVariable, string> = {
  target: 'targetVariable',
  source: 'sourceVariable',
  exchangeRate: 'exchangeRateVariable',
  date: 'dateVariable',
  timeShift: 'timeShiftVariable',
};

/** The conversion element of a member; chosenVariableId is the embedded target variable of the query. */
export function conversionElement(kind: MemberConversionKind, spec: MemberConversion | false, entry?: ConversionTypeEntry, chosenVariableId?: string): string {
  const tag = `Qry:${ELEMENT[kind]}`;
  if (spec === false) return `<${tag} default="true"/>`;
  let attrs = ` default="false" type="${escapeXml(spec.type.trim().toUpperCase())}"`;
  if (spec.target !== undefined) attrs += ` target="${escapeXml(spec.target.trim().toUpperCase())}"`;
  if (chosenVariableId) attrs += ` variable="${escapeXml(chosenVariableId)}"`;
  for (const role of TYPE_VARIABLES) {
    const id = entry?.variables[role];
    if (id) attrs += ` ${ID_ATTRIBUTE[role]}="${escapeXml(id)}"`;
  }
  return `<${tag}${attrs}/>`;
}

/** Where the definition of a conversion type names the variable of each role. */
function typeVariableNames(definition: string): Partial<Record<TypeVariable, string>> {
  const tag = (name: string) => definition.match(new RegExp(`<conv:${name}\\b[^>]*>`))?.[0] ?? '';
  const attr = (el: string, name: string) => unescapeXml(el.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '');
  const out: Partial<Record<TypeVariable, string>> = {};
  const type = tag('type');
  if (attr(type, 'target') === 'Variable') out.target = attr(type, 'targetName');
  if (attr(type, 'source') === 'Variable') out.source = attr(type, 'sourceName');
  const exchangeType = tag('exchangeType');
  if (attr(exchangeType, 'type') === 'FromVariable') out.exchangeRate = attr(exchangeType, 'refObject');
  const time = tag('time');
  if (/<conv:type>Variable<\/conv:type>/.test(definition)) out.date = attr(time, 'refObject');
  const shift = tag('timeShift');
  if (attr(shift, 'type') === 'TimeShiftFromVariable') out.timeShift = attr(shift, 'varName');
  return out;
}

async function variableNameById(client: BwClient, id: string): Promise<string | undefined> {
  if (!/^[A-Z0-9]{25}$/.test(id)) return undefined;
  const rows = await queryTable(client, `SELECT vnam FROM rszglobv WHERE varuniid = '${id}' AND objvers = 'A'`, 1).catch(() => []);
  return rows[0]?.VNAM?.trim() || undefined;
}

async function typeVariables(client: BwClient, kind: MemberConversionKind, entry: ConversionTypeEntry): Promise<ResolvedVariable[]> {
  const roles = TYPE_VARIABLES.filter((role) => entry.variables[role]);
  if (roles.length === 0) return [];
  // A classic release has no resource for the type; there the variable table names the variable.
  const names = await bwGetConversionType(client, entry.name, kind, 'raw').then(typeVariableNames, () => ({}) as Partial<Record<TypeVariable, string>>);
  const out: ResolvedVariable[] = [];
  for (const role of roles) {
    const name = names[role] || (await variableNameById(client, entry.variables[role]!));
    if (!name) throw new Error(`The ${TYPE_LABEL[kind]} ${entry.name} uses a variable (${role}, id ${entry.variables[role]}) that could not be resolved; it cannot be embedded in the query.`);
    const resolved = await resolveVariable(client, name);
    if (resolved.componentId !== entry.variables[role]) {
      throw new Error(`Variable ${name} of the ${TYPE_LABEL[kind]} ${entry.name} has id ${resolved.componentId}, the type refers to ${entry.variables[role]}.`);
    }
    out.push(resolved);
  }
  return out;
}

/**
 * Validate the requested conversions against the types the provider offers and build their
 * elements. Variables — the one chosen as target and those a type is defined with — come back
 * as definitions to embed in the query, as the modeling tools do.
 */
export async function prepareConversions(
  client: BwClient,
  provider: string,
  requests: { kind: MemberConversionKind; spec: MemberConversion }[]
): Promise<PreparedConversions> {
  const prepared: PreparedConversions = { elements: new Map(), definitions: [] };
  if (requests.length === 0) return prepared;
  const catalog = parseConversionTypes(
    (await client.rawGet(`/sap/bw/modeling/comp/conv?iprov=${encodeURIComponent(provider.toUpperCase())}&template=ELEM`, { Accept: 'application/xml', versionLevel: '1' })).body
  );
  for (const { kind, spec } of requests) {
    const key = conversionKey(kind, spec);
    if (prepared.elements.has(key)) continue;
    const entry = checkMemberConversion(kind, spec, catalog[kind], provider.toUpperCase());
    let chosenId: string | undefined;
    if (spec.target_variable !== undefined) {
      const chosen = await resolveVariable(client, String(spec.target_variable).trim());
      if (chosen.characteristic.toUpperCase() !== TARGET_INFOOBJECT[kind]) {
        throw new Error(
          `Variable ${String(spec.target_variable).toUpperCase()} is defined on ${chosen.characteristic}; the target ${TARGET_LABEL[kind]} needs a variable on ${TARGET_INFOOBJECT[kind]}.`
        );
      }
      chosenId = chosen.componentId;
      prepared.definitions.push(chosen);
    }
    prepared.definitions.push(...(await typeVariables(client, kind, entry)));
    prepared.elements.set(key, conversionElement(kind, spec, entry, chosenId));
  }
  return prepared;
}

const CONVERSION_VARIABLE_ATTRIBUTES = ['variable', ...Object.values(ID_ATTRIBUTE)];

/** Ids of the variables the conversion elements of a document refer to. */
export function conversionVariableIds(doc: string): Set<string> {
  const ids = new Set<string>();
  for (const element of doc.matchAll(/<Qry:(?:currency|unit)Conversion\b[^>]*>/g)) {
    for (const name of CONVERSION_VARIABLE_ATTRIBUTES) {
      const id = element[0].match(new RegExp(`\\s${name}="([^"]+)"`))?.[1];
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * Drop the embedded variables that conversions referred to before a change and nothing
 * refers to after it, as the modeling tools do when a conversion is changed or removed.
 */
export function dropUnusedConversionVariables(doc: string, before: Set<string>): string {
  let out = doc;
  for (const id of before) {
    const without = removeSubComponentById(out, id);
    if (!without.includes(id)) out = without;
  }
  return out;
}
