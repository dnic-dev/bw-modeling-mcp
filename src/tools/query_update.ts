import { type ReusableFilter, readReusableFilter, removeReusableFilter, useReusableFilter, extractFixedFilter, buildExtractedSelections } from './query_reusable_filter.js';
import { reconcilePriorities } from './query_priorities.js';
import { dropOrphanedSubComponents, orphanNote } from './query_cleanup.js';
import {
  applyRuntimeProperties, fetchRuntimeRules, listRuntimeOptions, readRuntimeAttributes, writeRuntimeAttributes,
  type RuntimePropertyInput, type RuntimeRule,
} from './query_runtime.js';
import { conversionElement, conversionKey, conversionVariableIds, dropUnusedConversionVariables, prepareConversions, type MemberConversion } from './query_conversion.js';
import { BwClient, createClientFromEnv, bwSeg, lockSessionHeader } from '../bw-client.js';
import { QUERY_ACCEPT_LIST, queryAccept, queryWriteMediaType, variableAccept, ckfAccept, rkfAccept, structureAccept } from './query.js';
import { TEXT_NODE } from './hierarchy.js';
import { linkedComponentsNote } from './query_check.js';

/**
 * Query update tools (bw_update_query_layout, bw_update_query_filter).
 *
 * The BW query API is a full-document API: there is no element-wise delta
 * endpoint. Every save GETs the complete query XML, mutates it, and PUTs the
 * whole document back with a lock handle and the timestamp of the version that
 * was read (optimistic locking). New elements are written with !VIRTUAL-nnn
 * placeholder IDs which the server replaces with real UIDs on save.
 * Wire protocol: see payloads/query_edit_save.md and
 * payloads/query_edit_delta_ckf_formula_virtualids.md.
 *
 * Mutation is done by string splicing on well-delimited blocks — the document is
 * never re-serialized, so the server's normalized formatting is preserved for the
 * parts we do not touch.
 */

/** Escape a string for use in an XML attribute value or text node. */
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Reverse escapeXml for an attribute value read back out of the document. Member
 * matchers compare caller input against these values, and the caller writes plain
 * text — without this, any description containing & < > or " is unmatchable, while
 * bw_get_query reports the decoded value, so the value shown would not be the
 * value that matches.
 */
export function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** Escape a string for literal use inside a RegExp. */
export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A Qry:description element. Text explicitly provided by the caller (custom=true)
 * must carry default="false", otherwise the server discards it (it treats a
 * description without the flag as an auto-generated default and drops it). Text
 * that merely defaults to the technical name keeps the plain form.
 */
export function descriptionEl(descEsc: string, custom: boolean): string {
  const def = custom ? 'default="false" ' : '';
  return `<Qry:description ${def}shortValue="${descEsc}" value="${descEsc}"/>`;
}

/**
 * Extract all check-result messages from the atom feed a PUT returns. Each entry
 * carries a messageType attribute and an atom:title. If any messageType is
 * "Error", throw listing the error titles; "Information" and "Warning" are
 * success and are returned as messages.
 */
export function parseCheckResult(body: string): string[] {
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
      messages.push(title);
    }
  }
  if (errorTitles.length > 0) {
    throw new Error(
      `Query save reported errors: ${errorTitles.join('; ')}. ` +
      `NOTE: the query has still been SAVED in an inconsistent state — the server persists the document ` +
      `rather than rolling back. Undo the offending change with a follow-up bw_update_query_* call on the same ` +
      `query, for example bw_update_query_key_figures remove_member with the member_id bw_get_query lists for ` +
      `the element that was just added; that call saves normally.`
    );
  }
  return messages;
}

/**
 * Drop the check-result markers a GET returns inside the document.
 *
 * A query saved with errors comes back with `<Qry:messages …/>` entries. They are output only:
 * sent back in a PUT, a classic release rejects the whole document ("PARSE_MODEL cannot process
 * XML element messages"), so without this no follow-up call could repair such a query.
 */
export function stripCheckMarkers(xml: string): string {
  return xml.replace(/\s*<(?:[A-Za-z]+:)?messages\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[A-Za-z]+:)?messages>)/g, '');
}

/**
 * Allocate the next free virtual id for the current working document. A fresh GET
 * never contains virtual IDs, so numbering normally starts at 1 and increments
 * per inserted element within one mutation (each insert is scanned by the next
 * allocation).
 */
export function allocateVirtualId(doc: string): string {
  let max = 0;
  const re = /!VIRTUAL-(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(doc)) !== null) {
    const n = parseInt(m[1], 10);
    if (n > max) max = n;
  }
  return `!VIRTUAL-${max + 1}`;
}

/**
 * Locate the query's own Qry:filter element inside Qry:mainComponent and return
 * its document offsets ([start, end)). Every selection search and mutation must
 * be scoped to this region: embedded Variable subComponents (which precede
 * mainComponent) carry their own Qry:selections inside Qry:defaultValues, so a
 * document-wide match would corrupt the variable definition instead of the query
 * filter. Handles both the expanded and the self-closing filter form.
 */
export function locateFilterRegion(doc: string, what: string): { start: number; end: number } {
  const mainIdx = doc.indexOf('<Qry:mainComponent');
  if (mainIdx < 0) {
    throw new Error(`Could not locate '<Qry:mainComponent' in the query document (${what}).`);
  }
  const filterStart = doc.indexOf('<Qry:filter', mainIdx);
  if (filterStart < 0) {
    throw new Error(`Could not locate '<Qry:filter' in the query document (${what}).`);
  }
  const openTagEnd = doc.indexOf('>', filterStart);
  if (openTagEnd < 0) {
    throw new Error(`Malformed '<Qry:filter' element in the query document (${what}).`);
  }
  // Self-closing form: <Qry:filter .../>
  if (doc[openTagEnd - 1] === '/') {
    return { start: filterStart, end: openTagEnd + 1 };
  }
  // A reusable filter the query uses sits inside as a Qry:filter of its own.
  const closeTag = '</Qry:filter>';
  const tag = /<Qry:filter\b[^>]*?(\/?)>|<\/Qry:filter>/g;
  tag.lastIndex = openTagEnd + 1;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(doc)) !== null) {
    if (m[0] === closeTag) depth--;
    else if (m[1] !== '/') depth++;
    if (depth === 0) return { start: filterStart, end: m.index + closeTag.length };
  }
  throw new Error(`Could not locate '</Qry:filter>' in the query document (${what}).`);
}

/**
 * The reusable filter a query uses: a Qry:filter element inside the query's own filter,
 * or null. Its selections belong to the reusable filter, not to the query.
 */
export function locateReusableFilter(doc: string): { start: number; end: number } | null {
  const region = locateFilterRegion(doc, 'reusable filter lookup');
  const openTagEnd = doc.indexOf('>', region.start);
  if (doc[openTagEnd - 1] === '/') return null;
  const start = doc.indexOf('<Qry:filter', openTagEnd);
  if (start < 0 || start >= region.end) return null;
  const nestedOpenEnd = doc.indexOf('>', start);
  if (doc[nestedOpenEnd - 1] === '/') return { start, end: nestedOpenEnd + 1 };
  const closeTag = '</Qry:filter>';
  return { start, end: doc.indexOf(closeTag, nestedOpenEnd) + closeTag.length };
}

/** The part of the query's filter that holds its own selections, behind a reusable filter it uses. */
function ownSelectionsRegion(doc: string, what: string): { start: number; end: number } {
  const region = locateFilterRegion(doc, what);
  const reusable = locateReusableFilter(doc);
  return reusable ? { start: reusable.end, end: region.end } : region;
}

/**
 * Expand the query's self-closing filter element (e.g.
 * `<Qry:filter id="..." reusable="false"/>`, the normal state of a freshly
 * created query) to its open/close form so that insert-before-`</Qry:filter>`
 * logic applies. Scoped to the mainComponent's own Qry:filter; a filter that
 * already has a close tag is returned unchanged.
 */
function expandSelfClosingFilter(doc: string): string {
  const region = locateFilterRegion(doc, 'filter expansion');
  const element = doc.slice(region.start, region.end);
  if (element.endsWith('</Qry:filter>')) return doc;
  // element is self-closing (ends with "/>"): drop the "/>" and add open/close.
  const expanded = element.slice(0, -2) + '></Qry:filter>';
  return doc.slice(0, region.start) + expanded + doc.slice(region.end);
}

/** Splice a fragment into the document immediately before the given marker. */
export function spliceBefore(doc: string, marker: string, fragment: string, what: string): string {
  const idx = doc.indexOf(marker);
  if (idx < 0) {
    throw new Error(`Could not locate '${marker}' in the query document (${what}).`);
  }
  return doc.slice(0, idx) + fragment + '\n' + doc.slice(idx);
}

/**
 * Insert a fragment immediately before the close tag of the query's own filter
 * element (expanding a self-closing filter first). Scoped to the mainComponent's
 * Qry:filter region so embedded variable subComponents are never touched.
 */
function insertIntoFilter(doc: string, fragment: string, what: string): string {
  const expanded = expandSelfClosingFilter(doc);
  const region = locateFilterRegion(expanded, what);
  const insertAt = region.end - '</Qry:filter>'.length;
  return expanded.slice(0, insertAt) + fragment + '\n' + expanded.slice(insertAt);
}

/**
 * Locate a rows/columns/free Dimension block for the given (uppercased)
 * InfoObject. These blocks never nest, so a lazy match up to the corresponding
 * closing tag captures exactly one element.
 */
export function matchDimensionElement(
  doc: string,
  iobj: string
): { container: string; id: string | undefined; start: number; end: number } | null {
  const re = new RegExp(
    `<Qry:(rows|columns|free)\\b[^>]*xsi:type="Qry:Dimension"[^>]*infoObjectName="${escapeRegex(iobj)}"[^>]*>[\\s\\S]*?</Qry:\\1>`
  );
  const m = re.exec(doc);
  if (!m) return null;
  const element = m[0];
  const openTag = element.match(/^<Qry:(?:rows|columns|free)\b[^>]*>/)?.[0] ?? '';
  const id = openTag.match(/\bid="([^"]+)"/)?.[1];
  return { container: m[1], id, start: m.index, end: m.index + element.length };
}

/**
 * Find the first Qry:selections element whose opening tag satisfies the
 * predicate. Handles both the self-closing one-line form and the expanded
 * multi-line form. Selections never nest.
 */
function findSelectionElement(
  doc: string,
  predicate: (openTag: string) => boolean
): { full: string; start: number; end: number } | null {
  const re = /<Qry:selections\b[^>]*?(\/>|>[\s\S]*?<\/Qry:selections>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(doc)) !== null) {
    const full = m[0];
    const openTag = full.match(/^<Qry:selections\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    if (predicate(openTag)) {
      return { full, start: m.index, end: m.index + full.length };
    }
  }
  return null;
}

/** Remove every Qry:selections element whose opening tag satisfies the predicate. */
function removeSelectionsMatching(doc: string, predicate: (openTag: string) => boolean): string {
  return doc.replace(/<Qry:selections\b[^>]*?(\/>|>[\s\S]*?<\/Qry:selections>)/g, (full) => {
    const openTag = full.match(/^<Qry:selections\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    return predicate(openTag) ? '' : full;
  });
}

/**
 * Find a selection element within the query's own filter region only. Returns
 * document-absolute offsets (mapped back from the region).
 */
function findFilterSelection(
  doc: string,
  predicate: (openTag: string) => boolean
): { full: string; start: number; end: number } | null {
  const region = ownSelectionsRegion(doc, 'selection lookup');
  const found = findSelectionElement(doc.slice(region.start, region.end), predicate);
  if (!found) return null;
  return { full: found.full, start: region.start + found.start, end: region.start + found.end };
}

/**
 * Remove matching selection elements within the query's own filter region only,
 * leaving any selections inside embedded subComponents untouched.
 */
function removeFilterSelectionsMatching(doc: string, predicate: (openTag: string) => boolean): string {
  const region = ownSelectionsRegion(doc, 'selection removal');
  const mutated = removeSelectionsMatching(doc.slice(region.start, region.end), predicate);
  return doc.slice(0, region.start) + mutated + doc.slice(region.end);
}

/**
 * Locate the Qry:mainComponent element ([start, end)). Searches for the key
 * figure structure and its members must be scoped to this region: embedded
 * subComponents (reusable structures / CKFs / RKFs) carry member trees of their
 * own and would otherwise be matched by mistake.
 */
export function locateMainComponentRegion(doc: string, what: string): { start: number; end: number } {
  const start = doc.indexOf('<Qry:mainComponent');
  if (start < 0) {
    throw new Error(`Could not locate '<Qry:mainComponent' in the query document (${what}).`);
  }
  const closeTag = '</Qry:mainComponent>';
  const closeIdx = doc.indexOf(closeTag, start);
  if (closeIdx < 0) {
    throw new Error(`Could not locate '</Qry:mainComponent>' in the query document (${what}).`);
  }
  return { start, end: closeIdx + closeTag.length };
}

/** Provider name (InfoProvider) from the mainComponent opening tag. */
function mainComponentProviderName(doc: string): string {
  const region = locateMainComponentRegion(doc, 'provider name lookup');
  const openTag = doc.slice(region.start, doc.indexOf('>', region.start) + 1);
  return openTag.match(/\bproviderName="([^"]+)"/)?.[1] ?? '';
}

/** Add firstCustomDimension to the mainComponent opening tag (no-op if present). */
function setFirstCustomDimension(doc: string, id: string): string {
  const start = doc.indexOf('<Qry:mainComponent');
  const openEnd = doc.indexOf('>', start);
  const openTag = doc.slice(start, openEnd + 1);
  if (openTag.includes('firstCustomDimension=')) return doc;
  const newOpenTag = openTag.replace(/^<Qry:mainComponent\b/, `<Qry:mainComponent firstCustomDimension="${id}"`);
  return doc.slice(0, start) + newOpenTag + doc.slice(openEnd + 1);
}

/** True if the mainComponent open tag already carries a firstCustomDimension attribute. */
function mainComponentHasFirstCustomDimension(doc: string): boolean {
  const start = doc.indexOf('<Qry:mainComponent');
  if (start < 0) return false;
  const openTag = doc.slice(start, doc.indexOf('>', start) + 1);
  return openTag.includes('firstCustomDimension=');
}

/**
 * How strongly a structure element looks like the key figure structure when its open
 * tag does not say so — see findKeyFigureStructure. A member selecting on 1KYFNM is
 * decisive (2). Formulas alone count less (1), and only without any selection: a
 * characteristic structure holds formulas too, next to its selections.
 */
function keyFigureEvidence(element: string): number {
  if (/<Qry:groups\b[^>]*\binfoObject="1KYFNM"/.test(element)) return 2;
  if (element.includes('xsi:type="Qry:MemberFormula"') && !/<Qry:groups\b/.test(element)) return 1;
  return 0;
}

/**
 * Locate the key figure structure in rows or columns, scoped to the mainComponent
 * region. These containers never nest, so a lazy match to the matching close tag
 * captures exactly one element.
 *
 * The open tag carries infoObjectName="1KYFNM" only for a structure built in the
 * BW modeling tools. A structure this tool creates is written with 1KYFNM but
 * comes back from the server normalized to the generic 1STRUC, so matching on the
 * attribute alone stops recognizing the structure right after it was created —
 * every later member operation on it then fails with "query has no key figure
 * structure". A structure whose members hold key figures therefore counts too,
 * with the explicitly marked one taking precedence: a query may carry both a
 * characteristic structure and a key figure structure, and only the members
 * decide which is which (see keyFigureEvidence).
 */
export function findKeyFigureStructure(
  doc: string
): { container: string; id: string | undefined; element: string; start: number; end: number } | null {
  const region = locateMainComponentRegion(doc, 'key figure structure lookup');
  const sub = doc.slice(region.start, region.end);
  const re = /<Qry:(rows|columns)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
  let m: RegExpExecArray | null;
  let fallback: { container: string; id: string | undefined; element: string; start: number; end: number } | null = null;
  let fallbackEvidence = 0;
  while ((m = re.exec(sub)) !== null) {
    const full = m[0];
    const openTag = full.match(/^<Qry:(?:rows|columns)\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    if (!openTag.includes('xsi:type="Qry:CustomDimension"')) continue;
    const hit = {
      container: m[1],
      id: openTag.match(/\bid="([^"]+)"/)?.[1],
      element: full,
      start: region.start + m.index,
      end: region.start + m.index + full.length,
    };
    if (openTag.includes('infoObjectName="1KYFNM"')) return hit;
    const evidence = keyFigureEvidence(full);
    if (evidence > fallbackEvidence) {
      fallback = hit;
      fallbackEvidence = evidence;
    }
  }
  return fallback;
}

export type StructureKind = 'key_figures' | 'characteristics';

type StructureHit = { container: string; id: string | undefined; element: string; start: number; end: number };

/**
 * Locate the characteristic structure: the structure in rows or columns that is
 * not the key figure structure. A query carries at most two structures.
 */
export function findCharacteristicStructure(doc: string): StructureHit | null {
  const keyFigures = findKeyFigureStructure(doc);
  const region = locateMainComponentRegion(doc, 'characteristic structure lookup');
  const sub = doc.slice(region.start, region.end);
  const re = /<Qry:(rows|columns)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sub)) !== null) {
    const full = m[0];
    const openTag = full.match(/^<Qry:(?:rows|columns)\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    if (!openTag.includes('xsi:type="Qry:CustomDimension"')) continue;
    const start = region.start + m.index;
    if (keyFigures && keyFigures.start === start) continue;
    return { container: m[1], id: openTag.match(/\bid="([^"]+)"/)?.[1], element: full, start, end: start + full.length };
  }
  return null;
}

export function findStructure(doc: string, kind: StructureKind): StructureHit | null {
  return kind === 'characteristics' ? findCharacteristicStructure(doc) : findKeyFigureStructure(doc);
}

/**
 * Locate a rows/columns container element by its structure id (scoped to the
 * mainComponent region). Used to guard against inserting the same reusable
 * structure twice. Containers never nest.
 */
function findContainerByStructureId(doc: string, id: string): boolean {
  const region = locateMainComponentRegion(doc, 'structure id lookup');
  const sub = doc.slice(region.start, region.end);
  const re = /<Qry:(rows|columns)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sub)) !== null) {
    const openTag = m[0].match(/^<Qry:(?:rows|columns)\b[^>]*?(?:\/?>)/)?.[0] ?? m[0];
    if (openTag.includes(`id="${id}"`)) return true;
  }
  return false;
}

/**
 * Locate a reusable structure container (rows/columns whose open tag carries
 * reusable="true" and the given technical name), scoped to the mainComponent
 * region. Returns the container element and its structure id.
 */
function findReusableStructureContainer(
  doc: string,
  techNameUpper: string
): { container: string; id: string | undefined; element: string; start: number; end: number } | null {
  const region = locateMainComponentRegion(doc, 'reusable structure lookup');
  const sub = doc.slice(region.start, region.end);
  const re = /<Qry:(rows|columns)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sub)) !== null) {
    const full = m[0];
    const openTag = full.match(/^<Qry:(?:rows|columns)\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    if (openTag.includes('reusable="true"') && openTag.includes(`technicalName="${techNameUpper}"`)) {
      return {
        container: m[1],
        id: openTag.match(/\bid="([^"]+)"/)?.[1],
        element: full,
        start: region.start + m.index,
        end: region.start + m.index + full.length,
      };
    }
  }
  return null;
}

/** Remove firstCustomDimension from the mainComponent open tag when it points at id. */
function clearFirstCustomDimension(doc: string, id: string): string {
  const start = doc.indexOf('<Qry:mainComponent');
  if (start < 0) return doc;
  const openEnd = doc.indexOf('>', start);
  const openTag = doc.slice(start, openEnd + 1);
  if (!openTag.match(new RegExp(`\\bfirstCustomDimension="${escapeRegex(id)}"`))) return doc;
  const newOpen = openTag.replace(/\s*firstCustomDimension="[^"]*"/, '');
  return doc.slice(0, start) + newOpen + doc.slice(openEnd + 1);
}

/** Find the id of a subComponent by its technical name (uppercased). */
export function findSubComponentIdByTechnicalName(doc: string, techNameUpper: string): string | undefined {
  const re = /<Qry:subComponents\b[^>]*?(\/>|>[\s\S]*?<\/Qry:subComponents>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(doc)) !== null) {
    const openTag = m[0].match(/^<Qry:subComponents\b[^>]*?(?:\/?>)/)?.[0] ?? m[0];
    if (openTag.includes(`technicalName="${techNameUpper}"`)) {
      return openTag.match(/\bid="([^"]+)"/)?.[1];
    }
  }
  return undefined;
}

/** Extract the CINLink defaultHint value from a member element, if any. */
function cinLinkValue(member: string): string | undefined {
  const dh = member.match(/<Qry:defaultHint>[\s\S]*?<\/Qry:defaultHint>/)?.[0];
  if (!dh || !dh.includes('<Qry:type>CINLink</Qry:type>')) return undefined;
  return dh.match(/<Qry:value>([^<]+)<\/Qry:value>/)?.[1];
}

/**
 * Return the id of the mainComponent-region member that already references the
 * given component via a SelectionTokenForComponent, or undefined. Scoped to the
 * mainComponent so member trees inside embedded subComponents are ignored.
 */
function findMemberReferencingComponent(doc: string, componentId: string): string | undefined {
  const region = locateMainComponentRegion(doc, 'duplicate component check');
  const sub = doc.slice(region.start, region.end);
  const needle = `component="${componentId}"`;
  const memberRe = /<Qry:members\b[^>]*?(\/>|>[\s\S]*?<\/Qry:members>)/g;
  let m: RegExpExecArray | null;
  while ((m = memberRe.exec(sub)) !== null) {
    if (m[0].includes(needle)) {
      return m[0].match(/^<Qry:members\b[^>]*?\bid="([^"]+)"/)?.[1] ?? '(unknown)';
    }
  }
  return undefined;
}

/**
 * Shared read-modify-write engine for query edits.
 *
 * Save cycle (see payloads/query_edit_save.md):
 *   GET full document (+ timestamp header) → lock → PUT mutated document with
 *   lockHandle + timestamp → forceCacheUpdate GET → unlock.
 */
const DESCRIPTION_RE = /<Qry:description\b([^>]*?)(\/>|>([\s\S]*?)<\/Qry:description>)/g;

/** Names written as &NAME& in the descriptions of a query document. */
export function textVariableTokens(doc: string): string[] {
  const names = new Set<string>();
  for (const m of doc.matchAll(DESCRIPTION_RE)) {
    const value = m[1].match(/\bvalue="([^"]*)"/)?.[1] ?? '';
    for (const t of value.matchAll(/&amp;([A-Za-z0-9_/]+)&amp;/g)) names.add(t[1].toUpperCase());
  }
  return [...names];
}

/**
 * Reference text variables from every description that names them as &NAME&. BW replaces a
 * text variable only when the description lists the variable's id as well; with the name
 * alone the query saves as consistent and shows the literal &NAME& at runtime.
 */
export function bindDescriptionVariables(doc: string, uids: Map<string, string>): string {
  return doc.replace(DESCRIPTION_RE, (whole, attrs: string, _end: string, body: string | undefined) => {
    const value = attrs.match(/\bvalue="([^"]*)"/)?.[1] ?? '';
    const inner = body ?? '';
    const missing = [...value.matchAll(/&amp;([A-Za-z0-9_/]+)&amp;/g)]
      .map((t) => uids.get(t[1].toUpperCase()))
      .filter((uid): uid is string => !!uid && !inner.includes(`<Qry:variables>${uid}</Qry:variables>`));
    if (missing.length === 0) return whole;
    const added = [...new Set(missing)].map((uid) => `<Qry:variables>${uid}</Qry:variables>`).join('');
    return `<Qry:description${attrs}>${inner}${added}</Qry:description>`;
  });
}

/**
 * Embed and reference the text variables the descriptions of a query name. A name that is not
 * a text variable is left as it is: an ampersand pair in a description is not always one.
 */
export async function bindTextVariables(client: BwClient, doc: string): Promise<string> {
  const uids = new Map<string, string>();
  let out = doc;
  for (const name of textVariableTokens(doc)) {
    let resolved: ResolvedVariable;
    try {
      resolved = await resolveVariable(client, name);
    } catch {
      continue;
    }
    if (!/<Qry:type>Text<\/Qry:type>/.test(resolved.subComponentXml)) continue;
    uids.set(name, resolved.componentId);
    for (const sc of [{ id: resolved.componentId, xml: resolved.subComponentXml }, ...resolved.extraSubComponents]) {
      if (!new RegExp(`<Qry:subComponents\\b[^>]*\\bid="${escapeRegex(sc.id)}"`).test(out)) {
        out = out.replace('<Qry:mainComponent', `${sc.xml}<Qry:mainComponent`);
      }
    }
  }
  return uids.size ? bindDescriptionVariables(out, uids) : out;
}

/** The master language (ISO code) a document names for the object `objectName`. */
export function masterLanguageOf(doc: string, objectName: string): string | undefined {
  const want = objectName.toUpperCase();
  for (const m of doc.matchAll(/<Qry:entityProperties\b[^>]*>/g)) {
    if (m[0].match(/\badtCore:name="([^"]*)"/i)?.[1]?.toUpperCase() !== want) continue;
    return m[0].match(/\badtCore:masterLanguage="([^"]+)"/i)?.[1]?.toUpperCase();
  }
  return undefined;
}

export interface DescriptionSlot {
  /** Technical name or id of the element the description belongs to. */
  owner: string;
  /** The element carries a text of its own (`default="false"`), not a derived one. */
  own: boolean;
  empty: boolean;
  /**
   * The description of a component itself (the query, a reusable structure or key figure).
   * BW never marks a component as having no text, so a missing one costs nothing on save.
   */
  component: boolean;
}

/** Every description of a document in document order. */
export function descriptionSlots(doc: string): DescriptionSlot[] {
  const owners = [...doc.matchAll(/<Qry:\w+\b[^<>]*\bid="([^"]+)"[^<>]*>/g)];
  const slots: DescriptionSlot[] = [];
  let next = 0;
  for (const m of doc.matchAll(DESCRIPTION_RE)) {
    while (next < owners.length && owners[next].index! < m.index!) next++;
    const owner = owners[next - 1];
    slots.push({
      owner: owner?.[0].match(/\btechnicalName="([^"]+)"/)?.[1] ?? owner?.[1] ?? '(document)',
      own: /\bdefault="false"/.test(m[1]),
      empty: (m[1].match(/\bvalue="([^"]*)"/)?.[1] ?? '') === '',
      component: !owner || /^<Qry:(mainComponent|subComponents)\b/.test(owner[0]),
    });
  }
  return slots;
}

/**
 * Compare the same document read in two languages. `missing` are the elements with a text of
 * their own in the second language and none in the first, `lost` the other way round.
 * Undefined when the two reads do not line up element by element.
 */
export function compareOwnTexts(first: string, second: string): { missing: string[]; lost: string[] } | undefined {
  const a = descriptionSlots(first);
  const b = descriptionSlots(second);
  if (a.length !== b.length) return undefined;
  const missing: string[] = [];
  const lost: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i].component || b[i].component) continue;
    if (a[i].own && a[i].empty && !b[i].empty) missing.push(b[i].owner);
    if (b[i].own && b[i].empty && a[i].own && !a[i].empty) lost.push(a[i].owner);
  }
  return { missing, lost };
}

export interface SaveRead {
  body: string;
  timestamp: string;
  /** Language (ISO code) the save has to run in when it differs from the logon language. */
  saveLanguage?: string;
  /** Language the document was read in, when known: `saveLanguage`, else the configured logon language. */
  language?: string;
  /** Message for the caller when the save runs in another language than the logon language. */
  note?: string;
}

const listNames = (names: string[]): string =>
  names.length > 8 ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more` : names.join(', ');

/**
 * Read a query component for a read-modify-write save.
 *
 * The read runs on a new session with forceCacheUpdate: a used session and the backend's buffer
 * can miss texts written since, and the save would write the old state back.
 *
 * Unless multi-language editing is switched on in the backend, the document carries the texts
 * of the logon language only, and the save rewrites exactly those. An element whose own text
 * exists in another language only comes back as `default="false" value=""`, and saving that
 * marks the element as having no text at all: every language then shows its technical id.
 * So when the logon language lacks texts the master language has, the document is read and
 * saved in the master language instead. When each of the two lacks texts the other has, no
 * save keeps them all, and the edit is refused.
 *
 * A copy made by the backend has the same limit: it takes over the texts of the session
 * language only. With `purpose` "copy" the source is read the same way and the messages speak
 * of the copy.
 */
export async function readForSave(
  path: string,
  accept: string,
  objectName: string,
  purpose: 'save' | 'copy' = 'save',
): Promise<SaveRead> {
  const url = `${path}${path.includes('?') ? '&' : '?'}forceCacheUpdate=true`;
  const reader = createClientFromEnv();
  let result = await reader.get(url, accept);
  const logon = reader.language?.toUpperCase();
  let saveLanguage: string | undefined;
  let note: string | undefined;

  const master = masterLanguageOf(result.body, objectName);
  if (master && master !== logon && descriptionSlots(result.body).some((s) => s.own && s.empty && !s.component)) {
    const inMaster = await createClientFromEnv(master).get(url, accept);
    const diff = compareOwnTexts(result.body, inMaster.body);
    if (diff && diff.missing.length > 0) {
      const logonName = logon ? `the logon language ${logon}` : 'the logon language';
      if (diff.lost.length > 0) {
        const reason = purpose === 'copy'
          ? `cannot be copied without losing texts. A copy takes over the texts of one language only and leaves ` +
            `every element without a text in it empty.`
          : `cannot be saved without losing texts. A save rewrites the texts of one ` +
            `language and marks every element without a text in it as empty.`;
        throw new Error(
          `${objectName.toUpperCase()} ${reason} ${diff.missing.length} element(s) have ` +
          `a text in the master language ${master} and none in ${logonName} (${listNames(diff.missing)}); ` +
          `${diff.lost.length} element(s) have a text in ${logonName} and none in ${master} (${listNames(diff.lost)}). ` +
          `Connect in ${master} and give the second group a description, then repeat the ${purpose === 'copy' ? 'copy' : 'edit'}.`
        );
      }
      result = inMaster;
      saveLanguage = master;
      note = purpose === 'copy'
        ? `Copied in ${master}, the master language of ${objectName.toUpperCase()}: ${diff.missing.length} element(s) ` +
          `have no text in ${logonName} (${listNames(diff.missing)}), and a copy in that language would have left ` +
          `them without a text. The description of the copy is stored in ${master}.`
        : `Saved in ${master}, the master language of ${objectName.toUpperCase()}: ${diff.missing.length} element(s) ` +
          `have no text in ${logonName} (${listNames(diff.missing)}), and a save in that language would have stored ` +
          `them as empty. Descriptions set by this call are ${master} texts.`;
    }
  }

  const timestamp = result.headers['timestamp'];
  if (!timestamp) {
    throw new Error(`No timestamp header on GET ${path} — cannot do optimistic locking.`);
  }
  return { body: result.body, timestamp, saveLanguage, language: saveLanguage ?? logon, note };
}

/**
 * A save message naming the elements the saved document leaves without a text of their own.
 * BW stores each as "no text"; whether a text in a language other than the two compared by
 * readForSave exists cannot be seen from the document.
 */
export function emptyTextNote(doc: string, language: string | undefined, purpose: 'save' | 'copy' = 'save'): string[] {
  const empty = descriptionSlots(doc).filter((s) => s.own && s.empty && !s.component).map((s) => s.owner);
  if (empty.length === 0) return [];
  const where = language ? ` in ${language}` : ' in the logon language';
  if (purpose === 'copy') {
    return [
      `${empty.length} element(s) of the source have no text${where} and have none in the copy ` +
      `(${listNames(empty)}). A text one of them carries in another language was not copied; ` +
      `set a description to give it one.`,
    ];
  }
  return [
    `${empty.length} element(s) have no text${where} and are saved ` +
    `as empty (${listNames(empty)}). A text one of them carries in another language is no longer shown; ` +
    `set a description to give it one.`,
  ];
}

/** What a save cycle tells the mutation about the document it changes. */
export interface SaveContext {
  /** Language (ISO code) the document was read in and is saved in, when known. */
  language?: string;
}

export async function withQueryDocument(
  client: BwClient,
  queryName: string,
  mutate: (xml: string, ctx: SaveContext) => string,
  corrNr?: string,
  /** The mutation keeps the priority lists in step itself, operation by operation. */
  prioritiesSettled = false,
): Promise<{ messages: string[] }> {
  const nameLower = queryName.toLowerCase();
  const path = `/sap/bw/modeling/query/${bwSeg(nameLower)}/a`;

  const read = await readForSave(path, queryAccept(), queryName);
  const timestamp = read.timestamp;

  const csrf = await client.getCsrfToken();
  const lockResponse = await client.rawPost(`${path}?action=lock`, '', {
    'Accept': QUERY_ACCEPT_LIST,
    'bwmt-level': '50',
    'x-csrf-token': csrf,
    ...lockSessionHeader(),
  });
  const lockMatch = lockResponse.body.match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/);
  if (!lockMatch) {
    throw new Error(`No <LOCK_HANDLE> in lock response:\n${lockResponse.body}`);
  }
  const lockHandle = lockMatch[1];

  try {
    // The save runs in the language of the read: it rewrites the texts of that language.
    const client2 = createClientFromEnv(read.saveLanguage);
    const original = stripCheckMarkers(read.body);
    const edited = mutate(original, { language: read.language });
    const cleaned = edited === original ? { doc: edited, removed: [] } : dropOrphanedSubComponents(edited);
    const changed = cleaned.doc;
    const mutated = await bindTextVariables(client2, prioritiesSettled ? changed : reconcilePriorities(original, changed));

    const csrf2 = await client2.getCsrfToken();
    const corrNrPrefix = corrNr ? `corrNr=${corrNr}&` : '';
    const putResponse = await client2.rawPut(
      `${path}?${corrNrPrefix}lockHandle=${lockHandle}`,
      mutated,
      {
        'timestamp': timestamp,
        'Content-Type': `application/xml, ${queryWriteMediaType()}`,
        'Accept': queryAccept(),
        'bwmt-level': '50',
        'x-csrf-token': csrf2,
      });

    const messages = parseCheckResult(putResponse.body);
    if (read.note) messages.push(read.note);
    messages.push(...emptyTextNote(mutated, read.language));
    messages.push(...orphanNote(cleaned.removed));
    messages.push(...(await linkedComponentsNote(client, queryName)));
    await client.get(`${path}?forceCacheUpdate=true`, queryAccept());
    return { messages };
  } finally {
    try {
      await client.rawPost(`${path}?action=unlock`, '', {
        'bwmt-level': '50',
        'x-csrf-token': await client.getCsrfToken(),
      });
    } catch (unlockErr) {
      process.stderr.write(`Warning: failed to unlock query ${nameLower}: ${unlockErr}\n`);
    }
  }
}

// ── Layout ─────────────────────────────────────────────────────────────────

/** Build the Dimension block for a rows/columns/free characteristic. */
function buildLayoutDimension(container: string, vid: string, iobj: string, descEsc: string, descCustom: boolean): string {
  return `<Qry:${container} xsi:type="Qry:Dimension" id="${vid}" infoObjectName="${iobj}">
  ${descriptionEl(descEsc, descCustom)}
  <Qry:defaultHint>
    <Qry:type>InfoObject</Qry:type>
    <Qry:value>${iobj}</Qry:value>
  </Qry:defaultHint>
  <Qry:sorting/>
  <Qry:valuePresentation/>
  <Qry:resultPresentation/>
  <Qry:cumulation/>
  <Qry:planning/>
  <Qry:f4accessVariables/>
  <Qry:f4accessNavigation/>
  <Qry:refreshVariables/>
  <Qry:hierarchy>
    <Qry:name/>
    <Qry:version/>
    <Qry:dateTo/>
    <Qry:expandToLevel/>
    <Qry:positionOfChildNodes/>
    <Qry:valuesOfPostableNodes/>
    <Qry:suppressNodes/>
    <Qry:sorting/>
  </Qry:hierarchy>
  <Qry:attributeSelection/>
  <Qry:displayLevel/>
</Qry:${container}>`;
}

export interface LayoutOperation {
  action: 'add' | 'remove' | 'move' | 'add_structure' | 'remove_structure' | 'dereference_structure' | 'replace_structure';
  /** Container for add / add_structure (free only for characteristics); for move the area to move to. */
  target?: 'rows' | 'columns' | 'free';
  /** Characteristic technical name (add / remove / move). */
  infoobject?: string;
  description?: string;
  /** Reusable structure technical name (add_structure / remove_structure / dereference_structure; replace_structure: the one put in place). */
  structure_name?: string;
  /** move: a structure of the query instead of a characteristic. replace_structure: the structure of the query that is replaced. */
  structure?: 'key_figures' | 'characteristics';
  /** add / move: 1-based place in the target area; past the end appends. */
  position?: number;
  /** add / move: characteristic of the target area (or "key_figures" / "characteristics") to place the element before. */
  before?: string;
  /** add / move: as before, but after that element. */
  after?: string;
}

interface AxisElement {
  axis: 'rows' | 'columns' | 'free';
  start: number;
  end: number;
  xml: string;
  /** InfoObject of a characteristic, uppercased; empty for a structure without one. */
  name: string;
  id: string | undefined;
  structure: boolean;
}

/** The elements of the three layout areas in document order, which is their order within an area. */
export function listAxisElements(doc: string): AxisElement[] {
  const region = locateMainComponentRegion(doc, 'layout lookup');
  const sub = doc.slice(region.start, region.end);
  const re = /<Qry:(rows|columns|free)\b[^>]*?(\/>|>[\s\S]*?<\/Qry:\1>)/g;
  const out: AxisElement[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(sub)) !== null) {
    const openTag = m[0].match(/^<Qry:(?:rows|columns|free)\b[^>]*?\/?>/)?.[0] ?? m[0];
    out.push({
      axis: m[1] as AxisElement['axis'],
      start: region.start + m.index,
      end: region.start + m.index + m[0].length,
      xml: m[0],
      name: (openTag.match(/\binfoObjectName="([^"]*)"/)?.[1] ?? '').toUpperCase(),
      id: openTag.match(/\bid="([^"]+)"/)?.[1],
      structure: openTag.includes('xsi:type="Qry:CustomDimension"'),
    });
  }
  return out;
}

type LayoutPlace = Pick<LayoutOperation, 'position' | 'before' | 'after'>;

function checkLayoutPlace(op: LayoutOperation): void {
  const given = [op.position, op.before, op.after].filter((v) => v !== undefined);
  if (given.length > 1) throw new Error(`${op.action}: give only one of position, before and after.`);
  if (op.position !== undefined && (!Number.isInteger(op.position) || op.position < 1)) {
    throw new Error(`${op.action}: position must be a whole number from 1.`);
  }
}

function findLayoutStructure(doc: string, which: 'key_figures' | 'characteristics'): AxisElement | undefined {
  const structures = listAxisElements(doc).filter((e) => e.structure);
  const keyFigures = findKeyFigureStructure(doc);
  return which === 'key_figures'
    ? structures.find((e) => keyFigures && e.start === keyFigures.start)
    : structures.find((e) => !keyFigures || e.start !== keyFigures.start);
}

/** Move a characteristic or a structure to another place; the element itself is carried over unchanged. */
export function moveAxisElement(doc: string, op: LayoutOperation): { doc: string; summary: string } {
  const label = op.structure ? `the ${op.structure === 'key_figures' ? 'key figure' : 'characteristic'} structure` : op.infoobject!.toUpperCase();
  const element = op.structure
    ? findLayoutStructure(doc, op.structure)
    : listAxisElements(doc).find((e) => !e.structure && e.name === op.infoobject!.toUpperCase());
  if (!element) throw new Error(`move: ${label} is not present in the query layout (rows/columns/free).`);
  const target = op.target ?? element.axis;
  if (element.structure && target === 'free') throw new Error('move: a structure belongs in the rows or the columns.');
  const self = op.before ?? op.after;
  if (self !== undefined && (self === op.structure || (!op.structure && self.toUpperCase() === element.name))) {
    throw new Error(`move: ${label} cannot be placed next to itself.`);
  }
  const retagged = element.xml
    .replace(new RegExp(`^<Qry:${element.axis}\\b`), `<Qry:${target}`)
    .replace(new RegExp(`</Qry:${element.axis}>$`), `</Qry:${target}>`);
  const before = doc.slice(0, element.start).replace(/\n[ \t]*$/, '');
  const out = insertAxisElement(before + doc.slice(element.end), target, retagged, op, `move ${label}`);
  const place = listAxisElements(out).filter((e) => e.axis === target).findIndex((e) => e.id === element.id && e.name === element.name) + 1;
  return { doc: out, summary: `move ${label} to ${target}, position ${place}` };
}

/** Insert a layout element into an area, at the place given or at its end. */
export function insertAxisElement(doc: string, axis: string, fragment: string, place: LayoutPlace, context: string): string {
  const elements = listAxisElements(doc).filter((e) => e.axis === axis);
  const reference = place.before ?? place.after;
  let at: number | undefined;
  if (reference !== undefined) {
    const hit = reference === 'key_figures' || reference === 'characteristics'
      ? elements.find((e) => e.start === findLayoutStructure(doc, reference)?.start)
      : elements.find((e) => !e.structure && e.name === reference.toUpperCase());
    if (!hit) {
      const known = elements.map((e) => (e.structure ? 'a structure' : e.name)).join(', ') || 'nothing';
      throw new Error(`${context}: '${reference}' is not in ${axis} (there: ${known}).`);
    }
    at = place.before !== undefined ? hit.start : hit.end;
  } else if (place.position !== undefined && place.position <= elements.length) {
    at = elements[place.position - 1].start;
  } else if (elements.length > 0) {
    at = elements[elements.length - 1].end;
  }
  if (at === undefined) return spliceBefore(doc, '<Qry:runtimeProperties', fragment, `${context}: insertion point`);
  const isEnd = elements.some((e) => e.end === at);
  return isEnd ? doc.slice(0, at) + '\n' + fragment + doc.slice(at) : doc.slice(0, at) + fragment + '\n' + doc.slice(at);
}

export interface UpdateQueryLayoutArgs {
  query_name: string;
  operations: LayoutOperation[];
  transport?: string;
}

/**
 * bw_update_query_layout — add or remove characteristics in the rows, columns, or
 * free-characteristics area of an existing BW Query, and add or remove references
 * to reusable structures (a structure is a layout container). All operations are
 * applied in one read-modify-write save cycle (one PUT).
 */
export async function bwUpdateQueryLayout(
  client: BwClient,
  args: UpdateQueryLayoutArgs
): Promise<string> {
  const ops = args.operations;
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new Error('operations must be a non-empty array.');
  }
  for (const op of ops) {
    if (op.action === 'add') {
      if (!op.infoobject) throw new Error('add requires an infoobject.');
      if (!op.target || !['rows', 'columns', 'free'].includes(op.target)) {
        throw new Error(`add requires a target of rows, columns, or free.`);
      }
      checkLayoutPlace(op);
    } else if (op.action === 'move') {
      if (Boolean(op.infoobject) === Boolean(op.structure)) throw new Error('move requires either an infoobject or a structure.');
      if (op.structure && !['key_figures', 'characteristics'].includes(op.structure)) {
        throw new Error('move: structure is "key_figures" or "characteristics".');
      }
      if (op.target !== undefined && !['rows', 'columns', 'free'].includes(op.target)) {
        throw new Error('move: target is rows, columns, or free.');
      }
      if (op.structure && op.target === 'free') throw new Error('move: a structure belongs in the rows or the columns.');
      checkLayoutPlace(op);
      if (op.target === undefined && op.position === undefined && op.before === undefined && op.after === undefined) {
        throw new Error('move requires a target, a position, before or after.');
      }
    } else if (op.action === 'remove') {
      if (!op.infoobject) throw new Error('remove requires an infoobject.');
    } else if (op.action === 'add_structure') {
      if (!op.structure_name) throw new Error('add_structure requires a structure_name.');
      if (!op.target || !['rows', 'columns'].includes(op.target)) {
        throw new Error('add_structure requires a target of rows or columns.');
      }
    } else if (op.action === 'remove_structure' || op.action === 'dereference_structure') {
      if (!op.structure_name) throw new Error(`${op.action} requires a structure_name.`);
    } else if (op.action === 'replace_structure') {
      if (!op.structure_name) throw new Error('replace_structure requires the structure_name of the reusable structure to put in place.');
      if (!op.structure || !['key_figures', 'characteristics'].includes(op.structure)) {
        throw new Error('replace_structure requires structure ("key_figures" or "characteristics"): the structure of the query to replace.');
      }
    } else {
      throw new Error(
        `Invalid action '${op.action}' (expected add, remove, move, add_structure, remove_structure, dereference_structure, or replace_structure).`
      );
    }
  }

  // Resolve every referenced structure up front: the mutate callback is synchronous
  // but structure resolution needs HTTP GETs. Each distinct structure is fetched once.
  const resolvedStructures = new Map<string, ResolvedStructure>();
  for (const op of ops) {
    if (op.action === 'add_structure' || op.action === 'replace_structure') {
      const target = op.action === 'add_structure' ? (op.target as 'rows' | 'columns') : 'rows';
      const key = `${target}:${op.structure_name!.toLowerCase()}`;
      if (!resolvedStructures.has(key)) {
        resolvedStructures.set(key, await resolveStructure(client, op.structure_name!, target));
      }
    }
  }

  const summary: string[] = [];
  const mutate = (xml: string): string => {
    let doc = xml;
    for (const op of ops) {
      if (op.action === 'add') {
        const iobj = op.infoobject!.toUpperCase();
        if (matchDimensionElement(doc, iobj)) {
          throw new Error(
            `InfoObject '${iobj}' is already present in the query layout (rows/columns/free).`
          );
        }
        const descEsc = escapeXml(op.description ?? iobj);
        const vid = allocateVirtualId(doc);
        const dimFragment = buildLayoutDimension(op.target!, vid, iobj, descEsc, op.description !== undefined);
        doc = insertAxisElement(doc, op.target!, dimFragment, op, `add ${iobj}`);
        const selFragment =
          `<Qry:selections xsi:type="Qry:StandardFilterSelection" dimension="${vid}" infoObject="${iobj}" usageType="asStartValue"/>`;
        doc = insertIntoFilter(doc, selFragment, 'layout add: filter bookkeeping entry');
        summary.push(`add ${iobj} to ${op.target}`);
      } else if (op.action === 'move') {
        const moved = moveAxisElement(doc, op);
        doc = moved.doc;
        summary.push(moved.summary);
      } else if (op.action === 'remove') {
        const iobj = op.infoobject!.toUpperCase();
        const dim = matchDimensionElement(doc, iobj);
        if (!dim) {
          throw new Error(`InfoObject '${iobj}' is not present in the query layout (rows/columns/free).`);
        }
        doc = doc.slice(0, dim.start) + doc.slice(dim.end);
        if (dim.id) {
          doc = removeFilterSelectionsMatching(
            doc,
            (ot) => ot.includes(`dimension="${dim.id}"`) && ot.includes('usageType="asStartValue"')
          );
        }
        summary.push(`remove ${iobj} from ${dim.container}`);
      } else if (op.action === 'add_structure') {
        const resolved = resolvedStructures.get(`${op.target}:${op.structure_name!.toLowerCase()}`)!;
        if (findContainerByStructureId(doc, resolved.structureId)) {
          throw new Error(`Structure '${resolved.technicalName}' is already present in the query layout.`);
        }
        const isKeyFigureStructure = resolved.infoObjectName === '1KYFNM';
        if (isKeyFigureStructure && findKeyFigureStructure(doc)) {
          throw new Error(
            `The query already has a key figure structure (1KYFNM); it can carry at most one. ` +
            `Remove the existing one before adding '${resolved.technicalName}'.`
          );
        }
        // Carry the structure's referenced CKFs/RKFs into the document (dedup by id).
        for (const extra of resolved.extraSubComponents) {
          if (!hasSubComponentId(doc, extra.id)) {
            doc = insertSubComponent(doc, extra.xml);
          }
        }
        // Insert the container element (keeps the structure's own identity).
        doc = spliceBefore(doc, '<Qry:runtimeProperties', resolved.containerXml, 'add_structure: container insertion');
        if (isKeyFigureStructure && !mainComponentHasFirstCustomDimension(doc)) {
          doc = setFirstCustomDimension(doc, resolved.structureId);
          const selFragment =
            `<Qry:selections xsi:type="Qry:StandardFilterSelection" dimension="${resolved.structureId}" infoObject="1KYFNM" usageType="asStartValue"/>`;
          doc = insertIntoFilter(doc, selFragment, 'add_structure: key figure bookkeeping entry');
        }
        summary.push(`add structure ${resolved.technicalName} to ${op.target}`);
      } else if (op.action === 'remove_structure') {
        const nameUpper = op.structure_name!.toUpperCase();
        const struct = findReusableStructureContainer(doc, nameUpper);
        if (!struct) {
          throw new Error(`Reusable structure '${nameUpper}' is not present in the query layout.`);
        }
        // Refuse if any remaining formula operand references one of the structure's members.
        const memberIds = new Set<string>();
        const idRe = /<Qry:(?:members|childMembers)\b[^>]*?\bid="([^"]+)"/g;
        let im: RegExpExecArray | null;
        while ((im = idRe.exec(struct.element)) !== null) memberIds.add(im[1]);
        const rest = doc.slice(0, struct.start) + doc.slice(struct.end);
        const referencedBy = [...memberIds].filter((id) => new RegExp(`\\bmember="${escapeRegex(id)}"`).test(rest));
        if (referencedBy.length > 0) {
          throw new Error(
            `Cannot remove structure '${nameUpper}': its members are referenced by remaining formula ` +
            `operands (member ids: ${referencedBy.join(', ')}). Remove those formulas first.`
          );
        }
        // Collect the CKF/RKF component ids the structure referenced, for cleanup:
        // the SelectionTokenForComponent tokens (component="…") and every CINLink
        // defaultHint value (order-independent — the GET form lists value before type).
        const refIds = new Set<string>();
        for (const cm of struct.element.matchAll(/\bcomponent="([^"]+)"/g)) refIds.add(cm[1]);
        for (const dh of struct.element.matchAll(/<Qry:defaultHint>[\s\S]*?<\/Qry:defaultHint>/g)) {
          if (dh[0].includes('<Qry:type>CINLink</Qry:type>')) {
            const v = dh[0].match(/<Qry:value>([^<]+)<\/Qry:value>/)?.[1];
            if (v) refIds.add(v);
          }
        }
        // Remove the container, its bookkeeping selection, and firstCustomDimension.
        doc = doc.slice(0, struct.start) + doc.slice(struct.end);
        if (struct.id) {
          doc = removeFilterSelectionsMatching(
            doc,
            (ot) => ot.includes(`dimension="${struct.id}"`) && ot.includes('usageType="asStartValue"')
          );
          doc = clearFirstCustomDimension(doc, struct.id);
        }
        // Drop now-unreferenced subComponents.
        for (const id of refIds) {
          const stillUsed =
            new RegExp(`\\bcomponent="${escapeRegex(id)}"`).test(doc) ||
            doc.includes(`<Qry:value>${id}</Qry:value>`);
          if (!stillUsed) doc = removeSubComponentById(doc, id);
        }
        summary.push(`remove structure ${nameUpper} from ${struct.container}`);
      } else if (op.action === 'dereference_structure') {
        const nameUpper = op.structure_name!.toUpperCase();
        const struct = findReusableStructureContainer(doc, nameUpper);
        if (!struct) throw new Error(`Reusable structure '${nameUpper}' is not present in the query layout.`);
        doc = dereferenceStructure(doc, struct);
        summary.push(`structure ${nameUpper} turned into a structure of the query`);
      } else if (op.action === 'replace_structure') {
        const resolved = resolvedStructures.get(`rows:${op.structure_name!.toLowerCase()}`)!;
        const struct = findStructure(doc, op.structure!);
        if (!struct) {
          throw new Error(`replace_structure: the query has no ${op.structure === 'key_figures' ? 'key figure' : 'characteristic'} structure.`);
        }
        doc = replaceStructure(doc, struct, resolved);
        summary.push(`replace the ${op.structure === 'key_figures' ? 'key figure' : 'characteristic'} structure with ${resolved.technicalName}`);
      }
    }
    return doc;
  };

  const { messages } = await withQueryDocument(client, args.query_name, mutate, args.transport);
  return JSON.stringify({
    success: true,
    query_name: args.query_name.toUpperCase(),
    applied_operations: summary,
    check_messages: messages,
  });
}

// ── Filter ───────────────────────────────────────────────────────────────────

/** Operators a restriction to one value can carry; an interval is always "Between". */
export const FILTER_OPERATORS = ['Equal', 'GreaterEqual', 'GreaterThan', 'LessEqual', 'LessThan', 'ContainsPattern'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/** The two lists of the filter: the fixed filter and the default values. */
export type FilterUsage = 'filter' | 'default';
type TokenUsage = 'asFilter' | 'asStartValue';

export interface FilterValue {
  /** External value; omitted when the lower bound of an interval comes from a variable. */
  value?: string;
  internal_value?: string;
  description?: string;
  /** Upper bound of an interval; when set the token becomes operator="Between". */
  high?: string;
  high_internal_value?: string;
  high_description?: string;
  /** Emit exclude="true" on the token (exclusion / "not equal") restriction. */
  exclude?: boolean;
  /** Comparison for a single value (default Equal). Not for intervals and hierarchy nodes. */
  operator?: FilterOperator;
  /** Variable supplying the lower bound of an interval, with an optional offset. */
  variable?: string;
  offset?: number;
  /** Variable supplying the upper bound of an interval, with an optional offset. */
  high_variable?: string;
  high_offset?: number;
  /** Set by the hierarchy check: the node is a characteristic value, not a text node. */
  value_node?: boolean;
  /** Set by the hierarchy check: the InfoObject a characteristic value names in toValue. */
  node_infoobject?: string;
  /**
   * Which node of a hierarchy is meant when several carry the same name: a text node, a
   * characteristic value with the nodes below it, or the value alone. Without it such a name
   * is refused rather than guessed.
   */
  node_type?: HierarchyNodeKind;
}

export interface FilterVariableRef {
  name: string;
  operator?: FilterOperator;
  /** Offset added to the variable value (e.g. -1 for the previous period). */
  offset?: number;
  exclude?: boolean;
}

export interface FilterOperation {
  action: 'set_values' | 'set_variable' | 'set_key_figure' | 'remove' | 'use_reusable_filter' | 'remove_reusable_filter' | 'save_as_reusable_filter';
  /** Technical name of the reusable filter (use_reusable_filter, save_as_reusable_filter). */
  filter_name?: string;
  /** save_as_reusable_filter: package of the new filter (default $TMP). */
  package?: string;
  /** remove_reusable_filter: keep its restrictions as restrictions of the query (default true). */
  keep_restrictions?: boolean;
  /**
   * Characteristic technical name. Required for set_values and remove; for
   * set_variable it is derived from the variable definition and may be omitted.
   */
  infoobject?: string;
  /** Which list the operation works on: the fixed filter (default) or the default values. */
  usage?: FilterUsage;
  values?: FilterValue[];
  /** Variables restricting the characteristic, next to or instead of values (set_values). */
  variables?: FilterVariableRef[];
  /** Technical name of the reusable variable (required for set_variable). */
  variable_name?: string;
  /** Hierarchy the values are nodes of; also the hierarchy of node_variable. */
  hierarchy?: string;
  /** Hierarchy node variable restricting the characteristic (needs hierarchy). */
  node_variable?: string;
  /** Key figure restricting the query as a whole (set_key_figure). */
  key_figure?: string;
  description?: string;
}

export interface UpdateQueryFilterArgs {
  query_name: string;
  operations: FilterOperation[];
  transport?: string;
}

const KYF_FILTER = '1KYFNM';

function parameterValue(tag: 'fromValue' | 'toValue', external: string, internal: string): string {
  return `<Qry:${tag} internalValue="${escapeXml(internal)}">
    <Qry:type>Value</Qry:type>
    <Qry:value>${escapeXml(external)}</Qry:value>
  </Qry:${tag}>`;
}

function parameterVariable(tag: 'fromValue' | 'toValue', name: string, componentId: string): string {
  return `<Qry:${tag}>
    <Qry:type>VariableCIN</Qry:type>
    <Qry:value>${escapeXml(name.toUpperCase())}</Qry:value>
    <Qry:variable>${componentId}</Qry:variable>
  </Qry:${tag}>`;
}

/**
 * Build one filter token for fixed values. A single value carries its operator
 * (default Equal); a high bound makes it operator="Between", and either bound may
 * come from a variable with an offset. Attribute order follows the traced wire form.
 * variableIds maps a variable name (upper case) to the component id it is embedded under.
 */
export function buildFilterToken(
  v: FilterValue,
  usage: TokenUsage = 'asFilter',
  variableIds: Map<string, string> = new Map()
): string {
  const excludeAttr = v.exclude ? ' exclude="true"' : '';
  const fromDescAttr = v.description !== undefined ? ` fromValueDesc="${escapeXml(v.description)}"` : '';
  const hasHigh = (v.high !== undefined && v.high !== '') || !!v.high_variable;
  const idOf = (name: string): string => {
    const id = variableIds.get(name.toUpperCase());
    if (!id) throw new Error(`Variable '${name.toUpperCase()}' was not resolved.`);
    return id;
  };
  if (!hasHigh) {
    if (v.variable) {
      throw new Error(
        `Variable '${v.variable.toUpperCase()}' as a single value belongs in "variables"; in "values" a variable is a bound of an interval.`
      );
    }
    if (v.value === undefined) throw new Error('A filter value requires "value".');
    const operator = v.operator ?? 'Equal';
    return `<Qry:tokens xsi:type="Qry:SelectionRange" usageType="${usage}"${excludeAttr}${fromDescAttr} operator="${operator}">
  ${parameterValue('fromValue', v.value, v.internal_value ?? v.value)}
</Qry:tokens>`;
  }
  if (v.operator !== undefined && (v.operator as string) !== 'Between') {
    throw new Error(`An interval is always "Between"; operator '${v.operator}' applies to a single value.`);
  }
  if (!v.variable && v.value === undefined) throw new Error('An interval requires "value" or "variable" as its lower bound.');
  const toDescAttr = v.high_description !== undefined ? ` toValueDesc="${escapeXml(v.high_description)}"` : '';
  const fromShiftAttr = v.variable && v.offset ? ` fromShift="${v.offset}"` : '';
  const toShiftAttr = v.high_variable && v.high_offset ? ` toShift="${v.high_offset}"` : '';
  const from = v.variable
    ? parameterVariable('fromValue', v.variable, idOf(v.variable))
    : parameterValue('fromValue', v.value!, v.internal_value ?? v.value!);
  const to = v.high_variable
    ? parameterVariable('toValue', v.high_variable, idOf(v.high_variable))
    : parameterValue('toValue', v.high!, v.high_internal_value ?? v.high!);
  return `<Qry:tokens xsi:type="Qry:SelectionRange" usageType="${usage}"${excludeAttr}${fromShiftAttr}${fromDescAttr}${toShiftAttr}${toDescAttr} operator="Between">
  ${from}
  ${to}
</Qry:tokens>`;
}

/** What the modeling tools derive from a variable definition for the token that uses it. */
function variableSelectionType(definitionXml: string): 'areaSelection' | 'selectionOption' | 'table' | 'nodes' {
  if (/<Qry:type>HierarchyNodes<\/Qry:type>/.test(definitionXml)) return 'nodes';
  const represents = definitionXml.match(/<Qry:represents>(\w+)<\/Qry:represents>/)?.[1];
  if (represents === 'SelectionOption') return 'selectionOption';
  if (represents === 'Precalculated') return 'table';
  return 'areaSelection';
}

/** Build a SelectionVariable token referencing an embedded variable subComponent. */
export function buildVariableToken(
  componentId: string,
  usage: TokenUsage = 'asFilter',
  ref: Omit<FilterVariableRef, 'name'> = {},
  selectionType: string = 'areaSelection'
): string {
  const excludeAttr = ref.exclude ? ' exclude="true"' : '';
  const shiftAttr = ref.offset ? ` shift="${ref.offset}"` : '';
  return `<Qry:tokens xsi:type="Qry:SelectionVariable" usageType="${usage}"${excludeAttr} selectionType="${selectionType}" operator="${ref.operator ?? 'Equal'}"${shiftAttr} variable="${componentId}"/>`;
}

/** Build a new asFilter StandardFilterSelection block for the InfoObject. */
export function buildFilterSelection(vid: string, iobj: string, tokens: string): string {
  return `<Qry:selections xsi:type="Qry:StandardFilterSelection" dimension="${vid}" infoObject="${iobj}" usageType="asFilter">
  <Qry:defaultHint>
    <Qry:type>InfoObject</Qry:type>
    <Qry:value>${iobj}</Qry:value>
  </Qry:defaultHint>
  ${tokens}
  <Qry:localDimension id="${vid}" infoObjectName="${iobj}">
    <Qry:description shortValue="${iobj}" value="${iobj}"/>
    <Qry:defaultHint>
      <Qry:type>InfoObject</Qry:type>
      <Qry:value>${iobj}</Qry:value>
    </Qry:defaultHint>
    <Qry:sorting/>
    <Qry:valuePresentation/>
    <Qry:resultPresentation/>
    <Qry:cumulation/>
    <Qry:planning/>
    <Qry:f4accessVariables/>
    <Qry:f4accessNavigation/>
    <Qry:refreshVariables/>
    <Qry:hierarchy>
      <Qry:name/>
      <Qry:version/>
      <Qry:dateTo/>
      <Qry:expandToLevel/>
      <Qry:positionOfChildNodes/>
      <Qry:valuesOfPostableNodes/>
      <Qry:suppressNodes/>
      <Qry:sorting/>
    </Qry:hierarchy>
    <Qry:attributeSelection/>
    <Qry:displayLevel/>
  </Qry:localDimension>
</Qry:selections>`;
}

const TOKEN_RE = /<Qry:tokens\b[^>]*?(\/>|>[\s\S]*?<\/Qry:tokens>)/g;

/** The list a token belongs to; a token without the attribute is a fixed filter value. */
function tokenUsageOf(token: string): TokenUsage {
  const openTag = token.match(/^<Qry:tokens\b[^>]*?\/?>/)?.[0] ?? token;
  return openTag.includes('usageType="asStartValue"') ? 'asStartValue' : 'asFilter';
}

/**
 * Replace the Qry:tokens elements of an existing selection with a new token list,
 * keeping the rest (defaultHint, localDimension) intact. With a usage only the
 * tokens of that list are replaced and those of the other list stay. Tokens sit
 * between defaultHint and localDimension, so the new list is inserted before
 * localDimension (or before the closing tag if none is present).
 */
export function setTokensInSelection(selection: string, newTokens: string, usage?: TokenUsage): string {
  let expanded = selection;
  if (!selection.endsWith('</Qry:selections>')) expanded = selection.replace(/\/>$/, '></Qry:selections>');
  const stripped = expanded.replace(TOKEN_RE, (token) => (usage && tokenUsageOf(token) !== usage ? token : ''));
  const locIdx = stripped.indexOf('<Qry:localDimension');
  if (locIdx >= 0) {
    return stripped.slice(0, locIdx) + newTokens + '\n  ' + stripped.slice(locIdx);
  }
  const closeIdx = stripped.lastIndexOf('</Qry:selections>');
  return stripped.slice(0, closeIdx) + newTokens + '\n' + stripped.slice(closeIdx);
}

type FilterSelectionHit = { full: string; start: number; end: number; usage: string };

/** The selections of one characteristic in the query's own filter. */
function filterSelectionsOf(doc: string, iobj: string): { axis?: FilterSelectionHit; fixed?: FilterSelectionHit } {
  const region = ownSelectionsRegion(doc, 'selection lookup');
  const sub = doc.slice(region.start, region.end);
  const out: { axis?: FilterSelectionHit; fixed?: FilterSelectionHit } = {};
  const re = /<Qry:selections\b[^>]*?(\/>|>[\s\S]*?<\/Qry:selections>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sub)) !== null) {
    const openTag = m[0].match(/^<Qry:selections\b[^>]*?\/?>/)?.[0] ?? m[0];
    if (!openTag.includes(`infoObject="${iobj}"`)) continue;
    const usage = openTag.match(/\busageType="([^"]+)"/)?.[1] ?? 'asFilter';
    const hit = { full: m[0], start: region.start + m.index, end: region.start + m.index + m[0].length, usage };
    if (usage === 'asFilter') out.fixed ??= hit;
    else out.axis ??= hit;
  }
  return out;
}

const NEEDS_LAYOUT =
  'Default values need the characteristic in the rows, columns or free characteristics; add it there first (layout, target "free").';

/**
 * Set or clear the tokens of one list for a characteristic. A characteristic of
 * the layout has one selection for both lists: it is "asStartValue" without fixed
 * values and "asStartValueAndFilter" with them. A characteristic outside the
 * layout has an "asFilter" selection with its own dimension, which exists only as
 * long as it has values. tokens === null clears the list.
 */
const REUSABLE_LINK = '<Qry:type>CINLink</Qry:type>';

export function applyFilterTokens(doc: string, iobj: string, usage: TokenUsage, tokens: string | null): string {
  const { axis, fixed } = filterSelectionsOf(doc, iobj);
  if (usage === 'asStartValue') {
    if (!axis) throw new Error(`${NEEDS_LAYOUT} ('${iobj}')`);
    if (tokens === null && !(axis.full.match(TOKEN_RE) ?? []).some((t) => tokenUsageOf(t) === 'asStartValue')) {
      throw new Error(`No default values found for InfoObject '${iobj}'.`);
    }
    return doc.slice(0, axis.start) + setTokensInSelection(axis.full, tokens ?? '', 'asStartValue') + doc.slice(axis.end);
  }
  // A fixed filter kept in a selection of its own stays there.
  if (fixed) {
    // A selection that links a reusable filter stays, also without restrictions of its own.
    if (tokens === null && fixed.full.includes(REUSABLE_LINK)) {
      return doc.slice(0, fixed.start) + setTokensInSelection(fixed.full, '', 'asFilter') + doc.slice(fixed.end);
    }
    if (tokens === null) return doc.slice(0, fixed.start) + doc.slice(fixed.end);
    return doc.slice(0, fixed.start) + setTokensInSelection(fixed.full, tokens, 'asFilter') + doc.slice(fixed.end);
  }
  if (axis) {
    if (tokens === null && axis.usage !== 'asStartValueAndFilter') {
      throw new Error(`No asFilter selection found for InfoObject '${iobj}'.`);
    }
    const updated = setTokensInSelection(axis.full, tokens ?? '', 'asFilter').replace(
      /^(<Qry:selections\b[^>]*?\busageType=")[^"]*"/,
      `$1${tokens === null && !axis.full.includes(REUSABLE_LINK) ? 'asStartValue' : 'asStartValueAndFilter'}"`
    );
    return doc.slice(0, axis.start) + updated + doc.slice(axis.end);
  }
  if (tokens === null) throw new Error(`No asFilter selection found for InfoObject '${iobj}'.`);
  return insertIntoFilter(doc, buildFilterSelection(allocateVirtualId(doc), iobj, tokens), 'filter selection insertion');
}

/**
 * Name the hierarchy of a node filter on the characteristic itself, as the modeling
 * tools do; without it the save reports inconsistent hierarchy settings. A hierarchy
 * the characteristic already carries stays, and whether it is displayed is not touched.
 */
export function assignFilterHierarchy(doc: string, iobj: string, hierarchy: string): string {
  let start: number;
  let end: number;
  const dim = matchDimensionElement(doc, iobj);
  if (dim) {
    ({ start, end } = dim);
  } else {
    const fixed = filterSelectionsOf(doc, iobj).fixed;
    const at = fixed ? fixed.full.indexOf('<Qry:localDimension') : -1;
    const close = fixed ? fixed.full.indexOf('</Qry:localDimension>') : -1;
    if (!fixed || at < 0 || close < 0) return doc;
    start = fixed.start + at;
    end = fixed.start + close;
  }
  const block = doc.slice(start, end);
  const hier = /<Qry:hierarchy\b[^>]*?(\/>|>[\s\S]*?<\/Qry:hierarchy>)/.exec(block);
  if (!hier) return doc;
  const name = /<Qry:name\b[^>]*?(\/>|>[\s\S]*?<\/Qry:name>)/.exec(hier[0]);
  if (name && /<Qry:value>[^<]+<\/Qry:value>/.test(name[0])) return doc;
  const nameEl = `<Qry:name><Qry:type>Value</Qry:type><Qry:value>${escapeXml(hierarchy.toUpperCase())}</Qry:value></Qry:name>`;
  let updated: string;
  if (name) {
    updated = hier[0].slice(0, name.index) + nameEl + hier[0].slice(name.index + name[0].length);
  } else if (hier[0].endsWith('/>')) {
    updated = `${hier[0].slice(0, -2)}>${nameEl}</Qry:hierarchy>`;
  } else {
    const open = hier[0].indexOf('>') + 1;
    updated = hier[0].slice(0, open) + nameEl + hier[0].slice(open);
  }
  return doc.slice(0, start + hier.index) + updated + doc.slice(start + hier.index + hier[0].length);
}

/** The key figure selection of the filter, if the query has one. */
function findKeyFigureFilter(doc: string): { full: string; start: number; end: number } | null {
  return findFilterSelection(doc, (ot) => ot.includes('xsi:type="Qry:KeyFigureFilterSelection"'));
}

function buildKeyFigureFilter(vid: string, kyf: string, description: string): string {
  return `<Qry:selections xsi:type="Qry:KeyFigureFilterSelection" id="${vid}" infoObject="${KYF_FILTER}" usageType="asFilter">
  <Qry:defaultHint>
    <Qry:type>InfoObject</Qry:type>
    <Qry:value>${KYF_FILTER}</Qry:value>
  </Qry:defaultHint>
  <Qry:tokens xsi:type="Qry:SelectionRange" selectionType="keyFigure" fromValueDesc="${escapeXml(description)}" operator="Equal">
    <Qry:fromValue>
      <Qry:type>Value</Qry:type>
      <Qry:value>${kyf}</Qry:value>
    </Qry:fromValue>
  </Qry:tokens>
</Qry:selections>`;
}

/** Variable component ids a fragment refers to. */
function variableIdsIn(fragment: string): string[] {
  return [
    ...[...fragment.matchAll(/\b(?:variable|shiftVariable|fromShiftVariable|toShiftVariable)="([^"]+)"/g)].map((m) => m[1]),
    ...[...fragment.matchAll(/<Qry:variable>([^<]+)<\/Qry:variable>/g)].map((m) => m[1]),
  ];
}

/** Drop embedded variables nothing in the document refers to any more. */
function dropUnreferencedVariables(doc: string, candidateIds: Iterable<string>): string {
  for (const id of new Set(candidateIds)) {
    const without = removeSubComponentById(doc, id);
    if (without !== doc && !without.includes(id)) doc = without;
  }
  return doc;
}

/** True if a Qry:subComponents element with the given id already exists. */
export function hasSubComponentId(doc: string, id: string): boolean {
  return new RegExp(`<Qry:subComponents\\b[^>]*\\bid="${escapeRegex(id)}"`).test(doc);
}

/** Insert a subComponents element immediately before Qry:mainComponent. */
export function insertSubComponent(doc: string, xml: string): string {
  return spliceBefore(doc, '<Qry:mainComponent', xml, 'subComponent insertion');
}

/** Remove the Qry:subComponents element with the given id (both forms). */
export function removeSubComponentById(doc: string, id: string): string {
  return doc.replace(/<Qry:subComponents\b[^>]*?(\/>|>[\s\S]*?<\/Qry:subComponents>)/g, (full) => {
    const openTag = full.match(/^<Qry:subComponents\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    return openTag.includes(`id="${id}"`) ? '' : full;
  });
}

export interface ResolvedVariable {
  componentId: string;
  characteristic: string;
  subComponentXml: string;
  extraSubComponents: { id: string; xml: string }[];
}

/**
 * Resolve a reusable variable into an embeddable subComponent plus any transitive
 * subComponents of its own resource. See
 * payloads/query_edit_delta2_variables_structures_ranges.md §1: the variable GET
 * returns a Qry:queryResource whose mainComponent (xsi:type="Qry:Variable") maps
 * 1:1 into a Qry:subComponents element (rename the element, keep everything else).
 * This response shape is a documented working assumption verified on first live
 * call — if it does not hold we stop rather than guess.
 */
export async function resolveVariable(client: BwClient, variableName: string): Promise<ResolvedVariable> {
  const nameLower = variableName.toLowerCase();
  const nameUpper = variableName.toUpperCase();

  const existResult = await client.rawGet(
    `/sap/bw/modeling/queryint?action=compexist&compid=${nameLower}&type=VAR`,
    { 'bwmt-level': '50' });
  if (existResult.headers['compexist'] !== 'true') {
    throw new Error(`Variable '${nameUpper}' does not exist (compexist != true).`);
  }
  const elemuid = existResult.headers['elemuid'];

  const varResult = await client.get(`/sap/bw/modeling/variable/${bwSeg(nameLower)}/a`, variableAccept());
  const body = varResult.body;

  const mainMatch = body.match(/<Qry:mainComponent\b[^>]*?(\/>|>[\s\S]*?<\/Qry:mainComponent>)/);
  const rootTag = body.match(/<([\w:]+)[\s>]/)?.[1] ?? '(unknown root)';
  const mainElement = mainMatch?.[0] ?? '';
  const openTag = mainElement.match(/^<Qry:mainComponent\b[^>]*?(?:\/?>)/)?.[0] ?? '';
  if (!mainMatch || !openTag.includes('xsi:type="Qry:Variable"')) {
    throw new Error(
      `GET /sap/bw/modeling/variable/${nameLower}/a did not return a mainComponent with ` +
      `xsi:type="Qry:Variable" (response root element: <${rootTag}>). This response format is a ` +
      `documented working assumption to verify — stopping instead of guessing.`
    );
  }

  const mainId = openTag.match(/\bid="([^"]+)"/)?.[1];
  const characteristic = openTag.match(/\binfoObject="([^"]+)"/)?.[1];
  if (!characteristic) {
    throw new Error(`Variable '${nameUpper}' definition carries no infoObject attribute — cannot determine the filter characteristic.`);
  }
  if (mainId && elemuid && mainId !== elemuid) {
    throw new Error(
      `Variable '${nameUpper}' component id mismatch: compexist ELEMUID='${elemuid}', ` +
      `definition id='${mainId}'. Stopping.`
    );
  }
  const componentId = elemuid ?? mainId;
  if (!componentId) {
    throw new Error(`Could not determine the component id for variable '${nameUpper}'.`);
  }

  // Rename mainComponent -> subComponents, keeping all attributes and children.
  const subComponentXml = mainElement
    .replace(/^<Qry:mainComponent\b/, '<Qry:subComponents')
    .replace(/<\/Qry:mainComponent>$/, '</Qry:subComponents>');

  // Carry over the variable resource's own subComponents (transitive references).
  const extraSubComponents: { id: string; xml: string }[] = [];
  const scRe = /<Qry:subComponents\b[^>]*?(\/>|>[\s\S]*?<\/Qry:subComponents>)/g;
  let m: RegExpExecArray | null;
  while ((m = scRe.exec(body)) !== null) {
    const full = m[0];
    const scOpen = full.match(/^<Qry:subComponents\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    const id = scOpen.match(/\bid="([^"]+)"/)?.[1];
    if (id) extraSubComponents.push({ id, xml: full });
  }

  return { componentId, characteristic, subComponentXml, extraSubComponents };
}

/** Names of the variables one filter operation refers to, node variable excluded. */
function variablesOfFilterOperation(op: FilterOperation): string[] {
  const names: string[] = [];
  if (op.variable_name) names.push(op.variable_name);
  for (const v of op.variables ?? []) names.push(v.name);
  for (const v of op.values ?? []) {
    if (v.variable) names.push(v.variable);
    if (v.high_variable) names.push(v.high_variable);
  }
  return names;
}

export function checkFilterOperation(op: FilterOperation): void {
  const usage = op.usage ?? 'filter';
  if (usage !== 'filter' && usage !== 'default') {
    throw new Error(`Invalid usage '${op.usage}' (expected filter or default).`);
  }
  const what = `${op.action} on '${op.infoobject ?? op.variable_name ?? op.key_figure ?? ''}'`;
  if (op.action === 'use_reusable_filter') {
    if (!op.filter_name) throw new Error('use_reusable_filter requires a filter_name.');
    return;
  }
  if (op.action === 'remove_reusable_filter') return;
  if (op.action === 'save_as_reusable_filter') {
    if (!op.filter_name) throw new Error('save_as_reusable_filter requires a filter_name.');
    if (!op.description) throw new Error('save_as_reusable_filter requires a description for the new filter.');
    return;
  }
  if (op.action === 'set_key_figure') {
    if (!op.key_figure) throw new Error('set_key_figure requires a key_figure.');
    if (usage === 'default') throw new Error('A key figure is restricted in the fixed filter only, not in the default values.');
    return;
  }
  if (op.action === 'remove') {
    if (!op.infoobject) throw new Error('remove requires an infoobject.');
    return;
  }
  if (op.action !== 'set_values' && op.action !== 'set_variable') {
    throw new Error(
      `Invalid action '${op.action}' (expected set_values, set_variable, set_key_figure, remove, ` +
      `use_reusable_filter, remove_reusable_filter, or save_as_reusable_filter).`
    );
  }
  if (op.action === 'set_variable' && !op.variable_name) throw new Error('set_variable requires a variable_name.');
  if (op.action === 'set_values') {
    if (!op.infoobject) throw new Error('set_values requires an infoobject.');
    const count = (op.values?.length ?? 0) + (op.variables?.length ?? 0) + (op.node_variable ? 1 : 0);
    if (count === 0) {
      throw new Error(`set_values on '${op.infoobject}' requires values, variables or a node_variable.`);
    }
  }
  if (op.infoobject?.toUpperCase() === KYF_FILTER) {
    throw new Error(`${what}: a key figure is restricted with set_key_figure.`);
  }
  if (op.node_variable && !op.hierarchy) {
    throw new Error(`${what}: node_variable requires the hierarchy it selects nodes of.`);
  }
  checkSelectionTokens(what, op, usage === 'default');
}

/** The rules the selection dialog of the modeling tools enforces on values and variables. */
function checkSelectionTokens(
  what: string,
  spec: { values?: FilterValue[]; variables?: FilterVariableRef[]; hierarchy?: string },
  defaultValues = false
): void {
  const checkOperator = (operator: string | undefined, where: string) => {
    if (operator === undefined) return;
    if (!(FILTER_OPERATORS as readonly string[]).includes(operator)) {
      throw new Error(`${what}: invalid operator '${operator}' on ${where} (expected ${FILTER_OPERATORS.join(', ')}).`);
    }
    if (operator === 'ContainsPattern' && defaultValues) {
      throw new Error(`${what}: a pattern cannot be a default value.`);
    }
  };
  for (const v of spec.values ?? []) {
    const isInterval = (v.high !== undefined && v.high !== '') || !!v.high_variable;
    if (!isInterval) checkOperator(v.operator, `value '${v.value}'`);
    if (spec.hierarchy && (v.operator || v.variable || v.high_variable)) {
      throw new Error(`${what}: a hierarchy node is restricted by its name only, without operator or variable bound.`);
    }
    if (v.offset !== undefined && !v.variable) throw new Error(`${what}: "offset" needs "variable" as the lower bound.`);
    if (v.high_offset !== undefined && !v.high_variable) throw new Error(`${what}: "high_offset" needs "high_variable".`);
  }
  for (const v of spec.variables ?? []) {
    if (!v.name) throw new Error(`${what}: each entry of "variables" requires a name.`);
    checkOperator(v.operator, `variable '${v.name}'`);
    if (v.operator === 'ContainsPattern') throw new Error(`${what}: a variable cannot be compared by pattern.`);
    if (v.exclude && v.operator && v.operator !== 'Equal') {
      throw new Error(`${what}: an excluded variable keeps the operator Equal.`);
    }
  }
}

/**
 * bw_update_query_filter — set or remove the restrictions of a query: the fixed
 * filter and the default values of a characteristic (single values with an
 * operator, intervals, exclusions, hierarchy nodes, variables with offset) and
 * the key figure of a query without a key figure structure. All operations are
 * applied in one read-modify-write save cycle (one PUT).
 */
export async function bwUpdateQueryFilter(
  client: BwClient,
  args: UpdateQueryFilterArgs
): Promise<string> {
  if (!Array.isArray(args.operations) || args.operations.length === 0) {
    throw new Error('operations must be a non-empty array.');
  }
  for (const op of args.operations) checkFilterOperation(op);
  const saveAs = args.operations.find((op) => op.action === 'save_as_reusable_filter');
  if (!saveAs) return applyQueryFilterOperations(client, args, args.operations);
  if (args.operations.length > 1) {
    throw new Error('save_as_reusable_filter stands alone: it creates a component, so no other operation goes into the same call.');
  }

  // The fixed filter becomes a component of its own; the query then uses that component in
  // place of the values, which is what makes a later change of the filter reach the query.
  const filterName = saveAs.filter_name!.trim().toUpperCase();
  const queryDoc = stripCheckMarkers(
    (await client.get(`/sap/bw/modeling/query/${bwSeg(args.query_name.toLowerCase())}/a`, queryAccept())).body,
  );
  const extract = extractFixedFilter(queryDoc);
  const { bwCreatePlanningFilter } = await import('./planning_filter_write.js');
  const created = JSON.parse(
    await bwCreatePlanningFilter(createClientFromEnv(), {
      filter_name: filterName,
      infoprovider: mainComponentProviderName(queryDoc),
      description: saveAs.description!,
      package: saveAs.package,
      transport: args.transport,
      content: { subComponents: extract.subComponents, selections: buildExtractedSelections(extract) },
    }),
  ) as { success: boolean; messages: string[] };
  const removeCreated = async (): Promise<boolean> => {
    const { bwDelete } = await import('./delete.js');
    return bwDelete(createClientFromEnv(), 'elem', filterName).then(() => true, () => false);
  };
  if (!created.success) {
    const removed = await removeCreated();
    throw new Error(
      `Reusable filter ${filterName} was not accepted: ${created.messages.join('; ')}` +
        (removed ? '' : ` It exists in that state; delete it before trying again.`),
    );
  }
  try {
    const result = JSON.parse(
      await applyQueryFilterOperations(client, args, [
        ...extract.selections.map((sel) => ({ action: 'remove' as const, infoobject: sel.infoObject })),
        { action: 'use_reusable_filter' as const, filter_name: filterName },
      ]),
    ) as { check_messages: string[] };
    return JSON.stringify({
      success: true,
      query_name: args.query_name.toUpperCase(),
      applied_operations: [
        `save the fixed filter as reusable filter ${filterName} (${extract.selections.map((sel) => sel.infoObject).join(', ')}) and use it in the query`,
      ],
      check_messages: result.check_messages,
    });
  } catch (err) {
    const removed = await removeCreated();
    throw new Error(
      `${(err as Error).message}\n` +
        (removed
          ? `Reusable filter ${filterName} was removed again; the query is as it was.`
          : `Reusable filter ${filterName} was created and could not be removed, most likely because the query was saved with it despite the errors. Read the query, correct it or take the filter out (remove_reusable_filter), then delete the filter if it is not wanted.`),
    );
  }
}

async function applyQueryFilterOperations(
  client: BwClient,
  args: UpdateQueryFilterArgs,
  ops: FilterOperation[],
): Promise<string> {
  // Resolve every referenced variable up front: the mutate callback is synchronous
  // but variable resolution needs HTTP GETs. Each distinct variable is fetched once.
  const resolvedVars = new Map<string, ResolvedVariable>();
  const resolve = async (name: string): Promise<ResolvedVariable> => {
    const key = name.toUpperCase();
    if (!resolvedVars.has(key)) resolvedVars.set(key, await resolveVariable(client, name));
    return resolvedVars.get(key)!;
  };
  for (const op of ops) {
    for (const name of variablesOfFilterOperation(op)) {
      const resolved = await resolve(name);
      const selectionType = variableSelectionType(resolved.subComponentXml);
      if (selectionType === 'nodes') {
        throw new Error(`Variable '${name.toUpperCase()}' is a hierarchy node variable; pass it as node_variable with its hierarchy.`);
      }
      const ref = op.variables?.find((v) => v.name.toUpperCase() === name.toUpperCase());
      if (ref?.exclude && selectionType === 'table') {
        throw new Error(`Variable '${name.toUpperCase()}' is a precalculated value set and cannot be excluded.`);
      }
    }
    if (op.node_variable) {
      const resolved = await resolve(op.node_variable);
      const name = op.node_variable.toUpperCase();
      if (variableSelectionType(resolved.subComponentXml) !== 'nodes') {
        throw new Error(`Variable '${name}' is not a hierarchy node variable; node_variable needs one.`);
      }
      if (op.infoobject && resolved.characteristic !== op.infoobject.toUpperCase()) {
        throw new Error(`Variable '${name}' is defined on '${resolved.characteristic}', not on '${op.infoobject.toUpperCase()}'.`);
      }
    }
  }
  const variableIds = new Map([...resolvedVars].map(([name, v]) => [name, v.componentId] as const));

  const reusableFilters = new Map<string, ReusableFilter>();
  for (const op of ops) {
    if (op.action !== 'use_reusable_filter') continue;
    const name = op.filter_name!.trim().toUpperCase();
    if (!reusableFilters.has(name)) reusableFilters.set(name, await readReusableFilter(client, name));
  }

  // Hierarchy nodes are checked the way a member restriction checks them.
  const nodeChecks = ops
    .filter((op) => op.hierarchy && (op.values ?? []).length > 0)
    .map((op) => ({
      action: 'add_key_figure',
      restrictions: [{ infoobject: op.infoobject!, hierarchy: op.hierarchy, values: op.values }],
    })) as unknown as KeyFigureOperation[];
  if (nodeChecks.length > 0) await checkHierarchyNodes(client, args.query_name, 'key_figures', nodeChecks);

  const summary: string[] = [];
  const mutate = (xml: string): string => {
    let doc = xml;
    const embed = (name: string): string => {
      const resolved = resolvedVars.get(name.toUpperCase())!;
      if (!hasSubComponentId(doc, resolved.componentId)) doc = insertSubComponent(doc, resolved.subComponentXml);
      for (const extra of resolved.extraSubComponents) {
        if (!hasSubComponentId(doc, extra.id)) doc = insertSubComponent(doc, extra.xml);
      }
      return resolved.componentId;
    };
    const selectionTypeOf = (name: string) => variableSelectionType(resolvedVars.get(name.toUpperCase())!.subComponentXml);
    for (const op of ops) {
      const usage: TokenUsage = op.usage === 'default' ? 'asStartValue' : 'asFilter';
      const list = usage === 'asFilter' ? 'filter' : 'default values';
      if (op.action === 'use_reusable_filter' || op.action === 'remove_reusable_filter') {
        const current = locateReusableFilter(doc);
        const released = current ? variableIdsIn(doc.slice(current.start, current.end)) : [];
        if (op.action === 'use_reusable_filter') {
          const filter = reusableFilters.get(op.filter_name!.trim().toUpperCase())!;
          const provider = mainComponentProviderName(doc);
          if (filter.provider.toUpperCase() !== provider.toUpperCase()) {
            throw new Error(
              `Reusable filter '${filter.name}' is defined on '${filter.provider}', the query on '${provider}'. ` +
              `A query uses a reusable filter of its own InfoProvider only.`
            );
          }
          doc = useReusableFilter(doc, filter);
          summary.push(`use reusable filter ${filter.name} (${filter.selections.map((s) => s.infoObject).join(', ') || 'no restriction'})`);
        } else {
          const keep = op.keep_restrictions !== false;
          const removed = removeReusableFilter(doc, keep);
          doc = removed.doc;
          summary.push(`remove reusable filter ${removed.name}${keep ? ', restrictions kept in the query' : ''}`);
        }
        doc = dropUnreferencedVariables(doc, released);
        continue;
      }
      if (op.action === 'set_key_figure') {
        const kyf = op.key_figure!.toUpperCase();
        if (findKeyFigureStructure(doc)) {
          throw new Error(
            `The query has a key figure structure; a key figure in the filter is possible only without one. ` +
            `Restrict the members of the structure instead.`
          );
        }
        const existing = findKeyFigureFilter(doc);
        const selection = buildKeyFigureFilter(
          existing?.full.match(/^<Qry:selections\b[^>]*?\bid="([^"]+)"/)?.[1] ?? allocateVirtualId(doc),
          kyf,
          op.description ?? kyf
        );
        doc = existing
          ? doc.slice(0, existing.start) + selection + doc.slice(existing.end)
          : insertIntoFilter(doc, selection, 'key figure filter insertion');
        summary.push(`set key figure ${kyf} in the filter`);
        continue;
      }
      if (op.action === 'remove' && op.infoobject!.toUpperCase() === KYF_FILTER) {
        const existing = findKeyFigureFilter(doc);
        if (!existing) throw new Error('The filter has no key figure restriction.');
        doc = doc.slice(0, existing.start) + doc.slice(existing.end);
        summary.push('remove key figure from the filter');
        continue;
      }

      const iobj = (op.infoobject ?? resolvedVars.get(op.variable_name!.toUpperCase())!.characteristic).toUpperCase();
      const before = filterSelectionsOf(doc, iobj);
      const replaced = [before.axis?.full ?? '', before.fixed?.full ?? '']
        .flatMap((s) => s.match(TOKEN_RE) ?? [])
        .filter((t) => tokenUsageOf(t) === usage);

      if (op.action === 'remove') {
        doc = applyFilterTokens(doc, iobj, usage, null);
        summary.push(`remove ${list} on ${iobj}`);
      } else {
        const tokens: string[] = [];
        for (const v of op.values ?? []) {
          if (v.variable) embed(v.variable);
          if (v.high_variable) embed(v.high_variable);
          tokens.push(
            op.hierarchy
              ? buildNodeToken(v, op.hierarchy).replace('usageType="asFilter"', `usageType="${usage}"`)
              : buildFilterToken(v, usage, variableIds)
          );
        }
        if (op.variable_name) {
          tokens.push(buildVariableToken(embed(op.variable_name), usage, {}, selectionTypeOf(op.variable_name)));
        }
        for (const v of op.variables ?? []) {
          tokens.push(buildVariableToken(embed(v.name), usage, v, selectionTypeOf(v.name)));
        }
        if (op.node_variable) {
          tokens.push(
            buildNodeVariableToken(embed(op.node_variable), op.hierarchy!).replace('usageType="asFilter"', `usageType="${usage}"`)
          );
        }
        doc = applyFilterTokens(doc, iobj, usage, tokens.join('\n  '));
        if (op.hierarchy) doc = assignFilterHierarchy(doc, iobj, op.hierarchy);
        const parts = [
          (op.values?.length ?? 0) > 0 ? `${op.values!.length} value(s)` : '',
          ...[op.variable_name, ...(op.variables ?? []).map((v) => v.name), op.node_variable]
            .filter((n): n is string => !!n)
            .map((n) => `variable ${n.toUpperCase()}`),
        ].filter(Boolean);
        summary.push(`set ${parts.join(', ')} on ${iobj}${usage === 'asStartValue' ? ' as default' : ''}`);
      }
      doc = dropUnreferencedVariables(doc, replaced.flatMap(variableIdsIn));
    }
    return doc;
  };

  const { messages } = await withQueryDocument(client, args.query_name, mutate, args.transport);
  return JSON.stringify({
    success: true,
    query_name: args.query_name.toUpperCase(),
    applied_operations: summary,
    check_messages: messages,
  });
}

// ── Key figures ──────────────────────────────────────────────────────────────

export interface KeyFigureRestriction {
  infoobject: string;
  values?: FilterValue[];
  /** Variables restricting the characteristic, next to or instead of values. */
  variables?: FilterVariableRef[];
  /** Hierarchy the values are nodes of; also the hierarchy of node_variable. */
  hierarchy?: string;
  /** Hierarchy node variable restricting the characteristic (requires hierarchy). */
  node_variable?: string;
  /** Hierarchy version the nodes are read in; blank (the default) is the version the query runs with. */
  hierarchy_version?: string;
  /** Key date the hierarchy is read on (YYYYMMDD or YYYY-MM-DD); blank (the default) is the key date of the query. */
  hierarchy_date?: string;
  /** Constant selection on this characteristic only: the restriction ignores the filter and drill-down on it. */
  constant_selection?: boolean;
}

export interface ExceptionAggregation {
  type: string;
  reference_characteristic?: string;
  /** Several reference characteristics (at most five); takes precedence over reference_characteristic. */
  reference_characteristics?: string[];
  exclude?: boolean;
}

/**
 * Fixed values of the aggregation domain (RSAGGREXC), identical on a classic release and on
 * BW/4HANA. The modeling API stores an unknown literal as standard aggregation and still
 * reports the object as consistent, so anything outside this list is refused up front.
 */
export const EXCEPTION_AGGREGATION_TYPES = [
  'SUM', 'MAX', 'MIN', 'AVG', 'AV0', 'AV1', 'AV2', 'CNT', 'CN0',
  'FIR', 'LAS', 'NO1', 'NO2', 'NOP', 'STD', 'VAR',
] as const;

const MAX_REFERENCE_CHARACTERISTICS = 5;

export interface MemberProperties {
  /** Number of decimal places (0-9). */
  decimals?: number;
  /** Visibility; false restores the empty default element. */
  hidden?: 'hide' | 'showAlways' | 'showNever' | false;
  /** +/- sign inversion. */
  sign_inversion?: boolean;
  /** Exception aggregation, or false to reset it to the empty default. */
  exception_aggregation?: ExceptionAggregation | false;
  /** New description text (written with default="false"). */
  description?: string;
  /**
   * Input readiness — the property that makes a member writable in a planning
   * query. "inputReady" turns input on, "not" turns it explicitly off, false
   * restores the server default (also not input-ready). The lock flag is not
   * settable and must not be: the backend derives it from this setting.
   */
  input_mode?: 'inputReady' | 'not' | false;
  /** Disaggregation of an entered value, or false to restore the default. */
  disaggregation?: 'copy' | 'no' | 'absolute' | 'delta' | false;
  /**
   * Member whose values give the distribution weights of "absolute" and "delta", by member
   * id or description; the member itself for a distribution by its own values. Without it the
   * value is distributed equally. Resolved against the document in the same save batch.
   */
  disaggregation_reference?: string;
  /**
   * Another member of the structure whose data decides which records are created by the
   * disaggregation, by member id or description.
   */
  disaggregation_data_extension?: string;
  /** Highlight the member's values. */
  emphasize?: boolean;
  /** Whether a member with child members starts expanded. */
  node_expanded?: boolean;
  /** Technical name of the member (unique in the query), or false to remove it. */
  technical_name?: string | false;
  /**
   * Formula members of a query in symmetrical calculation mode: priority of the formula (0-999).
   * The mode is not a switch: the backend derives it from a formula that carries an inverse
   * formula on itself and ignores the attribute it is sent.
   */
  calculation_priority?: number;
  /** Constant selection on the member itself (not on its individual restrictions). */
  constant_selection?: boolean;
  /** Scaling as a power of ten (0-9, 3 = thousands), or false to restore the default. */
  scaling?: number | false;
  /** Result and single value calculation, or false to restore the default. */
  calculation?: MemberCalculation | false;
  /** Currency translation of the member, or false to remove it. */
  currency_conversion?: MemberConversion | false;
  /** Unit conversion of the member, or false to remove it. */
  unit_conversion?: MemberConversion | false;
  /**
   * Formula members only: which formula applies in a cell where this one meets a formula
   * of the other structure — this one, the other one, or the default order ("none").
   */
  formula_collision?: (typeof FORMULA_COLLISIONS)[number];
}

export const FORMULA_COLLISIONS = ['none', 'this', 'other'] as const;

export interface MemberCalculation {
  /** "Calculate results as" — one of RESULT_AS_VALUES. */
  result_as?: string;
  /** "Calculate single values as" — one of SINGLE_VALUES_AS_VALUES. */
  single_values_as?: string;
  /** Use the calculated single values for the result calculation (stored inverted as the "no subtotal" flag). */
  apply_to_result?: boolean;
  /** Show the values cumulated. */
  cumulation?: boolean;
  /** Direction of cumulation and of single value calculations — one of AGGR_DIRECTIONS. */
  aggr_direction?: string;
}

export const AGGR_DIRECTIONS = ['blank', 'alongRows', 'alongColumns'] as const;

/**
 * Literals of the query model for "calculate results as" (STRMEM_LAGGR, domain RRLAGGR).
 * "mininum" is the model's own spelling. The backend stores a literal it does not know
 * as the default and reports success, so nothing outside this list is sent.
 */
export const RESULT_AS_VALUES = [
  'blank', 'summation', 'maximum', 'mininum', 'detValuesCounter', 'detValuesCounterNonEmpty',
  'average', 'averageNonEmpty', 'standardDeviation', 'variance', 'hide', 'firstValue',
  'lastValue', 'summationRoundedValues',
] as const;

/**
 * Literals of the query model for "calculate single values as" (STRMEM_PLEVEL). The
 * backend stores "movingAverageNonEmpty" correctly but reports it as "movingAverage"
 * when the query is read, so the two cannot be told apart from the document.
 */
export const SINGLE_VALUES_AS_VALUES = [
  'blank', 'minimum', 'maximum', 'detValuesCounter', 'detValuesCounterNonEmpty', 'movingAverage',
  'movingAverageNonEmpty', 'normalizeNGLR', 'normalizeOverall', 'normalizeUnrestOverall',
  'rankNumber', 'olympicRankNumber', 'hide',
] as const;

const MEMBER_PROPERTY_KEYS = [
  'decimals', 'hidden', 'sign_inversion', 'exception_aggregation', 'description', 'input_mode',
  'disaggregation', 'disaggregation_reference', 'constant_selection', 'scaling', 'calculation',
  'currency_conversion', 'unit_conversion', 'formula_collision', 'disaggregation_data_extension',
  'emphasize', 'node_expanded', 'technical_name', 'calculation_priority',
];
const CALCULATION_KEYS = ['result_as', 'single_values_as', 'apply_to_result', 'cumulation', 'aggr_direction'];

/**
 * Build the Qry:calculation element. Fields not given keep the member's current value,
 * so a call that only sets result_as does not reset a single value calculation. The
 * element is written complete, the way the modeling tools write it.
 */
function calculationEl(memberXml: string, calc: MemberCalculation | false): string {
  if (calc === false) return '<Qry:calculation default="true"/>';
  const unknown = Object.keys(calc).filter((k) => !CALCULATION_KEYS.includes(k));
  if (unknown.length > 0) {
    throw new Error(`Unknown calculation field(s): ${unknown.join(', ')}. Known: ${CALCULATION_KEYS.join(', ')}.`);
  }
  if (calc.result_as !== undefined && !(RESULT_AS_VALUES as readonly string[]).includes(calc.result_as)) {
    throw new Error(`calculation.result_as must be one of ${RESULT_AS_VALUES.join(', ')}.`);
  }
  if (calc.single_values_as !== undefined && !(SINGLE_VALUES_AS_VALUES as readonly string[]).includes(calc.single_values_as)) {
    throw new Error(`calculation.single_values_as must be one of ${SINGLE_VALUES_AS_VALUES.join(', ')}.`);
  }

  const own = memberXml.slice(0, memberOwnContentEnd(memberXml));
  const current = own.match(/<Qry:calculation\b[^>]*?(\/>|>[\s\S]*?<\/Qry:calculation>)/)?.[0] ?? '';
  const explicit = current !== '' && !/\bdefault="true"/.test(current.match(/^<Qry:calculation\b[^>]*>/)![0]);
  const attr = (name: string) => (explicit ? current.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] : undefined);
  const child = (name: string) =>
    explicit ? current.match(new RegExp(`<Qry:${name}>([^<]*)</Qry:${name}>`))?.[1] === 'true' : undefined;
  if (calc.aggr_direction !== undefined && !(AGGR_DIRECTIONS as readonly string[]).includes(calc.aggr_direction)) {
    throw new Error(`calculation.aggr_direction must be one of ${AGGR_DIRECTIONS.join(', ')}.`);
  }
  const currentDirection = explicit ? current.match(/<Qry:aggrDirection>([^<]*)<\/Qry:aggrDirection>/)?.[1] : undefined;
  const direction = calc.aggr_direction ?? currentDirection;
  const aggrDirection = direction === undefined ? '' : `<Qry:aggrDirection>${direction}</Qry:aggrDirection>`;

  const singleValuesAs = calc.single_values_as ?? attr('singleValuesAs') ?? 'blank';
  const resultAs = calc.result_as ?? attr('resultAs') ?? 'blank';
  const applyToResult = calc.apply_to_result ?? child('applyToResult') ?? false;
  const cumulation = calc.cumulation ?? child('cumulation') ?? false;
  return (
    `<Qry:calculation default="false" singleValuesAs="${singleValuesAs}" resultAs="${resultAs}">` +
    `<Qry:cumulation>${cumulation}</Qry:cumulation>` +
    `<Qry:applyToResult>${applyToResult}</Qry:applyToResult>${aggrDirection}</Qry:calculation>`
  );
}

/** Recursive formula node; validated structurally at render time. */
export type FormulaNode = Record<string, unknown>;

export interface KeyFigureOperation {
  action:
    | 'add_key_figure'
    | 'add_ckf'
    | 'add_rkf'
    | 'add_formula'
    | 'add_selection'
    | 'add_structure'
    | 'remove_member'
    | 'set_member_properties'
    | 'set_member_restrictions'
    | 'switch_hierarchy'
    | 'duplicate_member'
    | 'set_structure_properties';
  /** set_structure_properties: "Standard" or "SwitchableViaVariable". */
  visibility?: string;
  /** set_structure_properties: whether zero suppression of the query applies to the structure. */
  suppress_zeros?: boolean;
  /** set_structure_properties: technical name of the structure. */
  technical_name?: string;
  /** Hierarchy whose node restrictions are moved (switch_hierarchy). */
  from_hierarchy?: string;
  /** Hierarchy the node restrictions are moved to (switch_hierarchy). */
  to_hierarchy?: string;
  /** Node renames applied while switching, old node name to new node name (switch_hierarchy). */
  node_map?: Record<string, string>;
  /** Hierarchy version of the switched restrictions (switch_hierarchy); omitted keeps the one they have. */
  hierarchy_version?: string;
  /** Key date of the switched restrictions (switch_hierarchy); omitted keeps the one they have. */
  hierarchy_date?: string;
  /** Basic key figure InfoObject name (add_key_figure). */
  infoobject?: string;
  /** Reusable CKF/RKF technical name (add_ckf / add_rkf; also a matcher for remove_member / set_member_properties). */
  component_name?: string;
  /** Member description; defaults to the key figure / component name on add, matches on remove_member / set_member_properties; required for add_formula. */
  description?: string;
  /** Member id; matches directly (takes precedence over description/component_name) on remove_member / set_member_properties. */
  member_id?: string;
  /** Optional local restrictions applied to the member as additional groups. */
  restrictions?: KeyFigureRestriction[];
  /** Formula tree (required for add_formula). */
  formula?: FormulaNode;
  /** Exception aggregation for the member (add_* actions). */
  exception_aggregation?: ExceptionAggregation | false;
  /** Member display and planning properties (all add actions and set_member_properties). */
  properties?: MemberProperties;
  /**
   * Nest the member under this one, by member id or description. On an add action
   * the new member is created as a child; on set_member_properties an existing
   * member is moved there. Empty string moves a member back to the top level.
   */
  parent?: string;
  /**
   * Position among the siblings (0-based). Appends when omitted. On add_structure the
   * position among the characteristics and structures of the target container.
   */
  position?: number;
  /** Inverse formula, on add_formula and set_member_properties. */
  inverse?: InverseFormula;
}

export interface InverseFormula {
  /** Member an entered value is written back to, by member id or description. */
  target: string;
  /**
   * How the written-back value is derived. Defaults to a reference to the formula
   * member itself, which is the form the modeling tools produce.
   */
  formula?: FormulaNode;
  /** Description of the inverse formula member; a generic one is used when omitted. */
  description?: string;
}

export interface UpdateQueryKeyFiguresArgs {
  query_name: string;
  structure_target?: 'rows' | 'columns';
  /** Which structure the member operations address. Defaults to the key figure structure. */
  structure?: StructureKind;
  operations: KeyFigureOperation[];
  transport?: string;
}

const nodeToValue = (infoObject: string): string => `<Qry:toValue internalValue="${escapeXml(infoObject)}">
        <Qry:type>InfoObject</Qry:type>
        <Qry:value>${escapeXml(infoObject)}</Qry:value>
      </Qry:toValue>`;

/** Version and key date a hierarchy restriction reads its hierarchy in. */
export interface HierarchyRef {
  version?: string;
  /** YYYYMMDD. */
  date?: string;
}

/** A key date as the query stores it (YYYYMMDD); undefined when none is given. */
export function normalizeHierarchyDate(date: string | undefined, what = 'hierarchy_date'): string | undefined {
  if (date === undefined || date === '') return undefined;
  const compact = date.trim().replace(/-/g, '');
  const m = compact.match(/^(\d{4})(\d{2})(\d{2})$/);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : undefined;
  if (!m || !d || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
    throw new Error(`${what} '${date}' is not a date; expected YYYYMMDD or YYYY-MM-DD.`);
  }
  return compact;
}

/** The version and key date attributes of a node token; blank where none is given. */
function hierarchyRefAttrs(ref: HierarchyRef = {}): { date: string; version: string } {
  return {
    date: ref.date
      ? `hierarchyDateTo="${ref.date}" hierarchyDateToFlag="Value"`
      : 'hierarchyDateTo="00000000" hierarchyDateToFlag="Blank"',
    version: ref.version
      ? `hierarchyVersion="${escapeXml(ref.version)}" hierarchyVersionFlag="Value"`
      : 'hierarchyVersion="" hierarchyVersionFlag="Blank"',
  };
}

/**
 * Build a token restricting a structure member to a hierarchy node. Without version
 * and key date the hierarchy is read in the version and on the date the query runs
 * with. A text node names 0HIER_NODE in toValue. A characteristic value in the tree
 * carries its internal key; with the nodes below it, it names its InfoObject in
 * toValue, and without a toValue it stands for the value alone.
 */
export function buildNodeToken(v: FilterValue, hierarchy: string, ref: HierarchyRef = {}): string {
  const node = v.value ?? '';
  if (v.high !== undefined && v.high !== '') {
    throw new Error(`Hierarchy node '${v.value}' cannot carry a high value: a node restriction is never an interval.`);
  }
  if (v.exclude) {
    throw new Error(`Hierarchy node '${v.value}': excluding a node is not supported.`);
  }
  const fromDescAttr = v.description !== undefined ? ` fromValueDesc="${escapeXml(v.description)}"` : '';
  const toInfoObject = v.value_node ? v.node_infoobject : TEXT_NODE;
  const toValue = toInfoObject ? `\n      ${nodeToValue(toInfoObject)}` : '';
  const attrs = hierarchyRefAttrs(ref);
  return `<Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter" selectionType="nodes"${fromDescAttr} ${attrs.date} hierarchyName="${escapeXml(hierarchy)}" hierarchyNameFlag="Value" ${attrs.version} operator="Equal">
      <Qry:fromValue internalValue="${escapeXml(v.internal_value ?? node)}">
        <Qry:type>Value</Qry:type>
        <Qry:value>${escapeXml(node)}</Qry:value>
      </Qry:fromValue>${toValue}
    </Qry:tokens>`;
}

/** Build a token restricting a structure member by a hierarchy node variable. */
export function buildNodeVariableToken(componentId: string, hierarchy: string, ref: HierarchyRef = {}): string {
  const h = escapeXml(hierarchy);
  const version = ref.version
    ? `<Qry:type>Value</Qry:type>\n          <Qry:value>${escapeXml(ref.version)}</Qry:value>`
    : '<Qry:type>Blank</Qry:type>';
  const dateTo = ref.date
    ? `<Qry:type>Value</Qry:type>\n          <Qry:value>${ref.date}</Qry:value>`
    : '<Qry:type>Blank</Qry:type>\n          <Qry:value>00000000</Qry:value>';
  return `<Qry:tokens xsi:type="Qry:SelectionVariable" usageType="asFilter" selectionType="nodes" hierarchyName="${h}" variable="${componentId}">
      <Qry:hierarchyReference>
        <Qry:name>
          <Qry:type>Value</Qry:type>
          <Qry:value>${h}</Qry:value>
        </Qry:name>
        <Qry:version>
          ${version}
        </Qry:version>
        <Qry:dateTo>
          ${dateTo}
        </Qry:dateTo>
        <Qry:expandToLevel/>
        <Qry:positionOfChildNodes/>
        <Qry:valuesOfPostableNodes/>
        <Qry:suppressNodes/>
        <Qry:sorting/>
      </Qry:hierarchyReference>
    </Qry:tokens>`;
}

/** Check a restriction's shape; returns true when it removes the group (nothing to restrict to). */
function checkRestriction(r: KeyFigureRestriction, allowEmpty: boolean): boolean {
  if (!r.infoobject) throw new Error('Each restriction requires an infoobject.');
  if (r.infoobject.toUpperCase() === '1KYFNM') {
    throw new Error('A restriction cannot target 1KYFNM: the key figure of a member is not a characteristic restriction.');
  }
  const hasValues = Array.isArray(r.values) && r.values.length > 0;
  const hasVariables = Array.isArray(r.variables) && r.variables.length > 0;
  if (r.node_variable && !r.hierarchy) {
    throw new Error(`Restriction on '${r.infoobject}': node_variable requires the hierarchy it selects nodes of.`);
  }
  if ((r.hierarchy_version || r.hierarchy_date) && !r.hierarchy) {
    throw new Error(`Restriction on '${r.infoobject}': hierarchy_version and hierarchy_date require a hierarchy.`);
  }
  r.hierarchy_date = normalizeHierarchyDate(r.hierarchy_date, `Restriction on '${r.infoobject}': hierarchy_date`);
  if (!hasValues && !hasVariables && !r.node_variable) {
    if (allowEmpty) return true;
    throw new Error(`Restriction on '${r.infoobject}' requires values, variables or a node_variable.`);
  }
  checkSelectionTokens(`Restriction on '${r.infoobject}'`, r);
  return false;
}

/** The variables of a set of restrictions, resolved: component ids, token types and definitions to embed. */
export interface RestrictionVariables {
  ids: Map<string, string>;
  selectionTypes: Map<string, string>;
  definitions: ResolvedVariable[];
}

export const NO_RESTRICTION_VARIABLES: RestrictionVariables = { ids: new Map(), selectionTypes: new Map(), definitions: [] };

/**
 * Resolve every variable the restrictions name. A node variable must be one and sit on
 * the restricted characteristic; a variable among the values must not be a node variable.
 */
export async function resolveRestrictionVariables(
  client: BwClient,
  restrictions: KeyFigureRestriction[]
): Promise<RestrictionVariables> {
  const out: RestrictionVariables = { ids: new Map(), selectionTypes: new Map(), definitions: [] };
  const resolved = new Map<string, ResolvedVariable>();
  const resolve = async (raw: string): Promise<ResolvedVariable> => {
    const name = raw.toUpperCase();
    let v = resolved.get(name);
    if (!v) {
      v = await resolveVariable(client, name);
      resolved.set(name, v);
      out.ids.set(name, v.componentId);
      out.selectionTypes.set(name, variableSelectionType(v.subComponentXml));
      out.definitions.push(v);
    }
    return v;
  };
  for (const r of restrictions) {
    const iobj = r.infoobject.toUpperCase();
    if (r.node_variable) {
      const name = r.node_variable.toUpperCase();
      const v = await resolve(name);
      if (out.selectionTypes.get(name) !== 'nodes') {
        throw new Error(`Variable '${name}' is not a hierarchy node variable; node_variable needs one.`);
      }
      if (v.characteristic !== iobj) {
        throw new Error(`Variable '${name}' is defined on '${v.characteristic}', not on '${iobj}'.`);
      }
    }
    const refs = [
      ...(r.variables ?? []).map((ref) => ({ name: ref.name, exclude: ref.exclude })),
      ...(r.values ?? []).flatMap((v) => [v.variable, v.high_variable]).filter((n): n is string => !!n).map((n) => ({ name: n, exclude: false })),
    ];
    for (const ref of refs) {
      const name = ref.name.toUpperCase();
      await resolve(name);
      const selectionType = out.selectionTypes.get(name);
      if (selectionType === 'nodes') {
        throw new Error(`Variable '${name}' is a hierarchy node variable; pass it as node_variable with its hierarchy.`);
      }
      if (ref.exclude && selectionType === 'table') {
        throw new Error(`Variable '${name}' is a precalculated value set and cannot be excluded.`);
      }
    }
  }
  return out;
}

/** Embed the definitions of resolved variables that the document does not hold yet. */
export function embedVariableDefinitions(doc: string, definitions: ResolvedVariable[]): string {
  for (const v of definitions) {
    if (!hasSubComponentId(doc, v.componentId)) doc = insertSubComponent(doc, v.subComponentXml);
    for (const extra of v.extraSubComponents) {
      if (!hasSubComponentId(doc, extra.id)) doc = insertSubComponent(doc, extra.xml);
    }
  }
  return doc;
}

/** Build the restriction group for one characteristic from its values and resolved variables. */
function buildRestrictionGroup(r: KeyFigureRestriction, variables: RestrictionVariables): string {
  const iobj = r.infoobject.toUpperCase();
  const idOf = (raw: string): string => {
    const id = variables.ids.get(raw.toUpperCase());
    if (!id) throw new Error(`Variable '${raw.toUpperCase()}' was not resolved.`);
    return id;
  };
  const tokens = (r.values ?? []).map((v) =>
    r.hierarchy ? buildNodeToken(v, r.hierarchy, refOf(r)) : buildFilterToken(v, 'asFilter', variables.ids)
  );
  for (const ref of r.variables ?? []) {
    tokens.push(buildVariableToken(idOf(ref.name), 'asFilter', ref, variables.selectionTypes.get(ref.name.toUpperCase())));
  }
  if (r.node_variable) tokens.push(buildNodeVariableToken(idOf(r.node_variable), r.hierarchy!, refOf(r)));
  const constant = r.constant_selection ? ' constantSelection="true"' : '';
  return `<Qry:groups infoObject="${iobj}"${constant}>
    ${tokens.join('\n    ')}
  </Qry:groups>`;
}

/** Build the additional restriction groups (one per characteristic) for a member. */
/** Version and key date of a restriction's hierarchy. */
function refOf(r: { hierarchy_version?: string; hierarchy_date?: string }): HierarchyRef {
  return { version: r.hierarchy_version || undefined, date: normalizeHierarchyDate(r.hierarchy_date) };
}

export function buildRestrictionGroups(
  restrictions: KeyFigureRestriction[] | undefined,
  variables: RestrictionVariables = NO_RESTRICTION_VARIABLES
): string {
  if (!restrictions || restrictions.length === 0) return '';
  return restrictions
    .map((r) => {
      checkRestriction(r, false);
      return `  ${buildRestrictionGroup(r, variables)}\n`;
    })
    .join('');
}

const GROUPS_RE = /<Qry:groups\b[^>]*?(\/>|>[\s\S]*?<\/Qry:groups>)/g;

/**
 * Replace the restriction group of one characteristic in a member, or add it after
 * the member's last group. groupXml empty removes the group. Scoped to the member's
 * own content, so a child member's restriction on the same characteristic stays.
 */
export function setMemberRestrictionGroup(memberXml: string, iobj: string, groupXml: string): string {
  const ownEnd = memberOwnContentEnd(memberXml);
  let own = memberXml.slice(0, ownEnd);
  const rest = memberXml.slice(ownEnd);
  own = own.replace(GROUPS_RE, (full) => {
    const openTag = full.match(/^<Qry:groups\b[^>]*?\/?>/)?.[0] ?? full;
    return openTag.includes(`infoObject="${iobj}"`) ? '' : full;
  });
  // Drop the blank line a removed group leaves behind.
  own = own.replace(/\n[ \t]*\n/g, '\n');
  if (!groupXml) return own + rest;
  let lastGroupEnd = -1;
  for (const m of own.matchAll(GROUPS_RE)) lastGroupEnd = m.index! + m[0].length;
  const at = lastGroupEnd >= 0 ? lastGroupEnd : own.length;
  return own.slice(0, at) + '\n  ' + groupXml + own.slice(at) + rest;
}

/** Characteristics a structure's members are restricted on, 1KYFNM aside. */
function restrictedCharacteristics(structureXml: string): Set<string> {
  const out = new Set<string>();
  for (const m of structureXml.matchAll(/<Qry:groups\b[^>]*?\binfoObject="([^"]+)"/g)) {
    if (m[1] !== '1KYFNM') out.add(m[1]);
  }
  return out;
}

/** A text node, a characteristic value with the nodes below it, or a characteristic value alone. */
export type HierarchyNodeKind = 'text' | 'subtree' | 'value';

const NODE_KIND_LABEL = {
  text: 'text node',
  subtree: 'characteristic value with its subtree',
  value: 'characteristic value',
} as const;

/** One node of a hierarchy as the query editor reads it. */
export interface QueryHierarchyNode {
  /** External name: the node name of a text node, the external key of a value. */
  name: string;
  /** Internal key; equal to the name for a text node. */
  internal: string;
  text: string;
  textNode: boolean;
  kind: HierarchyNodeKind;
  /** InfoObject of the node; empty for a value of the characteristic itself without nodes below. */
  infoObject: string;
}

/** Nodes by external name and by internal key; a text node wins over a value of the same name. */
export type QueryHierarchyIndex = Map<string, QueryHierarchyNode>;

/**
 * Parse the answer of /sap/bw/modeling/comp/hierarchy; undefined when the hierarchy does not exist.
 * A characteristic value with nodes below it is served twice: as the node with its InfoObject and
 * node="true", and as the first leaf below, which is the value alone.
 */
export function parseQueryHierarchy(xml: string): QueryHierarchyIndex | undefined {
  if (!/<hierarchy\b[^>]*\bname="/.test(xml)) return undefined;
  const values: QueryHierarchyNode[] = [];
  const subtrees: QueryHierarchyNode[] = [];
  const texts: QueryHierarchyNode[] = [];
  for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
    const attr = (n: string) => unescapeXml(m[1].match(new RegExp(`\\b${n}="([^"]*)"`))?.[1] ?? '');
    const iobj = attr('iobj');
    if (iobj.startsWith('1HIER_REST')) continue;
    const kind: HierarchyNodeKind = iobj === TEXT_NODE ? 'text' : iobj && attr('node') === 'true' ? 'subtree' : 'value';
    const node: QueryHierarchyNode = {
      name: attr('ext'), internal: attr('int'), text: attr('txt'), textNode: kind === 'text', kind, infoObject: iobj,
    };
    if (!node.name && !node.internal) continue;
    ({ text: texts, subtree: subtrees, value: values })[kind].push(node);
  }
  const index: QueryHierarchyIndex = new Map();
  for (const n of [...subtrees, ...values]) {
    index.set(n.internal, n);
    index.set(n.name, n);
  }
  for (const n of texts) index.set(n.name, n);
  // Per kind as well, under the key without leading zeros: a hierarchy can hold a text node and
  // a characteristic value of the same name, and a value answers to its external key (as shown)
  // and its internal one (zero-padded) alike.
  for (const n of [...values, ...subtrees, ...texts]) {
    for (const k of [n.name, n.internal]) index.set(kindKey(n.kind, k), n);
  }
  return index;
}

const kindKey = (kind: HierarchyNodeKind, name: string): string => `${kind}:${name.replace(/^0+(?=.)/, '')}`;

/** The nodes a name stands for in a hierarchy, one per kind at most. */
export function hierarchyNodesNamed(
  index: QueryHierarchyIndex,
  name: string
): Partial<Record<HierarchyNodeKind, QueryHierarchyNode>> {
  const named: Partial<Record<HierarchyNodeKind, QueryHierarchyNode>> = {};
  for (const kind of ['text', 'subtree', 'value'] as const) {
    const node = index.get(kindKey(kind, name));
    if (node) named[kind] = node;
  }
  return named;
}

/** The InfoObject a node restriction names in toValue; undefined for a value alone. */
function toValueInfoObject(node: QueryHierarchyNode, characteristic: string): string | undefined {
  if (node.kind !== 'value') return node.infoObject;
  return node.infoObject && node.infoObject.toUpperCase() !== characteristic.toUpperCase() ? node.infoObject : undefined;
}

/** What a node becomes in a hierarchy that does not have its name as the same kind. */
const KIND_FALLBACK: Record<HierarchyNodeKind, HierarchyNodeKind[]> = {
  text: ['text', 'subtree', 'value'],
  subtree: ['subtree', 'value', 'text'],
  value: ['value', 'subtree', 'text'],
};

/** Read a hierarchy the way the query editor does: in the context of the query's provider. */
async function readQueryHierarchy(
  client: BwClient,
  characteristic: string,
  hierarchy: string,
  provider: string,
  ref: HierarchyRef = {}
): Promise<QueryHierarchyIndex | undefined> {
  const { body } = await client.rawGet(
    `/sap/bw/modeling/comp/hierarchy?characteristic=${encodeURIComponent(characteristic)}` +
      `&hierarchy=${encodeURIComponent(hierarchy.toUpperCase())}&date=${ref.date ?? '99991231'}` +
      (ref.version ? `&version=${encodeURIComponent(ref.version)}` : '') +
      `&iprov=${encodeURIComponent(provider)}&restnodes=false&members=true&maxlevels=99`,
    {}
  );
  return parseQueryHierarchy(body);
}

/** Target nodes of a hierarchy switch, per characteristic; null when the hierarchy could not be read. */
export type SwitchTargetLookup = (characteristic: string) => QueryHierarchyIndex | null | undefined;

/**
 * Move node restrictions from one hierarchy to another in a piece of a structure:
 * fixed nodes and node variables alike. A node listed in nodeMap is renamed. When
 * the target hierarchy is known for the characteristic, each node takes its internal
 * key, text and node kind from there — a node can be a text node in one hierarchy
 * and a value in another. Otherwise a renamed node keeps no text, since the stored
 * one describes the old node. A node that changes its kind because the target does not
 * have the name as the same kind is listed in kindChanges. A version or key date in
 * ref replaces the one the switched restrictions have. Returns the rewritten XML and the
 * number of tokens changed.
 */
export interface NodeKindChange {
  characteristic: string;
  node: string;
  from: (typeof NODE_KIND_LABEL)[HierarchyNodeKind];
  to: (typeof NODE_KIND_LABEL)[HierarchyNodeKind];
}

export function switchHierarchyInXml(
  xml: string,
  fromHierarchy: string,
  toHierarchy: string,
  nodeMap: Record<string, string> = {},
  targets?: SwitchTargetLookup,
  ref: HierarchyRef = {}
): { xml: string; count: number; kindChanges: NodeKindChange[] } {
  const kindChanges: NodeKindChange[] = [];
  const fromEsc = escapeXml(fromHierarchy);
  const toEsc = escapeXml(toHierarchy);
  const groups = [...xml.matchAll(GROUPS_RE)].map((g) => ({
    start: g.index!,
    end: g.index! + g[0].length,
    cha: g[0].match(/^<Qry:groups\b[^>]*?\binfoObject="([^"]+)"/)?.[1],
  }));
  let count = 0;
  const out = xml.replace(/<Qry:tokens\b[^>]*?(\/>|>[\s\S]*?<\/Qry:tokens>)/g, (full, _end, offset: number) => {
    const openTag = full.match(/^<Qry:tokens\b[^>]*?\/?>/)?.[0] ?? full;
    if (!openTag.includes('selectionType="nodes"') || !openTag.includes(`hierarchyName="${fromEsc}"`)) return full;
    count++;
    let newOpen = openTag.replace(`hierarchyName="${fromEsc}"`, `hierarchyName="${toEsc}"`);
    let body = full.slice(openTag.length);
    if (ref.date || ref.version) {
      const attrs = hierarchyRefAttrs(ref);
      if (ref.date) newOpen = newOpen.replace(/hierarchyDateTo="[^"]*" hierarchyDateToFlag="[^"]*"/, attrs.date);
      if (ref.version) newOpen = newOpen.replace(/hierarchyVersion="[^"]*" hierarchyVersionFlag="[^"]*"/, attrs.version);
      if (ref.version) {
        body = body.replace(/<Qry:version>[\s\S]*?<\/Qry:version>|<Qry:version\/>/,
          `<Qry:version>\n          <Qry:type>Value</Qry:type>\n          <Qry:value>${escapeXml(ref.version)}</Qry:value>\n        </Qry:version>`);
      }
      if (ref.date) {
        body = body.replace(/<Qry:dateTo>[\s\S]*?<\/Qry:dateTo>|<Qry:dateTo\/>/,
          `<Qry:dateTo>\n          <Qry:type>Value</Qry:type>\n          <Qry:value>${ref.date}</Qry:value>\n        </Qry:dateTo>`);
      }
    }
    // The modeling tools write type before value, the server returns value first.
    body = body.replace(/<Qry:name>[\s\S]*?<\/Qry:name>/, (name) =>
      name.replace(/<Qry:value>[^<]*<\/Qry:value>/, `<Qry:value>${toEsc}</Qry:value>`)
    );
    const fromValue = body.match(/<Qry:fromValue\b[^>]*>[\s\S]*?<\/Qry:fromValue>/)?.[0];
    if (!fromValue) return newOpen + body;
    const node = unescapeXml(fromValue.match(/<Qry:value>([^<]*)<\/Qry:value>/)?.[1] ?? '');
    const renamed = node ? nodeMap[node] : undefined;
    const targetName = renamed ?? node;
    const cha = groups.find((g) => offset >= g.start && offset < g.end)?.cha;
    // A node keeps its kind across the switch where the target hierarchy has the name as that kind.
    const targetIndex = cha ? targets?.(cha) : undefined;
    const named = targetIndex ? hierarchyNodesNamed(targetIndex, targetName) : {};
    const toInfoObject = unescapeXml(body.match(/<Qry:toValue\b[\s\S]*?<Qry:value>([^<]*)<\/Qry:value>/)?.[1] ?? '');
    const wasKind: HierarchyNodeKind = !toInfoObject ? 'value' : toInfoObject === TEXT_NODE ? 'text' : 'subtree';
    const target = KIND_FALLBACK[wasKind].map((kind) => named[kind]).find(Boolean) ?? targetIndex?.get(targetName);
    const targetInfoObject = target && cha ? toValueInfoObject(target, cha) : undefined;
    // A value of another InfoObject names it in toValue whether or not nodes are below it.
    if (target && cha && target.kind !== wasKind && !(toInfoObject && toInfoObject === targetInfoObject)) {
      kindChanges.push({ characteristic: cha, node: targetName, from: NODE_KIND_LABEL[wasKind], to: NODE_KIND_LABEL[target.kind] });
    }
    if (target) {
      const newFromValue = fromValue
        .replace(/\binternalValue="[^"]*"/, `internalValue="${escapeXml(target.internal)}"`)
        .replace(/<Qry:value>[^<]*<\/Qry:value>/, `<Qry:value>${escapeXml(target.name)}</Qry:value>`);
      body = body.replace(fromValue, newFromValue);
      body = body.replace(/\s*<Qry:toValue\b[\s\S]*?<\/Qry:toValue>/, '');
      if (targetInfoObject) body = body.replace(newFromValue, `${newFromValue}\n      ${nodeToValue(targetInfoObject)}`);
      if (renamed !== undefined && renamed !== node) {
        newOpen = newOpen.replace(/\s*fromValueDesc="[^"]*"/, '');
        if (target.text) newOpen = newOpen.replace(/ selectionType="nodes"/, `$& fromValueDesc="${escapeXml(target.text)}"`);
      }
    } else if (renamed !== undefined && renamed !== node) {
      const newEsc = escapeXml(renamed);
      const newFromValue = fromValue
        .replace(/\binternalValue="[^"]*"/, `internalValue="${newEsc}"`)
        .replace(/<Qry:value>[^<]*<\/Qry:value>/, `<Qry:value>${newEsc}</Qry:value>`);
      body = body.replace(fromValue, newFromValue);
      newOpen = newOpen.replace(/\s*fromValueDesc="[^"]*"/, '');
    }
    return newOpen + body;
  });
  return { xml: out, count, kindChanges };
}

/** Reads hierarchies in the context of a provider and resolves the nodes restrictions name. */
function hierarchyNodeResolver(client: BwClient, provider: string) {
  const cache = new Map<string, QueryHierarchyIndex | null>();
  const key = (cha: string, hierarchy: string, ref: HierarchyRef = {}) =>
    `${cha}|${hierarchy.toUpperCase()}|${ref.version ?? ''}|${ref.date ?? ''}`;
  const nodesOf = async (cha: string, hierarchy: string, ref: HierarchyRef = {}): Promise<QueryHierarchyIndex | null> => {
    const k = key(cha, hierarchy, ref);
    if (!cache.has(k)) {
      let nodes: QueryHierarchyIndex | undefined | null;
      try {
        nodes = provider ? await readQueryHierarchy(client, cha, hierarchy, provider, ref) : null;
      } catch {
        nodes = null;
      }
      if (nodes === undefined) {
        const what = [ref.version ? `in version ${ref.version}` : '', `valid on ${ref.date ?? '99991231'}`].filter(Boolean).join(' ');
        throw new Error(
          `Characteristic ${cha} has no hierarchy named ${hierarchy.toUpperCase()} ${what}.` +
          (ref.date ? '' : ' A hierarchy valid for a period only needs hierarchy_date, a key date within that period.'),
        );
      }
      cache.set(k, nodes);
    }
    return cache.get(k)!;
  };
  const checkNode = (
    nodes: QueryHierarchyIndex, cha: string, hierarchy: string, node: string, nodeType?: HierarchyNodeKind
  ) => {
    const named = hierarchyNodesNamed(nodes, node);
    const found = (['text', 'subtree', 'value'] as const).filter((kind) => named[kind]);
    const where = `Hierarchy ${hierarchy.toUpperCase()} of ${cha}`;
    if (nodeType) {
      const row = named[nodeType];
      if (row) return row;
      if (nodeType === 'subtree' && named.value) {
        throw new Error(`${where} has no nodes below the characteristic value '${node}'; pass node_type "value" for the value itself.`);
      }
      throw new Error(
        `${where} has no ${NODE_KIND_LABEL[nodeType]} '${node}'` +
        (found.length ? `; '${node}' is a ${found.map((kind) => NODE_KIND_LABEL[kind]).join(' and a ')} there.` : '.'),
      );
    }
    if (found.length > 1) {
      const list = found.map((kind) => `"${kind}" (${NODE_KIND_LABEL[kind]} '${named[kind]!.text || named[kind]!.name}')`);
      throw new Error(
        `${where} has '${node}' more than once. Pass node_type with the value to say which one is meant: ${list.join(', ')}.`,
      );
    }
    const row = (found.length ? named[found[0]] : undefined) ?? nodes.get(node);
    if (!row) throw new Error(`${where} has no node '${node}'.`);
    return row;
  };
  const resolve = async (restrictions: KeyFigureRestriction[]): Promise<void> => {
    for (const r of restrictions) {
      if (!r.hierarchy) continue;
      const cha = r.infoobject.toUpperCase();
      const nodes = await nodesOf(cha, r.hierarchy, refOf(r));
      if (!nodes) {
        // Unread hierarchy: the caller's word is all there is to tell the two kinds apart.
        for (const v of r.values ?? []) {
          if (!v.node_type) continue;
          v.value_node = v.node_type !== 'text';
          v.node_infoobject = v.node_type === 'subtree' ? cha : undefined;
        }
        continue;
      }
      for (const v of r.values ?? []) {
        const row = checkNode(nodes, cha, r.hierarchy, v.value ?? '', v.node_type);
        v.value = row.name;
        v.internal_value = row.internal;
        v.value_node = !row.textNode;
        v.node_infoobject = row.textNode ? undefined : toValueInfoObject(row, cha);
        if (v.description === undefined && row.text) v.description = row.text;
      }
    }
  };
  return { cache, key, nodesOf, resolve };
}

/**
 * Check the hierarchy nodes of restrictions against the provider and complete them in place:
 * external name, internal key, node kind and, where none is given, the node text.
 */
export async function resolveRestrictionNodes(
  client: BwClient,
  provider: string,
  restrictions: KeyFigureRestriction[]
): Promise<void> {
  await hierarchyNodeResolver(client, provider).resolve(restrictions);
}

/**
 * Check hierarchies and nodes before the save. The backend stores an unknown node
 * without a word and saves an unknown hierarchy as an inconsistent query, so both
 * are refused here. The hierarchy is read the way the query editor reads it, which
 * also tells a text node from a value node and gives a value's internal key. A node
 * given without a description takes the node's text, as the modeling tools do. When
 * the hierarchy cannot be read at all, the check is skipped and the backend's own
 * check is left. Returns the target nodes of the hierarchy switches.
 */
async function checkHierarchyNodes(
  client: BwClient,
  queryName: string,
  kind: StructureKind,
  ops: KeyFigureOperation[]
): Promise<Map<KeyFigureOperation, SwitchTargetLookup>> {
  const switchTargets = new Map<KeyFigureOperation, SwitchTargetLookup>();
  const switches = ops.filter((op) => op.action === 'switch_hierarchy');
  const hasNodes = ops.some((op) => (op.restrictions ?? []).some((r) => r.hierarchy && (r.values ?? []).length > 0));
  if (switches.length === 0 && !hasNodes) return switchTargets;

  const { body } = await client.get(`/sap/bw/modeling/query/${bwSeg(queryName.toLowerCase())}/a`, queryAccept());
  const doc = stripCheckMarkers(body);
  const provider = doc.match(/<Qry:mainComponent\b[^>]*?\bproviderName="([^"]+)"/)?.[1] ?? '';

  const { cache, key, nodesOf, resolve } = hierarchyNodeResolver(client, provider);

  for (const op of ops) await resolve(op.restrictions ?? []);

  for (const op of switches) {
    const to = op.to_hierarchy!;
    const ref = refOf(op);
    switchTargets.set(op, (cha) => cache.get(key(cha, to, ref)));
    let scope: string;
    if (op.member_id || op.description || op.component_name) {
      // A member added earlier in the same call is not in the stored query yet.
      try {
        scope = resolveOneMember(
          doc,
          { member_id: op.member_id, description: op.description, component_name: op.component_name },
          'switch_hierarchy',
          kind
        ).member.full;
      } catch {
        continue;
      }
    } else {
      scope = findStructure(doc, kind)?.element ?? '';
    }
    const from = escapeXml(op.from_hierarchy!.toUpperCase());
    for (const g of scope.matchAll(GROUPS_RE)) {
      const cha = g[0].match(/^<Qry:groups\b[^>]*?\binfoObject="([^"]+)"/)?.[1];
      if (!cha || !g[0].includes(`hierarchyName="${from}"`)) continue;
      const nodes = await nodesOf(cha, op.to_hierarchy!, ref);
      if (!nodes) continue;
      for (const t of g[0].matchAll(/<Qry:tokens\b[^>]*?(\/>|>[\s\S]*?<\/Qry:tokens>)/g)) {
        const openTag = t[0].match(/^<Qry:tokens\b[^>]*?\/?>/)?.[0] ?? '';
        if (!openTag.includes(`hierarchyName="${from}"`) || !openTag.includes('xsi:type="Qry:SelectionRange"')) continue;
        const node = unescapeXml(t[0].match(/<Qry:fromValue\b[^>]*>[\s\S]*?<Qry:value>([^<]*)<\/Qry:value>/)?.[1] ?? '');
        if (!node) continue;
        // Existence only: where the target has the name as several kinds, the switch keeps the
        // kind the node has now.
        const target = op.node_map?.[node] ?? node;
        if (Object.keys(hierarchyNodesNamed(nodes, target)).length === 0 && !nodes.get(target)) {
          throw new Error(`Hierarchy ${op.to_hierarchy!.toUpperCase()} of ${cha} has no node '${target}'.`);
        }
      }
    }
  }
  return switchTargets;
}

/** Build a selection member of a characteristic structure, the form the modeling tools write. */
export function buildSelectionMember(
  vid: string,
  descEsc: string,
  restrictions: KeyFigureRestriction[],
  variables: RestrictionVariables
): string {
  const first = restrictions[0];
  let hint: string;
  if (first.values && first.values.length > 0 && first.values[0].value !== undefined) {
    hint = `<Qry:type>Value</Qry:type>\n    <Qry:value>${escapeXml(first.values[0].value)}</Qry:value>`;
  } else {
    const name = (first.values?.[0]?.variable ?? first.variables?.[0]?.name ?? first.node_variable!).toUpperCase();
    hint = `<Qry:type>VariableCIN</Qry:type>\n    <Qry:value>${escapeXml(name)}</Qry:value>\n    <Qry:variable>${variables.ids.get(name)}</Qry:variable>`;
  }
  return `<Qry:members xsi:type="Qry:MemberSelection" id="${vid}">
  ${descriptionEl(descEsc, true)}
  <Qry:defaultHint>
    ${hint}
  </Qry:defaultHint>
${buildRestrictionGroups(restrictions, variables)}</Qry:members>`;
}

/** Build a basic key figure member (MemberSelection with a keyFigure SelectionRange). */
function buildKeyFigureMember(vid: string, kyf: string, descEsc: string, descCustom: boolean, restrictionGroups: string): string {
  return `<Qry:members xsi:type="Qry:MemberSelection" id="${vid}">
  ${descriptionEl(descEsc, descCustom)}
  <Qry:defaultHint>
    <Qry:type>InfoObject</Qry:type>
    <Qry:value>${kyf}</Qry:value>
  </Qry:defaultHint>
  <Qry:groups description="Key Figures" infoObject="1KYFNM">
    <Qry:tokens xsi:type="Qry:SelectionRange" usageType="asFilter" selectionType="keyFigure" fromValueDesc="${descEsc}" operator="Equal">
      <Qry:fromValue>
        <Qry:type>Value</Qry:type>
        <Qry:value>${kyf}</Qry:value>
      </Qry:fromValue>
    </Qry:tokens>
  </Qry:groups>
${restrictionGroups}</Qry:members>`;
}

/** Build a member referencing a reusable CKF/RKF (CINLink + SelectionTokenForComponent). */
function buildComponentMember(vid: string, componentId: string, descEsc: string, descCustom: boolean, restrictionGroups: string): string {
  return `<Qry:members xsi:type="Qry:MemberSelection" id="${vid}">
  ${descriptionEl(descEsc, descCustom)}
  <Qry:defaultHint>
    <Qry:type>CINLink</Qry:type>
    <Qry:value>${componentId}</Qry:value>
  </Qry:defaultHint>
  <Qry:groups description="Key Figures" infoObject="1KYFNM">
    <Qry:tokens xsi:type="Qry:SelectionTokenForComponent" component="${componentId}"/>
  </Qry:groups>
${restrictionGroups}</Qry:members>`;
}

/**
 * A parameter that also accepts false carries no JSON-schema type, and MCP clients then
 * send an object as its JSON text. Accept that form, along with "false" and "null".
 */
export function normalizeExceptionAggregation(
  ea: ExceptionAggregation | false | null | undefined | string
): ExceptionAggregation | false | undefined {
  if (ea === null) return false;
  if (typeof ea !== 'string') return ea;
  const text = ea.trim();
  if (text === '' || text === 'false' || text === 'null') return false;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed === false || parsed === null) return false;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as ExceptionAggregation;
  } catch {
    // fall through to the error below
  }
  throw new Error('exception_aggregation must be an object { type, reference_characteristic } or false.');
}

/**
 * Build an exceptionAggregation element (empty when ea is false/undefined). The element has
 * the same shape on a query member and on a reusable CKF's member.
 */
export function excAggEl(ea: ExceptionAggregation | false | undefined): string {
  ea = normalizeExceptionAggregation(ea);
  if (!ea) return '<Qry:exceptionAggregation/>';
  if (typeof ea !== 'object') {
    throw new Error('exception_aggregation must be an object { type, reference_characteristic } or false.');
  }
  const type = String(ea.type ?? '').toUpperCase();
  if (!type) throw new Error('exception_aggregation requires a type.');
  if (!(EXCEPTION_AGGREGATION_TYPES as readonly string[]).includes(type)) {
    throw new Error(
      `Unknown exception aggregation type '${ea.type}'. Allowed: ${EXCEPTION_AGGREGATION_TYPES.join(', ')}.`
    );
  }
  const refs = (ea.reference_characteristics?.length ? ea.reference_characteristics : [ea.reference_characteristic])
    .filter((r): r is string => typeof r === 'string' && r.trim() !== '')
    .map((r) => r.trim().toUpperCase());
  if (refs.length === 0) {
    throw new Error('exception_aggregation requires a reference_characteristic.');
  }
  if (refs.length > MAX_REFERENCE_CHARACTERISTICS) {
    throw new Error(`exception_aggregation takes at most ${MAX_REFERENCE_CHARACTERISTICS} reference characteristics.`);
  }
  const refEls = refs
    .map((r) => `<Qry:referenceCharacteristic>${escapeXml(r)}</Qry:referenceCharacteristic>`)
    .join('\n    ');
  return `<Qry:exceptionAggregation exclude="${ea.exclude === true}" type="${type}">
    ${refEls}
  </Qry:exceptionAggregation>`;
}

/**
 * Order of the settings elements inside a structure member, as the server writes
 * them. A newly inserted element is placed before the first element that must
 * follow it, so that a member assembled here keeps the document order the server
 * produces. exceptionAggregation is kept last of the settings, which is where the
 * insert landed before this order existed.
 */
const MEMBER_ELEMENT_ORDER = [
  'defaultHint',
  'description',
  'mapName',
  'calculation',
  'emphasize',
  'nodeExpanded',
  'signInversion',
  'hidden',
  'scaling',
  'decimals',
  'planning',
  'currencyConversion',
  'unitConversion',
  'exceptionAggregation',
  'formulaDefinition',
  'groups',
];

/** Markers at which a member's own content ends and its nested children begin. */
const MEMBER_CONTENT_END_MARKERS = [
  '<Qry:childFormulas',
  '<Qry:childMembers',
  '</Qry:members>',
  '</Qry:childMembers>',
  '</Qry:childFormulas>',
];

/**
 * Offset where the member's own content ends. Everything from here on belongs to
 * nested child members or inverse formulas, which carry settings elements of the
 * same names — a search that runs past this point edits the child instead.
 */
function memberOwnContentEnd(memberXml: string): number {
  // Search past the member's own opening tag: a child member's element name is
  // itself one of the markers, so searching from zero would report it as empty.
  const from = memberXml.indexOf('>') + 1;
  let end = memberXml.length;
  for (const marker of MEMBER_CONTENT_END_MARKERS) {
    const idx = memberXml.indexOf(marker, from);
    if (idx >= 0 && idx < end) end = idx;
  }
  return end;
}

/**
 * Replace the child element <Qry:{tag}...> inside a member with newXml, or insert
 * newXml in document order if the element is absent. Scoped to the member's own
 * content so a nested child member's element of the same name is never touched.
 */
export function setMemberChildElement(memberXml: string, tag: string, newXml: string): string {
  const own = memberXml.slice(0, memberOwnContentEnd(memberXml));
  const re = new RegExp(`<Qry:${tag}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${tag}>)`);
  const existing = re.exec(own);
  if (existing) {
    return memberXml.slice(0, existing.index) + newXml + memberXml.slice(existing.index + existing[0].length);
  }
  const orderIdx = MEMBER_ELEMENT_ORDER.indexOf(tag);
  if (orderIdx >= 0) {
    for (const later of MEMBER_ELEMENT_ORDER.slice(orderIdx + 1)) {
      const idx = own.indexOf(`<Qry:${later}`);
      if (idx >= 0) return memberXml.slice(0, idx) + newXml + '\n  ' + memberXml.slice(idx);
    }
  }
  const insertAt = memberOwnContentEnd(memberXml);
  if (insertAt < memberXml.length) {
    return memberXml.slice(0, insertAt) + newXml + '\n  ' + memberXml.slice(insertAt);
  }
  return memberXml;
}

const INPUT_MODES = ['inputReady', 'not'];
const DISAGGREGATIONS = ['copy', 'no', 'absolute', 'delta'];

/**
 * Resolve a single reference that may be given as either a member id or a member
 * description, and return the member id. resolveOneMember treats member_id as
 * exclusive — passing the same string as both matchers would only ever match an
 * id — so the two readings are tried in turn, with the description error surfacing
 * because that is the form callers normally use.
 */
function resolveMemberByRef(doc: string, ref: string, context: string): { member: MatchedMember; cdStart: number } {
  try {
    return resolveOneMember(doc, { member_id: ref }, context);
  } catch {
    return resolveOneMember(doc, { description: ref }, context);
  }
}

function resolveMemberReference(doc: string, ref: string, context: string): string {
  return resolveMemberByRef(doc, ref, context).member.id;
}

/**
 * Build the Qry:planning block for a member. The block holds input readiness and
 * disaggregation together, so the setting that is not being changed is carried
 * over from the member's current block rather than reset to its default.
 */
export function planningEl(memberXml: string, props: MemberProperties, doc: string): string {
  const own = memberXml.slice(0, memberOwnContentEnd(memberXml));
  const current = own.match(/<Qry:planning\b[^>]*?(\/>|>[\s\S]*?<\/Qry:planning>)/)?.[0] ?? '';
  let inputModeXml = current.match(/<Qry:inputMode\b[^>]*\/>/)?.[0] ?? '<Qry:inputMode default="true"/>';
  let disaggXml = current.match(/<Qry:disaggregation\b[^>]*\/>/)?.[0] ?? '<Qry:disaggregation default="true"/>';

  if (props.input_mode !== undefined) {
    if (props.input_mode === false) {
      inputModeXml = '<Qry:inputMode default="true"/>';
    } else if (INPUT_MODES.includes(props.input_mode)) {
      inputModeXml = `<Qry:inputMode default="false" type="${props.input_mode}"/>`;
    } else {
      throw new Error(`input_mode must be one of ${INPUT_MODES.join(', ')}, or false.`);
    }
  }

  if (props.disaggregation !== undefined) {
    if (props.disaggregation === false) {
      disaggXml = '<Qry:disaggregation default="true"/>';
    } else if (DISAGGREGATIONS.includes(props.disaggregation)) {
      const ownId = memberXml.slice(0, memberXml.indexOf('>')).match(/\bid="([^"]*)"/)?.[1];
      const ownDescription = memberIdentity(memberXml).description;
      const resolve = (key: 'disaggregation_reference' | 'disaggregation_data_extension'): string | undefined => {
        const ref = props[key];
        if (ref === undefined) return undefined;
        if (key === 'disaggregation_reference' && props.disaggregation !== 'absolute' && props.disaggregation !== 'delta') {
          throw new Error('disaggregation_reference is only meaningful with disaggregation "absolute" or "delta".');
        }
        if (props.disaggregation === 'no') throw new Error(`${key} needs a disaggregation other than "no".`);
        // A member being added is not in the document yet, so a reference to itself is settled here.
        if (ownId !== undefined && (ref === ownId || ref === ownDescription)) return ownId;
        return resolveMemberReference(doc, ref, key);
      };
      const reference = resolve('disaggregation_reference');
      const dataExtension = resolve('disaggregation_data_extension');
      if (dataExtension !== undefined) {
        if (dataExtension === ownId) {
          throw new Error('disaggregation_data_extension must name another member of the structure.');
        }
        if (reference !== undefined && reference !== ownId) {
          throw new Error(
            'disaggregation_data_extension cannot be combined with a disaggregation_reference to another member: ' +
              'the backend then replaces the reference by the member itself.'
          );
        }
        if (!/<Qry:inputMode\b[^>]*\btype="inputReady"/.test(inputModeXml)) {
          throw new Error('disaggregation_data_extension applies to an input-ready member (input_mode "inputReady").');
        }
      }
      const refAttr = reference === undefined ? '' : ` reference="${reference}"`;
      const dataAttr = dataExtension === undefined ? '' : ` dataReference="${dataExtension}"`;
      disaggXml = `<Qry:disaggregation default="false" type="${props.disaggregation}"${refAttr}${dataAttr}/>`;
    } else {
      throw new Error(`disaggregation must be one of ${DISAGGREGATIONS.join(', ')}, or false.`);
    }
  } else if (props.disaggregation_reference !== undefined || props.disaggregation_data_extension !== undefined) {
    throw new Error('disaggregation_reference and disaggregation_data_extension require disaggregation to be set as well.');
  }

  return `<Qry:planning>${inputModeXml}${disaggXml}</Qry:planning>`;
}

/**
 * Set an attribute on the member's own opening tag, replacing it in place or
 * appending it when absent. Scoped to the opening tag so a nested child member's
 * attribute of the same name is never touched.
 */
function setMemberAttribute(memberXml: string, name: string, value: string): string {
  const openTagEnd = memberXml.indexOf('>');
  if (openTagEnd < 0) return memberXml;
  const openTag = memberXml.slice(0, openTagEnd);
  const attrRe = new RegExp(`\\s${escapeRegex(name)}="[^"]*"`);
  const updated = attrRe.test(openTag)
    ? openTag.replace(attrRe, ` ${name}="${value}"`)
    : `${openTag} ${name}="${value}"`;
  return updated + memberXml.slice(openTagEnd);
}

/**
 * A selection member (basic key figure, or a reference to a CKF/RKF) has no calculation step
 * to carry an exception aggregation. The backend accepts one in the document, reports the save
 * as consistent and stores nothing — on a classic release and on BW/4HANA alike.
 */
const SELECTION_MEMBER_EXC_AGG_ERROR =
  'Exception aggregation cannot be set on a selection member (a basic key figure or a reference to a ' +
  'CKF/RKF): the backend drops it without an error. Set it on the reusable CKF itself ' +
  '(bw_create_ckf / bw_update_ckf), or on a local formula member (add_formula).';

function isSelectionMember(memberXml: string): boolean {
  const openTag = memberXml.slice(0, memberXml.indexOf('>') + 1);
  return /xsi:type="Qry:MemberSelection"/.test(openTag);
}

/** Apply a MemberProperties object to a member XML string (each field replaces its element). */
export function applyMemberProperties(memberXml: string, props: MemberProperties, doc: string, conversions?: Map<string, string>): string {
  // An unknown key would otherwise be dropped while the save still reports success.
  const unknown = Object.keys(props).filter((k) => !MEMBER_PROPERTY_KEYS.includes(k));
  if (unknown.length > 0) {
    throw new Error(`Unknown member propert${unknown.length > 1 ? 'ies' : 'y'}: ${unknown.join(', ')}. Known: ${MEMBER_PROPERTY_KEYS.join(', ')}.`);
  }
  let out = memberXml;
  for (const kind of ['currency', 'unit'] as const) {
    const spec = props[`${kind}_conversion`];
    if (spec === undefined) continue;
    const element = spec === false ? conversionElement(kind, false) : conversions?.get(conversionKey(kind, spec));
    if (!element) throw new Error(`${kind}_conversion can be set on the members of a query structure only.`);
    out = setMemberChildElement(out, `${kind}Conversion`, element);
  }
  if (props.scaling !== undefined) {
    if (props.scaling === false) {
      out = setMemberChildElement(out, 'scaling', '<Qry:scaling default="true"/>');
    } else if (Number.isInteger(props.scaling) && props.scaling >= 0 && props.scaling <= 9) {
      out = setMemberChildElement(out, 'scaling', `<Qry:scaling default="false" number="${props.scaling}"/>`);
    } else {
      throw new Error('scaling must be an integer between 0 and 9 (a power of ten), or false.');
    }
  }
  if (props.calculation !== undefined) {
    out = setMemberChildElement(out, 'calculation', calculationEl(out, props.calculation));
  }
  if (props.decimals !== undefined) {
    if (!Number.isInteger(props.decimals) || props.decimals < 0 || props.decimals > 9) {
      throw new Error('decimals must be an integer between 0 and 9.');
    }
    out = setMemberChildElement(out, 'decimals', `<Qry:decimals default="false" number="${props.decimals}"/>`);
  }
  if (props.hidden !== undefined) {
    if (props.hidden === false) {
      out = setMemberChildElement(out, 'hidden', '<Qry:hidden default="true"/>');
    } else if (['hide', 'showAlways', 'showNever'].includes(props.hidden)) {
      out = setMemberChildElement(out, 'hidden', `<Qry:hidden default="false" type="${props.hidden}"/>`);
    } else {
      throw new Error('hidden must be one of "hide", "showAlways", "showNever", or false.');
    }
  }
  if (props.sign_inversion !== undefined) {
    out = setMemberChildElement(out, 'signInversion', `<Qry:signInversion default="false" invert="${props.sign_inversion ? 'true' : 'false'}"/>`);
  }
  if (props.exception_aggregation !== undefined) {
    if (normalizeExceptionAggregation(props.exception_aggregation) && isSelectionMember(out)) {
      throw new Error(SELECTION_MEMBER_EXC_AGG_ERROR);
    }
    out = setMemberChildElement(out, 'exceptionAggregation', excAggEl(props.exception_aggregation));
  }
  if (props.description !== undefined) {
    out = setMemberChildElement(out, 'description', descriptionEl(escapeXml(props.description), true));
  }
  if (
    props.input_mode !== undefined ||
    props.disaggregation !== undefined ||
    props.disaggregation_reference !== undefined ||
    props.disaggregation_data_extension !== undefined
  ) {
    out = setMemberChildElement(out, 'planning', planningEl(out, props, doc));
  }
  if (props.constant_selection !== undefined) {
    out = setMemberAttribute(out, 'constSelection', props.constant_selection ? 'true' : 'false');
  }
  if (props.formula_collision !== undefined) {
    if (!FORMULA_COLLISIONS.includes(props.formula_collision)) {
      throw new Error(`formula_collision must be one of ${FORMULA_COLLISIONS.join(', ')}.`);
    }
    if (isSelectionMember(out)) throw new Error('formula_collision applies to a formula member only.');
    out = setMemberAttribute(out, 'formulaCollision', props.formula_collision);
  }
  if (props.emphasize !== undefined) {
    out = setMemberChildElement(out, 'emphasize', `<Qry:emphasize default="false" emphasize="${props.emphasize ? 'true' : 'false'}"/>`);
  }
  if (props.node_expanded !== undefined) {
    if (out.indexOf('<Qry:childMembers', out.indexOf('>')) < 0) {
      throw new Error('node_expanded applies to a member that has child members.');
    }
    out = setMemberAttribute(out, 'drillStateExec', props.node_expanded ? 'NodeExpanded' : 'NodeCollapsed');
    out = setMemberChildElement(out, 'nodeExpanded', `<Qry:nodeExpanded>${props.node_expanded ? 'true' : 'false'}</Qry:nodeExpanded>`);
  }
  if (props.technical_name !== undefined) {
    out = setMemberTechnicalName(out, props.technical_name, doc);
  }
  if (props.calculation_priority !== undefined) {
    if (!Number.isInteger(props.calculation_priority) || props.calculation_priority < 0 || props.calculation_priority > 999) {
      throw new Error('calculation_priority must be an integer between 0 and 999.');
    }
    if (isSelectionMember(out)) throw new Error('calculation_priority applies to a formula member only.');
    // The mode is derived on save, so a formula that gets its inverse on itself in this call counts too.
    const ownId = out.slice(0, out.indexOf('>')).match(/\bid="([^"]*)"/)?.[1] ?? '';
    const inverseOnItself = new RegExp(`<Qry:childFormulas\\b[^>]*\\bmember="${escapeRegex(ownId)}"`).test(out);
    if (!inverseOnItself && !/<Qry:planning\b[^>]*\ssymmetrical="true"/.test(doc)) {
      throw new Error(
        'calculation_priority takes effect in the symmetrical calculation mode of a query only. The backend ' +
          'derives that mode from an input-ready formula with an inverse formula on itself (inverse.target = the formula).'
      );
    }
    out = setMemberAttribute(out, 'calcNote', String(props.calculation_priority));
  }
  return out;
}

/**
 * Technical names follow the rule of the modeling tools (upper case letters, digits,
 * underscore and slash, at most 30 characters). The backend cuts a longer name off and
 * stores any character, and it saves a name used twice with a message only.
 */
export function normalizeMemberTechnicalName(raw: string): string {
  const name = raw.trim().toUpperCase();
  if (!/^[A-Z0-9_/]{1,30}$/.test(name)) {
    throw new Error(`technical_name '${raw}' must consist of letters, digits, "_" and "/" and have at most 30 characters.`);
  }
  return name;
}

function setMemberTechnicalName(memberXml: string, technicalName: string | false, doc: string): string {
  const ownEnd = memberOwnContentEnd(memberXml);
  const own = memberXml.slice(0, ownEnd);
  const existing = /\s*<Qry:mapName>([^<]*)<\/Qry:mapName>/.exec(own);
  if (technicalName === false || technicalName === '') {
    return existing ? own.slice(0, existing.index) + own.slice(existing.index + existing[0].length) + memberXml.slice(ownEnd) : memberXml;
  }
  const name = normalizeMemberTechnicalName(technicalName);
  if (existing?.[1] !== name && doc.includes(`<Qry:mapName>${name}</Qry:mapName>`)) {
    throw new Error(`technical_name '${name}' is already used in this component; technical names are unique.`);
  }
  return setMemberChildElement(memberXml, 'mapName', `<Qry:mapName>${name}</Qry:mapName>`);
}

export interface MatchedMember {
  id: string;
  description: string;
  start: number;
  end: number;
  full: string;
  /** Element name the member is carried by: a top-level member, a child, or an inverse formula. */
  tag: 'members' | 'childMembers' | 'childFormulas';
  /** Id of the member this one is nested under; undefined at the top level. */
  parentId?: string;
}

/**
 * Find the member elements directly contained in a structure or member element,
 * without descending into their own children. Member elements nest (a member's
 * children are childMembers, whose children are childMembers again), so the depth
 * is counted rather than matched lazily: a lazy regex would end a parent at the
 * first close tag of its first grandchild.
 */
function findDirectMemberElements(
  xml: string
): { tag: MatchedMember['tag']; start: number; end: number; full: string }[] {
  const out: { tag: MatchedMember['tag']; start: number; end: number; full: string }[] = [];
  const re = /<(\/?)Qry:(members|childMembers|childFormulas)\b([^>]*?)(\/?)>/g;
  let depth = 0;
  let startIdx = -1;
  let startTag: MatchedMember['tag'] = 'members';
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const tag = m[2] as MatchedMember['tag'];
    if (m[1] === '/') {
      depth--;
      if (depth === 0 && startIdx >= 0) {
        const end = m.index + m[0].length;
        out.push({ tag: startTag, start: startIdx, end, full: xml.slice(startIdx, end) });
        startIdx = -1;
      }
    } else if (m[4] === '/') {
      if (depth === 0) out.push({ tag, start: m.index, end: m.index + m[0].length, full: m[0] });
    } else {
      if (depth === 0) {
        startIdx = m.index;
        startTag = tag;
      }
      depth++;
    }
  }
  return out;
}

/** Read a member's own id and description, ignoring those of its nested children. */
function memberIdentity(full: string): { id: string; description: string } {
  const own = full.slice(0, memberOwnContentEnd(full));
  return {
    id: full.match(/^<Qry:(?:members|childMembers|childFormulas)\b[^>]*?\bid="([^"]+)"/)?.[1] ?? '',
    description: unescapeXml(own.match(/<Qry:description\b[^>]*\bvalue="([^"]*)"/)?.[1] ?? ''),
  };
}

/**
 * Collect every member in a structure, at any depth, with offsets relative to the
 * element the walk started from. Children are reachable as targets in their own
 * right — a member nested under a formula must be addressable to be given
 * properties, to be referenced, or to be removed.
 */
export function walkMembers(xml: string, base = 0, parentId?: string): MatchedMember[] {
  const out: MatchedMember[] = [];
  for (const el of findDirectMemberElements(xml)) {
    const { id, description } = memberIdentity(el.full);
    out.push({ id, description, start: base + el.start, end: base + el.end, full: el.full, tag: el.tag, parentId });
    if (el.full.endsWith('/>')) continue;
    const innerStart = el.full.indexOf('>') + 1;
    const innerEnd = el.full.length - `</Qry:${el.tag}>`.length;
    out.push(...walkMembers(el.full.slice(innerStart, innerEnd), base + el.start + innerStart, id));
  }
  return out;
}

/**
 * Copy a member element, with everything nested in it, under fresh virtual ids. References
 * inside the copy to a member that was copied along (a formula operand, the target of an
 * inverse formula) follow to the copy; references to members outside stay as they are.
 */
export function copyMemberElement(memberXml: string, doc: string): { xml: string; id: string; count: number } {
  const tag = memberXml.match(/^<Qry:(members|childMembers|childFormulas)\b/)?.[1];
  if (!tag) throw new Error('Not a member element.');
  const selfId = memberIdentity(memberXml).id;
  const inner = memberXml.endsWith('/>')
    ? ''
    : memberXml.slice(memberXml.indexOf('>') + 1, memberXml.length - `</Qry:${tag}>`.length);
  const ids = [selfId, ...walkMembers(inner).map((m) => m.id)].filter((id) => id !== '');
  let next = Number(allocateVirtualId(doc + memberXml).slice('!VIRTUAL-'.length));
  let xml = memberXml;
  let copyId = '';
  for (const old of ids) {
    const fresh = `!VIRTUAL-${next++}`;
    if (old === selfId) copyId = fresh;
    xml = xml.split(`"${old}"`).join(`"${fresh}"`).split(`>${old}<`).join(`>${fresh}<`);
  }
  return { xml, id: copyId, count: ids.length };
}

export const STRUCTURE_VISIBILITIES = ['Standard', 'SwitchableViaVariable'];

export interface StructureSettings {
  /** "Standard", or "SwitchableViaVariable": the members shown are chosen at runtime. */
  visibility?: string;
  /** Whether zero suppression of the query applies to this structure. */
  suppress_zeros?: boolean;
  /**
   * Technical name of a structure local to a query. It can be changed but not removed: the
   * backend keeps the name it has when the element is sent empty or left out.
   */
  technical_name?: string;
}

/**
 * Set the display settings of a structure on its element — the main component of a
 * reusable structure, or the rows / columns element of a structure local to a query.
 */
export function applyStructureSettings(element: string, settings: StructureSettings): string {
  const openEnd = element.indexOf('>');
  let open = element.slice(0, openEnd);
  let rest = element.slice(openEnd);
  if (settings.suppress_zeros !== undefined) {
    const value = settings.suppress_zeros ? 'true' : 'false';
    open = /\bsuppressZeros="[^"]*"/.test(open)
      ? open.replace(/\bsuppressZeros="[^"]*"/, `suppressZeros="${value}"`)
      : `${open.replace(/\/$/, '')} suppressZeros="${value}"${open.endsWith('/') ? '/' : ''}`;
  }
  const insertOwn = (xml: string): void => {
    const at = rest.search(/<Qry:(?:variable|members)\b/);
    const closing = rest.lastIndexOf('</Qry:');
    const offset = at >= 0 ? at : closing;
    if (offset < 0) throw new Error('The structure element is empty and cannot take display settings.');
    rest = rest.slice(0, offset) + xml + rest.slice(offset);
  };
  if (settings.visibility !== undefined) {
    const literal = settingLiteral('visibility', settings.visibility, STRUCTURE_VISIBILITIES);
    const el = `<Qry:visibility>${literal}</Qry:visibility>`;
    if (/<Qry:visibility>[^<]*<\/Qry:visibility>/.test(rest)) rest = rest.replace(/<Qry:visibility>[^<]*<\/Qry:visibility>/, el);
    else if (/<Qry:visibility\/>/.test(rest)) rest = rest.replace(/<Qry:visibility\/>/, el);
    else insertOwn(el);
  }
  if (settings.technical_name !== undefined) {
    const existing = /<Qry:mapName>[^<]*<\/Qry:mapName>/.exec(rest.slice(0, Math.max(0, rest.search(/<Qry:members\b/)) || rest.length));
    if (typeof settings.technical_name !== 'string') {
      throw new Error('technical_name of a structure must be a name: once set it can be changed, not removed.');
    }
    const el = `<Qry:mapName>${normalizeMemberTechnicalName(settings.technical_name)}</Qry:mapName>`;
    if (existing) rest = rest.slice(0, existing.index) + el + rest.slice(existing.index + existing[0].length);
    else if (/<Qry:visibility\b/.test(rest)) rest = rest.replace(/<Qry:visibility\b/, `${el}<Qry:visibility`);
    else insertOwn(el);
  }
  return open + rest;
}

/** What identifies a member across two versions of a structure: what it shows and its text. */
function memberSignature(full: string): string {
  const own = full.slice(0, memberOwnContentEnd(full));
  const hint = own.match(/<Qry:defaultHint\b[^>]*>([\s\S]*?)<\/Qry:defaultHint>/)?.[1] ?? '';
  const type = hint.match(/<Qry:type>([^<]*)<\/Qry:type>/)?.[1] ?? '';
  const value = hint.match(/<Qry:value>([^<]*)<\/Qry:value>/)?.[1] ?? '';
  return `${type}:${value}:${memberIdentity(full).description}`;
}

/** The members of a structure element in document order, nested ones included. */
function structureElementMembers(element: string): MatchedMember[] {
  if (element.endsWith('/>')) return [];
  const inner = element.slice(element.indexOf('>') + 1, element.lastIndexOf('</Qry:'));
  return walkMembers(inner);
}

/** Replace ids throughout the document, wherever they are quoted or stand as an element value. */
export function remapIds(doc: string, ids: Map<string, string>): string {
  let out = doc;
  for (const [from, to] of ids) {
    if (from === to) continue;
    out = out.split(`"${from}"`).join(`"${to}"`).split(`>${from}<`).join(`>${to}<`);
  }
  return out;
}

/** Remove the subComponents among the candidates that nothing in the document names any more. */
function dropUnreferencedComponents(doc: string, candidateIds: Iterable<string>): string {
  let out = doc;
  for (const id of new Set(candidateIds)) {
    if (!hasSubComponentId(out, id)) continue;
    const without = removeSubComponentById(out, id);
    if (!without.includes(`"${id}"`) && !without.includes(`>${id}<`)) out = without;
  }
  return out;
}

/** Ids of the embedded components a fragment names. */
function componentIdsIn(doc: string, fragment: string): string[] {
  const ids: string[] = [];
  for (const m of doc.matchAll(/<Qry:subComponents\b[^>]*?\bid="([^"]+)"/g)) {
    if (fragment.includes(`"${m[1]}"`) || fragment.includes(`>${m[1]}<`)) ids.push(m[1]);
  }
  return ids;
}

/**
 * Turn a reusable structure the query embeds into a structure of the query's own. The
 * structure and its members get new ids, and everything in the query that named a
 * member (formulas, cells, exceptions, conditions) follows; the reusable structure
 * itself stays as it is.
 */
export function dereferenceStructure(doc: string, hit: StructureHit): string {
  const openEnd = hit.element.indexOf('>');
  const open = hit.element.slice(0, openEnd);
  if (!/\breusable="true"/.test(open) || !hit.id) {
    throw new Error('dereference_structure: the structure is already local to the query.');
  }
  const ids = new Map<string, string>();
  let next = Number(allocateVirtualId(doc).slice('!VIRTUAL-'.length));
  for (const id of [hit.id, ...structureElementMembers(hit.element).map((m) => m.id)]) {
    if (id !== '' && !ids.has(id)) ids.set(id, `!VIRTUAL-${next++}`);
  }
  let rest = hit.element.slice(openEnd);
  const firstMember = rest.search(/<Qry:members\b/);
  const head = (firstMember >= 0 ? rest.slice(0, firstMember) : rest).replace(
    /<Qry:entityProperties\b[^>]*?(?:\/>|>[\s\S]*?<\/Qry:entityProperties>)/,
    ''
  );
  rest = head + (firstMember >= 0 ? rest.slice(firstMember) : '');
  const local = open.replace(/\breusable="true"/, 'reusable="false"') + rest;
  return remapIds(doc.slice(0, hit.start) + local + doc.slice(hit.end), ids);
}

/**
 * Put a reusable structure in the place of a structure of the query. Members are paired
 * by position when both hold the same number, otherwise by what they show and their
 * text; what named an old member then names its counterpart. An old member without a
 * counterpart is acceptable only while nothing else in the query names it.
 */
export function replaceStructure(doc: string, hit: StructureHit, resolved: ResolvedStructure): string {
  if (hit.id === resolved.structureId) {
    throw new Error(`replace_structure: the query already uses structure '${resolved.technicalName}' there.`);
  }
  if (findContainerByStructureId(doc, resolved.structureId)) {
    throw new Error(`replace_structure: structure '${resolved.technicalName}' is already present in the query layout.`);
  }
  const container = resolved.containerXml
    .replace(/^<Qry:(?:rows|columns)\b/, `<Qry:${hit.container}`)
    .replace(/<\/Qry:(?:rows|columns)>$/, `</Qry:${hit.container}>`);
  const oldMembers = structureElementMembers(hit.element);
  const newMembers = structureElementMembers(container);
  const ids = new Map<string, string>();
  if (hit.id) ids.set(hit.id, resolved.structureId);
  const taken = new Set<string>();
  const unmatched: MatchedMember[] = [];
  oldMembers.forEach((old, idx) => {
    const samePlace = oldMembers.length === newMembers.length ? newMembers[idx] : undefined;
    const signature = memberSignature(old.full);
    const counterpart =
      samePlace && memberSignature(samePlace.full) === signature
        ? samePlace
        : newMembers.find((m) => !taken.has(m.id) && memberSignature(m.full) === signature);
    if (!counterpart) {
      unmatched.push(old);
      return;
    }
    taken.add(counterpart.id);
    ids.set(old.id, counterpart.id);
  });
  const outside = doc.slice(0, hit.start) + doc.slice(hit.end);
  const blocking = unmatched.filter((m) => outside.includes(`"${m.id}"`) || outside.includes(`>${m.id}<`));
  if (blocking.length > 0) {
    throw new Error(
      `replace_structure: structure '${resolved.technicalName}' has no member matching ` +
        `${blocking.map((m) => `${m.id} (${m.description})`).join('; ')}, and the query still uses ` +
        `${blocking.length === 1 ? 'it' : 'them'} in a formula, cell, exception or condition. A member matches by what it shows and its text.`
    );
  }
  const candidates = componentIdsIn(doc, hit.element);
  let out = remapIds(doc.slice(0, hit.start) + container + doc.slice(hit.end), ids);
  for (const extra of resolved.extraSubComponents) {
    if (!hasSubComponentId(out, extra.id)) out = insertSubComponent(out, extra.xml);
  }
  return dropUnreferencedComponents(out, candidates);
}

/**
 * Find structure members matching the given criteria, at any depth. member_id
 * takes precedence; otherwise description and/or the CINLink component id must
 * match. Operates on the CustomDimension element string.
 */
function findStructureMembers(
  cdElement: string,
  matcher: { member_id?: string; description?: string; componentId?: string }
): MatchedMember[] {
  return walkMembers(cdElement).filter((member) => {
    if (matcher.member_id !== undefined) return member.id === matcher.member_id;
    if (matcher.description !== undefined && member.description !== matcher.description) return false;
    if (matcher.componentId !== undefined && cinLinkValue(member.full) !== matcher.componentId) return false;
    return true;
  });
}

/**
 * Resolve exactly one top-level structure member by member_id / description /
 * component_name (all scoped to the mainComponent region). Throws with a clear
 * message on no match or an ambiguous match, listing each candidate.
 */
function resolveOneMember(
  doc: string,
  matcher: { member_id?: string; description?: string; component_name?: string },
  context: string,
  kind: StructureKind = 'key_figures'
): { member: MatchedMember; cdStart: number } {
  const cd = findStructure(doc, kind);
  if (!cd) {
    throw new Error(
      kind === 'characteristics'
        ? `${context}: query has no characteristic structure.`
        : `${context}: query has no key figure structure (CustomDimension on 1KYFNM).`
    );
  }
  let componentId: string | undefined;
  if (!matcher.member_id && matcher.component_name) {
    componentId = findSubComponentIdByTechnicalName(doc, matcher.component_name.toUpperCase());
    if (!componentId) {
      throw new Error(`${context}: no subComponent found for component '${matcher.component_name.toUpperCase()}'.`);
    }
  }
  const matches = findStructureMembers(cd.element, {
    member_id: matcher.member_id,
    description: matcher.description,
    componentId,
  });
  if (matches.length === 0) {
    throw new Error(
      `${context}: no matching member found ` +
      `(member_id='${matcher.member_id ?? ''}', description='${matcher.description ?? ''}', ` +
      `component='${matcher.component_name?.toUpperCase() ?? ''}').`
    );
  }
  if (matches.length > 1) {
    const list = matches.map((m) => `${m.id} (${m.description})`).join('; ');
    throw new Error(`${context}: matched ${matches.length} members: ${list}. Refine the operation with member_id.`);
  }
  return { member: matches[0], cdStart: cd.start };
}

/**
 * Operand count per formula operator code, as [min, max], from the BW analytic engine
 * operator catalog (SAP BW/4HANA "Priority of Formula Operators"). Codes not listed
 * here fall back to the lenient "at least one operand" check so unusual/system-specific
 * operators are not rejected. Codes are matched upper-cased.
 */
export const FORMULA_OPERATOR_ARITY: Record<string, [number, number]> = {
  // basic
  '+': [1, 2], '-': [1, 2], '*': [2, 2], '/': [2, 2], '**': [2, 2], DIV: [2, 2], MOD: [2, 2],
  // math (unary)
  ABS: [1, 1], CEIL: [1, 1], FLOOR: [1, 1], FRAC: [1, 1], TRUNC: [1, 1], SIGN: [1, 1],
  SQRT: [1, 1], EXP: [1, 1], LOG: [1, 1], LOG10: [1, 1], MAX0: [1, 1], MIN0: [1, 1],
  // math (binary)
  MAX: [2, 2], MIN: [2, 2],
  // percentage
  '%': [2, 2], '%A': [2, 2], '%_A': [2, 2],
  '%CT': [1, 1], '%GT': [1, 1], '%RT': [1, 1], '%XT': [1, 1], '%YT': [1, 1],
  // data functions
  COUNT: [1, 1], DELTA: [1, 1], NDIV0: [1, 1], NODIM: [1, 1], NOERR: [1, 1], FIX: [1, 1],
  DATE: [1, 1], TIME: [1, 1], CMR: [1, 1], LEAF: [1, 1], SCAL: [1, 1], VECT: [1, 1],
  SUMCT: [1, 1], SUMGT: [1, 1], SUMRT: [1, 1], SUMXT: [1, 1], SUMYT: [1, 1],
  // trigonometric (unary)
  SIN: [1, 1], COS: [1, 1], TAN: [1, 1], SINH: [1, 1], COSH: [1, 1], TANH: [1, 1],
  ASIN: [1, 1], ACOS: [1, 1], ATAN: [1, 1],
  // boolean
  NOT: [1, 1], AND: [2, 2], OR: [2, 2], XOR: [2, 2],
  '<': [2, 2], '<=': [2, 2], '<>': [2, 2], '==': [2, 2], '>': [2, 2], '>=': [2, 2], '=': [2, 2],
  IF: [3, 3],
};

const CONSTANT_ONLY_OPERATORS = ['SCAL', 'VECT'];

/** Technical names (uppercased, deduplicated) of every variable operand in a formula tree. */
export function collectFormulaVariables(node: FormulaNode | undefined, into: Set<string> = new Set()): Set<string> {
  if (!node || typeof node !== 'object') return into;
  if (node['type'] === 'variable' && node['variable_name']) {
    into.add(String(node['variable_name']).toUpperCase());
  }
  for (const o of (Array.isArray(node['operands']) ? node['operands'] : []) as FormulaNode[]) {
    collectFormulaVariables(o, into);
  }
  return into;
}

/**
 * Only a formula variable stands for a number; a characteristic variable has no value to compute
 * with. A formula variable by replacement path sits on its reference characteristic, so its
 * definition decides where the InfoObject does not.
 */
export function assertFormulaVariable(nameUpper: string, infoObject: string | undefined, definition = ''): void {
  if (infoObject !== '1FORMULA' && !definition.includes('<Qry:type>Formula</Qry:type>')) {
    throw new Error(
      `Variable '${nameUpper}' is a characteristic variable (on ${infoObject ?? 'an unknown InfoObject'}); ` +
        'only a formula variable can be a formula operand.'
    );
  }
}

/**
 * Renders operand node types a caller defines itself, returning undefined for the
 * nodes it leaves to the standard operand types.
 */
export type FormulaOperandHook = (node: FormulaNode, tag: string) => string | undefined;

/**
 * Render a formula node tree. The root element is Qry:formulaToken; nested operands
 * are Qry:childToken. Operator codes +,-,*,/ map to FormulaInfixOperator, any other
 * code to FormulaPrefixOperator. Member / component operands resolve against the
 * current document (mainComponent region), member operands within the structure
 * the formula belongs to.
 */
export function renderFormulaNode(
  node: FormulaNode,
  doc: string,
  tag: string,
  operand?: FormulaOperandHook,
  kind: StructureKind = 'key_figures'
): string {
  if (!node || typeof node !== 'object') throw new Error('Invalid formula node.');
  const custom = operand?.(node, tag);
  if (custom !== undefined) return custom;
  const type = node['type'];
  if (kind === 'characteristics' && (type === 'component' || type === 'key_figure')) {
    throw new Error(
      `Formula ${type} operand: a formula in the characteristic structure computes with members of that ` +
        'structure, constants and formula variables only; key figures come from the key figure structure.'
    );
  }
  if (type === 'operator') {
    const rawCode = String(node['code'] ?? '');
    if (!rawCode) throw new Error('Formula operator node requires a code.');
    const code = rawCode.toUpperCase();
    const operands = Array.isArray(node['operands']) ? (node['operands'] as FormulaNode[]) : [];
    const arity = FORMULA_OPERATOR_ARITY[code];
    if (arity) {
      const [min, max] = arity;
      if (operands.length < min || operands.length > max) {
        const expected = min === max ? `${min}` : `${min}-${max}`;
        throw new Error(
          `Formula operator '${code}' expects ${expected} operand(s) but got ${operands.length}.`
        );
      }
    } else if (operands.length === 0) {
      throw new Error(`Formula operator '${code}' requires at least one operand.`);
    }
    // The query generator refuses any other operand, and the query is saved inconsistent all the same.
    if (CONSTANT_ONLY_OPERATORS.includes(code) && operands[0]?.['type'] !== 'constant') {
      throw new Error(`Formula operator '${code}' takes a constant as its operand.`);
    }
    const xsiType = ['+', '-', '*', '/'].includes(code) ? 'Qry:FormulaInfixOperator' : 'Qry:FormulaPrefixOperator';
    const children = operands.map((o) => renderFormulaNode(o, doc, 'Qry:childToken', operand, kind)).join('');
    return `<${tag} xsi:type="${xsiType}" code="${escapeXml(code)}">${children}</${tag}>`;
  }
  if (type === 'member') {
    const { member } = resolveOneMember(
      doc,
      { member_id: node['member_id'] as string | undefined, description: node['description'] as string | undefined },
      'formula member operand',
      kind
    );
    return `<${tag} xsi:type="Qry:FormulaMemberOperand" member="${member.id}" operandType="Member"/>`;
  }
  if (type === 'component') {
    const name = node['component_name'];
    if (!name) throw new Error('Formula component operand requires component_name.');
    const nameUpper = String(name).toUpperCase();
    // A query formula must reference a STRUCTURE MEMBER, never a component id
    // directly (operandType="Formula" is rejected by the query generator, see the
    // 2026-07-10 addendum). Resolve the component to the member that wraps it.
    const componentId = findSubComponentIdByTechnicalName(doc, nameUpper);
    if (!componentId) {
      throw new Error(
        `Formula component operand: '${nameUpper}' is not embedded in the query — ` +
        `add the component as a structure member first.`
      );
    }
    const cd = findKeyFigureStructure(doc);
    const needle = `component="${componentId}"`;
    const refs: { id: string; description: string }[] = [];
    if (cd) {
      const memberRe = /<Qry:members\b[^>]*?(\/>|>[\s\S]*?<\/Qry:members>)/g;
      let mm: RegExpExecArray | null;
      while ((mm = memberRe.exec(cd.element)) !== null) {
        const full = mm[0];
        if (full.includes(needle)) {
          refs.push({
            id: full.match(/^<Qry:members\b[^>]*?\bid="([^"]+)"/)?.[1] ?? '',
            description: full.match(/<Qry:description\b[^>]*\bvalue="([^"]*)"/)?.[1] ?? '',
          });
        }
      }
    }
    if (refs.length === 0) {
      throw new Error(
        `Formula component operand: no structure member references component '${nameUpper}' — ` +
        `add the component as a structure member first.`
      );
    }
    if (refs.length > 1) {
      const list = refs.map((r) => `${r.id} (${r.description})`).join('; ');
      throw new Error(
        `Formula component operand: component '${nameUpper}' is referenced by ${refs.length} members: ${list}. ` +
        `Use a { "type": "member", member_id: "..." } operand to pick exactly one.`
      );
    }
    return `<${tag} xsi:type="Qry:FormulaMemberOperand" member="${refs[0].id}" operandType="Member"/>`;
  }
  if (type === 'variable') {
    const nameUpper = String(node['variable_name'] ?? '').toUpperCase();
    if (!nameUpper) throw new Error('Formula variable operand requires variable_name.');
    const componentId = findSubComponentIdByTechnicalName(doc, nameUpper);
    if (!componentId) {
      throw new Error(`Formula variable operand: variable '${nameUpper}' is not embedded in the query.`);
    }
    return `<${tag} xsi:type="Qry:FormulaMemberOperand" member="${componentId}" operandType="Variable"/>`;
  }
  if (type === 'key_figure') {
    const name = node['name'];
    if (!name) throw new Error('Formula key_figure operand requires name.');
    return `<${tag} xsi:type="Qry:FormulaIObjectOperand" infoObject="${escapeXml(String(name).toUpperCase())}"/>`;
  }
  if (type === 'constant') {
    if (node['value'] === undefined || node['value'] === null) throw new Error('Formula constant operand requires value.');
    return `<${tag} xsi:type="Qry:FormulaConstant" value="${escapeXml(String(node['value']))}"/>`;
  }
  throw new Error(
    `Unknown formula node type '${String(type)}' (expected operator, member, component, variable, key_figure, or constant).`
  );
}

/**
 * Build a formula member (MemberFormula) with an empty display-default block in the
 * traced order (see payloads/trace_20260710.log). exceptionAggregation starts empty
 * and is filled in later if requested.
 */
export function buildFormulaMember(vid: string, descEsc: string, formulaXml: string): string {
  return `<Qry:members xsi:type="Qry:MemberFormula" id="${vid}">
  ${descriptionEl(descEsc, true)}
  <Qry:defaultHint>
    <Qry:type>Constant</Qry:type>
    <Qry:value>1</Qry:value>
  </Qry:defaultHint>
  <Qry:calculation default="true"/>
  <Qry:emphasize default="true"/>
  <Qry:signInversion default="true"/>
  <Qry:hidden default="true"/>
  <Qry:scaling default="true"/>
  <Qry:decimals default="true"/>
  <Qry:formulaDefinition>${formulaXml}</Qry:formulaDefinition>
  <Qry:exceptionAggregation/>
</Qry:members>`;
}

/** Build a new key figure structure (CustomDimension on 1KYFNM) around a first member. */
function buildKeyFigureStructure(container: string, vid: string, providerName: string, membersXml: string): string {
  return `<Qry:${container} xsi:type="Qry:CustomDimension" id="${vid}" infoObjectName="1KYFNM" providerName="${providerName}" reusable="false">
  <Qry:description shortValue="Key Figures" value="Key Figures"/>
${membersXml}
</Qry:${container}>`;
}

/**
 * Append a member to the query's key figure structure, creating the structure in
 * structureTarget on first use (with firstCustomDimension on the mainComponent and
 * the asStartValue bookkeeping selection for 1KYFNM). If a structure already
 * exists the member is appended to it regardless of structureTarget.
 */
function appendKeyFigureMember(doc: string, memberXml: string, structureTarget: string): string {
  const cd = findKeyFigureStructure(doc);
  if (cd) {
    const closeTag = `</Qry:${cd.container}>`;
    const insertAt = cd.end - closeTag.length;
    return doc.slice(0, insertAt) + memberXml + '\n' + doc.slice(insertAt);
  }
  // Create the structure. Allocate its id against doc + the pending member so it
  // never collides with the member's own virtual id.
  const structVid = allocateVirtualId(doc + memberXml);
  const providerName = mainComponentProviderName(doc);
  const structure = buildKeyFigureStructure(structureTarget, structVid, providerName, memberXml);
  let out = spliceBefore(doc, '<Qry:runtimeProperties', structure, 'key figures: structure insertion');
  out = setFirstCustomDimension(out, structVid);
  const selFragment =
    `<Qry:selections xsi:type="Qry:StandardFilterSelection" dimension="${structVid}" infoObject="1KYFNM" usageType="asStartValue"/>`;
  out = insertIntoFilter(out, selFragment, 'key figures: structure bookkeeping entry');
  return out;
}

/**
 * Build the inverse formula of an input-ready formula member. It names the member
 * an entered value is written back to and how that value is derived. A formula
 * without one is rejected by the server as "cannot be input ready, it is a formula
 * element" — while the input readiness flag is still stored, which is exactly how
 * an unusable member comes about.
 */
function buildInverseFormula(vid: string, targetId: string, formulaXml: string, descEsc: string): string {
  // Hidden by default, as in every inverse formula the modeling tools produce: it
  // carries the write-back rule and has nothing to show in the result set.
  return `<Qry:childFormulas xsi:type="Qry:MemberFormulaInverse" member="${targetId}" id="${vid}">
  ${descriptionEl(descEsc, true)}
  <Qry:hidden default="false" type="showNever"/>
  <Qry:formulaDefinition>${formulaXml}</Qry:formulaDefinition>
</Qry:childFormulas>`;
}

/** Reference to a member, as a formula token — the default body of an inverse formula. */
function memberOperandToken(memberId: string, tag: string): string {
  return `<${tag} xsi:type="Qry:FormulaMemberOperand" member="${memberId}" operandType="Member"/>`;
}

/**
 * Put an inverse formula into a member, replacing an existing one for the same
 * target. Inverse formulas precede the child members in document order.
 */
function withInverseFormula(memberXml: string, inverseXml: string, targetId: string): string {
  const tag = memberXml.match(/^<Qry:(members|childMembers|childFormulas)\b/)?.[1] ?? 'members';
  const closeTag = `</Qry:${tag}>`;
  const innerStart = memberXml.indexOf('>') + 1;
  const inner = memberXml.slice(innerStart, memberXml.length - closeTag.length);
  const existing = findDirectMemberElements(inner).find(
    // The opening tag only: the body of another inverse formula refers to the formula by the same attribute.
    (c) => c.tag === 'childFormulas' && new RegExp(`\\bmember="${escapeRegex(targetId)}"`).test(c.full.slice(0, c.full.indexOf('>')))
  );
  if (existing) {
    return (
      memberXml.slice(0, innerStart + existing.start) + inverseXml + memberXml.slice(innerStart + existing.end)
    );
  }
  const firstChild = findDirectMemberElements(inner).find((c) => c.tag === 'childMembers');
  const offset = firstChild ? firstChild.start : inner.length;
  return memberXml.slice(0, innerStart + offset) + inverseXml + memberXml.slice(innerStart + offset);
}

/**
 * Build the inverse formula element for a formula member, returning it together
 * with the resolved target id so an existing inverse for that target is replaced
 * rather than duplicated.
 */
function inverseFor(doc: string, inverse: InverseFormula, formulaMemberId: string, formulaDescription?: string): [string, string] {
  if (!inverse.target) throw new Error('inverse requires a target member.');
  // A formula being added is not in the document yet, so an inverse on itself is settled here.
  const onItself = inverse.target === formulaMemberId || inverse.target === formulaDescription;
  const targetId = onItself ? formulaMemberId : resolveMemberReference(doc, inverse.target, 'inverse target');
  const body = inverse.formula
    ? renderFormulaNode(inverse.formula, doc, 'Qry:formulaToken')
    : memberOperandToken(formulaMemberId, 'Qry:formulaToken');
  const descEsc = escapeXml(inverse.description ?? `Inverse formula for ${inverse.target}`);
  return [buildInverseFormula(allocateVirtualId(doc), targetId, body, descEsc), targetId];
}

/** Rename a child member element into a top-level member. */
function asTopLevelMember(memberXml: string): string {
  return memberXml
    .replace(/^<Qry:childMembers\b/, '<Qry:members')
    .replace(/<\/Qry:childMembers>$/, '</Qry:members>');
}

/** Rename a member element built as a top-level member into a child member. */
export function asChildMember(memberXml: string): string {
  return memberXml
    .replace(/^<Qry:members\b/, '<Qry:childMembers')
    .replace(/<\/Qry:members>$/, '</Qry:childMembers>');
}

/** Validate a caller-supplied sibling position. */
function checkPosition(position: number | undefined): void {
  if (position === undefined) return;
  if (!Number.isInteger(position) || position < 0) {
    throw new Error('position must be a non-negative integer (0 inserts before the first sibling).');
  }
}

/**
 * Offset inside an element at which a new member goes, given the position among
 * its existing siblings of the same kind. A position at or beyond the end appends.
 * fallbackEnd is used when there are no siblings yet.
 */
function siblingInsertOffset(
  container: string,
  siblingTag: MatchedMember['tag'],
  position: number | undefined,
  fallbackEnd: number
): number {
  const siblings = findDirectMemberElements(container).filter((c) => c.tag === siblingTag);
  if (siblings.length === 0) return fallbackEnd;
  if (position !== undefined && position < siblings.length) return siblings[position].start;
  return siblings[siblings.length - 1].end;
}

/**
 * Insert a member into the key figure structure: at top level, or as a child of
 * another member, optionally at a given position among its siblings.
 *
 * Order among members comes from document order, not from the flatPosition
 * attribute — the server leaves that at 0 for members written here and still
 * renders them in the order they appear. Inserting therefore means splicing at the
 * right offset, with no renumbering of the surrounding members.
 */
export function insertKeyFigureMember(
  doc: string,
  memberXml: string,
  structureTarget: string,
  options: { parent?: string; position?: number }
): string {
  checkPosition(options.position);

  if (options.parent === undefined) {
    const cd = findKeyFigureStructure(doc);
    // Without a structure there is nothing to position against: the member is the first one.
    if (!cd || options.position === undefined) return appendKeyFigureMember(doc, memberXml, structureTarget);
    const closeTag = `</Qry:${cd.container}>`;
    const offset = siblingInsertOffset(cd.element, 'members', options.position, cd.element.length - closeTag.length);
    const insertAt = cd.start + offset;
    return doc.slice(0, insertAt) + memberXml + '\n' + doc.slice(insertAt);
  }

  const { member: parent, cdStart } = resolveMemberByRef(doc, options.parent, 'parent');
  const childXml = asChildMember(memberXml);
  const closeTag = `</Qry:${parent.tag}>`;

  // A member with no content of its own is written self-closing; give it an open
  // and close tag so there is somewhere to put the child.
  if (parent.full.endsWith('/>')) {
    const expanded = `${parent.full.slice(0, -2)}>${childXml}${closeTag}`;
    const at = cdStart + parent.start;
    return doc.slice(0, at) + expanded + doc.slice(at + parent.full.length);
  }

  const innerStart = parent.full.indexOf('>') + 1;
  const innerEnd = parent.full.length - closeTag.length;
  const inner = parent.full.slice(innerStart, innerEnd);
  const offset = siblingInsertOffset(inner, 'childMembers', options.position, inner.length);
  const insertAt = cdStart + parent.start + innerStart + offset;
  return doc.slice(0, insertAt) + '\n' + childXml + doc.slice(insertAt);
}

/**
 * Insert a top-level member into the characteristic structure at a position among
 * its members, appending when none is given. A structure without members yet takes
 * the member before its close tag, after its description.
 */
export function insertCharacteristicMember(doc: string, memberXml: string, position: number | undefined, context: string): string {
  checkPosition(position);
  const cd = findCharacteristicStructure(doc);
  if (!cd) throw new Error(`${context}: query has no characteristic structure — create it with add_structure.`);
  const closeTag = `</Qry:${cd.container}>`;
  const fallback = cd.element.endsWith('/>') ? -1 : cd.element.length - closeTag.length;
  if (fallback < 0) {
    const expanded = `${cd.element.slice(0, -2)}>\n${memberXml}\n${closeTag}`;
    return doc.slice(0, cd.start) + expanded + doc.slice(cd.end);
  }
  const offset = siblingInsertOffset(cd.element, 'members', position, fallback);
  return doc.slice(0, cd.start + offset) + '\n' + memberXml + doc.slice(cd.start + offset);
}

/** The rows or columns elements of the mainComponent in document order — characteristics and structures alike. */
function layoutElements(doc: string, container: string): { start: number; end: number }[] {
  const region = locateMainComponentRegion(doc, 'layout lookup');
  const sub = doc.slice(region.start, region.end);
  const re = new RegExp(`<Qry:${container}\\b[^>]*?(\\/>|>[\\s\\S]*?<\\/Qry:${container}>)`, 'g');
  return [...sub.matchAll(re)].map((m) => ({ start: region.start + m.index!, end: region.start + m.index! + m[0].length }));
}

/** Number of structures (CustomDimension) in rows and columns. */
function structureCount(doc: string): number {
  return ['rows', 'columns']
    .flatMap((c) => layoutElements(doc, c).map((e) => doc.slice(e.start, e.end)))
    .filter((e) => /^<Qry:(?:rows|columns)\b[^>]*xsi:type="Qry:CustomDimension"/.test(e)).length;
}

/**
 * Create the characteristic structure: an empty CustomDimension on 1STRUC in rows or
 * columns, as the modeling tools write it, plus its asStartValue bookkeeping entry in
 * the filter. The structure numbers itself in its defaultHint. Order within the
 * container is document order, so position counts the characteristics and the key
 * figure structure already there; without it the structure goes last.
 */
export function addCharacteristicStructure(
  doc: string,
  container: string,
  position: number | undefined,
  description: string | undefined
): { doc: string; id: string } {
  checkPosition(position);
  if (findCharacteristicStructure(doc)) throw new Error('add_structure: the query already has a characteristic structure.');
  if (structureCount(doc) >= 2) throw new Error('add_structure: a query holds at most two structures.');
  const vid = allocateVirtualId(doc);
  const descEsc = escapeXml(description ?? 'Structure');
  const structure =
    `<Qry:${container} xsi:type="Qry:CustomDimension" id="${vid}" infoObjectName="1STRUC">\n` +
    `  <Qry:description ${description !== undefined ? 'default="false" ' : ''}value="${descEsc}"/>\n` +
    `  <Qry:defaultHint>\n    <Qry:value>${structureCount(doc) + 1}</Qry:value>\n  </Qry:defaultHint>\n` +
    `</Qry:${container}>`;

  const siblings = layoutElements(doc, container);
  let out: string;
  if (siblings.length === 0) {
    out = spliceBefore(doc, '<Qry:runtimeProperties', structure + '\n', 'characteristic structure insertion');
  } else {
    const at = position !== undefined && position < siblings.length ? siblings[position].start : siblings[siblings.length - 1].end;
    out = doc.slice(0, at) + (at === siblings[siblings.length - 1].end ? '\n' + structure : structure + '\n') + doc.slice(at);
  }
  const selFragment =
    `<Qry:selections xsi:type="Qry:StandardFilterSelection" dimension="${vid}" infoObject="1STRUC" usageType="asStartValue"/>`;
  out = insertIntoFilter(out, selFragment, 'characteristic structure: bookkeeping entry');
  return { doc: out, id: vid };
}

interface ResolvedComponent {
  componentId: string;
  description: string;
  subComponentXml: string;
  extraSubComponents: { id: string; xml: string }[];
}

/**
 * Resolve a reusable CKF or RKF into an embeddable subComponent plus its own
 * transitive subComponents (CKFs reference other CKFs). See
 * payloads/query_edit_delta_ckf_formula_virtualids.md and
 * payloads/query_edit_delta2_variables_structures_ranges.md §3: the component GET
 * returns a Qry:queryResource whose mainComponent (xsi:type Qry:CalculatedMeasure
 * resp. Qry:RestrictedMeasure) maps 1:1 into a Qry:subComponents element. If that
 * shape does not hold we stop rather than guess.
 */
async function resolveComponent(
  client: BwClient,
  componentName: string,
  kind: 'ckf' | 'rkf'
): Promise<ResolvedComponent> {
  const nameLower = componentName.toLowerCase();
  const nameUpper = componentName.toUpperCase();
  const accept = kind === 'ckf' ? ckfAccept() : rkfAccept();
  const expectedType = kind === 'ckf' ? 'Qry:CalculatedMeasure' : 'Qry:RestrictedMeasure';

  const { body } = await client.get(`/sap/bw/modeling/${kind}/${bwSeg(nameLower)}/a`, accept);

  const mainMatch = body.match(/<Qry:mainComponent\b[^>]*?(\/>|>[\s\S]*?<\/Qry:mainComponent>)/);
  const rootTag = body.match(/<([\w:]+)[\s>]/)?.[1] ?? '(unknown root)';
  const mainElement = mainMatch?.[0] ?? '';
  const openTag = mainElement.match(/^<Qry:mainComponent\b[^>]*?(?:\/?>)/)?.[0] ?? '';
  if (!mainMatch || !openTag.includes(`xsi:type="${expectedType}"`)) {
    throw new Error(
      `GET /sap/bw/modeling/${kind}/${nameLower}/a did not return a mainComponent with ` +
      `xsi:type="${expectedType}" (response root element: <${rootTag}>). Stopping instead of guessing.`
    );
  }

  const componentId = openTag.match(/\bid="([^"]+)"/)?.[1];
  if (!componentId) {
    throw new Error(`Could not determine the component id for ${kind.toUpperCase()} '${nameUpper}'.`);
  }
  // The attribute value is still escaped; the member builder escapes it again.
  const rawDescription = mainElement.match(/<Qry:description\b[^>]*\bvalue="([^"]*)"/)?.[1];
  const description = rawDescription !== undefined ? unescapeXml(rawDescription) : nameUpper;

  const subComponentXml = mainElement
    .replace(/^<Qry:mainComponent\b/, '<Qry:subComponents')
    .replace(/<\/Qry:mainComponent>$/, '</Qry:subComponents>');

  const extraSubComponents: { id: string; xml: string }[] = [];
  const scRe = /<Qry:subComponents\b[^>]*?(\/>|>[\s\S]*?<\/Qry:subComponents>)/g;
  let m: RegExpExecArray | null;
  while ((m = scRe.exec(body)) !== null) {
    const full = m[0];
    const scOpen = full.match(/^<Qry:subComponents\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    const id = scOpen.match(/\bid="([^"]+)"/)?.[1];
    if (id) extraSubComponents.push({ id, xml: full });
  }

  return { componentId, description, subComponentXml, extraSubComponents };
}

export interface ResolvedStructure {
  structureId: string;
  infoObjectName: string;
  technicalName: string;
  /** The structure's mainComponent renamed to the target container element. */
  containerXml: string;
  extraSubComponents: { id: string; xml: string }[];
}

/**
 * Resolve a reusable structure into a container element (rows/columns) that keeps
 * the structure's own identity, plus its referenced CKFs/RKFs as subComponents.
 * See payloads/query_edit_delta2_variables_structures_ranges.md §2: the structure
 * GET returns a Qry:queryResource whose mainComponent (xsi:type Qry:CustomDimension)
 * maps 1:1 into the container — nothing is renumbered, no !VIRTUAL ids. If that
 * shape does not hold we stop rather than guess.
 */
export async function resolveStructure(
  client: BwClient,
  structureName: string,
  target: 'rows' | 'columns'
): Promise<ResolvedStructure> {
  const nameLower = structureName.toLowerCase();
  const nameUpper = structureName.toUpperCase();

  const { body } = await client.get(`/sap/bw/modeling/structure/${bwSeg(nameLower)}/a`, structureAccept());

  const mainMatch = body.match(/<Qry:mainComponent\b[^>]*?(\/>|>[\s\S]*?<\/Qry:mainComponent>)/);
  const rootTag = body.match(/<([\w:]+)[\s>]/)?.[1] ?? '(unknown root)';
  const mainElement = mainMatch?.[0] ?? '';
  const openTag = mainElement.match(/^<Qry:mainComponent\b[^>]*?(?:\/?>)/)?.[0] ?? '';
  if (!mainMatch || !openTag.includes('xsi:type="Qry:CustomDimension"')) {
    throw new Error(
      `GET /sap/bw/modeling/structure/${nameLower}/a did not return a mainComponent with ` +
      `xsi:type="Qry:CustomDimension" (response root element: <${rootTag}>). Stopping instead of guessing.`
    );
  }

  const structureId = openTag.match(/\bid="([^"]+)"/)?.[1];
  if (!structureId) {
    throw new Error(`Could not determine the structure id for '${nameUpper}'.`);
  }
  const infoObjectName = openTag.match(/\binfoObjectName="([^"]+)"/)?.[1] ?? '';

  // Rename mainComponent -> the target container element, keeping every attribute
  // and child (the structure's full identity and member tree) verbatim.
  const containerXml = mainElement
    .replace(/^<Qry:mainComponent\b/, `<Qry:${target}`)
    .replace(/<\/Qry:mainComponent>$/, `</Qry:${target}>`);

  const extraSubComponents: { id: string; xml: string }[] = [];
  const scRe = /<Qry:subComponents\b[^>]*?(\/>|>[\s\S]*?<\/Qry:subComponents>)/g;
  let m: RegExpExecArray | null;
  while ((m = scRe.exec(body)) !== null) {
    const full = m[0];
    const scOpen = full.match(/^<Qry:subComponents\b[^>]*?(?:\/?>)/)?.[0] ?? full;
    const id = scOpen.match(/\bid="([^"]+)"/)?.[1];
    if (id) extraSubComponents.push({ id, xml: full });
  }

  return { structureId, infoObjectName, technicalName: nameUpper, containerXml, extraSubComponents };
}

/**
 * bw_update_query_key_figures — manage the key figure structure (CustomDimension
 * on 1KYFNM) of an existing BW Query: add basic key figures, add references to
 * reusable CKFs/RKFs (with optional local restrictions), add local formula
 * members, set member display and planning properties (decimals, hidden, sign
 * inversion, input readiness, disaggregation, constant selection) and exception
 * aggregation, and remove members. All operations are applied in one
 * read-modify-write save cycle (one PUT).
 *
 * Member operations target the query's 1KYFNM CustomDimension whether it is a
 * local structure (built here) or a reusable structure referenced via
 * bw_update_query_layout add_structure — findKeyFigureStructure matches both
 * forms (the reusable form only carries extra open-tag attributes).
 */
/** The InfoProvider a query is built on. */
export async function queryProviderName(client: BwClient, queryName: string): Promise<string> {
  const body = (await client.get(`/sap/bw/modeling/query/${bwSeg(queryName.toLowerCase())}/a`, queryAccept())).body;
  const provider = mainComponentProviderName(body);
  if (!provider) throw new Error(`Query '${queryName.toUpperCase()}' names no InfoProvider.`);
  return provider;
}

export async function bwUpdateQueryKeyFigures(
  client: BwClient,
  args: UpdateQueryKeyFiguresArgs
): Promise<string> {
  const ops = args.operations;
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new Error('operations must be a non-empty array.');
  }
  const structureTarget = args.structure_target ?? 'columns';
  if (!['rows', 'columns'].includes(structureTarget)) {
    throw new Error(`Invalid structure_target '${structureTarget}' (expected rows or columns).`);
  }
  const kind: StructureKind = args.structure ?? 'key_figures';
  if (!['key_figures', 'characteristics'].includes(kind)) {
    throw new Error(`Invalid structure '${kind}' (expected key_figures or characteristics).`);
  }
  for (const op of ops) {
    if (kind === 'characteristics' && ['add_key_figure', 'add_ckf', 'add_rkf'].includes(op.action)) {
      throw new Error(
        `${op.action} adds to the key figure structure; on the characteristic structure use add_selection.`
      );
    }
    if (kind === 'characteristics' && (op.parent !== undefined || op.inverse)) {
      throw new Error(`${op.action}: parent and inverse apply to the key figure structure only.`);
    }
    for (const r of op.restrictions ?? []) checkRestriction(r, op.action === 'set_member_restrictions');
    if (op.action === 'add_structure') {
      if (kind !== 'characteristics') {
        throw new Error(
          'add_structure creates the characteristic structure: set structure to "characteristics". ' +
            'The key figure structure is created by its first add operation.'
        );
      }
      checkPosition(op.position);
      // The server refuses an empty structure but saves the query anyway, inconsistent.
      if (!ops.slice(ops.indexOf(op) + 1).some((o) => o.action === 'add_selection')) {
        throw new Error(
          'add_structure: a structure cannot be saved empty — follow add_structure with at least one ' +
            'add_selection in the same call.'
        );
      }
      continue;
    }
    if (op.action === 'add_selection') {
      if (kind !== 'characteristics') {
        throw new Error('add_selection adds to the characteristic structure: set structure to "characteristics".');
      }
      if (!op.description) throw new Error('add_selection requires a description.');
      if (!op.restrictions || op.restrictions.length === 0) throw new Error('add_selection requires restrictions.');
      continue;
    }
    if (op.action === 'set_member_restrictions') {
      if (!op.member_id && !op.description && !op.component_name) {
        throw new Error('set_member_restrictions requires member_id, description, or component_name.');
      }
      if (!op.restrictions || op.restrictions.length === 0) {
        throw new Error('set_member_restrictions requires restrictions.');
      }
      continue;
    }
    if (op.action === 'duplicate_member') {
      if (!op.member_id && !op.description && !op.component_name) {
        throw new Error('duplicate_member requires member_id, description, or component_name.');
      }
      if (op.parent !== undefined || op.position !== undefined) {
        throw new Error('duplicate_member places the copy after the original; move it with set_member_properties.');
      }
      continue;
    }
    if (op.action === 'set_structure_properties') {
      if (op.visibility === undefined && op.suppress_zeros === undefined && op.technical_name === undefined) {
        throw new Error('set_structure_properties requires visibility, suppress_zeros or technical_name.');
      }
      applyStructureSettings('<Qry:rows></Qry:rows>', {
        visibility: op.visibility,
        suppress_zeros: op.suppress_zeros,
        technical_name: op.technical_name,
      });
      continue;
    }
    if (op.action === 'switch_hierarchy') {
      if (!op.from_hierarchy || !op.to_hierarchy) {
        throw new Error('switch_hierarchy requires from_hierarchy and to_hierarchy.');
      }
      if (op.node_map !== undefined && (typeof op.node_map !== 'object' || Array.isArray(op.node_map))) {
        throw new Error('node_map must be an object mapping old node names to new ones.');
      }
      op.hierarchy_date = normalizeHierarchyDate(op.hierarchy_date, 'switch_hierarchy: hierarchy_date');
      continue;
    }
    if (
      (op.action === 'add_key_figure' || op.action === 'add_ckf' || op.action === 'add_rkf') &&
      (normalizeExceptionAggregation(op.exception_aggregation) ||
        normalizeExceptionAggregation(op.properties?.exception_aggregation))
    ) {
      throw new Error(`${op.action}: ${SELECTION_MEMBER_EXC_AGG_ERROR}`);
    }
    if (op.exception_aggregation) excAggEl(op.exception_aggregation);
    if (op.action === 'add_key_figure') {
      if (!op.infoobject) throw new Error('add_key_figure requires an infoobject.');
    } else if (op.action === 'add_ckf' || op.action === 'add_rkf') {
      if (!op.component_name) throw new Error(`${op.action} requires a component_name.`);
    } else if (op.action === 'add_formula') {
      if (!op.description) throw new Error('add_formula requires a description.');
      if (op.formula === undefined || op.formula === null) throw new Error('add_formula requires a formula.');
    } else if (op.action === 'remove_member') {
      if (!op.description && !op.component_name && !op.member_id) {
        throw new Error('remove_member requires description, component_name, or member_id.');
      }
    } else if (op.action === 'set_member_properties') {
      if (!op.member_id && !op.description && !op.component_name) {
        throw new Error('set_member_properties requires member_id, description, or component_name.');
      }
      if (!op.properties && op.parent === undefined && op.position === undefined && !op.inverse) {
        throw new Error(
          'set_member_properties requires at least one of properties, parent, position, or inverse.'
        );
      }
      if (op.properties !== undefined && typeof op.properties !== 'object') {
        throw new Error('properties must be an object.');
      }
    } else {
      throw new Error(
        `Invalid action '${op.action}' (expected add_key_figure, add_ckf, add_rkf, add_formula, add_selection, ` +
        `add_structure, remove_member, set_member_properties, set_member_restrictions, switch_hierarchy, ` +
        `duplicate_member, or set_structure_properties).`
      );
    }
  }

  // Resolve every referenced CKF/RKF up front: the mutate callback is synchronous
  // but component resolution needs HTTP GETs. Each distinct component is fetched once.
  const resolvedComponents = new Map<string, ResolvedComponent>();
  for (const op of ops) {
    if (op.action === 'add_ckf' || op.action === 'add_rkf') {
      const kind = op.action === 'add_ckf' ? 'ckf' : 'rkf';
      const key = `${kind}:${op.component_name!.toLowerCase()}`;
      if (!resolvedComponents.has(key)) {
        resolvedComponents.set(key, await resolveComponent(client, op.component_name!, kind));
      }
    }
  }

  // A variable in a query formula is embedded as a subComponent, like a filter variable,
  // and referenced by that id.
  const formulaVariableNames = new Set<string>();
  for (const op of ops) {
    collectFormulaVariables(op.formula, formulaVariableNames);
    collectFormulaVariables(op.inverse?.formula, formulaVariableNames);
  }
  const conversionRequests = ops.flatMap((op) =>
    (['currency', 'unit'] as const).flatMap((kind) => {
      const spec = op.properties?.[`${kind}_conversion`];
      return spec ? [{ kind, spec }] : [];
    })
  );
  const conversions =
    conversionRequests.length > 0
      ? await prepareConversions(client, await queryProviderName(client, args.query_name), conversionRequests)
      : { elements: new Map<string, string>(), definitions: [] };
  const touchesConversions = ops.some((op) => op.properties?.currency_conversion !== undefined || op.properties?.unit_conversion !== undefined);
  const formulaVariables: ResolvedVariable[] = [];
  for (const name of formulaVariableNames) {
    const resolved = await resolveVariable(client, name);
    assertFormulaVariable(name, resolved.characteristic, resolved.subComponentXml);
    formulaVariables.push(resolved);
  }

  // A variable in a member restriction is embedded as a subComponent too.
  const restrictionVariables = await resolveRestrictionVariables(client, ops.flatMap((op) => op.restrictions ?? []));
  const switchTargets = await checkHierarchyNodes(client, args.query_name, kind, ops);

  const touchedCharacteristics = new Set<string>();
  for (const op of ops) for (const r of op.restrictions ?? []) touchedCharacteristics.add(r.infoobject.toUpperCase());

  const summary: string[] = [];
  const nodeKindChanges: NodeKindChange[] = [];
  const mutate = (xml: string): string => {
    let doc = xml;
    const conversionVariablesBefore = touchesConversions ? conversionVariableIds(doc) : undefined;
    doc = embedVariableDefinitions(doc, [...formulaVariables, ...restrictionVariables.definitions, ...conversions.definitions]);
    for (const op of ops) {
      if (op.action === 'add_key_figure') {
        const kyf = op.infoobject!.toUpperCase();
        const descEsc = escapeXml(op.description ?? kyf);
        const restrictionGroups = buildRestrictionGroups(op.restrictions, restrictionVariables);
        const vid = allocateVirtualId(doc);
        let memberXml = buildKeyFigureMember(vid, kyf, descEsc, op.description !== undefined, restrictionGroups);
        if (op.properties) memberXml = applyMemberProperties(memberXml, op.properties, doc, conversions.elements);
        doc = insertKeyFigureMember(doc, memberXml, structureTarget, { parent: op.parent, position: op.position });
        summary.push(`add key figure ${kyf}`);
      } else if (op.action === 'add_ckf' || op.action === 'add_rkf') {
        const kind = op.action === 'add_ckf' ? 'ckf' : 'rkf';
        const resolved = resolvedComponents.get(`${kind}:${op.component_name!.toLowerCase()}`)!;
        // Embed the component definition (and its transitive references) as
        // subComponents before mainComponent, skipping any already present.
        if (!hasSubComponentId(doc, resolved.componentId)) {
          doc = insertSubComponent(doc, resolved.subComponentXml);
        }
        for (const extra of resolved.extraSubComponents) {
          if (!hasSubComponentId(doc, extra.id)) {
            doc = insertSubComponent(doc, extra.xml);
          }
        }
        const descEsc = escapeXml(op.description ?? resolved.description);
        const restrictionGroups = buildRestrictionGroups(op.restrictions, restrictionVariables);
        // Warn (but still append — the server allows it) if the component is
        // already referenced by an existing member.
        const dupMemberId = findMemberReferencingComponent(doc, resolved.componentId);
        const vid = allocateVirtualId(doc);
        let memberXml = buildComponentMember(vid, resolved.componentId, descEsc, op.description !== undefined, restrictionGroups);
        if (op.properties) memberXml = applyMemberProperties(memberXml, op.properties, doc, conversions.elements);
        doc = insertKeyFigureMember(doc, memberXml, structureTarget, { parent: op.parent, position: op.position });
        let entry = `add ${kind.toUpperCase()} ${op.component_name!.toUpperCase()}`;
        if (dupMemberId) {
          entry = `WARNING: component already referenced by member ${dupMemberId} — duplicate mapname — ${entry}`;
        }
        summary.push(entry);
      } else if (op.action === 'add_formula') {
        // Operands resolve against the current document, so members referenced by
        // the formula must already exist (added earlier in this batch or before).
        const formulaXml = renderFormulaNode(op.formula!, doc, 'Qry:formulaToken', undefined, kind);
        const descEsc = escapeXml(op.description!);
        const vid = allocateVirtualId(doc);
        let memberXml = buildFormulaMember(vid, descEsc, formulaXml);
        if (op.exception_aggregation !== undefined) {
          memberXml = setMemberChildElement(memberXml, 'exceptionAggregation', excAggEl(op.exception_aggregation));
        }
        if (op.inverse) {
          // The new member is appended so that the inverse formula gets an id of its own.
          memberXml = withInverseFormula(memberXml, ...inverseFor(doc + memberXml, op.inverse, vid, op.description));
        }
        if (op.properties) memberXml = applyMemberProperties(memberXml, op.properties, doc, conversions.elements);
        doc =
          kind === 'characteristics'
            ? insertCharacteristicMember(doc, memberXml, op.position, 'add_formula')
            : insertKeyFigureMember(doc, memberXml, structureTarget, { parent: op.parent, position: op.position });
        summary.push(`add formula member '${op.description}'`);
      } else if (op.action === 'remove_member') {
        // resolveOneMember matches both MemberSelection and MemberFormula members.
        const { member, cdStart } = resolveOneMember(
          doc,
          { member_id: op.member_id, description: op.description, component_name: op.component_name },
          'remove_member',
          kind
        );
        const removedMember = member.full;
        doc = doc.slice(0, cdStart + member.start) + doc.slice(cdStart + member.end);
        // Drop subComponents the removed member referenced when nothing else in the
        // document still uses them (scanning component="..." and CINLink values).
        const refIds = new Set<string>();
        for (const cm of removedMember.matchAll(/\bcomponent="([^"]+)"/g)) refIds.add(cm[1]);
        const cin = cinLinkValue(removedMember);
        if (cin) refIds.add(cin);
        for (const id of refIds) {
          const stillUsed =
            new RegExp(`\\bcomponent="${escapeRegex(id)}"`).test(doc) ||
            doc.includes(`<Qry:value>${id}</Qry:value>`);
          if (!stillUsed) doc = removeSubComponentById(doc, id);
        }
        summary.push(`remove member ${member.id}${member.description ? ` (${member.description})` : ''}`);
      } else if (op.action === 'set_member_properties') {
        const { member, cdStart } = resolveOneMember(
          doc,
          { member_id: op.member_id, description: op.description, component_name: op.component_name },
          'set_member_properties',
          kind
        );
        let updated = op.inverse ? withInverseFormula(member.full, ...inverseFor(doc, op.inverse, member.id)) : member.full;
        if (op.properties) updated = applyMemberProperties(updated, op.properties, doc, conversions.elements);
        const label = `member ${member.id}${member.description ? ` (${member.description})` : ''}`;
        if (op.parent !== undefined || op.position !== undefined) {
          // Moving means removing the member first so the re-insert offsets are
          // computed against a document that no longer contains it. Without an
          // explicit parent the member stays on its current level.
          const targetParent = op.parent !== undefined ? op.parent || undefined : member.parentId;
          // Lifting a nested member back to the top level is the one move the
          // backend refuses: the save fails with "PARSE_CUSTDIMENSION cannot
          // process XML element childMembers" even though the document is
          // well-formed. Nesting, re-parenting and reordering all work.
          if (member.parentId !== undefined && targetParent === undefined) {
            throw new Error(
              `set_member_properties: member ${member.id}` +
              `${member.description ? ` (${member.description})` : ''} cannot be moved out of its parent ` +
              `to the top level — the backend rejects that save. Remove the member and add it again ` +
              `instead. Moving it to a different parent, or reordering it within its parent, does work.`
            );
          }
          doc = doc.slice(0, cdStart + member.start) + doc.slice(cdStart + member.end);
          doc =
            kind === 'characteristics'
              ? insertCharacteristicMember(doc, asTopLevelMember(updated), op.position, 'set_member_properties')
              : insertKeyFigureMember(doc, asTopLevelMember(updated), structureTarget, {
                  parent: targetParent,
                  position: op.position,
                });
          summary.push(
            kind === 'characteristics'
              ? `move ${label} to position ${op.position}`
              : `move ${label}${targetParent ? ` under ${targetParent}` : ' to the top level'}`
          );
        } else {
          doc = doc.slice(0, cdStart + member.start) + updated + doc.slice(cdStart + member.end);
          summary.push(`set properties on ${label}`);
        }
      } else if (op.action === 'add_structure') {
        const created = addCharacteristicStructure(doc, structureTarget, op.position, op.description);
        doc = created.doc;
        summary.push(
          `add characteristic structure in ${structureTarget}${op.position !== undefined ? ` at position ${op.position}` : ''}`
        );
      } else if (op.action === 'add_selection') {
        const vid = allocateVirtualId(doc);
        let memberXml = buildSelectionMember(vid, escapeXml(op.description!), op.restrictions!, restrictionVariables);
        if (op.properties) memberXml = applyMemberProperties(memberXml, op.properties, doc, conversions.elements);
        doc = insertCharacteristicMember(doc, memberXml, op.position, 'add_selection');
        summary.push(`add selection member '${op.description}'`);
      } else if (op.action === 'set_member_restrictions') {
        const { member, cdStart } = resolveOneMember(
          doc,
          { member_id: op.member_id, description: op.description, component_name: op.component_name },
          'set_member_restrictions',
          kind
        );
        if (!isSelectionMember(member.full)) {
          throw new Error(`set_member_restrictions: member ${member.id} is a formula and carries no restrictions.`);
        }
        let updated = member.full;
        const changes: string[] = [];
        for (const r of op.restrictions!) {
          const iobj = r.infoobject.toUpperCase();
          const remove = checkRestriction(r, true);
          updated = setMemberRestrictionGroup(updated, iobj, remove ? '' : buildRestrictionGroup(r, restrictionVariables));
          changes.push(remove ? `remove ${iobj}` : `${iobj}${r.hierarchy ? ` in hierarchy ${r.hierarchy.toUpperCase()}` : ''}`);
        }
        doc = doc.slice(0, cdStart + member.start) + updated + doc.slice(cdStart + member.end);
        summary.push(
          `set restrictions on member ${member.id}${member.description ? ` (${member.description})` : ''}: ${changes.join(', ')}`
        );
      } else if (op.action === 'duplicate_member') {
        const { member, cdStart } = resolveOneMember(
          doc,
          { member_id: op.member_id, description: op.description, component_name: op.component_name },
          'duplicate_member',
          kind
        );
        if (member.tag === 'childFormulas') {
          throw new Error(`duplicate_member: member ${member.id} is an inverse formula and is copied with its formula only.`);
        }
        const copy = copyMemberElement(member.full, doc);
        const copyXml = op.properties ? applyMemberProperties(copy.xml, op.properties, doc, conversions.elements) : copy.xml;
        doc = doc.slice(0, cdStart + member.end) + '\n' + copyXml + doc.slice(cdStart + member.end);
        summary.push(
          `duplicate member ${member.id}${member.description ? ` (${member.description})` : ''}` +
            (copy.count > 1 ? ` with ${copy.count - 1} nested member(s)` : '')
        );
      } else if (op.action === 'set_structure_properties') {
        const cd = findStructure(doc, kind);
        const label = kind === 'characteristics' ? 'characteristic' : 'key figure';
        if (!cd) throw new Error(`set_structure_properties: query has no ${label} structure.`);
        if (/^<Qry:(?:rows|columns)\b[^>]*\breusable="true"/.test(cd.element)) {
          throw new Error(
            `set_structure_properties: the ${label} structure is the reusable structure ` +
              `'${cd.element.match(/^<[^>]*\btechnicalName="([^"]*)"/)?.[1] ?? ''}'; its display settings belong to that ` +
              'structure (bw_update_structure) and apply to every query using it.'
          );
        }
        if (op.technical_name !== undefined) {
          const name = normalizeMemberTechnicalName(op.technical_name);
          const own = cd.element.slice(0, Math.max(0, cd.element.search(/<Qry:members\b/)) || cd.element.length);
          if (!own.includes(`<Qry:mapName>${name}</Qry:mapName>`) && doc.includes(`<Qry:mapName>${name}</Qry:mapName>`)) {
            throw new Error(`technical_name '${name}' is already used in this query; technical names are unique.`);
          }
        }
        const updated = applyStructureSettings(cd.element, {
          visibility: op.visibility,
          suppress_zeros: op.suppress_zeros,
          technical_name: op.technical_name,
        });
        doc = doc.slice(0, cd.start) + updated + doc.slice(cd.end);
        summary.push(`set display settings of the ${label} structure`);
      } else if (op.action === 'switch_hierarchy') {
        const from = op.from_hierarchy!.toUpperCase();
        const to = op.to_hierarchy!.toUpperCase();
        let start: number;
        let end: number;
        let scope: string;
        if (op.member_id || op.description || op.component_name) {
          const { member, cdStart } = resolveOneMember(
            doc,
            { member_id: op.member_id, description: op.description, component_name: op.component_name },
            'switch_hierarchy',
            kind
          );
          start = cdStart + member.start;
          end = cdStart + member.end;
          scope = `member ${member.id}${member.description ? ` (${member.description})` : ''}`;
        } else {
          const cd = findStructure(doc, kind);
          if (!cd) throw new Error(`switch_hierarchy: query has no ${kind === 'characteristics' ? 'characteristic' : 'key figure'} structure.`);
          start = cd.start;
          end = cd.end;
          scope = `the ${kind === 'characteristics' ? 'characteristic' : 'key figure'} structure`;
        }
        const switched = switchHierarchyInXml(doc.slice(start, end), from, to, op.node_map, switchTargets.get(op), refOf(op));
        if (switched.count === 0) {
          throw new Error(`switch_hierarchy: no node restriction on hierarchy '${from}' found in ${scope}.`);
        }
        doc = doc.slice(0, start) + switched.xml + doc.slice(end);
        summary.push(`switch ${switched.count} node restriction(s) in ${scope} from ${from} to ${to}`);
        nodeKindChanges.push(...switched.kindChanges);
      }
    }
    // The modeling tools refuse a characteristic restricted in both structures.
    const keyFigures = findKeyFigureStructure(doc);
    const characteristics = findCharacteristicStructure(doc);
    if (keyFigures && characteristics && touchedCharacteristics.size > 0) {
      const inKeyFigures = restrictedCharacteristics(keyFigures.element);
      const both = [...restrictedCharacteristics(characteristics.element)].filter(
        (c) => inKeyFigures.has(c) && touchedCharacteristics.has(c)
      );
      if (both.length > 0) {
        throw new Error(
          `${both.join(', ')} would be restricted in both structures of the query. A characteristic can be ` +
          `used in only one of the two structures.`
        );
      }
    }
    return conversionVariablesBefore ? dropUnusedConversionVariables(doc, conversionVariablesBefore) : doc;
  };

  const { messages } = await withQueryDocument(client, args.query_name, mutate, args.transport);
  return JSON.stringify({
    success: true,
    query_name: args.query_name.toUpperCase(),
    applied_operations: summary,
    check_messages: messages,
    ...(nodeKindChanges.length > 0
      ? {
          warning:
            `${nodeKindChanges.length} node(s) changed their kind in the switch: the target hierarchy does not have the name ` +
            'as the same kind. Check them in node_kind_changed; name the intended node with node_map where it is called differently there.',
          node_kind_changed: nodeKindChanges,
        }
      : {}),
  });
}

// ── Query-level settings ─────────────────────────────────────────────────────

export interface HierarchyDisplay {
  active?: boolean;
  /** Display level; written two-digit (e.g. 5 → "05"). */
  level?: number;
}

export interface DocumentLinks {
  info_provider?: boolean;
  master_data?: boolean;
  meta_data?: boolean;
}

export interface UpdateQuerySettingsArgs {
  query_name: string;
  description?: string;
  zero_suppression_rows?: boolean;
  zero_suppression_columns?: boolean;
  /** Which values the zero suppression looks at. */
  zero_suppression_mode?: string;
  /** Key date: "system" for the system date, or a fixed date (YYYYMMDD or YYYY-MM-DD). */
  key_date?: string;
  /** Variable on 0CALDAY supplying the key date. */
  key_date_variable?: string;
  /** Remote access: by OLE DB for OLAP, as Easy Query, by OData. */
  rfc_enabled?: boolean;
  easy_query?: boolean;
  odata_support?: boolean;
  /** Generate an external SAP HANA view for the query. */
  hana_view?: boolean;
  result_position_top?: boolean;
  result_position_left?: boolean;
  sign_presentation?: string;
  suppress_repeated_key_values?: boolean;
  show_scaling_factor?: boolean;
  adjust_formatting?: boolean;
  zero_presentation_kind?: string;
  zero_presentation_custom_value?: string;
  hierarchy_display_rows?: HierarchyDisplay;
  hierarchy_display_columns?: HierarchyDisplay;
  document_links?: DocumentLinks;
  used_as_infoprovider?: boolean;
  planning_input_mode?: boolean;
  planning_new_lines?: boolean;
  planning_read_posted?: boolean;
  variable_order?: string[];
  /** Runtime properties to override (a value) or to let follow the InfoProvider again (null); {} lists them. */
  runtime_properties?: RuntimePropertyInput;
  transport?: string;
}

/**
 * Set attributes on the query's own planning element. Members carry a planning element of the
 * same name, so the one meant is recognised by the attributes only the query-level element has.
 */
function setQueryPlanningAttrs(doc: string, attrs: Record<string, string>): string {
  const region = locateMainComponentRegion(doc, 'planning settings');
  const sub = doc.slice(region.start, region.end);
  const m = /<Qry:planning\b(?=[^>]*\s(?:inputMode|symmetrical|newLines|readPosted)=)[^>]*?\/>/.exec(sub);
  if (!m) throw new Error('The query document has no query-level planning element (planning settings).');
  let element = m[0];
  for (const [name, value] of Object.entries(attrs)) {
    const attrRe = new RegExp(`\\s${escapeRegex(name)}="[^"]*"`);
    const replacement = ` ${name}="${value}"`;
    element = attrRe.test(element) ? element.replace(attrRe, replacement) : element.replace(/\/>$/, `${replacement}/>`);
  }
  const absStart = region.start + m.index;
  return doc.slice(0, absStart) + element + doc.slice(absStart + m[0].length);
}

/**
 * Reorder the variables of a query. The variable screen shows them in the order of their
 * components in the document; components of other kinds keep their places, and variables that
 * are not named follow the named ones in their current order.
 */
export function reorderQueryVariables(doc: string, order: string[]): string {
  const wanted = order.map((n) => n.trim().toUpperCase());
  const duplicate = wanted.find((n, i) => wanted.indexOf(n) !== i);
  if (duplicate) throw new Error(`variable_order names ${duplicate} more than once.`);

  const slots: { start: number; end: number; full: string; name: string }[] = [];
  const re = /<Qry:subComponents\b[^>]*?(\/>|>[\s\S]*?<\/Qry:subComponents>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(doc)) !== null) {
    const openTag = m[0].match(/^<Qry:subComponents\b[^>]*?(?:\/?>)/)?.[0] ?? m[0];
    if (!/xsi:type="Qry:Variable"/.test(openTag)) continue;
    slots.push({
      start: m.index,
      end: m.index + m[0].length,
      full: m[0],
      name: (openTag.match(/\btechnicalName="([^"]+)"/)?.[1] ?? '').toUpperCase(),
    });
  }
  const missing = wanted.filter((n) => !slots.some((s) => s.name === n));
  if (missing.length > 0) {
    throw new Error(
      `variable_order names ${missing.join(', ')}, which the query does not use. ` +
      `Variables of the query: ${slots.map((s) => s.name).join(', ') || '(none)'}.`
    );
  }
  const reordered = [
    ...wanted.map((n) => slots.find((s) => s.name === n)!),
    ...slots.filter((s) => !wanted.includes(s.name)),
  ];
  let out = doc;
  for (let i = slots.length - 1; i >= 0; i--) {
    out = out.slice(0, slots[i].start) + reordered[i].full + out.slice(slots[i].end);
  }
  return out;
}

/**
 * Set attributes on an existing self-closing settings element inside the
 * mainComponent region (the GET always returns the expanded element forms). Each
 * attribute is replaced in place, or appended if absent. Errors when the element
 * itself is missing rather than inventing one.
 */
function setSettingElementAttrs(
  doc: string,
  tag: string,
  attrs: Record<string, string>,
  context: string
): string {
  const region = locateMainComponentRegion(doc, context);
  const sub = doc.slice(region.start, region.end);
  const m = new RegExp(`<Qry:${tag}\\b[^>]*?/>`).exec(sub);
  if (!m) {
    throw new Error(`Setting element <Qry:${tag}/> is missing from the query document (${context}).`);
  }
  let element = m[0];
  for (const [name, value] of Object.entries(attrs)) {
    const attrRe = new RegExp(`\\s${escapeRegex(name)}="[^"]*"`);
    const replacement = ` ${name}="${value}"`;
    element = attrRe.test(element) ? element.replace(attrRe, replacement) : element.replace(/\/>$/, `${replacement}/>`);
  }
  const absStart = region.start + m.index;
  return doc.slice(0, absStart) + element + doc.slice(absStart + m[0].length);
}

/** Set an attribute on the mainComponent open tag (replace in place, or add if absent). */
function setMainComponentAttr(doc: string, name: string, value: string): string {
  const start = doc.indexOf('<Qry:mainComponent');
  if (start < 0) throw new Error(`Could not locate '<Qry:mainComponent' in the query document (settings).`);
  const openEnd = doc.indexOf('>', start);
  let openTag = doc.slice(start, openEnd + 1);
  const attrRe = new RegExp(`\\s${escapeRegex(name)}="[^"]*"`);
  const replacement = ` ${name}="${value}"`;
  openTag = attrRe.test(openTag)
    ? openTag.replace(attrRe, replacement)
    : openTag.replace(/^<Qry:mainComponent\b/, `<Qry:mainComponent${replacement}`);
  return doc.slice(0, start) + openTag + doc.slice(openEnd + 1);
}

/** Set the entityProperties adtCore:description attribute (replace in place, or add if absent). */
function setEntityPropertiesDescription(doc: string, descEsc: string): string {
  const region = locateMainComponentRegion(doc, 'entityProperties description');
  const sub = doc.slice(region.start, region.end);
  const m = /<Qry:entityProperties\b[^>]*>/.exec(sub);
  if (!m) throw new Error('entityProperties element is missing from the query document (settings).');
  let openTag = m[0];
  const attrRe = /\sadtCore:description="[^"]*"/;
  const replacement = ` adtCore:description="${descEsc}"`;
  openTag = attrRe.test(openTag)
    ? openTag.replace(attrRe, replacement)
    : openTag.replace(/^<Qry:entityProperties\b/, `<Qry:entityProperties${replacement}`);
  const absStart = region.start + m.index;
  return doc.slice(0, absStart) + openTag + doc.slice(absStart + m[0].length);
}

/** Replace the query-level Qry:description element and the adtCore:description attribute. */
function setQueryDescription(doc: string, descEsc: string): string {
  const region = locateMainComponentRegion(doc, 'query description');
  const sub = doc.slice(region.start, region.end);
  const m = /<Qry:description\b[^>]*?(\/>|>[\s\S]*?<\/Qry:description>)/.exec(sub);
  if (!m) throw new Error('Query description element is missing from the query document (settings).');
  const newEl = `<Qry:description default="false" value="${descEsc}"/>`;
  const absStart = region.start + m.index;
  const out = doc.slice(0, absStart) + newEl + doc.slice(absStart + m[0].length);
  return setEntityPropertiesDescription(out, descEsc);
}

/**
 * bw_update_query_settings — change query-level display and behaviour settings of
 * an existing BW Query via the shared read-modify-write engine (one PUT). Only the
 * provided settings are applied; the provider, technical name, and package cannot
 * be changed.
 */
export const SIGN_PRESENTATIONS = ['inFrontOf', 'behind', 'inBrackets'];
export const ZERO_SUPPRESSION_MODES = ['forResultsOnly', 'forAllValues'];

const REMOTE_ACCESS_SWITCHES: [keyof UpdateQuerySettingsArgs, string][] = [
  ['rfc_enabled', 'rfcEnabled'],
  ['easy_query', 'easyQuery'],
  ['odata_support', 'odataSupport'],
  ['hana_view', 'hanaView'],
];

/**
 * The remote access switches the saved query does not carry as requested. The backend drops
 * one it cannot honour, for example an SAP HANA view on a provider without one, and still
 * reports the query as consistent.
 */
export function remoteAccessNotApplied(savedDoc: string, args: UpdateQuerySettingsArgs): string[] {
  const start = savedDoc.indexOf('<Qry:mainComponent');
  const openTag = start < 0 ? '' : savedDoc.slice(start, savedDoc.indexOf('>', start) + 1);
  const out: string[] = [];
  for (const [arg, attr] of REMOTE_ACCESS_SWITCHES) {
    const wanted = args[arg] as boolean | undefined;
    if (wanted === undefined) continue;
    const stored = openTag.includes(` ${attr}="true"`);
    if (stored !== wanted) out.push(arg as string);
  }
  return out;
}

/** A key date as the query stores it (YYYYMMDD), from that form or from YYYY-MM-DD. */
export function keyDateLiteral(value: string): string {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value.trim());
  const valid = m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= 31;
  if (!m || !valid) throw new Error(`Invalid key_date '${value}' (expected "system", YYYYMMDD or YYYY-MM-DD).`);
  return `${m[1]}${m[2]}${m[3]}`;
}

/**
 * Replace the key date of the query: the system date, a fixed date, or a variable given by
 * name and component id. Returns the document and the id of the variable it referenced before.
 */
export function setQueryKeyDate(
  doc: string,
  keyDate: { kind: 'system' } | { kind: 'fixed'; date: string } | { kind: 'variable'; name: string; componentId: string }
): { doc: string; previousVariable?: string } {
  const region = locateMainComponentRegion(doc, 'key date');
  const sub = doc.slice(region.start, region.end);
  const m = /<Qry:keyDate\b[^>]*?(\/>|>[\s\S]*?<\/Qry:keyDate>)/.exec(sub);
  if (!m) throw new Error('The query document has no key date element.');
  const previousVariable = m[0].match(/<Qry:variable>([^<]+)<\/Qry:variable>/)?.[1];
  let element: string;
  if (keyDate.kind === 'system') {
    element = '<Qry:keyDate default="true"/>';
  } else if (keyDate.kind === 'fixed') {
    element = `<Qry:keyDate default="false"><Qry:type>Value</Qry:type><Qry:value>${keyDate.date}</Qry:value></Qry:keyDate>`;
  } else {
    element = `<Qry:keyDate default="false"><Qry:type>VariableCIN</Qry:type><Qry:value>${escapeXml(keyDate.name)}</Qry:value><Qry:variable>${keyDate.componentId}</Qry:variable></Qry:keyDate>`;
  }
  const at = region.start + m.index;
  return { doc: doc.slice(0, at) + element + doc.slice(at + m[0].length), previousVariable };
}
export const ZERO_PRESENTATION_KINDS = ['withCurrency', 'withoutCurrency', 'asSpace', 'custom'];

/** The literal as the model spells it. BW replaces a literal it does not know with the default and reports success. */
export function settingLiteral(parameter: string, value: string, literals: string[]): string {
  const hit = literals.find((l) => l.toLowerCase() === value.trim().toLowerCase());
  if (!hit) throw new Error(`${parameter} "${value}" is not valid; use one of ${literals.join(', ')}.`);
  return hit;
}

export async function bwUpdateQuerySettings(
  client: BwClient,
  args: UpdateQuerySettingsArgs
): Promise<string> {
  const settingKeys = Object.keys(args).filter(
    (k) => k !== 'query_name' && (args as unknown as Record<string, unknown>)[k] !== undefined
  );
  if (settingKeys.length === 0) {
    throw new Error('bw_update_query_settings requires at least one setting to change.');
  }

  const bool = (b: boolean) => (b ? 'true' : 'false');
  const applied: string[] = [];

  let runtimeRules: RuntimeRule[] = [];
  if (args.runtime_properties !== undefined) {
    if (args.runtime_properties === null || typeof args.runtime_properties !== 'object' || Array.isArray(args.runtime_properties)) {
      throw new Error('runtime_properties takes an object of property names and values.');
    }
    runtimeRules = await fetchRuntimeRules(client, args.query_name);
    if (runtimeRules.length === 0) {
      throw new Error('The system returned no rules for the runtime properties of this query, so they cannot be checked.');
    }
    if (Object.keys(args.runtime_properties).length === 0) {
      if (settingKeys.length > 1) {
        throw new Error('An empty runtime_properties lists what can be set and saves nothing; give it without other settings.');
      }
      const current = await client.get(`/sap/bw/modeling/query/${bwSeg(args.query_name.toLowerCase())}/a`, queryAccept());
      return JSON.stringify({
        success: true,
        query_name: args.query_name.toUpperCase(),
        saved: false,
        runtime_property_options: listRuntimeOptions(readRuntimeAttributes(current.body), runtimeRules),
        note: 'A property without "value" follows the InfoProvider and takes the default shown. Nothing was changed.',
      });
    }
  }

  if (args.key_date !== undefined && args.key_date_variable !== undefined) {
    throw new Error('Give either key_date or key_date_variable, not both.');
  }
  const fixedKeyDate = args.key_date !== undefined && args.key_date.toLowerCase() !== 'system' ? keyDateLiteral(args.key_date) : undefined;
  let keyDateVariable: ResolvedVariable | undefined;
  if (args.key_date_variable !== undefined) {
    keyDateVariable = await resolveVariable(client, args.key_date_variable);
    if (keyDateVariable.characteristic !== '0CALDAY') {
      throw new Error(
        `Variable '${args.key_date_variable.toUpperCase()}' is defined on '${keyDateVariable.characteristic}'; the key date takes a variable on 0CALDAY.`
      );
    }
    if (variableSelectionType(keyDateVariable.subComponentXml) !== 'areaSelection' || !/<Qry:represents>SingleValue<\/Qry:represents>/.test(keyDateVariable.subComponentXml)) {
      throw new Error(`Variable '${args.key_date_variable.toUpperCase()}' is not a single value variable; the key date needs one.`);
    }
  }

  const applyHierarchy = (doc: string, tag: string, h: HierarchyDisplay, context: string): string => {
    const attrs: Record<string, string> = {};
    if (h.active !== undefined) attrs['active'] = bool(h.active);
    if (h.level !== undefined) {
      if (!Number.isInteger(h.level) || h.level < 0) throw new Error(`${context}: level must be a non-negative integer.`);
      attrs['level'] = String(h.level).padStart(2, '0');
    }
    if (Object.keys(attrs).length === 0) throw new Error(`${context}: provide active and/or level.`);
    return setSettingElementAttrs(doc, tag, attrs, context);
  };

  const mutate = (xml: string): string => {
    let doc = xml;

    if (args.description !== undefined) {
      doc = setQueryDescription(doc, escapeXml(args.description));
      applied.push('description');
    }

    const zs: Record<string, string> = {};
    if (args.zero_suppression_rows !== undefined) zs['rows'] = bool(args.zero_suppression_rows);
    if (args.zero_suppression_columns !== undefined) zs['columns'] = bool(args.zero_suppression_columns);
    if (args.zero_suppression_mode !== undefined) {
      zs['mode'] = settingLiteral('zero_suppression_mode', args.zero_suppression_mode, ZERO_SUPPRESSION_MODES);
    }
    if (Object.keys(zs).length > 0) {
      doc = setSettingElementAttrs(doc, 'zeroSuppression', zs, 'zero suppression');
      applied.push('zero_suppression');
    }

    const rp: Record<string, string> = {};
    if (args.result_position_top !== undefined) rp['onTop'] = bool(args.result_position_top);
    if (args.result_position_left !== undefined) rp['onLeft'] = bool(args.result_position_left);
    if (Object.keys(rp).length > 0) {
      doc = setSettingElementAttrs(doc, 'resultPosition', rp, 'result position');
      applied.push('result_position');
    }

    const zp: Record<string, string> = {};
    if (args.zero_presentation_kind !== undefined) zp['kind'] = settingLiteral('zero_presentation_kind', args.zero_presentation_kind, ZERO_PRESENTATION_KINDS);
    if (args.zero_presentation_custom_value !== undefined) zp['customValue'] = escapeXml(args.zero_presentation_custom_value);
    if (Object.keys(zp).length > 0) {
      doc = setSettingElementAttrs(doc, 'zeroPresentation', zp, 'zero presentation');
      applied.push('zero_presentation');
    }

    if (args.hierarchy_display_rows) {
      doc = applyHierarchy(doc, 'uniDispHierRows', args.hierarchy_display_rows, 'hierarchy display rows');
      applied.push('hierarchy_display_rows');
    }
    if (args.hierarchy_display_columns) {
      doc = applyHierarchy(doc, 'uniDispHierCols', args.hierarchy_display_columns, 'hierarchy display columns');
      applied.push('hierarchy_display_columns');
    }

    if (args.document_links) {
      const dl: Record<string, string> = {};
      if (args.document_links.info_provider !== undefined) dl['infoProvider'] = bool(args.document_links.info_provider);
      if (args.document_links.master_data !== undefined) dl['masterData'] = bool(args.document_links.master_data);
      if (args.document_links.meta_data !== undefined) dl['metaData'] = bool(args.document_links.meta_data);
      if (Object.keys(dl).length > 0) {
        doc = setSettingElementAttrs(doc, 'documentLinks', dl, 'document links');
        applied.push('document_links');
      }
    }

    if (args.sign_presentation !== undefined) {
      doc = setMainComponentAttr(doc, 'signPresentation', settingLiteral('sign_presentation', args.sign_presentation, SIGN_PRESENTATIONS));
      applied.push('sign_presentation');
    }
    if (args.suppress_repeated_key_values !== undefined) {
      doc = setMainComponentAttr(doc, 'suppressRepeatedKeyValues', bool(args.suppress_repeated_key_values));
      applied.push('suppress_repeated_key_values');
    }
    if (args.show_scaling_factor !== undefined) {
      doc = setMainComponentAttr(doc, 'showScalingFactor', bool(args.show_scaling_factor));
      applied.push('show_scaling_factor');
    }
    if (args.adjust_formatting !== undefined) {
      doc = setMainComponentAttr(doc, 'adjustFormatting', bool(args.adjust_formatting));
      applied.push('adjust_formatting');
    }
    for (const [arg, attr] of REMOTE_ACCESS_SWITCHES) {
      const value = args[arg] as boolean | undefined;
      if (value === undefined) continue;
      doc = setMainComponentAttr(doc, attr, bool(value));
      applied.push(arg);
    }
    if (args.key_date !== undefined || keyDateVariable) {
      if (keyDateVariable) doc = embedVariableDefinitions(doc, [keyDateVariable]);
      const result = setQueryKeyDate(
        doc,
        keyDateVariable
          ? { kind: 'variable', name: args.key_date_variable!.toUpperCase(), componentId: keyDateVariable.componentId }
          : fixedKeyDate
            ? { kind: 'fixed', date: fixedKeyDate }
            : { kind: 'system' }
      );
      doc = result.doc;
      if (result.previousVariable && result.previousVariable !== keyDateVariable?.componentId) {
        doc = dropUnreferencedVariables(doc, [result.previousVariable]);
      }
      applied.push('key_date');
    }
    if (args.used_as_infoprovider !== undefined) {
      doc = setSettingElementAttrs(doc, 'runtimeProperties', { infoProviderSupport: bool(args.used_as_infoprovider) }, 'runtime properties');
      applied.push('used_as_infoprovider');
    }

    const pl: Record<string, string> = {};
    if (args.planning_input_mode !== undefined) pl['inputMode'] = bool(args.planning_input_mode);
    if (args.planning_new_lines !== undefined) pl['newLines'] = bool(args.planning_new_lines);
    if (args.planning_read_posted !== undefined) pl['readPosted'] = bool(args.planning_read_posted);
    if (Object.keys(pl).length > 0) {
      doc = setQueryPlanningAttrs(doc, pl);
      applied.push('planning');
    }

    if (args.variable_order !== undefined) {
      if (!Array.isArray(args.variable_order) || args.variable_order.length === 0) {
        throw new Error('variable_order must name at least one variable.');
      }
      doc = reorderQueryVariables(doc, args.variable_order);
      applied.push('variable_order');
    }

    if (args.runtime_properties !== undefined) {
      const result = applyRuntimeProperties(readRuntimeAttributes(doc), args.runtime_properties, runtimeRules);
      doc = writeRuntimeAttributes(doc, result.attrs);
      applied.push(...result.applied);
    }

    return doc;
  };

  const { messages } = await withQueryDocument(client, args.query_name, mutate, args.transport);
  let notApplied: string[] = [];
  if (REMOTE_ACCESS_SWITCHES.some(([arg]) => args[arg] !== undefined)) {
    const saved = await client.get(`/sap/bw/modeling/query/${bwSeg(args.query_name.toLowerCase())}/a?forceCacheUpdate=true`, queryAccept());
    notApplied = remoteAccessNotApplied(saved.body, args);
  }
  return JSON.stringify({
    success: true,
    query_name: args.query_name.toUpperCase(),
    applied_settings: applied.filter((a) => !notApplied.includes(a)),
    ...(notApplied.length > 0
      ? {
          not_applied: notApplied,
          note: 'The backend saved the query without these switches; the check messages say why where it gives a reason.',
        }
      : {}),
    check_messages: messages,
  });
}
