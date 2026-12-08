import { XMLParser } from 'fast-xml-parser';
import { acceptRange, bwSeg, type BwClient } from '../bw-client.js';

/**
 * Runtime properties of a query. Each one either overrides what the InfoProvider gives
 * the query (the attribute is present on Qry:runtimeProperties) or follows it (absent).
 * The backend stores whatever value it is sent, so the values are checked here against
 * the rules the backend serves for the query: the values a property can take, its
 * default, and how the value of one property narrows another.
 */

type Kind = 'code' | 'boolean' | 'integer' | 'text';

interface PropertyDef {
  /** Field id in the rules of the backend. */
  field: string;
  attr: string;
  kind: Kind;
}

export const RUNTIME_PROPERTIES: Record<string, PropertyDef> = {
  integrity_profile: { field: 'DIS', attr: 'profile', kind: 'code' },
  read_mode: { field: 'RDM', attr: 'readMode', kind: 'code' },
  cache_mode: { field: 'CHM', attr: 'cacheMode', kind: 'code' },
  cache_usage_mode: { field: 'CUM', attr: 'cacheUsageMode', kind: 'code' },
  cache_despite_virtual_characteristics: { field: 'CUX', attr: 'forceCacheUsage', kind: 'boolean' },
  hana_operations: { field: 'TOP', attr: 'hanaOptimizations', kind: 'code' },
  materialize_intermediate_result: { field: 'MLN', attr: 'materializeIntermediateQueryResultEnumField', kind: 'code' },
  force_calculation_scenario: { field: 'FDP', attr: 'forceDBPushDown', kind: 'code' },
  use_selection_of_structure_elements: { field: 'KSL', attr: 'useSelectionOfStructureElements', kind: 'boolean' },
  read_child_members: { field: 'RCK', attr: 'readChildMembers', kind: 'boolean' },
  olap_effort: { field: 'OEF', attr: 'olapEffort', kind: 'code' },
  optimization_mode: { field: 'QOM', attr: 'optimizationMode', kind: 'code' },
  optimization_periods: { field: 'QOP', attr: 'optimizationPeriods', kind: 'integer' },
  high_precision: { field: 'QPF', attr: 'calculateWithHighPrecision', kind: 'boolean' },
  no_parallel_processing: { field: 'QNP', attr: 'noParallelProcessing', kind: 'boolean' },
  formula_after_aggregation: { field: 'QFA', attr: 'formulaCalcAfterAggregation', kind: 'boolean' },
  generation_log: { field: 'QGL', attr: 'generationLog', kind: 'boolean' },
  statistic_detail_level: { field: 'QSD', attr: 'statisticDetails', kind: 'code' },
  document_support: { field: 'DOC', attr: 'documentSupport', kind: 'boolean' },
  document_store: { field: 'DAI', attr: 'documentApplicationID', kind: 'text' },
};

const BY_FIELD = new Map(Object.entries(RUNTIME_PROPERTIES).map(([key, def]) => [def.field, { key, ...def }]));
const BY_ATTR = new Map(Object.entries(RUNTIME_PROPERTIES).map(([key, def]) => [def.attr, { key, ...def }]));

export interface RuntimeRule {
  rank: number;
  hidden: boolean;
  field: string;
  label: string;
  sourceField?: string;
  sourceValues: string[];
  values: { value: string; description: string }[];
  defaultValue: string;
}

const RULES_MEDIA_TYPE = 'application/vnd.sap.bw.modeling.infoprov_query_props-v3_0_0+xml';

const ruleParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (name) => ['rule', 'content', 'value'].includes(name),
});

const text = (node: unknown): string => {
  if (node === undefined || node === null) return '';
  if (typeof node === 'object') return String((node as Record<string, unknown>)['#text'] ?? '');
  return String(node);
};

export function parseRuntimeRules(xml: string): RuntimeRule[] {
  const parsed = ruleParser.parse(xml) as Record<string, unknown>;
  const form = Object.entries(parsed).find(([name]) => name.endsWith('InfoProviderQueryPropertiesForm'))?.[1] as
    | Record<string, unknown>
    | undefined;
  const fieldProperties = form?.['fieldProperties'] as Record<string, unknown> | undefined;
  const rules = (fieldProperties?.['rule'] ?? []) as Record<string, unknown>[];
  return rules.map((rule) => {
    const target = rule['targetField'] as Record<string, unknown>;
    const source = rule['sourceField'] as Record<string, unknown> | undefined;
    const defaults = rule['defaultValue'];
    return {
      rank: parseInt(String(rule['@_rank'] ?? '1'), 10) || 1,
      hidden: rule['@_hideField'] === 'true',
      field: text(target['fieldID']),
      label: String(target['@_longDescription'] ?? target['@_mediumDescription'] ?? target['@_shortDescription'] ?? ''),
      sourceField: source ? text(source['fieldID']) : undefined,
      sourceValues: source ? ((source['value'] ?? []) as unknown[]).map(text) : [],
      values: ((target['content'] ?? []) as Record<string, unknown>[]).map((c) => ({
        value: text((c['value'] as unknown[] | undefined)?.[0]),
        description: text(c['description']),
      })),
      defaultValue: text(Array.isArray(defaults) ? defaults[0] : defaults),
    };
  });
}

export async function fetchRuntimeRules(client: BwClient, queryName: string): Promise<RuntimeRule[]> {
  const path =
    `/sap/bw/modeling/rules/qprops?objectType=ELEM&infoprovider=${bwSeg(queryName.toUpperCase())}&version=A`;
  const { body } = await client.get(path, acceptRange(RULES_MEDIA_TYPE));
  return parseRuntimeRules(body);
}

/** A boolean reads "1"/"0" in the rules and "true"/"false" in the query document. */
const toRuleValue = (kind: Kind, wire: string): string => {
  if (kind === 'boolean') return wire === 'true' ? '1' : '0';
  // The initial value of a code is blank in the rules and "0" in the document.
  return wire;
};

const sameCode = (a: string, b: string): boolean => a === b || ((a === '' || a === '0') && (b === '' || b === '0'));

export interface RuntimeField {
  key: string;
  field: string;
  label: string;
  hidden: boolean;
  /** Values the property can take now; empty when it is not available with the current settings. */
  values: { value: string; description: string }[];
  defaultValue: string;
  /** The property that leaves this one without values, with its value. */
  blockedBy?: string;
}

/**
 * Work out what each property can be set to. The rules are applied in the order the
 * backend sends them (by rank): a rule without a condition gives the general values of
 * a property, a later rule whose condition holds replaces them. A condition reads the
 * value set on the query, or else the default that results from the rules before it.
 */
export function evaluateRuntimeRules(rules: RuntimeRule[], explicit: Map<string, string>): Map<string, RuntimeField> {
  const fields = new Map<string, RuntimeField>();
  const effective = (field: string): string => {
    const def = BY_FIELD.get(field);
    const set = def ? explicit.get(def.attr) : undefined;
    if (set !== undefined && def) return toRuleValue(def.kind, set);
    return fields.get(field)?.defaultValue ?? '';
  };
  for (const rule of [...rules].sort((a, b) => a.rank - b.rank)) {
    const def = BY_FIELD.get(rule.field);
    if (!def) continue;
    let blockedBy: string | undefined;
    if (rule.sourceField) {
      const current = effective(rule.sourceField);
      if (!rule.sourceValues.some((v) => sameCode(v, current))) continue;
      const source = BY_FIELD.get(rule.sourceField);
      blockedBy = `${source?.key ?? rule.sourceField} = "${current}"`;
    }
    const existing = fields.get(rule.field);
    fields.set(rule.field, {
      key: def.key,
      field: rule.field,
      label: existing?.label || rule.label,
      hidden: existing ? existing.hidden : rule.hidden,
      values: rule.values,
      defaultValue: rule.defaultValue,
      blockedBy: rule.values.length === 0 ? blockedBy : undefined,
    });
  }
  return fields;
}

export function readRuntimeAttributes(doc: string): Map<string, string> {
  const element = /<Qry:runtimeProperties\b([^>]*?)\/?>/.exec(doc)?.[1] ?? '';
  const attrs = new Map<string, string>();
  for (const m of element.matchAll(/\s([\w:]+)="([^"]*)"/g)) attrs.set(m[1], m[2]);
  return attrs;
}

const describeValues = (field: RuntimeField): string =>
  field.values.map((v) => `"${v.value}"${v.description ? ` (${v.description})` : ''}`).join(', ');

export type RuntimePropertyInput = Record<string, string | number | boolean | null>;

function toWire(key: string, kind: Kind, value: string | number | boolean): string {
  if (kind === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`runtime_properties.${key} takes true or false (or null to follow the InfoProvider).`);
    return value ? 'true' : 'false';
  }
  if (typeof value === 'boolean') {
    throw new Error(`runtime_properties.${key} takes a value (or null to follow the InfoProvider), not ${value}.`);
  }
  if (kind === 'integer') {
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isInteger(n) || n < 0) throw new Error(`runtime_properties.${key} takes a whole number, got "${value}".`);
    return String(n);
  }
  const s = String(value).trim();
  if (/["<>&]/.test(s)) throw new Error(`runtime_properties.${key}: "${s}" is not a valid value.`);
  return s;
}

/**
 * Apply the requested properties to the attribute set of the query. null removes the
 * override, so the property follows the InfoProvider again. The result is checked as a
 * whole, so an override that an earlier change has made impossible is reported too.
 */
export function applyRuntimeProperties(
  current: Map<string, string>,
  input: RuntimePropertyInput,
  rules: RuntimeRule[],
): { attrs: Map<string, string>; applied: string[] } {
  const attrs = new Map(current);
  const applied: string[] = [];
  const touched = new Set<string>();
  for (const [key, raw] of Object.entries(input)) {
    const def = RUNTIME_PROPERTIES[key];
    if (!def) {
      throw new Error(
        `runtime_properties: unknown property "${key}". Known: ${Object.keys(RUNTIME_PROPERTIES).join(', ')}.`
      );
    }
    if (raw === undefined) continue;
    if (raw === null) attrs.delete(def.attr);
    else attrs.set(def.attr, toWire(key, def.kind, raw));
    touched.add(def.attr);
    applied.push(`runtime_properties.${key}`);
  }

  const fields = evaluateRuntimeRules(rules, attrs);
  const problems: string[] = [];
  for (const [attr, wire] of attrs) {
    const def = BY_ATTR.get(attr);
    if (!def) continue;
    const field = fields.get(def.field);
    const mine = touched.has(attr);
    if (!field || field.hidden) {
      if (mine) problems.push(`${def.key} cannot be set on this query (the system does not offer it).`);
      continue;
    }
    if (def.kind === 'text') continue;
    const value = toRuleValue(def.kind, wire);
    if (field.values.length === 0) {
      problems.push(
        `${def.key} is not available${field.blockedBy ? ` while ${field.blockedBy}` : ''}` +
          (mine ? '.' : `; remove it with ${def.key}: null.`)
      );
    } else if (!field.values.some((v) => sameCode(v.value, value))) {
      const shown = def.kind === 'boolean' ? wire : `"${wire}"`;
      const allowed =
        def.kind === 'boolean'
          ? field.values.map((v) => (v.value === '1' ? 'true' : 'false')).join(', ')
          : describeValues(field);
      problems.push(
        `${def.key} = ${shown} is not possible${mine ? '' : ' any more'}. Allowed: ${allowed}.` +
          (mine ? '' : ` Change it or remove it with ${def.key}: null.`)
      );
    }
  }
  if (problems.length > 0) throw new Error(`runtime_properties: ${problems.join(' ')}`);
  return { attrs, applied };
}

/** Rewrite the managed attributes of Qry:runtimeProperties; every other attribute stays. */
export function writeRuntimeAttributes(doc: string, attrs: Map<string, string>): string {
  const m = /<Qry:runtimeProperties\b([^>]*?)\/>/.exec(doc);
  if (!m) throw new Error('Setting element <Qry:runtimeProperties/> is missing from the query document.');
  const kept = [...readRuntimeAttributes(doc)].filter(([name]) => !BY_ATTR.has(name));
  const managed = [...attrs].filter(([name]) => BY_ATTR.has(name));
  const rendered = [...kept, ...managed].map(([name, value]) => ` ${name}="${value}"`).join('');
  return doc.slice(0, m.index) + `<Qry:runtimeProperties${rendered}/>` + doc.slice(m.index + m[0].length);
}

export interface RuntimePropertyView {
  property: string;
  label: string;
  value: string | boolean;
  description?: string;
}

/** The overrides set on the query, with the texts of the backend where the rules are at hand. */
export function describeRuntimeProperties(attrs: Map<string, string>, rules: RuntimeRule[]): RuntimePropertyView[] {
  const fields = rules.length > 0 ? evaluateRuntimeRules(rules, attrs) : new Map<string, RuntimeField>();
  const general = new Map<string, RuntimeRule>();
  for (const rule of rules) if (!rule.sourceField && !general.has(rule.field)) general.set(rule.field, rule);
  const views: RuntimePropertyView[] = [];
  for (const [attr, wire] of attrs) {
    const def = BY_ATTR.get(attr);
    if (!def) continue;
    const label = fields.get(def.field)?.label ?? general.get(def.field)?.label ?? '';
    const description =
      def.kind === 'code'
        ? general.get(def.field)?.values.find((v) => sameCode(v.value, wire))?.description
        : undefined;
    views.push({
      property: def.key,
      label,
      value: def.kind === 'boolean' ? wire === 'true' : wire,
      ...(description ? { description } : {}),
    });
  }
  return views;
}

/** What can be set on the query now: every visible property with its values and default. */
export function listRuntimeOptions(attrs: Map<string, string>, rules: RuntimeRule[]): Record<string, unknown>[] {
  const fields = evaluateRuntimeRules(rules, attrs);
  return [...fields.values()]
    .filter((f) => !f.hidden)
    .map((f) => {
      const def = RUNTIME_PROPERTIES[f.key];
      const set = attrs.get(def.attr);
      const asInput = (v: string): string | boolean => (def.kind === 'boolean' ? v === '1' : v);
      return {
        property: f.key,
        label: f.label,
        ...(set !== undefined ? { value: def.kind === 'boolean' ? set === 'true' : set } : {}),
        default: asInput(f.defaultValue),
        ...(f.values.length === 0
          ? { available: false, ...(f.blockedBy ? { reason: f.blockedBy } : {}) }
          : def.kind === 'boolean' || def.kind === 'text'
            ? {}
            : def.kind === 'integer'
              ? { range: `${f.values[0].value}-${f.values[f.values.length - 1].value}` }
              : { values: Object.fromEntries(f.values.map((v) => [v.value, v.description])) }),
      };
    });
}
