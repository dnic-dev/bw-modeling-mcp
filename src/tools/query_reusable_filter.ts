import { type BwClient, bwSeg } from '../bw-client.js';
import {
  allocateVirtualId,
  buildFilterSelection,
  escapeRegex,
  hasSubComponentId,
  insertSubComponent,
  locateFilterRegion,
  locateMainComponentRegion,
  locateReusableFilter,
  stripCheckMarkers,
} from './query_update.js';

/**
 * A reusable filter in a query. The query's own filter holds the reusable filter as a
 * Qry:filter element of its own, and one selection per restricted characteristic whose
 * default hint links to the dimension of that characteristic in the reusable filter; the
 * characteristic of the query carries the same link. The variables of the reusable filter
 * travel along as subcomponents.
 */

const ELEMENT = (tag: string, flags = '') =>
  new RegExp(`<Qry:${tag}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/Qry:${tag}>)`, flags);
const HINT = ELEMENT('defaultHint');
const LOCAL_DIMENSION = ELEMENT('localDimension');

const hintEl = (value: string, type: 'CINLink' | 'InfoObject') =>
  `<Qry:defaultHint><Qry:value>${value}</Qry:value><Qry:type>${type}</Qry:type></Qry:defaultHint>`;

const attr = (openTag: string, name: string) => openTag.match(new RegExp(`\\b${escapeRegex(name)}="([^"]*)"`))?.[1];
const openTagOf = (element: string) => element.slice(0, element.indexOf('>') + 1);

export interface ReusableFilterSelection {
  infoObject: string;
  /** Id of the characteristic's dimension inside the reusable filter. */
  dimensionId: string;
  tokens: string[];
}

export interface ReusableFilter {
  name: string;
  provider: string;
  /** The filter as the element the query holds. */
  element: string;
  selections: ReusableFilterSelection[];
  subComponents: { id: string; xml: string }[];
}

function parseSelections(body: string): ReusableFilterSelection[] {
  const out: ReusableFilterSelection[] = [];
  for (const m of body.matchAll(ELEMENT('selections', 'g'))) {
    const open = openTagOf(m[0]);
    const infoObject = attr(open, 'infoObject');
    const local = LOCAL_DIMENSION.exec(m[0])?.[0];
    const dimensionId = (local ? attr(openTagOf(local), 'id') : undefined) ?? attr(open, 'dimension');
    if (!infoObject || !dimensionId) continue;
    const outside = local ? m[0].replace(local, '') : m[0];
    out.push({ infoObject, dimensionId, tokens: outside.match(ELEMENT('tokens', 'g')) ?? [] });
  }
  return out;
}

/** Read the document of a reusable filter into what a query needs to use it. */
export function parseReusableFilter(filterDoc: string): ReusableFilter {
  const mainStart = filterDoc.indexOf('<Qry:mainComponent');
  const mainEnd = filterDoc.lastIndexOf('</Qry:mainComponent>');
  const open = mainStart < 0 ? '' : openTagOf(filterDoc.slice(mainStart));
  if (mainStart < 0 || mainEnd < 0 || !open.includes('xsi:type="Qry:Filter"') || attr(open, 'reusable') !== 'true') {
    throw new Error('The component is not a reusable filter.');
  }
  const body = filterDoc.slice(mainStart + open.length, mainEnd).replace(ELEMENT('entityProperties'), '');
  const nestedOpen = open.replace(/^<Qry:mainComponent\b/, '<Qry:filter').replace(' xsi:type="Qry:Filter"', '');
  const subComponents = [...filterDoc.slice(0, mainStart).matchAll(ELEMENT('subComponents', 'g'))]
    .map((m) => ({ id: attr(openTagOf(m[0]), 'id') ?? '', xml: m[0] }))
    .filter((s) => s.id);
  return {
    name: attr(open, 'technicalName') ?? '',
    provider: attr(open, 'providerName') ?? '',
    element: `${nestedOpen}${body}</Qry:filter>`,
    selections: parseSelections(body),
    subComponents,
  };
}

const FILTER_ACCEPT = 'application/vnd.sap.bw.modeling.filter-v1_8_0+xml, application/vnd.sap.bw.modeling.filter-v1_9_0+xml';

/** Read a reusable filter from the system. */
export async function readReusableFilter(client: BwClient, name: string): Promise<ReusableFilter> {
  const upper = name.trim().toUpperCase();
  let body: string;
  try {
    body = (await client.rawGet(`/sap/bw/modeling/filter/${bwSeg(upper.toLowerCase())}/a?forceCacheUpdate=true`, { Accept: FILTER_ACCEPT })).body;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes('HTTP 404')) throw new Error(`Reusable filter '${upper}' does not exist.`);
    throw new Error(`Reusable filter '${upper}' could not be read: ${message}`);
  }
  const filter = parseReusableFilter(stripCheckMarkers(body));
  if (filter.selections.length === 0) throw new Error(`Reusable filter '${upper}' restricts no characteristic.`);
  return filter;
}

/** The query's own selections: the part of its filter behind a reusable filter it uses. */
function ownRegion(doc: string): { start: number; end: number } {
  const region = locateFilterRegion(doc, 'reusable filter');
  const reusable = locateReusableFilter(doc);
  if (reusable) return { start: reusable.end, end: region.end };
  return { start: doc.indexOf('>', region.start) + 1, end: region.end };
}

function ownSelections(doc: string, infoObject: string): { start: number; end: number; full: string; usage: string }[] {
  const region = ownRegion(doc);
  const out: { start: number; end: number; full: string; usage: string }[] = [];
  for (const m of doc.slice(region.start, region.end).matchAll(ELEMENT('selections', 'g'))) {
    const open = openTagOf(m[0]);
    if (attr(open, 'infoObject') !== infoObject) continue;
    out.push({ start: region.start + m.index, end: region.start + m.index + m[0].length, full: m[0], usage: attr(open, 'usageType') ?? 'asFilter' });
  }
  return out;
}

function setFirstHint(element: string, hint: string): string {
  if (HINT.test(element)) return element.replace(HINT, hint);
  const openEnd = element.indexOf('>');
  if (element[openEnd - 1] === '/') return element;
  return element.slice(0, openEnd + 1) + hint + element.slice(openEnd + 1);
}

/** Set the default hint of a selection and of the dimension it carries itself, if any. */
function setSelectionHint(selection: string, hint: string): string {
  const local = LOCAL_DIMENSION.exec(selection);
  if (!local) return setFirstHint(selection, hint);
  const head = selection.slice(0, local.index);
  const tail = selection.slice(local.index + local[0].length);
  const localXml = setFirstHint(local[0], hint);
  if (HINT.test(tail)) return head + localXml + tail.replace(HINT, hint);
  return setFirstHint(head + '>', hint).slice(0, -1) + localXml + tail;
}

/** Set the default hint of a characteristic in the rows, columns or free characteristics. */
function setLayoutDimensionHint(doc: string, dimensionId: string, hint: string): string {
  const main = locateMainComponentRegion(doc, 'reusable filter');
  const open = new RegExp(`<Qry:(rows|columns|free)\\b[^>]*\\bid="${escapeRegex(dimensionId)}"[^>]*>`).exec(doc.slice(main.start, main.end));
  if (!open) return doc;
  const from = main.start + open.index;
  const to = doc.indexOf(`</Qry:${open[1]}>`, from);
  if (to < 0) return doc;
  return doc.slice(0, from) + setFirstHint(doc.slice(from, to), hint) + doc.slice(to);
}

function setUsage(selection: string, usage: string): string {
  const open = openTagOf(selection);
  return open.replace(/\busageType="[^"]*"/, `usageType="${usage}"`) + selection.slice(open.length);
}

function insertIntoOwnFilter(doc: string, fragment: string, atStart: boolean): string {
  let region = locateFilterRegion(doc, 'reusable filter');
  const openEnd = doc.indexOf('>', region.start);
  if (doc[openEnd - 1] === '/') {
    doc = doc.slice(0, openEnd - 1) + '></Qry:filter>' + doc.slice(openEnd + 1);
    region = locateFilterRegion(doc, 'reusable filter');
  }
  const at = atStart ? doc.indexOf('>', region.start) + 1 : region.end - '</Qry:filter>'.length;
  return doc.slice(0, at) + fragment + doc.slice(at);
}

/**
 * Take the reusable filter out of the query. With keep, its restrictions stay in the query
 * as restrictions of the query's own, the way the modeling tools remove a reusable filter.
 */
export function removeReusableFilter(doc: string, keep: boolean): { doc: string; name: string } {
  const nested = locateReusableFilter(doc);
  if (!nested) throw new Error('The query uses no reusable filter.');
  const element = doc.slice(nested.start, nested.end);
  const name = attr(openTagOf(element), 'technicalName') ?? '';
  const selections = parseSelections(element);
  let out = doc.slice(0, nested.start) + doc.slice(nested.end);
  for (const sel of selections) {
    const linked = ownSelections(out, sel.infoObject).find((s) => s.full.includes(`<Qry:value>${sel.dimensionId}</Qry:value>`));
    if (!linked) continue;
    const hint = hintEl(sel.infoObject, 'InfoObject');
    let selection = setSelectionHint(linked.full, hint);
    if (keep) {
      const have = new Set(selection.match(ELEMENT('tokens', 'g')) ?? []);
      const added = sel.tokens.filter((t) => !have.has(t)).join('');
      const close = selection.lastIndexOf('</Qry:selections>');
      selection = selection.slice(0, close) + added + selection.slice(close);
    }
    const hasTokens = ELEMENT('tokens').test(selection.replace(LOCAL_DIMENSION, ''));
    const dimensionId = attr(openTagOf(selection), 'dimension');
    if (!hasTokens && linked.usage === 'asFilter') {
      out = out.slice(0, linked.start) + out.slice(linked.end);
      continue;
    }
    if (!hasTokens && linked.usage === 'asStartValueAndFilter') selection = setUsage(selection, 'asStartValue');
    out = out.slice(0, linked.start) + selection + out.slice(linked.end);
    if (dimensionId) out = setLayoutDimensionHint(out, dimensionId, hint);
  }
  return { doc: out, name };
}

/** Make the query use the reusable filter, in place of one it uses already. */
export function useReusableFilter(doc: string, filter: ReusableFilter): string {
  let out = locateReusableFilter(doc) ? removeReusableFilter(doc, false).doc : doc;
  for (const sel of filter.selections) {
    const hint = hintEl(sel.dimensionId, 'CINLink');
    const candidates = ownSelections(out, sel.infoObject);
    const own = candidates.find((s) => s.usage !== 'asStartValue') ?? candidates[0];
    if (!own) {
      const selection = setSelectionHint(buildFilterSelection(allocateVirtualId(out), sel.infoObject, ''), hint);
      out = insertIntoOwnFilter(out, selection, false);
      continue;
    }
    let selection = setSelectionHint(own.full, hint);
    if (own.usage === 'asStartValue') selection = setUsage(selection, 'asStartValueAndFilter');
    out = out.slice(0, own.start) + selection + out.slice(own.end);
    const dimensionId = attr(openTagOf(selection), 'dimension');
    if (dimensionId) out = setLayoutDimensionHint(out, dimensionId, hint);
  }
  out = insertIntoOwnFilter(out, filter.element, true);
  for (const sub of filter.subComponents) {
    if (!hasSubComponentId(out, sub.id)) out = insertSubComponent(out, sub.xml);
  }
  return out;
}

export interface FixedFilterExtract {
  /** Per characteristic, the fixed filter values of the query as they stand in its document. */
  selections: { infoObject: string; tokens: string[] }[];
  /** The embedded components of the query; the filter keeps the ones its values refer to. */
  subComponents: string;
}

const isFixedToken = (token: string) => !openTagOf(token).includes('usageType="asStartValue"');

/**
 * The fixed filter of a query, as the content of a reusable filter. The modeling tools turn a
 * filter into a reusable one only when it restricts no key figure and uses no reusable filter
 * yet; the default values stay with the query.
 */
export function extractFixedFilter(doc: string): FixedFilterExtract {
  if (locateReusableFilter(doc)) {
    throw new Error('The query uses a reusable filter already. Remove it first (remove_reusable_filter), then save the filter of the query as a new one.');
  }
  const region = ownRegion(doc);
  const byCharacteristic = new Map<string, string[]>();
  for (const m of doc.slice(region.start, region.end).matchAll(ELEMENT('selections', 'g'))) {
    const open = openTagOf(m[0]);
    const local = LOCAL_DIMENSION.exec(m[0])?.[0];
    const tokens = ((local ? m[0].replace(local, '') : m[0]).match(ELEMENT('tokens', 'g')) ?? []).filter(isFixedToken);
    if (tokens.length === 0) continue;
    if (open.includes('xsi:type="Qry:KeyFigureFilterSelection"')) {
      throw new Error('The filter of the query restricts a key figure, which a reusable filter cannot hold. Remove the key figure from the filter first.');
    }
    const infoObject = attr(open, 'infoObject');
    if (!infoObject) continue;
    byCharacteristic.set(infoObject, [...(byCharacteristic.get(infoObject) ?? []), ...tokens]);
  }
  if (byCharacteristic.size === 0) throw new Error('The query has no fixed filter values to save as a reusable filter.');
  const main = doc.indexOf('<Qry:mainComponent');
  return {
    selections: [...byCharacteristic].map(([infoObject, tokens]) => ({ infoObject, tokens })),
    subComponents: (doc.slice(0, main).match(ELEMENT('subComponents', 'g')) ?? []).join(''),
  };
}

/** The selections of a reusable filter that holds the extracted values. */
export function buildExtractedSelections(extract: FixedFilterExtract): string {
  return extract.selections
    .map((sel, i) => buildFilterSelection(`!VIRTUAL-${9000 + i}`, sel.infoObject, sel.tokens.join('')))
    .join('');
}

