import { BwClient } from '../bw-client.js';
import {
  withQueryDocument,
  escapeXml,
  unescapeXml,
  escapeRegex,
  allocateVirtualId,
  locateMainComponentRegion,
  walkMembers,
  renderFormulaNode,
  buildRestrictionGroups,
  embedVariableDefinitions,
  resolveRestrictionVariables,
  NO_RESTRICTION_VARIABLES,
  RestrictionVariables,
  FormulaNode,
  KeyFigureRestriction,
  MemberProperties,
  applyMemberProperties,
  queryProviderName,
} from './query_update.js';
import {
  conversionVariableIds,
  dropUnusedConversionVariables,
  prepareConversions,
  PreparedConversions,
} from './query_conversion.js';
import {
  PRIORITY_GROUPS,
  PRIORITY_PROPERTIES,
  PriorityGroup,
  raisePriority,
  readPriorities,
  reconcilePriorities,
  resetPrioritizedProperty,
  writePriorities,
} from './query_priorities.js';

/**
 * bw_update_query_cells — cell definitions of a BW Query.
 *
 * A query with two structures (one on each axis) can define a cell per intersection
 * of a member of the first structure with a member of the second. Cells live in the
 * mainComponent as Qry:gridCells (addressed by the two members, coordinateMember1
 * from the structure named by firstCustomDimension and coordinateMember2 from the
 * other) and Qry:helpCells (not in the grid, only referenced by cell formulas).
 *
 *   ReferenceCell  a grid cell that makes the value of an intersection addressable
 *   FormulaCell    a grid or help cell that computes its value
 *   SelectionCell  a grid or help cell with its own key figure and restrictions; on an
 *                  intersection it replaces what the two members select
 *
 * A cell formula references other cells only, always as FormulaMemberOperand with
 * operandType="Member" and the cell id. The value of an intersection enters a
 * formula through the ReferenceCell at that intersection, which is created on
 * demand when an operand names an intersection that has no cell yet.
 *
 * Written through the shared full-document save in query_update.ts. Wire form from
 * a modeling-tools trace: help cells precede grid cells, both follow the axes and
 * precede Qry:runtimeProperties. A cell is a member in the query model and takes the
 * display, calculation and planning properties of one; a property set on it moves the
 * cell to the top of the matching Qry:priorities list (query_priorities.ts), which is
 * what makes the cell's setting win over the settings of the two members it sits on.
 */

export interface CellOperation {
  action:
    | 'add_reference_cell' | 'add_formula_cell' | 'add_selection_cell' | 'add_help_cell'
    | 'update_cell' | 'duplicate_cell' | 'remove_cell' | 'prioritize';
  /** Member of one structure, by id or description (grid cells). */
  row_member?: string;
  /** Member of the other structure, by id or description (grid cells). */
  column_member?: string;
  /** Existing cell, by id or description (update_cell, remove_cell). */
  cell?: string;
  description?: string;
  formula?: FormulaNode;
  /** Help cell as a selection: the key figure it reads. */
  key_figure?: string;
  restrictions?: KeyFigureRestriction[];
  decimals?: number | false;
  scaling?: number | false;
  /** Display, calculation and planning properties, as on a structure member. */
  properties?: MemberProperties;
  /** duplicate_cell: the intersection the copy goes to. */
  to_row_member?: string;
  to_column_member?: string;
  /** duplicate_cell: the copy becomes a help cell. */
  as_help_cell?: boolean;
  /** prioritize: structure members, by id or description. */
  members?: string[];
  /** prioritize: cells, by id or description. */
  cells?: string[];
  /** prioritize: the property whose list is changed; all lists without it. */
  property?: string;
  /** prioritize with members: set the property of the cells on those members back to the default. */
  reset_cells?: boolean;
}

export interface UpdateQueryCellsArgs {
  query_name: string;
  operations: CellOperation[];
  transport?: string;
}

export interface Structure {
  id: string;
  description: string;
  /** 1 for the structure coordinateMember1 refers to, 2 for the other. */
  ordinal: 1 | 2;
  members: { id: string; description: string }[];
}

export interface CellElement {
  kind: 'gridCells' | 'helpCells';
  type: string;
  id: string;
  description: string;
  coord1?: string;
  coord2?: string;
  start: number;
  end: number;
  full: string;
}

const CELL_RE = /<Qry:(gridCells|helpCells)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;

/** Every cell element of the mainComponent, in document order. */
export function findCells(doc: string): CellElement[] {
  const region = locateMainComponentRegion(doc, 'cell lookup');
  const sub = doc.slice(region.start, region.end);
  const out: CellElement[] = [];
  CELL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CELL_RE.exec(sub)) !== null) {
    const full = m[0];
    const openTag = full.match(/^<Qry:(?:gridCells|helpCells)\b[^>]*?\/?>/)?.[0] ?? full;
    out.push({
      kind: m[1] as CellElement['kind'],
      type: openTag.match(/xsi:type="Qry:([A-Za-z]+)"/)?.[1] ?? '',
      id: openTag.match(/\bid="([^"]+)"/)?.[1] ?? '',
      description: unescapeXml(full.match(/<Qry:description\b[^>]*\bvalue="([^"]*)"/)?.[1] ?? ''),
      coord1: full.match(/<Qry:coordinateMember1>([^<]*)<\/Qry:coordinateMember1>/)?.[1],
      coord2: full.match(/<Qry:coordinateMember2>([^<]*)<\/Qry:coordinateMember2>/)?.[1],
      start: region.start + m.index,
      end: region.start + m.index + full.length,
      full,
    });
  }
  return out;
}

/**
 * The two structures of the query. coordinateMember1 refers to the structure named
 * by firstCustomDimension; without that attribute the first structure in document
 * order takes its place.
 */
export function findStructures(doc: string): Structure[] {
  const found = listStructures(doc);
  if (found.length < 2) {
    throw new Error(
      `Cell definitions need two structures, one on each axis; the query has ${found.length}. ` +
      'Add the second structure first (bw_update_query_layout add_structure or bw_update_query_key_figures).'
    );
  }
  return found;
}

/** The structures of the query (none, one or two), ordered as findStructures orders them. */
export function listStructures(doc: string): Structure[] {
  const region = locateMainComponentRegion(doc, 'structure lookup');
  const sub = doc.slice(region.start, region.end);
  const mainOpen = sub.slice(0, sub.indexOf('>') + 1);
  const firstId = mainOpen.match(/\bfirstCustomDimension="([^"]+)"/)?.[1];
  const found: Omit<Structure, 'ordinal'>[] = [];
  const re = /<Qry:(rows|columns)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sub)) !== null) {
    const full = m[0];
    const openTag = full.match(/^<Qry:(?:rows|columns)\b[^>]*?\/?>/)?.[0] ?? full;
    if (!openTag.includes('xsi:type="Qry:CustomDimension"')) continue;
    const members = walkMembers(full)
      .filter((mm) => mm.tag !== 'childFormulas')
      .map((mm) => ({ id: mm.id, description: mm.description }));
    const beforeMembers = full.slice(0, full.search(/<Qry:members\b/) >= 0 ? full.search(/<Qry:members\b/) : full.length);
    found.push({
      id: openTag.match(/\bid="([^"]+)"/)?.[1] ?? '',
      description: unescapeXml(beforeMembers.match(/<Qry:description\b[^>]*\bvalue="([^"]*)"/)?.[1] ?? ''),
      members,
    });
  }
  if (found.length === 0) return [];
  const firstIdx = Math.max(0, found.findIndex((s) => s.id === firstId));
  const first = found[firstIdx];
  const second = found.find((_, i) => i !== firstIdx);
  return second ? [{ ...first, ordinal: 1 }, { ...second, ordinal: 2 }] : [{ ...first, ordinal: 1 }];
}

export function resolveStructureMember(
  structures: Structure[],
  ref: string,
  context: string
): { id: string; description: string; ordinal: 1 | 2 } {
  const all = structures.flatMap((s) => s.members.map((mm) => ({ ...mm, ordinal: s.ordinal, structure: s.description })));
  const byId = all.filter((mm) => mm.id === ref);
  const hits = byId.length > 0 ? byId : all.filter((mm) => mm.description === ref);
  if (hits.length === 0) {
    throw new Error(`${context}: no structure member with id or description '${ref}'.`);
  }
  if (hits.length > 1) {
    const list = hits.map((h) => `${h.id} (${h.description}, structure '${h.structure}')`).join('; ');
    throw new Error(`${context}: '${ref}' matches ${hits.length} members: ${list}. Use the member id.`);
  }
  return hits[0];
}

/** Map the two member references of a grid cell onto its coordinates. */
function resolveCoordinates(
  structures: Structure[],
  row: string | undefined,
  column: string | undefined,
  context: string
): { coord1: string; coord2: string } {
  if (!row || !column) throw new Error(`${context}: row_member and column_member are both required.`);
  const a = resolveStructureMember(structures, row, `${context} row_member`);
  const b = resolveStructureMember(structures, column, `${context} column_member`);
  if (a.ordinal === b.ordinal) {
    throw new Error(
      `${context}: '${row}' and '${column}' belong to the same structure — a cell sits on one member of each structure.`
    );
  }
  return a.ordinal === 1 ? { coord1: a.id, coord2: b.id } : { coord1: b.id, coord2: a.id };
}

function resolveCell(doc: string, ref: string, context: string): CellElement {
  const cells = findCells(doc);
  const byId = cells.filter((c) => c.id === ref);
  const hits = byId.length > 0 ? byId : cells.filter((c) => c.description === ref);
  if (hits.length === 0) throw new Error(`${context}: no cell with id or description '${ref}'.`);
  if (hits.length > 1) {
    const list = hits.map((c) => `${c.id} (${c.type})`).join('; ');
    throw new Error(`${context}: '${ref}' matches ${hits.length} cells: ${list}. Use the cell id.`);
  }
  return hits[0];
}

function cellAt(doc: string, coord1: string, coord2: string): CellElement | undefined {
  return findCells(doc).find((c) => c.kind === 'gridCells' && c.coord1 === coord1 && c.coord2 === coord2);
}

/** Next value of the running number the modeling tools give each cell as its default hint. */
function nextCellNumber(doc: string): number {
  let max = 0;
  for (const c of findCells(doc)) {
    const n = c.full.match(/<Qry:defaultHint>\s*<Qry:type>Constant<\/Qry:type>\s*<Qry:value>(\d+)<\/Qry:value>/)?.[1];
    if (n && parseInt(n, 10) > max) max = parseInt(n, 10);
  }
  return max + 1;
}

function descEl(description: string | undefined): string {
  if (description === undefined || description === '') return '<Qry:description/>';
  return `<Qry:description default="false" value="${escapeXml(description)}"/>`;
}

const DISPLAY_DEFAULTS =
  '<Qry:hidden/>\n  <Qry:emphasize/>\n  <Qry:signInversion/>\n  <Qry:scaling/>\n  <Qry:decimals/>\n  <Qry:calculation/>\n' +
  '  <Qry:planning>\n    <Qry:inputMode/>\n    <Qry:disaggregation/>\n  </Qry:planning>';

function coordsEl(coord1: string, coord2: string): string {
  return `\n  <Qry:coordinateMember1>${coord1}</Qry:coordinateMember1>\n  <Qry:coordinateMember2>${coord2}</Qry:coordinateMember2>`;
}

function hintEl(n: number): string {
  return `<Qry:defaultHint>\n    <Qry:type>Constant</Qry:type>\n    <Qry:value>${n}</Qry:value>\n  </Qry:defaultHint>`;
}

function buildReferenceCell(vid: string, n: number, description: string | undefined, coord1: string, coord2: string): string {
  return `<Qry:gridCells xsi:type="Qry:ReferenceCell" id="${vid}">
  ${descEl(description)}
  ${hintEl(n)}
  ${DISPLAY_DEFAULTS}${coordsEl(coord1, coord2)}
</Qry:gridCells>`;
}

function buildFormulaCell(
  kind: 'gridCells' | 'helpCells',
  vid: string,
  n: number,
  description: string | undefined,
  formulaXml: string,
  coords?: { coord1: string; coord2: string }
): string {
  return `<Qry:${kind} xsi:type="Qry:FormulaCell" id="${vid}">
  ${descEl(description)}
  ${hintEl(n)}
  <Qry:formulaDefinition>${formulaXml}</Qry:formulaDefinition>
  <Qry:exceptionAggregation/>
  ${DISPLAY_DEFAULTS}${coords ? coordsEl(coords.coord1, coords.coord2) : ''}
</Qry:${kind}>`;
}

function keyFigureGroup(keyFigure: string, description: string | undefined): string {
  const kyf = escapeXml(keyFigure.toUpperCase());
  const desc = description ? ` fromValueDesc="${escapeXml(description)}"` : '';
  return `<Qry:groups description="Key Figures" infoObject="1KYFNM">
    <Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter" selectionType="keyFigure"${desc} operator="Equal">
      <Qry:fromValue>
        <Qry:type>Value</Qry:type>
        <Qry:value>${kyf}</Qry:value>
      </Qry:fromValue>
    </Qry:tokens>
  </Qry:groups>`;
}

function buildSelectionCell(
  kind: 'gridCells' | 'helpCells',
  vid: string,
  hint: string,
  description: string | undefined,
  keyFigure: string,
  restrictionGroups: string,
  coords?: { coord1: string; coord2: string }
): string {
  return `<Qry:${kind} xsi:type="Qry:SelectionCell" id="${vid}">
  ${descEl(description)}
  ${hint}
  ${DISPLAY_DEFAULTS}
  <Qry:currencyConversion/>
  <Qry:unitConversion/>
  ${keyFigureGroup(keyFigure, description)}
${restrictionGroups}${coords ? coordsEl(coords.coord1, coords.coord2).replace(/^\n/, '') + '\n' : ''}</Qry:${kind}>`;
}

function infoObjectHint(keyFigure: string): string {
  return `<Qry:defaultHint>\n    <Qry:type>InfoObject</Qry:type>\n    <Qry:value>${escapeXml(keyFigure.toUpperCase())}</Qry:value>\n  </Qry:defaultHint>`;
}

/**
 * Insert a cell element where the modeling tools write it: help cells after the axes,
 * grid cells after the help cells. Anchored on the axes rather than on a following
 * element, because the server serializes the trailing mainComponent elements in a
 * different order than the modeling tools.
 */
function insertCell(doc: string, kind: 'gridCells' | 'helpCells', xml: string): string {
  const cells = findCells(doc);
  const after = (at: number) => doc.slice(0, at) + '\n' + xml + doc.slice(at);
  const sameKind = cells.filter((c) => c.kind === kind);
  if (sameKind.length > 0) return after(sameKind[sameKind.length - 1].end);
  const lastHelp = cells.filter((c) => c.kind === 'helpCells').pop();
  if (kind === 'gridCells' && lastHelp) return after(lastHelp.end);
  const firstGrid = cells.find((c) => c.kind === 'gridCells');
  if (kind === 'helpCells' && firstGrid) {
    return doc.slice(0, firstGrid.start) + xml + '\n' + doc.slice(firstGrid.start);
  }
  const region = locateMainComponentRegion(doc, 'cell insertion');
  const sub = doc.slice(region.start, region.end);
  const axisRe = /<Qry:(rows|columns|free)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
  let axisEnd = -1;
  let m: RegExpExecArray | null;
  while ((m = axisRe.exec(sub)) !== null) axisEnd = m.index + m[0].length;
  if (axisEnd < 0) throw new Error('The query has no axes to place cells on.');
  return after(region.start + axisEnd);
}

function replaceRange(doc: string, start: number, end: number, xml: string): string {
  return doc.slice(0, start) + xml + doc.slice(end);
}

function setCellChild(cellXml: string, tag: string, newXml: string): string {
  const re = new RegExp(`<Qry:${tag}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${tag}>)`);
  if (re.test(cellXml)) return cellXml.replace(re, newXml);
  throw new Error(`Cell has no Qry:${tag} element to set.`);
}

const GROUPS_RE = /\s*<Qry:groups\b[^>]*?(\/>|>[\s\S]*?<\/Qry:groups>)/g;

/** Replace the key figure and/or the restrictions of a selection cell; what is not given stays. */
function setCellSelection(cellXml: string, keyFigure: string | undefined, restrictionGroups: string | undefined, description: string): string {
  const groups = [...cellXml.matchAll(GROUPS_RE)].map((m) => m[0].trim());
  const isKeyFigure = (g: string) => /^<Qry:groups\b[^>]*\binfoObject="1KYFNM"/.test(g);
  const kf = keyFigure !== undefined ? keyFigureGroup(keyFigure, description || undefined) : groups.find(isKeyFigure) ?? '';
  const rest = restrictionGroups !== undefined ? restrictionGroups.trim() : groups.filter((g) => !isKeyFigure(g)).join('\n  ');
  const first = cellXml.search(/\s*<Qry:groups\b/);
  const stripped = cellXml.replace(GROUPS_RE, '');
  const at = first >= 0 ? first : stripped.lastIndexOf('</Qry:');
  let out = stripped.slice(0, at) + '\n  ' + [kf, rest].filter(Boolean).join('\n  ') + stripped.slice(at);
  if (keyFigure !== undefined) {
    out = out.replace(
      /(<Qry:defaultHint>(?:(?!<\/Qry:defaultHint>)[\s\S])*?<Qry:value>)[^<]*(<\/Qry:value>(?:(?!<\/Qry:defaultHint>)[\s\S])*?<Qry:type>InfoObject<\/Qry:type>)/,
      `$1${escapeXml(keyFigure.toUpperCase())}$2`
    ).replace(
      /(<Qry:defaultHint>\s*<Qry:type>InfoObject<\/Qry:type>\s*<Qry:value>)[^<]*(<\/Qry:value>)/,
      `$1${escapeXml(keyFigure.toUpperCase())}$2`
    );
  }
  return out;
}

function checkDigit(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 9) throw new Error(`${what} must be an integer between 0 and 9, or false.`);
}

/** Properties a cell does not take, with the reason. */
const CELL_PROPERTIES_REFUSED: Record<string, string> = {
  description: 'give the description of the cell as description of the operation',
  formula_collision: 'a cell is the place where the collision is already decided',
  node_expanded: 'a cell has no child members',
  calculation_priority: 'it belongs to the formula members of a structure',
  disaggregation_data_extension: 'the modeling tools offer it for structure members only',
};

/**
 * The backend returns a formula cell with an explicit visibility carrying that element
 * twice, and reads the last one on save. Only the first of each setting is kept, so that
 * the one being changed is the one that counts.
 */
function dropRepeatedSettings(cellXml: string): string {
  let out = cellXml;
  for (const tag of ['hidden', 'emphasize', 'signInversion', 'scaling', 'decimals']) {
    let seen = false;
    out = out.replace(new RegExp(`\\s*<Qry:${tag}\\b[^>]*\\/>`, 'g'), (el) => {
      if (seen) return '';
      seen = true;
      return el;
    });
  }
  return out;
}

/**
 * Apply member properties to a cell. A cell is a member in the query model, so the
 * element is handed to the member logic under a member's element name and type and
 * turned back afterwards.
 */
function applyPropertiesToCell(cell: CellElement, props: MemberProperties, doc: string, conversions: PreparedConversions): string {
  for (const [key, reason] of Object.entries(CELL_PROPERTIES_REFUSED)) {
    if ((props as Record<string, unknown>)[key] !== undefined) throw new Error(`${key} cannot be set on a cell: ${reason}.`);
  }
  if (props.constant_selection !== undefined && cell.type !== 'SelectionCell') {
    throw new Error('constant_selection applies to a selection cell only.');
  }
  if (props.exception_aggregation !== undefined && props.exception_aggregation !== false && cell.type !== 'FormulaCell') {
    throw new Error('exception_aggregation applies to a formula cell only.');
  }
  const { disaggregation_reference: referenceRef, ...rest } = props;
  let reference: string | undefined;
  if (referenceRef !== undefined) {
    if (rest.disaggregation !== 'absolute' && rest.disaggregation !== 'delta') {
      throw new Error('disaggregation_reference is only meaningful with disaggregation "absolute" or "delta".');
    }
    reference = referenceRef === cell.id || (cell.description !== '' && referenceRef === cell.description)
      ? cell.id
      : resolveCell(doc, referenceRef, 'disaggregation_reference').id;
  }
  const memberType = cell.type === 'FormulaCell' ? 'MemberFormula' : 'MemberSelection';
  const asMember = dropRepeatedSettings(cell.full)
    .replace(new RegExp(`^<Qry:${cell.kind}\\b([^>]*?)xsi:type="Qry:${cell.type}"`), `<Qry:members$1xsi:type="Qry:${memberType}"`)
    .replace(new RegExp(`</Qry:${cell.kind}>$`), '</Qry:members>');
  let out = applyMemberProperties(asMember, rest, doc, conversions.elements);
  if (reference !== undefined) {
    out = out.replace(/<Qry:disaggregation default="false"([^>]*?)\/>/, `<Qry:disaggregation default="false"$1 reference="${reference}"/>`);
  }
  return out
    .replace(new RegExp(`^<Qry:members\\b([^>]*?)xsi:type="Qry:${memberType}"`), `<Qry:${cell.kind}$1xsi:type="Qry:${cell.type}"`)
    .replace(/<\/Qry:members>$/, `</Qry:${cell.kind}>`);
}

/** Apply the display, calculation and planning properties of an operation to a cell. */
function applyCellProperties(doc: string, cellId: string, op: CellOperation, conversions: PreparedConversions): { doc: string; applied: string[] } {
  const props: MemberProperties = { ...(op.properties ?? {}) };
  let resetDecimals = false;
  if (op.decimals !== undefined) {
    if (props.decimals !== undefined) throw new Error('Give decimals either directly or in properties, not both.');
    if (op.decimals === false) resetDecimals = true;
    else {
      checkDigit(op.decimals, 'decimals');
      props.decimals = op.decimals;
    }
  }
  if (op.scaling !== undefined) {
    if (props.scaling !== undefined) throw new Error('Give scaling either directly or in properties, not both.');
    if (op.scaling !== false) checkDigit(op.scaling, 'scaling');
    props.scaling = op.scaling;
  }
  const applied = Object.keys(props);
  if (applied.length > 0) {
    const cell = findCells(doc).find((c) => c.id === cellId)!;
    doc = replaceRange(doc, cell.start, cell.end, applyPropertiesToCell(cell, props, doc, conversions));
  }
  if (resetDecimals) {
    const cell = findCells(doc).find((c) => c.id === cellId)!;
    doc = replaceRange(doc, cell.start, cell.end, resetPrioritizedProperty(cell.full, 'decimals'));
    applied.push('decimals');
  }
  return { doc, applied };
}

/** Copy a cell under fresh virtual ids, as a grid cell on other coordinates or as a help cell. */
function copyCell(
  doc: string,
  source: CellElement,
  kind: 'gridCells' | 'helpCells',
  description: string | undefined,
  coords?: { coord1: string; coord2: string }
): { xml: string; id: string } {
  let next = Number(allocateVirtualId(doc).slice('!VIRTUAL-'.length));
  const vid = `!VIRTUAL-${next++}`;
  let xml = source.full.split(`"${source.id}"`).join(`"${vid}"`);
  for (const m of [...xml.matchAll(/<Qry:childFormulas\b[^>]*?\bid="([^"]+)"/g)]) {
    xml = xml.split(`"${m[1]}"`).join(`"!VIRTUAL-${next++}"`);
  }
  xml = xml
    .replace(/\s*<Qry:coordinateMember[12]>[^<]*<\/Qry:coordinateMember[12]>/g, '')
    .replace(new RegExp(`^<Qry:${source.kind}\\b`), `<Qry:${kind}`)
    .replace(new RegExp(`</Qry:${source.kind}>$`), `${coords ? coordsEl(coords.coord1, coords.coord2) + '\n' : ''}</Qry:${kind}>`)
    .replace(
      /(<Qry:defaultHint>(?:(?!<\/Qry:defaultHint>)[\s\S])*?<Qry:value>)\d+(<\/Qry:value>)/,
      (whole: string, head: string, tail: string) => (/<Qry:type>InfoObject<\/Qry:type>/.test(whole) ? whole : `${head}${nextCellNumber(doc)}${tail}`)
    );
  if (description !== undefined) xml = setCellChild(xml, 'description', descEl(description));
  return { xml, id: vid };
}

interface CellReport {
  action: string;
  cell_id?: string;
  type?: string;
  description?: string;
  coordinates?: { member_1: string; member_2: string };
  applied?: string[];
  created_reference_cells?: string[];
  copy_of?: string;
  prioritized?: string[];
  properties?: string[];
  reset_cells?: string[];
}

/**
 * Render a cell formula. Cell formulas only reference cells: a { "type": "cell" }
 * operand names an existing cell, or an intersection whose ReferenceCell is created
 * when it does not exist yet. The ids of cells created that way are collected.
 */
function renderCellFormula(
  state: { doc: string },
  structures: Structure[],
  formula: FormulaNode,
  created: string[]
): string {
  return renderFormulaNode(formula, state.doc, 'Qry:formulaToken', (node, tag) => {
    const type = node['type'];
    if (type === 'member' || type === 'component' || type === 'key_figure') {
      throw new Error(
        `A cell formula references cells, not '${String(type)}' operands. Use { "type": "cell", "cell": "..." } for an ` +
        'existing cell, or { "type": "cell", "row_member": "...", "column_member": "..." } for the value at an intersection.'
      );
    }
    if (type !== 'cell') return undefined;
    let id: string;
    if (node['cell'] !== undefined) {
      id = resolveCell(state.doc, String(node['cell']), 'cell operand').id;
    } else {
      const { coord1, coord2 } = resolveCoordinates(
        structures,
        node['row_member'] as string | undefined,
        node['column_member'] as string | undefined,
        'cell operand'
      );
      const existing = cellAt(state.doc, coord1, coord2);
      if (existing) {
        id = existing.id;
      } else {
        id = allocateVirtualId(state.doc);
        state.doc = insertCell(state.doc, 'gridCells', buildReferenceCell(id, nextCellNumber(state.doc), undefined, coord1, coord2));
        created.push(id);
      }
    }
    return `<${tag} xsi:type="Qry:FormulaMemberOperand" member="${id}" operandType="Member"/>`;
  });
}

/** Cells whose formula references the given cell id. */
function dependents(doc: string, cellId: string): CellElement[] {
  const needle = new RegExp(`\\bmember="${escapeRegex(cellId)}"`);
  return findCells(doc).filter((c) => c.id !== cellId && needle.test(c.full));
}

function applyOperation(
  state: { doc: string },
  op: CellOperation,
  reports: CellReport[],
  variables: RestrictionVariables,
  conversions: PreparedConversions
): void {
  const structures = findStructures(state.doc);
  const context = op.action;
  const created: string[] = [];

  switch (op.action) {
    case 'add_reference_cell': {
      const { coord1, coord2 } = resolveCoordinates(structures, op.row_member, op.column_member, context);
      const existing = cellAt(state.doc, coord1, coord2);
      if (existing) {
        throw new Error(`${context}: the intersection already has a cell, ${existing.id} (${existing.type}). Use update_cell or remove_cell.`);
      }
      const vid = allocateVirtualId(state.doc);
      state.doc = insertCell(state.doc, 'gridCells', buildReferenceCell(vid, nextCellNumber(state.doc), op.description, coord1, coord2));
      const props = applyCellProperties(state.doc, vid, op, conversions);
      state.doc = props.doc;
      reports.push({ action: op.action, cell_id: vid, type: 'ReferenceCell', description: op.description, coordinates: { member_1: coord1, member_2: coord2 }, applied: props.applied });
      return;
    }
    case 'add_selection_cell': {
      if (!op.key_figure) {
        throw new Error(`${context}: key_figure is required — a selection cell replaces what the two members select, and every cell must name one key figure.`);
      }
      const { coord1, coord2 } = resolveCoordinates(structures, op.row_member, op.column_member, context);
      const existing = cellAt(state.doc, coord1, coord2);
      if (existing) {
        throw new Error(`${context}: the intersection already has a cell, ${existing.id} (${existing.type}). Use update_cell or remove_cell.`);
      }
      const vid = allocateVirtualId(state.doc);
      const xml = buildSelectionCell('gridCells', vid, hintEl(nextCellNumber(state.doc)), op.description, op.key_figure,
        buildRestrictionGroups(op.restrictions, variables), { coord1, coord2 });
      state.doc = insertCell(state.doc, 'gridCells', xml);
      const props = applyCellProperties(state.doc, vid, op, conversions);
      state.doc = props.doc;
      reports.push({ action: op.action, cell_id: vid, type: 'SelectionCell', description: op.description, coordinates: { member_1: coord1, member_2: coord2 }, applied: props.applied });
      return;
    }
    case 'add_formula_cell': {
      if (!op.formula) throw new Error(`${context}: formula is required.`);
      const { coord1, coord2 } = resolveCoordinates(structures, op.row_member, op.column_member, context);
      const existing = cellAt(state.doc, coord1, coord2);
      if (existing) {
        throw new Error(`${context}: the intersection already has a cell, ${existing.id} (${existing.type}). Use update_cell to change its formula.`);
      }
      const formulaXml = renderCellFormula(state, structures, op.formula, created);
      const vid = allocateVirtualId(state.doc);
      state.doc = insertCell(state.doc, 'gridCells', buildFormulaCell('gridCells', vid, nextCellNumber(state.doc), op.description, formulaXml, { coord1, coord2 }));
      const props = applyCellProperties(state.doc, vid, op, conversions);
      state.doc = props.doc;
      reports.push({ action: op.action, cell_id: vid, type: 'FormulaCell', description: op.description, coordinates: { member_1: coord1, member_2: coord2 }, applied: props.applied, created_reference_cells: created });
      return;
    }
    case 'add_help_cell': {
      if (!op.description) throw new Error(`${context}: description is required — a help cell is referenced by it.`);
      if (findCells(state.doc).some((c) => c.description === op.description)) {
        throw new Error(`${context}: a cell with description '${op.description}' already exists.`);
      }
      if (!!op.formula === !!op.key_figure) {
        throw new Error(`${context}: give either formula (a formula help cell) or key_figure (a selection help cell).`);
      }
      let xml: string;
      let type: string;
      let vid: string;
      if (op.formula) {
        const formulaXml = renderCellFormula(state, structures, op.formula, created);
        vid = allocateVirtualId(state.doc);
        xml = buildFormulaCell('helpCells', vid, nextCellNumber(state.doc), op.description, formulaXml);
        type = 'FormulaCell';
      } else {
        vid = allocateVirtualId(state.doc);
        xml = buildSelectionCell('helpCells', vid, infoObjectHint(op.key_figure!), op.description, op.key_figure!,
          buildRestrictionGroups(op.restrictions, variables));
        type = 'SelectionCell';
      }
      state.doc = insertCell(state.doc, 'helpCells', xml);
      const props = applyCellProperties(state.doc, vid, op, conversions);
      state.doc = props.doc;
      reports.push({ action: op.action, cell_id: vid, type, description: op.description, applied: props.applied, created_reference_cells: created });
      return;
    }
    case 'update_cell': {
      const target = locateTarget(state.doc, structures, op, context);
      const applied: string[] = [];
      if (op.formula) {
        if (target.type !== 'FormulaCell') throw new Error(`${context}: ${target.id} is a ${target.type}; only a FormulaCell has a formula.`);
        const formulaXml = renderCellFormula(state, structures, op.formula, created);
        const cell = findCells(state.doc).find((c) => c.id === target.id)!;
        state.doc = replaceRange(state.doc, cell.start, cell.end,
          setCellChild(cell.full, 'formulaDefinition', `<Qry:formulaDefinition>${formulaXml}</Qry:formulaDefinition>`));
        applied.push('formula');
      }
      if (op.description !== undefined) {
        const cell = findCells(state.doc).find((c) => c.id === target.id)!;
        state.doc = replaceRange(state.doc, cell.start, cell.end, setCellChild(cell.full, 'description', descEl(op.description)));
        applied.push('description');
      }
      if (op.key_figure !== undefined || op.restrictions !== undefined) {
        if (target.type !== 'SelectionCell') {
          throw new Error(`${context}: ${target.id} is a ${target.type}; only a SelectionCell has a key figure and restrictions.`);
        }
        const cell = findCells(state.doc).find((c) => c.id === target.id)!;
        const groups = op.restrictions !== undefined ? buildRestrictionGroups(op.restrictions, variables) : undefined;
        state.doc = replaceRange(state.doc, cell.start, cell.end, setCellSelection(cell.full, op.key_figure, groups, cell.description));
        if (op.key_figure !== undefined) applied.push('key_figure');
        if (op.restrictions !== undefined) applied.push('restrictions');
      }
      const props = applyCellProperties(state.doc, target.id, op, conversions);
      state.doc = props.doc;
      applied.push(...props.applied);
      if (applied.length === 0) {
        throw new Error(`${context}: nothing to change — give formula, description, key_figure, restrictions, decimals, scaling or properties.`);
      }
      reports.push({ action: op.action, cell_id: target.id, type: target.type, applied, created_reference_cells: created });
      return;
    }
    case 'remove_cell': {
      const target = locateTarget(state.doc, structures, op, context);
      const users = dependents(state.doc, target.id);
      if (users.length > 0) {
        const list = users.map((c) => `${c.id} (${c.description || c.type})`).join('; ');
        throw new Error(`${context}: ${target.id} is referenced by the formula of ${list}. Change or remove those cells first.`);
      }
      const lineStart = state.doc.lastIndexOf('\n', target.start - 1);
      const from = lineStart >= 0 && state.doc.slice(lineStart, target.start).trim() === '' ? lineStart : target.start;
      state.doc = replaceRange(state.doc, from, target.end, '');
      reports.push({ action: op.action, cell_id: target.id, type: target.type, description: target.description });
      return;
    }
    case 'duplicate_cell': {
      const source = locateTarget(state.doc, structures, op, context);
      const toGrid = op.to_row_member !== undefined || op.to_column_member !== undefined;
      if (toGrid === Boolean(op.as_help_cell)) {
        throw new Error(`${context}: give either to_row_member and to_column_member (a copy on another intersection) or as_help_cell.`);
      }
      let copy: { xml: string; id: string };
      let coordinates: CellReport['coordinates'];
      let description = op.description;
      if (toGrid) {
        const { coord1, coord2 } = resolveCoordinates(structures, op.to_row_member, op.to_column_member, context);
        const existing = cellAt(state.doc, coord1, coord2);
        if (existing) throw new Error(`${context}: the target intersection already has a cell, ${existing.id} (${existing.type}).`);
        copy = copyCell(state.doc, source, 'gridCells', description, { coord1, coord2 });
        coordinates = { member_1: coord1, member_2: coord2 };
      } else {
        if (source.type === 'ReferenceCell') {
          throw new Error(`${context}: a reference cell stands for the value of its intersection and has nothing to carry over into a help cell.`);
        }
        description = description ?? (source.description ? `${source.description} (copy)` : undefined);
        if (!description) throw new Error(`${context}: description is required — a help cell is referenced by it.`);
        if (findCells(state.doc).some((c) => c.description === description)) {
          throw new Error(`${context}: a cell with description '${description}' already exists.`);
        }
        copy = copyCell(state.doc, source, 'helpCells', description);
      }
      state.doc = insertCell(state.doc, toGrid ? 'gridCells' : 'helpCells', copy.xml);
      const props = applyCellProperties(state.doc, copy.id, { ...op, description: undefined }, conversions);
      state.doc = props.doc;
      reports.push({ action: op.action, cell_id: copy.id, type: source.type, description, coordinates, copy_of: source.id, applied: props.applied });
      return;
    }
    case 'prioritize': {
      const memberIds = (op.members ?? []).map((ref) => resolveStructureMember(structures, ref, `${context} members`).id);
      const cellIds = (op.cells ?? []).map((ref) => resolveCell(state.doc, ref, `${context} cells`).id);
      if (memberIds.length + cellIds.length === 0) throw new Error(`${context}: give members and/or cells.`);
      let groups: PriorityGroup[];
      if (op.property === undefined || op.property === 'all') {
        groups = [...PRIORITY_GROUPS];
      } else {
        const group = PRIORITY_PROPERTIES[op.property];
        if (!group) throw new Error(`${context}: property must be one of ${Object.keys(PRIORITY_PROPERTIES).join(', ')}, or "all".`);
        groups = [group];
      }
      const reset: string[] = [];
      if (op.reset_cells) {
        if (memberIds.length === 0) throw new Error(`${context}: reset_cells goes with members — it resets the cells on their rows or columns.`);
        for (const cell of findCells(state.doc).filter((c) => c.kind === 'gridCells' && (memberIds.includes(c.coord1 ?? '') || memberIds.includes(c.coord2 ?? '')))) {
          const current = findCells(state.doc).find((c) => c.id === cell.id)!;
          const updated = groups.reduce((xml, group) => resetPrioritizedProperty(xml, group), current.full);
          if (updated !== current.full) {
            state.doc = replaceRange(state.doc, current.start, current.end, updated);
            reset.push(cell.id);
          }
        }
      }
      const priorities = readPriorities(state.doc);
      for (const id of [...memberIds, ...cellIds]) for (const group of groups) raisePriority(priorities, group, id);
      state.doc = writePriorities(state.doc, priorities);
      reports.push({
        action: op.action,
        prioritized: [...memberIds, ...cellIds],
        properties: op.property === undefined || op.property === 'all' ? ['all'] : [op.property],
        ...(reset.length > 0 ? { reset_cells: reset } : {}),
      });
      return;
    }
    default:
      throw new Error(`Unknown cell action '${String((op as { action?: string }).action)}'.`);
  }
}

function locateTarget(doc: string, structures: Structure[], op: CellOperation, context: string): CellElement {
  if (op.cell !== undefined) return resolveCell(doc, op.cell, context);
  const { coord1, coord2 } = resolveCoordinates(structures, op.row_member, op.column_member, context);
  const cell = cellAt(doc, coord1, coord2);
  if (!cell) throw new Error(`${context}: the intersection of '${op.row_member}' and '${op.column_member}' has no cell.`);
  return cell;
}

/** Apply all operations to a query document; exported for offline tests. */
export function applyCellOperations(
  doc: string,
  operations: CellOperation[],
  variables: RestrictionVariables = NO_RESTRICTION_VARIABLES,
  conversions: PreparedConversions = { elements: new Map(), definitions: [] }
): { doc: string; reports: CellReport[] } {
  const touchesConversions = operations.some((op) => op.properties?.currency_conversion !== undefined || op.properties?.unit_conversion !== undefined);
  const conversionVariablesBefore = touchesConversions ? conversionVariableIds(doc) : undefined;
  const state = { doc: embedVariableDefinitions(doc, [...variables.definitions, ...conversions.definitions]) };
  const reports: CellReport[] = [];
  operations.forEach((op, i) => {
    try {
      // Each operation is settled on its own, so that a later one sees the lists the earlier one left.
      const before = state.doc;
      applyOperation(state, op, reports, variables, conversions);
      state.doc = reconcilePriorities(before, state.doc);
    } catch (err) {
      throw new Error(`Operation ${i + 1} (${op.action}): ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  if (conversionVariablesBefore) state.doc = dropUnusedConversionVariables(state.doc, conversionVariablesBefore);
  return { doc: state.doc, reports };
}

export async function bwUpdateQueryCells(client: BwClient, args: UpdateQueryCellsArgs): Promise<string> {
  if (!args.query_name) throw new Error('query_name is required.');
  if (!Array.isArray(args.operations) || args.operations.length === 0) throw new Error('operations must be a non-empty array.');
  const variables = await resolveRestrictionVariables(client, args.operations.flatMap((op) => op.restrictions ?? []));
  const conversionRequests = args.operations.flatMap((op) =>
    (['currency', 'unit'] as const).flatMap((kind) => {
      const spec = op.properties?.[`${kind}_conversion`];
      return spec ? [{ kind, spec }] : [];
    })
  );
  const conversions: PreparedConversions =
    conversionRequests.length > 0
      ? await prepareConversions(client, await queryProviderName(client, args.query_name), conversionRequests)
      : { elements: new Map<string, string>(), definitions: [] };
  let reports: CellReport[] = [];
  const { messages } = await withQueryDocument(client, args.query_name, (xml) => {
    const result = applyCellOperations(xml, args.operations, variables, conversions);
    reports = result.reports;
    return result.doc;
  }, args.transport, true);
  return JSON.stringify({
    success: true,
    query_name: args.query_name.toUpperCase(),
    operations: reports,
    note: 'Ids starting with !VIRTUAL- are placeholders the server replaced on save; bw_get_query shows the final ids.',
    check_messages: messages,
  });
}
