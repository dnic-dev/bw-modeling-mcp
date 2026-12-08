import { locateMainComponentRegion, walkMembers } from './query_update.js';

/**
 * Priorities of a BW Query.
 *
 * Where a member of one structure meets a member of the other, both may carry a setting
 * for the same property (decimals, scaling, sign change, ...), and a cell defined on the
 * intersection may carry a third. Qry:priorities decides which one applies: one list per
 * property with a token per member or cell, and the highest priority wins. A member or
 * cell without a token counts as 0.
 *
 * The modeling tools keep the lists in step with the settings: an element given a setting
 * of its own moves to the top of the list of that property, an element set back to the
 * default leaves it. The backend does neither and stores whatever lists it is sent, so
 * the same bookkeeping happens here on every save of a query document.
 */

export const PRIORITY_GROUPS = [
  'scaling', 'decimals', 'convTarget', 'currencyType', 'signInversion', 'emphasize', 'formulaCollision',
  'singleValuesAs', 'showCumulated', 'localAggregation', 'inputMode', 'unitType', 'disaggregation',
] as const;
export type PriorityGroup = typeof PRIORITY_GROUPS[number];

export interface PriorityToken {
  id: string;
  priority: number;
}

export type Priorities = Map<PriorityGroup, PriorityToken[]>;

const PRIORITIES_RE = /<Qry:priorities\s*\/>|<Qry:priorities>[\s\S]*?<\/Qry:priorities>/;

function mainRegion(doc: string): { start: number; end: number } | undefined {
  try {
    return locateMainComponentRegion(doc, 'priorities');
  } catch {
    return undefined;
  }
}

/** The priority lists of the query; a list the document does not carry is empty. */
export function readPriorities(doc: string): Priorities {
  const out: Priorities = new Map(PRIORITY_GROUPS.map((g) => [g, [] as PriorityToken[]]));
  const region = mainRegion(doc);
  if (!region) return out;
  const block = doc.slice(region.start, region.end).match(PRIORITIES_RE)?.[0] ?? '';
  for (const group of PRIORITY_GROUPS) {
    const list = block.match(new RegExp(`<Qry:${group}>[\\s\\S]*?<\\/Qry:${group}>`))?.[0] ?? '';
    for (const t of list.matchAll(/<Qry:tokens\b[^>]*>/g)) {
      const id = t[0].match(/\bid="([^"]*)"/)?.[1];
      const priority = parseInt(t[0].match(/\bpriority="\s*(\d+)\s*"/)?.[1] ?? '0', 10);
      if (id) out.get(group)!.push({ id, priority });
    }
  }
  return out;
}

function serialize(priorities: Priorities): string {
  const lists = PRIORITY_GROUPS.map((group) => {
    const tokens = priorities.get(group) ?? [];
    if (tokens.length === 0) return `      <Qry:${group}/>`;
    const body = tokens.map((t) => `        <Qry:tokens id="${t.id}" priority="${t.priority}"/>`).join('\n');
    return `      <Qry:${group}>\n${body}\n      </Qry:${group}>`;
  });
  return `<Qry:priorities>\n${lists.join('\n')}\n    </Qry:priorities>`;
}

function samePriorities(a: Priorities, b: Priorities): boolean {
  return PRIORITY_GROUPS.every((g) => {
    const x = a.get(g) ?? [];
    const y = b.get(g) ?? [];
    return x.length === y.length && x.every((t, i) => t.id === y[i].id && t.priority === y[i].priority);
  });
}

/** Write the lists back; a query without a priorities block gets one before the filter. */
export function writePriorities(doc: string, priorities: Priorities): string {
  if (samePriorities(readPriorities(doc), priorities)) return doc;
  const region = locateMainComponentRegion(doc, 'priorities');
  const sub = doc.slice(region.start, region.end);
  const existing = PRIORITIES_RE.exec(sub);
  const xml = serialize(priorities);
  if (existing) {
    return doc.slice(0, region.start + existing.index) + xml + doc.slice(region.start + existing.index + existing[0].length);
  }
  const filterIdx = sub.indexOf('<Qry:filter');
  if (filterIdx < 0) throw new Error('Could not locate the query filter to place the priorities before.');
  return doc.slice(0, region.start + filterIdx) + xml + '\n    ' + doc.slice(region.start + filterIdx);
}

/** Move an element to the top of a list, as the modeling tools do when it gets a setting of its own. */
export function raisePriority(priorities: Priorities, group: PriorityGroup, id: string): void {
  const tokens = priorities.get(group)!;
  const max = tokens.reduce((m, t) => Math.max(m, t.priority), 0);
  let token = tokens.find((t) => t.id === id);
  if (!token) {
    token = { id, priority: 0 };
    tokens.push(token);
  }
  if (token.priority === max && max !== 0) return;
  token.priority = max + 1;
}

export function dropPriority(priorities: Priorities, group: PriorityGroup, id: string): void {
  const tokens = priorities.get(group)!;
  const idx = tokens.findIndex((t) => t.id === id);
  if (idx >= 0) tokens.splice(idx, 1);
}

interface Setting {
  set: boolean;
  value: string;
}

type Settings = Record<PriorityGroup, Setting>;

const DEFAULTABLE: [PriorityGroup, string][] = [
  ['scaling', 'scaling'],
  ['decimals', 'decimals'],
  ['signInversion', 'signInversion'],
  ['emphasize', 'emphasize'],
  ['currencyType', 'currencyConversion'],
  ['unitType', 'unitConversion'],
  ['inputMode', 'inputMode'],
  ['disaggregation', 'disaggregation'],
];
const CALCULATION: [PriorityGroup, string][] = [
  ['showCumulated', 'cumulation'],
  ['localAggregation', 'resultAs'],
  ['singleValuesAs', 'singleValuesAs'],
];

function childElement(own: string, tag: string): string {
  return own.match(new RegExp(`<Qry:${tag}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${tag}>)`))?.[0] ?? '';
}

function isExplicit(element: string): boolean {
  return /\bdefault="false"/.test(element.slice(0, element.indexOf('>') + 1));
}

/** What an element says per property, from its own content (without nested members). */
function settingsOf(own: string): Settings {
  const out = {} as Settings;
  for (const [group, tag] of DEFAULTABLE) {
    const el = childElement(own, tag);
    const set = isExplicit(el);
    out[group] = { set, value: set ? el : '' };
  }
  const calculation = childElement(own, 'calculation');
  const calculationSet = isExplicit(calculation);
  for (const [group, attr] of CALCULATION) {
    out[group] = {
      set: calculationSet,
      value: calculationSet ? `=${calculation.match(new RegExp(`\\b${attr}="([^"]*)"`))?.[1] ?? ''}` : '',
    };
  }
  const collision = own.slice(0, own.indexOf('>') + 1).match(/\bformulaCollision="([^"]*)"/)?.[1];
  const collisionSet = collision !== undefined && collision !== 'none';
  out.formulaCollision = { set: collisionSet, value: collisionSet ? collision! : '' };
  // The target of a conversion has no setting of its own that would move it.
  out.convTarget = { set: false, value: '' };
  return out;
}

const CELL_RE = /<Qry:(gridCells|helpCells)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
const REUSABLE_STRUCTURE_RE = /<Qry:(rows|columns)\b[^>]*\breusable="true"[^>]*>[\s\S]*?<\/Qry:\1>/g;

/**
 * The members of the query's own structures and its cells, by id. The members of a
 * reusable structure are left out: their settings belong to the structure, not to a
 * change made in this query.
 */
function elementSettings(doc: string): Map<string, Settings> {
  const out = new Map<string, Settings>();
  const region = mainRegion(doc);
  if (!region) return out;
  const sub = doc.slice(region.start, region.end);
  const reusable = [...sub.matchAll(REUSABLE_STRUCTURE_RE)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
  const members = walkMembers(sub);
  for (const member of members) {
    if (member.tag === 'childFormulas' || !member.id) continue;
    if (reusable.some((r) => member.start >= r.start && member.end <= r.end)) continue;
    let own = member.full;
    const nested = members
      .filter((c) => c.parentId === member.id && c.start >= member.start && c.end <= member.end)
      .sort((a, b) => b.start - a.start);
    for (const c of nested) own = own.slice(0, c.start - member.start) + own.slice(c.end - member.start);
    out.set(member.id, settingsOf(own));
  }
  CELL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CELL_RE.exec(sub)) !== null) {
    const id = m[0].slice(0, m[0].indexOf('>') + 1).match(/\bid="([^"]+)"/)?.[1];
    if (id) out.set(id, settingsOf(m[0]));
  }
  return out;
}

/**
 * Bring the priority lists in step with what a change did to the settings of members
 * and cells: a setting that is new or has changed moves its element to the top of the
 * list, a setting taken back and an element that is gone leave the lists. Elements the
 * change did not touch keep their place.
 */
export function reconcilePriorities(before: string, after: string): string {
  const now = elementSettings(after);
  const then = elementSettings(before);
  const priorities = readPriorities(after);
  for (const id of then.keys()) {
    if (!now.has(id)) for (const group of PRIORITY_GROUPS) dropPriority(priorities, group, id);
  }
  for (const [id, settings] of now) {
    const previous = then.get(id);
    for (const group of PRIORITY_GROUPS) {
      const setting = settings[group];
      const was = previous?.[group];
      if (setting.set && (!was || was.value !== setting.value)) raisePriority(priorities, group, id);
      else if (!setting.set && was?.set) dropPriority(priorities, group, id);
    }
  }
  return writePriorities(after, priorities);
}

/** Property names as the query tools use them, mapped to the priority list of each. */
export const PRIORITY_PROPERTIES: Record<string, PriorityGroup> = {
  scaling: 'scaling',
  decimals: 'decimals',
  sign_inversion: 'signInversion',
  emphasize: 'emphasize',
  formula_collision: 'formulaCollision',
  single_values_as: 'singleValuesAs',
  cumulation: 'showCumulated',
  result_as: 'localAggregation',
  input_mode: 'inputMode',
  disaggregation: 'disaggregation',
  currency_conversion: 'currencyType',
  unit_conversion: 'unitType',
  conversion_target: 'convTarget',
};

/** The element a property is carried by, for setting it back to the default. */
const RESET_ELEMENT: Partial<Record<PriorityGroup, string>> = {
  scaling: 'scaling',
  decimals: 'decimals',
  signInversion: 'signInversion',
  emphasize: 'emphasize',
  currencyType: 'currencyConversion',
  convTarget: 'currencyConversion',
  unitType: 'unitConversion',
  inputMode: 'inputMode',
  disaggregation: 'disaggregation',
  singleValuesAs: 'calculation',
  showCumulated: 'calculation',
  localAggregation: 'calculation',
};

/** Set one property of a cell back to the default, so that the members it sits on decide. */
export function resetPrioritizedProperty(cellXml: string, group: PriorityGroup): string {
  if (group === 'formulaCollision') {
    const end = cellXml.indexOf('>');
    return cellXml.slice(0, end).replace(/\sformulaCollision="[^"]*"/, ' formulaCollision="none"') + cellXml.slice(end);
  }
  const tag = RESET_ELEMENT[group]!;
  return cellXml.replace(new RegExp(`<Qry:${tag}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${tag}>)`), `<Qry:${tag} default="true"/>`);
}
