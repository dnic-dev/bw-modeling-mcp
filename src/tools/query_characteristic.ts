import { BwClient, MEDIA_TYPES, bwSeg } from '../bw-client.js';
import {
  withQueryDocument, escapeXml, escapeRegex, unescapeXml, allocateVirtualId, locateMainComponentRegion,
  resolveVariable, embedVariableDefinitions, removeSubComponentById, type SaveContext, type ResolvedVariable,
} from './query_update.js';

/**
 * bw_update_query_characteristic — the display and access properties a BW Query
 * carries per characteristic in its rows, columns, and free-characteristics areas.
 *
 * These live as child elements of the rows/columns/free Dimension block and are
 * written by the same full-document PUT as every other query edit, so the shared
 * read-modify-write engine in query_update.ts does the save.
 *
 * Every property follows the same two-state pattern in the model: a default="true"
 * element means "leave it to the InfoObject / query default" and clears the stored
 * value, while default="false" plus the property's own attributes pins an explicit
 * value. The literals below are the ones the BW server itself maps — anything else
 * is silently coerced to a default rather than rejected, which is why the enums are
 * closed.
 */

// ── Model literals ─────────────────────────────────────────────────────────

/** Display of result rows for the characteristic. */
export type ResultRows = 'always' | 'suppressForOne' | 'never' | 'default';
/** How characteristic values are rendered. */
export type DisplayAs = 'Key' | 'Text' | 'KeyAndText' | 'TextAndKey' | 'noDisplay' | 'default';
/** Which text is used when values are rendered with a text. */
export type TextType = 'standard' | 'short' | 'medium' | 'long';
const ACCESS_TYPES = ['masterdata', 'characteristicRelations', 'dimensiondata', 'default'] as const;
const FILTER_VALUE_SELECTIONS = ['factdata', 'masterdata', 'characteristicRelations', 'dimensiondata', 'default'] as const;
const REFRESH_VARIABLES = ['dynamically', 'asDesigned', 'default'] as const;
const NEW_LINES_VALUE_HELPS = ['masterdata', 'characteristicRelations', 'default'] as const;
/** Access type for result values: which values the result shows. */
export type AccessType = typeof ACCESS_TYPES[number];
/** Filter value selection: where the values offered for filtering come from. */
export type FilterValueSelection = typeof FILTER_VALUE_SELECTIONS[number];
/** Whether the variables of the characteristic are refreshed dynamically or as designed. */
export type RefreshVariables = typeof REFRESH_VARIABLES[number];
/** Value help in new lines of an input-ready query. */
export type NewLinesValueHelp = typeof NEW_LINES_VALUE_HELPS[number];
/** Level at which the characteristic is shown. */
export type DisplayLevel = 'AlsoInSimple' | 'Normal' | 'DetailedOnly' | 'default';
/** Tri-state switch: explicit on, explicit off, or back to the default. */
export type Switch = 'on' | 'off' | 'default';

export interface SortingSpec {
  /** "default" restores the standard sorting (as selected / as in the hierarchy). */
  by: 'Key' | 'Text' | 'default';
  direction?: 'Ascending' | 'Descending';
  /**
   * Characteristic or display attribute the sort runs on. Only meaningful for the
   * characteristic's own sorting; defaults to the characteristic itself.
   */
  sort_by_characteristic?: string;
}

export interface HierarchySpec {
  active?: boolean;
  /** Hierarchy technical name; "" removes the assignment. */
  name?: string;
  /** Hierarchy variable on the characteristic that supplies the hierarchy. */
  name_variable?: string;
  version?: string;
  /** Variable on 0HIER_VERS that supplies the version. */
  version_variable?: string;
  /** Key date of the hierarchy, YYYYMMDD; "" follows the key date of the query. */
  valid_to?: string;
  /** Variable on 0CALDAY or 0DATE that supplies the key date of the hierarchy. */
  valid_to_variable?: string;
  /** Expand to level; 0 restores the default. */
  expand_to_level?: number;
  child_node_position?: 'above' | 'below' | 'default';
  postable_node_values?: 'show' | 'hide' | 'default';
  suppress_single_child_nodes?: Switch;
  sorting?: SortingSpec;
}

/** A display attribute shown next to the characteristic. */
export interface DisplayAttributeSpec {
  /** Technical name of the attribute. */
  attribute: string;
  display_as?: DisplayAs;
  text_type?: TextType;
  /** Keep the attribute in the query but do not show it. */
  hidden?: boolean;
}

/** Per characteristic, the texts of its attributes by name; a characteristic missing here is not checked. */
export type AttributeCatalog = Map<string, Map<string, string>>;

export interface CharacteristicSpec {
  /** Technical name of the characteristic, or "*" for every characteristic in the layout. */
  infoobject: string;
  /** Restrict to one area; without it every area is considered. */
  axis?: 'rows' | 'columns' | 'free';
  /** Query-specific description; "default" falls back to the InfoObject text. */
  description?: string;
  result_rows?: ResultRows;
  display_as?: DisplayAs;
  text_type?: TextType;
  access_type?: AccessType;
  filter_value_selection?: FilterValueSelection;
  refresh_variables?: RefreshVariables;
  new_lines_value_help?: NewLinesValueHelp;
  cumulate?: Switch;
  display_level?: DisplayLevel;
  sorting?: SortingSpec;
  hierarchy?: HierarchySpec;
  /** The display attributes of the characteristic, in their order; replaces the list, [] clears it. */
  attributes?: DisplayAttributeSpec[];
}

export interface UpdateQueryCharacteristicArgs {
  query_name: string;
  characteristics: CharacteristicSpec[];
  transport?: string;
}

// ── Element builders ───────────────────────────────────────────────────────

const bool = (b: boolean) => (b ? 'true' : 'false');

function valuePresentationEl(displayAs: DisplayAs, textType: TextType | undefined): string {
  if (displayAs === 'default') return '<Qry:valuePresentation default="true"/>';
  const style = textType ?? 'standard';
  return `<Qry:valuePresentation default="false" presentAs="${displayAs}" textPresentation="${style}"/>`;
}

/**
 * Written in the form of the BWMT save: shortValue keeps the InfoObject short text,
 * languageToText carries the override in the language of the save. BW stores a languageToText
 * entry as a text of the language it names, so without a known language none is written:
 * the value attribute alone is stored in the language of the session.
 */
function descriptionEl(current: string | undefined, text: string, language?: string): string {
  if (text === 'default') return '<Qry:description default="true"/>';
  if (text.length > 60) throw new Error(`description "${text}" is longer than 60 characters.`);
  const shortValue = current?.match(/\bshortValue="([^"]*)"/)?.[1];
  const shortAttr = shortValue !== undefined ? ` shortValue="${shortValue}"` : '';
  const v = escapeXml(text);
  if (!language) return `<Qry:description default="false"${shortAttr} value="${v}"/>`;
  const others = [...(current?.matchAll(/<Qry:languageToText\b[^>]*\/>/g) ?? [])]
    .map((m) => m[0])
    .filter((el) => el.match(/\bkey="([^"]*)"/)?.[1]?.toUpperCase() !== language)
    .join('');
  return `<Qry:description default="false"${shortAttr} value="${v}"><Qry:languageToText key="${language}" value="${v}"/>${others}</Qry:description>`;
}

function resultPresentationEl(cond: ResultRows): string {
  if (cond === 'default') return '<Qry:resultPresentation default="true"/>';
  return `<Qry:resultPresentation default="false"><Qry:condition>${cond}</Qry:condition></Qry:resultPresentation>`;
}

/**
 * The server writes type="masterdata" even on the default element, so the default
 * form is not merely the flag — reproduce it exactly.
 */
function readModeEl(type: NewLinesValueHelp): string {
  if (type === 'default') return '<Qry:readMode default="true" type="masterdata"/>';
  return `<Qry:readMode default="false" type="${type}"/>`;
}

function typedSettingEl(tag: string, type: string): string {
  if (type === 'default') return `<Qry:${tag} default="true"/>`;
  return `<Qry:${tag} default="false" type="${type}"/>`;
}

function oneOf<T extends string>(what: string, value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) {
    throw new Error(`${what} must be one of ${allowed.join(', ')}; got "${String(value)}".`);
  }
  return value as T;
}

function cumulationEl(v: Switch): string {
  if (v === 'default') return '<Qry:cumulation default="true"/>';
  return `<Qry:cumulation default="false" showCumulated="${bool(v === 'on')}"/>`;
}

function displayLevelEl(v: DisplayLevel): string {
  if (v === 'default') return '<Qry:displayLevel default="true"/>';
  return `<Qry:displayLevel default="false" type="${v}"/>`;
}

function sortingEl(spec: SortingSpec, dimensionName: string | undefined): string {
  if (spec.by === 'default') return '<Qry:sorting default="true"/>';
  const dir = spec.direction ?? 'Ascending';
  const dimAttr = dimensionName ? ` dimensionName="${escapeXml(dimensionName)}"` : '';
  return `<Qry:sorting default="false"${dimAttr} sortBy="${spec.by}" sortDirection="${dir}"/>`;
}

function expandToLevelEl(level: number): string {
  if (level <= 0) return '<Qry:expandToLevel default="true"/>';
  return `<Qry:expandToLevel default="false" level="${String(level).padStart(2, '0')}"/>`;
}

function childNodePositionEl(v: 'above' | 'below' | 'default'): string {
  if (v === 'default') return '<Qry:positionOfChildNodes default="true"/>';
  return `<Qry:positionOfChildNodes default="false" up="${bool(v === 'above')}"/>`;
}

function postableNodeValuesEl(v: 'show' | 'hide' | 'default'): string {
  if (v === 'default') return '<Qry:valuesOfPostableNodes default="true"/>';
  return `<Qry:valuesOfPostableNodes default="false" show="${bool(v === 'show')}"/>`;
}

function suppressNodesEl(v: Switch): string {
  if (v === 'default') return '<Qry:suppressNodes default="true"/>';
  return `<Qry:suppressNodes default="false" suppress="${bool(v === 'on')}"/>`;
}

/** A hierarchy parameter (name / version / dateTo) carried as a literal value. */
function paramValueEl(tag: string, value: string): string {
  if (value === '') return `<Qry:${tag}/>`;
  return `<Qry:${tag}><Qry:value>${escapeXml(value)}</Qry:value><Qry:type>Value</Qry:type></Qry:${tag}>`;
}

/** A hierarchy parameter supplied by a variable embedded in the query. */
function paramVariableEl(tag: string, name: string, componentId: string): string {
  return `<Qry:${tag}><Qry:value>${escapeXml(name)}</Qry:value><Qry:variable>${componentId}</Qry:variable><Qry:type>VariableCIN</Qry:type></Qry:${tag}>`;
}

/** The ids of the variables the hierarchy of a characteristic block takes its parameters from. */
function hierarchyVariableIds(element: string): string[] {
  const range = hierarchyRange(element);
  if (!range) return [];
  return [...element.slice(range.start, range.end).matchAll(/<Qry:variable>([^<]+)<\/Qry:variable>/g)].map((m) => m[1]);
}

// ── Document surgery ───────────────────────────────────────────────────────

interface DimensionBlock {
  container: 'rows' | 'columns' | 'free';
  infoobject: string;
  start: number;
  end: number;
  element: string;
}

/**
 * Collect the rows/columns/free Dimension blocks of the query itself. Scoped to
 * mainComponent, because embedded subComponents (reusable structures) carry blocks
 * of their own that are not part of this query's layout.
 */
function findDimensions(doc: string, axis?: string, iobj?: string): DimensionBlock[] {
  const region = locateMainComponentRegion(doc, 'characteristic lookup');
  const body = doc.slice(region.start, region.end);
  const containers = axis ? [axis] : ['rows', 'columns', 'free'];
  const found: DimensionBlock[] = [];
  for (const container of containers) {
    const re = new RegExp(`<Qry:${container}\\b[^>]*xsi:type="Qry:Dimension"[^>]*>[\\s\\S]*?</Qry:${container}>`, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
      const openTag = m[0].slice(0, m[0].indexOf('>') + 1);
      const name = openTag.match(/\binfoObjectName="([^"]*)"/)?.[1];
      if (!name) continue;
      if (iobj && name.toUpperCase() !== iobj) continue;
      found.push({
        container: container as DimensionBlock['container'],
        infoobject: name,
        start: region.start + m.index,
        end: region.start + m.index + m[0].length,
        element: m[0],
      });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Offsets of the nested hierarchy block, which shadows same-named direct children. */
function hierarchyRange(element: string): { start: number; end: number } | null {
  const m = /<Qry:hierarchy\b[^>]*?(\/>|>[\s\S]*?<\/Qry:hierarchy>)/.exec(element);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/** The attribute selection block, whose tokens carry a description and a value presentation of their own. */
function attributeSelectionRange(element: string): { start: number; end: number } | null {
  const m = /<Qry:attributeSelection\b[^>]*?(\/>|>[\s\S]*?<\/Qry:attributeSelection>)/.exec(element);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/** The blocks whose children shadow same-named direct children of the Dimension block. */
function nestedRanges(element: string, tag: string): { start: number; end: number }[] {
  const ranges = [hierarchyRange(element), tag === 'attributeSelection' ? null : attributeSelectionRange(element)];
  return ranges.filter((r): r is { start: number; end: number } => r !== null);
}

const DISPLAY_AS: readonly string[] = ['Key', 'Text', 'KeyAndText', 'TextAndKey', 'noDisplay', 'default'];
const TEXT_TYPES: readonly string[] = ['standard', 'short', 'medium', 'long'];

/**
 * The display attributes of a characteristic are the tokens of its attributeSelection, in
 * their order. A token that stays keeps its id and description; one that is new is written
 * as the modeling tools write it, with the attribute text as the default description.
 */
function applyAttributes(
  element: string,
  specs: DisplayAttributeSpec[],
  what: string,
  texts: Map<string, string> | undefined,
  nextId: () => string,
): string {
  const range = attributeSelectionRange(element);
  if (!range) throw new Error(`${what}: no <Qry:attributeSelection> element in the characteristic block.`);
  const current = element.slice(range.start, range.end);
  const existing = new Map<string, string>();
  for (const m of current.matchAll(/<Qry:tokens\b[^>]*?(\/>|>[\s\S]*?<\/Qry:tokens>)/g)) {
    const name = m[0].match(/\battribute="([^"]*)"/)?.[1];
    if (name) existing.set(unescapeXml(name).toUpperCase(), m[0]);
  }
  const seen = new Set<string>();
  const tokens = specs.map((spec) => {
    const name = String(spec.attribute ?? '').toUpperCase();
    if (!name) throw new Error(`${what}: each entry of attributes requires an attribute.`);
    if (seen.has(name)) throw new Error(`${what}: attribute ${name} is listed twice.`);
    seen.add(name);
    if (spec.display_as !== undefined && !DISPLAY_AS.includes(spec.display_as)) {
      throw new Error(`${what}, attribute ${name}: display_as '${spec.display_as}' is not valid; use one of ${DISPLAY_AS.join(', ')}.`);
    }
    if (spec.text_type !== undefined) {
      if (spec.display_as === undefined || spec.display_as === 'default') {
        throw new Error(`${what}, attribute ${name}: text_type only applies together with display_as.`);
      }
      if (!TEXT_TYPES.includes(spec.text_type)) {
        throw new Error(`${what}, attribute ${name}: text_type '${spec.text_type}' is not valid; use one of ${TEXT_TYPES.join(', ')}.`);
      }
    }
    if (texts && !texts.has(name)) {
      const known = [...texts.keys()].join(', ') || 'none';
      throw new Error(`${what}: ${name} is not an attribute of the characteristic (attributes: ${known}).`);
    }
    const kept = existing.get(name);
    if (kept) {
      let token = kept;
      if (spec.hidden !== undefined) {
        const openEnd = token.indexOf('>');
        const openTag = token.slice(0, openEnd).replace(/\s+hidden="[^"]*"/, '');
        const selfClosing = openTag.endsWith('/');
        token = `${selfClosing ? openTag.slice(0, -1) : openTag} hidden="${bool(spec.hidden)}"${selfClosing ? '/' : ''}` + token.slice(openEnd);
      }
      if (spec.display_as !== undefined) {
        const presentation = valuePresentationEl(spec.display_as, spec.text_type);
        token = /<Qry:valuePresentation\b[^>]*?(\/>|>[\s\S]*?<\/Qry:valuePresentation>)/.test(token)
          ? token.replace(/<Qry:valuePresentation\b[^>]*?(\/>|>[\s\S]*?<\/Qry:valuePresentation>)/, presentation)
          : token.replace(/<\/Qry:tokens>$/, `${presentation}</Qry:tokens>`);
      }
      return token;
    }
    return `<Qry:tokens xsi:type="Qry:AttributeSelectionToken" id="${nextId()}" attribute="${escapeXml(name)}" hidden="${bool(spec.hidden ?? false)}">` +
      `<Qry:defaultHint><Qry:type>InfoObject</Qry:type><Qry:value>${escapeXml(name)}</Qry:value></Qry:defaultHint>` +
      valuePresentationEl(spec.display_as ?? 'default', spec.text_type) +
      `<Qry:description default="true" value="${escapeXml(texts?.get(name) ?? '')}"/></Qry:tokens>`;
  });
  const openTag = (current.match(/^<Qry:attributeSelection\b[^>]*?\/?>/)?.[0] ?? '<Qry:attributeSelection>').replace(/\/?>$/, '');
  const rebuilt = tokens.length > 0 ? `${openTag}>${tokens.join('')}</Qry:attributeSelection>` : `${openTag}/>`;
  return element.slice(0, range.start) + rebuilt + element.slice(range.end);
}

/**
 * Replace a direct child of the Dimension block. Matches inside the hierarchy block
 * are skipped: Qry:sorting exists both as the characteristic's own sorting and as
 * the hierarchy's, and only the outer one belongs to this replacement.
 */
function replaceDirectChild(element: string, tag: string, replacement: string, what: string): string {
  const nested = nestedRanges(element, tag);
  const re = new RegExp(`<Qry:${escapeRegex(tag)}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${escapeRegex(tag)}>)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(element)) !== null) {
    const at = m.index;
    if (nested.some((r) => at >= r.start && at < r.end)) continue;
    return element.slice(0, m.index) + replacement + element.slice(m.index + m[0].length);
  }
  throw new Error(`${what}: no <Qry:${tag}> element in the characteristic block.`);
}

/** The first direct child with this tag outside the hierarchy block, or undefined. */
function findDirectChild(element: string, tag: string): string | undefined {
  const nested = nestedRanges(element, tag);
  const re = new RegExp(`<Qry:${escapeRegex(tag)}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${escapeRegex(tag)}>)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(element)) !== null) {
    const at = m.index;
    if (nested.some((r) => at >= r.start && at < r.end)) continue;
    return m[0];
  }
  return undefined;
}

/** Replace a child of the hierarchy block, appending it when the block does not carry one yet. */
function setHierarchyChild(hier: string, tag: string, replacement: string): string {
  const re = new RegExp(`<Qry:${escapeRegex(tag)}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${escapeRegex(tag)}>)`);
  const m = re.exec(hier);
  if (m) return hier.slice(0, m.index) + replacement + hier.slice(m.index + m[0].length);
  const closeIdx = hier.lastIndexOf('</Qry:hierarchy>');
  if (closeIdx < 0) throw new Error('Malformed hierarchy block in the characteristic.');
  return hier.slice(0, closeIdx) + replacement + hier.slice(closeIdx);
}

function setOpenTagAttr(element: string, attr: string, value: string): string {
  const openEnd = element.indexOf('>');
  if (openEnd < 0) throw new Error('Malformed element — no opening tag.');
  const openTag = element.slice(0, openEnd + 1);
  const selfClosing = openTag.endsWith('/>');
  const re = new RegExp(`\\s${escapeRegex(attr)}="[^"]*"`);
  let newTag: string;
  if (re.test(openTag)) {
    newTag = openTag.replace(re, ` ${attr}="${value}"`);
  } else {
    const cut = selfClosing ? openTag.length - 2 : openTag.length - 1;
    newTag = `${openTag.slice(0, cut)} ${attr}="${value}"${openTag.slice(cut)}`;
  }
  return newTag + element.slice(openEnd + 1);
}

/**
 * Reading Qry:name resets the stored expand level, so an expandToLevel that sits in
 * front of the name in the document is thrown away on import. Move it behind.
 */
function ensureExpandLevelAfterName(hier: string): string {
  const nameMatch = /<Qry:name\b[^>]*?(\/>|>[\s\S]*?<\/Qry:name>)/.exec(hier);
  const expandMatch = /<Qry:expandToLevel\b[^>]*?(\/>|>[\s\S]*?<\/Qry:expandToLevel>)/.exec(hier);
  if (!nameMatch || !expandMatch) return hier;
  if (expandMatch.index > nameMatch.index) return hier;
  const without = hier.slice(0, expandMatch.index) + hier.slice(expandMatch.index + expandMatch[0].length);
  const shift = expandMatch[0].length;
  const insertAt = nameMatch.index - shift + nameMatch[0].length;
  return without.slice(0, insertAt) + expandMatch[0] + without.slice(insertAt);
}

function applyHierarchy(
  element: string,
  spec: HierarchySpec,
  applied: string[],
  variables: Map<string, string> | undefined,
): string {
  const range = hierarchyRange(element);
  if (!range) throw new Error('No <Qry:hierarchy> element in the characteristic block.');
  let hier = element.slice(range.start, range.end);
  for (const [value, variable] of [['name', 'name_variable'], ['version', 'version_variable'], ['valid_to', 'valid_to_variable']] as const) {
    if (spec[value] !== undefined && spec[variable] !== undefined) {
      throw new Error(`hierarchy: give either ${value} or ${variable}, not both.`);
    }
  }
  const variableEl = (tag: string, raw: string): string => {
    const name = raw.toUpperCase();
    const id = variables?.get(name);
    if (!id) throw new Error(`Variable '${name}' was not resolved.`);
    return paramVariableEl(tag, name, id);
  };

  if (hier.endsWith('/>')) {
    // Expand the self-closing form so children can be inserted.
    hier = hier.slice(0, hier.length - 2) + '></Qry:hierarchy>';
  }

  if (spec.name !== undefined) {
    hier = setHierarchyChild(hier, 'name', paramValueEl('name', spec.name));
    // A hierarchy that is assigned but not active has no effect, and clearing the
    // name while the flag stays on leaves the characteristic in a broken state.
    if (spec.active === undefined) hier = setOpenTagAttr(hier, 'active', bool(spec.name !== ''));
    applied.push('hierarchy.name');
  }
  if (spec.name_variable !== undefined) {
    hier = setHierarchyChild(hier, 'name', variableEl('name', spec.name_variable));
    if (spec.active === undefined) hier = setOpenTagAttr(hier, 'active', 'true');
    applied.push('hierarchy.name_variable');
  }
  if (spec.active !== undefined) {
    hier = setOpenTagAttr(hier, 'active', bool(spec.active));
    applied.push('hierarchy.active');
  }
  if (spec.version !== undefined) {
    hier = setHierarchyChild(hier, 'version', paramValueEl('version', spec.version));
    applied.push('hierarchy.version');
  }
  if (spec.version_variable !== undefined) {
    hier = setHierarchyChild(hier, 'version', variableEl('version', spec.version_variable));
    applied.push('hierarchy.version_variable');
  }
  if (spec.valid_to !== undefined) {
    hier = setHierarchyChild(hier, 'dateTo', paramValueEl('dateTo', spec.valid_to));
    applied.push('hierarchy.valid_to');
  }
  if (spec.valid_to_variable !== undefined) {
    hier = setHierarchyChild(hier, 'dateTo', variableEl('dateTo', spec.valid_to_variable));
    applied.push('hierarchy.valid_to_variable');
  }
  if (spec.expand_to_level !== undefined) {
    if (!Number.isInteger(spec.expand_to_level) || spec.expand_to_level < 0) {
      throw new Error('hierarchy.expand_to_level must be a non-negative integer (0 = default).');
    }
    hier = setHierarchyChild(hier, 'expandToLevel', expandToLevelEl(spec.expand_to_level));
    applied.push('hierarchy.expand_to_level');
  }
  if (spec.child_node_position !== undefined) {
    hier = setHierarchyChild(hier, 'positionOfChildNodes', childNodePositionEl(spec.child_node_position));
    applied.push('hierarchy.child_node_position');
  }
  if (spec.postable_node_values !== undefined) {
    hier = setHierarchyChild(hier, 'valuesOfPostableNodes', postableNodeValuesEl(spec.postable_node_values));
    applied.push('hierarchy.postable_node_values');
  }
  if (spec.suppress_single_child_nodes !== undefined) {
    hier = setHierarchyChild(hier, 'suppressNodes', suppressNodesEl(spec.suppress_single_child_nodes));
    applied.push('hierarchy.suppress_single_child_nodes');
  }
  if (spec.sorting !== undefined) {
    hier = setHierarchyChild(hier, 'sorting', sortingEl(spec.sorting, undefined));
    applied.push('hierarchy.sorting');
  }

  hier = ensureExpandLevelAfterName(hier);
  return element.slice(0, range.start) + hier + element.slice(range.end);
}

function applyToDimension(
  block: DimensionBlock,
  spec: CharacteristicSpec,
  applied: string[],
  language: string | undefined,
  catalog: AttributeCatalog | undefined,
  nextId: () => string,
  hierarchyVariables: Map<string, string> | undefined,
): string {
  let element = block.element;
  const what = `characteristic ${block.infoobject}`;

  if (spec.description !== undefined) {
    const current = findDirectChild(element, 'description');
    if (current) {
      element = replaceDirectChild(element, 'description', descriptionEl(current, spec.description, language), what);
    } else {
      // Insert right after the opening tag of the Dimension block.
      const openEnd = element.indexOf('>') + 1;
      element = element.slice(0, openEnd) + descriptionEl(undefined, spec.description, language) + element.slice(openEnd);
    }
    applied.push('description');
  }
  if (spec.display_as !== undefined) {
    element = replaceDirectChild(element, 'valuePresentation', valuePresentationEl(spec.display_as, spec.text_type), what);
    applied.push('display_as');
  } else if (spec.text_type !== undefined) {
    throw new Error(`${what}: text_type only applies together with display_as.`);
  }
  if (spec.result_rows !== undefined) {
    element = replaceDirectChild(element, 'resultPresentation', resultPresentationEl(spec.result_rows), what);
    applied.push('result_rows');
  }
  if (spec.access_type !== undefined) {
    if ((spec.access_type as string) === 'factdata') {
      throw new Error(`${what}: access_type takes masterdata, characteristicRelations or dimensiondata; the values in the InfoProvider (factdata) are a filter_value_selection.`);
    }
    element = replaceDirectChild(element, 'f4accessVariables', typedSettingEl('f4accessVariables', oneOf(`${what}: access_type`, spec.access_type, ACCESS_TYPES)), what);
    applied.push('access_type');
  }
  if (spec.filter_value_selection !== undefined) {
    element = replaceDirectChild(element, 'f4accessNavigation', typedSettingEl('f4accessNavigation', oneOf(`${what}: filter_value_selection`, spec.filter_value_selection, FILTER_VALUE_SELECTIONS)), what);
    applied.push('filter_value_selection');
  }
  if (spec.refresh_variables !== undefined) {
    element = replaceDirectChild(element, 'refreshVariables', typedSettingEl('refreshVariables', oneOf(`${what}: refresh_variables`, spec.refresh_variables, REFRESH_VARIABLES)), what);
    applied.push('refresh_variables');
  }
  if (spec.new_lines_value_help !== undefined) {
    element = replaceDirectChild(element, 'readMode', readModeEl(oneOf(`${what}: new_lines_value_help`, spec.new_lines_value_help, NEW_LINES_VALUE_HELPS)), what);
    applied.push('new_lines_value_help');
  }
  if (spec.cumulate !== undefined) {
    element = replaceDirectChild(element, 'cumulation', cumulationEl(spec.cumulate), what);
    applied.push('cumulate');
  }
  if (spec.display_level !== undefined) {
    element = replaceDirectChild(element, 'displayLevel', displayLevelEl(spec.display_level), what);
    applied.push('display_level');
  }
  if (spec.sorting !== undefined) {
    const dim = spec.sorting.by === 'default'
      ? undefined
      : (spec.sorting.sort_by_characteristic ?? block.infoobject).toUpperCase();
    element = replaceDirectChild(element, 'sorting', sortingEl(spec.sorting, dim), what);
    applied.push('sorting');
  }
  if (spec.hierarchy !== undefined) {
    element = applyHierarchy(element, spec.hierarchy, applied, hierarchyVariables);
  }
  if (spec.attributes !== undefined) {
    if (!Array.isArray(spec.attributes)) throw new Error(`${what}: attributes must be a list.`);
    element = applyAttributes(element, spec.attributes, what, catalog?.get(block.infoobject.toUpperCase()), nextId);
    applied.push(spec.attributes.length > 0 ? `attributes ${spec.attributes.map((a) => String(a.attribute).toUpperCase()).join(', ')}` : 'attributes cleared');
  }

  return element;
}

export interface AppliedReport {
  characteristic: string;
  axis: string;
  applied: string[];
}

/**
 * Apply every characteristic spec to the query document. Exported so the XML surgery
 * can be exercised without a BW system.
 */
export function applyCharacteristicSpecs(
  xml: string,
  specs: CharacteristicSpec[],
  report: AppliedReport[] = [],
  language?: string,
  catalog?: AttributeCatalog,
  hierarchyVariables?: Map<string, string>,
): string {
  let doc = xml;
  const released = new Set<string>();
  let virtual = Number(allocateVirtualId(doc).slice('!VIRTUAL-'.length));
  const nextId = () => `!VIRTUAL-${virtual++}`;
  for (const spec of specs) {
    if (spec.attributes !== undefined && spec.infoobject === '*') {
      throw new Error('attributes belong to one characteristic: name it instead of "*".');
    }
    const settingKeys = Object.keys(spec).filter(
      (k) => k !== 'infoobject' && k !== 'axis' && (spec as unknown as Record<string, unknown>)[k] !== undefined
    );
    if (settingKeys.length === 0) {
      throw new Error(`characteristic ${spec.infoobject}: no property to change.`);
    }

    const wanted = spec.infoobject === '*' ? undefined : spec.infoobject.toUpperCase();
    const blocks = findDimensions(doc, spec.axis, wanted);
    if (blocks.length === 0) {
      const where = spec.axis ? ` in ${spec.axis}` : '';
      throw new Error(
        `Characteristic ${spec.infoobject} is not part of the query layout${where}. ` +
        `Add it with bw_update_query_layout first, or check the technical name.`
      );
    }

    // Apply back to front so earlier offsets stay valid while the document grows.
    for (const block of [...blocks].reverse()) {
      const applied: string[] = [];
      if (spec.hierarchy !== undefined) hierarchyVariableIds(block.element).forEach((id) => released.add(id));
      const mutated = applyToDimension(block, spec, applied, language, catalog, nextId, hierarchyVariables);
      doc = doc.slice(0, block.start) + mutated + doc.slice(block.end);
      report.push({ characteristic: block.infoobject, axis: block.container, applied });
    }
  }
  // A variable a hierarchy took its parameters from leaves the query once nothing refers to it.
  for (const id of released) {
    const without = removeSubComponentById(doc, id);
    if (!without.includes(id)) doc = without;
  }
  return doc;
}

interface HierarchyProperties {
  withHierarchies: boolean;
  versionDependent: boolean;
  timeDependent: boolean;
}

/** Whether the hierarchies of a characteristic depend on version and time; undefined when it cannot be read as an InfoObject. */
async function readHierarchyProperties(client: BwClient, iobj: string): Promise<HierarchyProperties | undefined> {
  let body: string;
  try {
    body = (await client.get(`/sap/bw/modeling/iobj/${bwSeg(iobj.toLowerCase())}/a`, MEDIA_TYPES['iobj'])).body;
  } catch {
    return undefined;
  }
  const tag = body.match(/<(?:\w+:)?hierarchyProperties\b[^>]*>/)?.[0];
  if (!tag) return undefined;
  const attr = (name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
  return {
    withHierarchies: attr('withHierarchies') === 'true',
    versionDependent: attr('versionDependent') === 'true',
    timeDependent: (attr('timeDependency') ?? 'NONE') !== 'NONE',
  };
}

export interface HierarchyVariables {
  definitions: ResolvedVariable[];
  ids: Map<string, string>;
}

/**
 * Resolve the variables the hierarchy settings name and check them the way the modeling
 * tools offer them: a hierarchy variable of the characteristic for the name, a variable on
 * 0HIER_VERS for the version, one on 0CALDAY or 0DATE for the key date. A hierarchy needs a
 * characteristic that has hierarchies; version and key date only exist where its hierarchies
 * depend on them.
 */
export async function prepareHierarchyVariables(client: BwClient, specs: CharacteristicSpec[]): Promise<HierarchyVariables> {
  const out: HierarchyVariables = { definitions: [], ids: new Map() };
  const resolve = async (raw: string): Promise<ResolvedVariable> => {
    const name = raw.toUpperCase();
    const v = await resolveVariable(client, name);
    if (!out.ids.has(name)) {
      out.ids.set(name, v.componentId);
      out.definitions.push(v);
    }
    return v;
  };
  for (const spec of specs) {
    const h = spec.hierarchy;
    if (!h) continue;
    const iobj = spec.infoobject.toUpperCase();
    const wantsVersion = h.version_variable !== undefined || (h.version !== undefined && h.version !== '');
    const wantsDate = h.valid_to_variable !== undefined || (h.valid_to !== undefined && h.valid_to !== '');
    const wantsHierarchy = h.name_variable !== undefined || (h.name !== undefined && h.name !== '');
    if ((wantsHierarchy || wantsVersion || wantsDate) && iobj !== '*') {
      const properties = await readHierarchyProperties(client, iobj);
      if (properties && wantsHierarchy && !properties.withHierarchies) {
        throw new Error(`Characteristic ${iobj} has no hierarchies: a hierarchy cannot be assigned to it.`);
      }
      if (properties && wantsVersion && !properties.versionDependent) {
        throw new Error(`The hierarchies of ${iobj} are not version-dependent: leave version and version_variable out.`);
      }
      if (properties && wantsDate && !properties.timeDependent) {
        throw new Error(`The hierarchies of ${iobj} are not time-dependent: leave valid_to and valid_to_variable out.`);
      }
    }
    if (h.name_variable !== undefined) {
      if (iobj === '*') throw new Error('hierarchy.name_variable belongs to one characteristic: name it instead of "*".');
      const name = h.name_variable.toUpperCase();
      const v = await resolve(name);
      if (!/<Qry:type>Hierarchy<\/Qry:type>/.test(v.subComponentXml)) {
        throw new Error(`Variable '${name}' is not a hierarchy variable; hierarchy.name_variable needs one.`);
      }
      if (v.characteristic !== iobj && v.characteristic !== iobj.split('__').pop()) {
        throw new Error(`Variable '${name}' is defined on '${v.characteristic}', not on '${iobj}'.`);
      }
    }
    if (h.version_variable !== undefined) {
      const name = h.version_variable.toUpperCase();
      const v = await resolve(name);
      if (v.characteristic !== '0HIER_VERS') {
        throw new Error(`Variable '${name}' is defined on '${v.characteristic}'; the hierarchy version takes a variable on 0HIER_VERS.`);
      }
    }
    if (h.valid_to_variable !== undefined) {
      const name = h.valid_to_variable.toUpperCase();
      const v = await resolve(name);
      if (v.characteristic !== '0CALDAY' && v.characteristic !== '0DATE') {
        throw new Error(`Variable '${name}' is defined on '${v.characteristic}'; the key date of the hierarchy takes a variable on 0CALDAY or 0DATE.`);
      }
    }
  }
  return out;
}

/**
 * The attributes of a characteristic with their texts, or undefined when the characteristic
 * cannot be read as an InfoObject (a provider field, a navigation attribute): the backend
 * then decides on the names.
 */
export async function readAttributes(client: BwClient, iobj: string): Promise<Map<string, string> | undefined> {
  let body: string;
  try {
    body = (await client.get(`/sap/bw/modeling/iobj/${bwSeg(iobj.toLowerCase())}/a`, MEDIA_TYPES['iobj'])).body;
  } catch {
    return undefined;
  }
  const out = new Map<string, string>();
  for (const m of body.matchAll(/<attributeN\b[^>]*>/g)) {
    const name = m[0].match(/\bname="([^"]*)"/)?.[1];
    if (name) out.set(unescapeXml(name).toUpperCase(), unescapeXml(m[0].match(/\bdescription="([^"]*)"/)?.[1] ?? ''));
  }
  return out;
}

// ── Tool ───────────────────────────────────────────────────────────────────

/**
 * bw_update_query_characteristic — set the display and access properties of the
 * characteristics in an existing query's rows, columns, and free-characteristics
 * areas. All specs are applied in one read-modify-write save cycle (one PUT).
 */
export async function bwUpdateQueryCharacteristic(
  client: BwClient,
  args: UpdateQueryCharacteristicArgs
): Promise<string> {
  if (!args.characteristics || args.characteristics.length === 0) {
    throw new Error('bw_update_query_characteristic requires at least one entry in characteristics.');
  }

  const catalog: AttributeCatalog = new Map();
  for (const spec of args.characteristics) {
    if (!spec.attributes || spec.attributes.length === 0 || spec.infoobject === '*') continue;
    const iobj = spec.infoobject.toUpperCase();
    if (!catalog.has(iobj)) {
      const attributes = await readAttributes(client, iobj);
      if (attributes) catalog.set(iobj, attributes);
    }
  }

  const hierarchyVariables = await prepareHierarchyVariables(client, args.characteristics);

  const report: AppliedReport[] = [];
  let textLanguage: string | undefined;
  const mutate = (xml: string, ctx: SaveContext): string => {
    textLanguage = ctx.language;
    const doc = embedVariableDefinitions(xml, hierarchyVariables.definitions);
    return applyCharacteristicSpecs(doc, args.characteristics, report, ctx.language, catalog, hierarchyVariables.ids);
  };

  const { messages } = await withQueryDocument(client, args.query_name, mutate, args.transport);
  return JSON.stringify({
    success: true,
    query_name: args.query_name.toUpperCase(),
    characteristics: report.sort((a, b) => a.characteristic.localeCompare(b.characteristic)),
    ...(textLanguage && args.characteristics.some((c) => c.description !== undefined && c.description !== 'default')
      ? { description_language: textLanguage }
      : {}),
    check_messages: messages,
  });
}
