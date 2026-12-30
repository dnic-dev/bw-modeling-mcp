import { XMLParser } from 'fast-xml-parser';
import { resolveLogonUser } from './logon_user.js';
import {
  BwClient,
  createClientFromEnv,
  lockSessionHeader,
  MEDIA_TYPES,
  resolveMasterSystem,
  bwSeg,
  stripInfoAreaSentinel,
} from '../bw-client.js';
import { readForSave, emptyTextNote, type SaveRead } from './query_update.js';
import { PRIORITY_PROPERTIES } from './query_priorities.js';
import { describeRuntimeProperties, fetchRuntimeRules, readRuntimeAttributes, type RuntimeRule } from './query_runtime.js';

// Fallback version range used when the discovery document does not advertise a
// query media type. The exact query version depends on the BW backend SP level,
// so the version actually accepted by the system is read from discovery at
// startup (MEDIA_TYPES['query']) and preferred over this static list.
const QUERY_ACCEPT =
  'application/vnd.sap.bw.modeling.query-v1_8_0+xml, ' +
  'application/vnd.sap.bw.modeling.query-v1_9_0+xml, ' +
  'application/vnd.sap.bw.modeling.query-v1_10_0+xml, ' +
  'application/vnd.sap.bw.modeling.query-v1_11_0+xml';

// Accept header for the query creation lock (matches the Eclipse wizard trace).
export const QUERY_ACCEPT_LIST =
  'application/vnd.sap.bw.modeling.query-v1_8_0+xml, ' +
  'application/vnd.sap.bw.modeling.query-v1_9_0+xml, ' +
  'application/vnd.sap.bw.modeling.query-v1_10_0+xml, ' +
  'application/vnd.sap.bw.modeling.query-v1_11_0+xml';
// Media type used for the create POST body and its Accept header.
export const QUERY_V11 = 'application/vnd.sap.bw.modeling.query-v1_11_0+xml';

/**
 * Accept header for query GETs: the discovery-advertised media type first (so
 * systems on a higher or lower SP level negotiate correctly), with the static
 * version range kept as a fallback.
 */
export function queryAccept(): string {
  const discovered = MEDIA_TYPES['query'];
  return discovered ? `${discovered}, ${QUERY_ACCEPT}` : QUERY_ACCEPT;
}

// Concrete variable media type observed in the wire trace, and the fallback version
// range built from it. The variable resource has its own media type — a query-media-type
// Accept is rejected with HTTP 406 — and the range matches the Accept list Eclipse sends
// (see payloads/trace_20260710.log).
const VARIABLE_V10 = 'application/vnd.sap.bw.modeling.variable-v1_10_0+xml';

const VARIABLE_ACCEPT =
  'application/vnd.sap.bw.modeling.variable-v1_8_0+xml, ' +
  'application/vnd.sap.bw.modeling.variable-v1_9_0+xml, ' +
  VARIABLE_V10;

/**
 * Accept header for variable GETs: the discovery-advertised variable media type
 * first (so systems on a higher or lower SP level negotiate correctly), with the
 * static version range kept as a fallback.
 *
 * This is the single definition for the variable resource — the read tools, the
 * create flow and the update flow all negotiate through it, so a system on a
 * different SP level cannot be right for one of them and wrong for the others.
 */
export function variableAccept(): string {
  const discovered = MEDIA_TYPES['variable'];
  return discovered ? `${discovered}, ${VARIABLE_ACCEPT}` : VARIABLE_ACCEPT;
}

/**
 * Media type for variable write requests (create POST body / update PUT). Same shape
 * as queryWriteMediaType and rkfWriteMediaType: a Content-Type may name exactly one
 * version, so it comes from discovery where the backend advertises it.
 */
export function variableWriteMediaType(): string {
  return MEDIA_TYPES['variable'] ?? VARIABLE_V10;
}

// Fallback version ranges for the CKF and RKF resources (each has its own media
// type). Kept here alongside the other Accept helpers so the query read and
// write tools negotiate these components consistently.
const CKF_ACCEPT =
  'application/vnd.sap.bw.modeling.ckf-v1_8_0+xml, ' +
  'application/vnd.sap.bw.modeling.ckf-v1_9_0+xml, ' +
  'application/vnd.sap.bw.modeling.ckf-v1_10_0+xml';

const RKF_ACCEPT =
  'application/vnd.sap.bw.modeling.rkf-v1_8_0+xml, ' +
  'application/vnd.sap.bw.modeling.rkf-v1_9_0+xml, ' +
  'application/vnd.sap.bw.modeling.rkf-v1_10_0+xml';

/** Accept header for CKF GETs: discovery-advertised media type first, static range as fallback. */
export function ckfAccept(): string {
  const discovered = MEDIA_TYPES['ckf'];
  return discovered ? `${discovered}, ${CKF_ACCEPT}` : CKF_ACCEPT;
}

/** Accept header for RKF GETs: discovery-advertised media type first, static range as fallback. */
export function rkfAccept(): string {
  const discovered = MEDIA_TYPES['rkf'];
  return discovered ? `${discovered}, ${RKF_ACCEPT}` : RKF_ACCEPT;
}

// Concrete RKF media type observed in the create/update wire trace. Kept as a
// static fallback for the RKF write flow when discovery advertises no rkf entry.
const RKF_V10 = 'application/vnd.sap.bw.modeling.rkf-v1_10_0+xml';

/**
 * Media type for RKF write requests (create POST body / update PUT). Prefers the
 * version the backend advertises via discovery so systems on a different SP level
 * do not reject the write with HTTP 415; falls back to the traced v1_10_0 type.
 */
export function rkfWriteMediaType(): string {
  return MEDIA_TYPES['rkf'] ?? RKF_V10;
}

// Fallback version range for the reusable structure resource (v1_9_0 is the
// traced backend type). Kept alongside the other Accept helpers.
const STRUCTURE_ACCEPT =
  'application/vnd.sap.bw.modeling.structure-v1_8_0+xml, ' +
  'application/vnd.sap.bw.modeling.structure-v1_9_0+xml';

/** Accept header for structure GETs: discovery-advertised media type first, static range as fallback. */
export function structureAccept(): string {
  const discovered = MEDIA_TYPES['structure'];
  return discovered ? `${discovered}, ${STRUCTURE_ACCEPT}` : STRUCTURE_ACCEPT;
}

/**
 * Media type for query write requests (create POST body / update PUT). Prefers
 * the version the backend advertises via discovery so systems that negotiate a
 * lower query version do not reject the write with HTTP 415; falls back to the
 * static v1_11_0 media type when discovery carries no query entry.
 */
export function queryWriteMediaType(): string {
  return MEDIA_TYPES['query'] ?? QUERY_V11;
}

function ensureArray(val: unknown): unknown[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function renderFormula(
  token: Record<string, unknown>,
  variableMap: Map<string, { technicalName: string }>,
  ckfMap: Map<string, { technicalName: string }>,
  rkfMap: Map<string, { technicalName: string }>,
  localMemberMap: Map<string, string>,
  depth = 0
): string {
  if (depth > 50) return '...';
  if (!token) return '?';
  const type = token['@_xsi:type'] as string | undefined;
  switch (type) {
    case 'Qry:FormulaInfixOperator': {
      const children = ensureArray(token['Qry:childToken']) as Record<string, unknown>[];
      if (children.length >= 2) {
        const left = renderFormula(children[0], variableMap, ckfMap, rkfMap, localMemberMap, depth + 1);
        const right = renderFormula(children[1], variableMap, ckfMap, rkfMap, localMemberMap, depth + 1);
        return `(${left} ${token['@_code']} ${right})`;
      }
      return `(${token['@_code']})`;
    }
    case 'Qry:FormulaPrefixOperator': {
      const children = ensureArray(token['Qry:childToken']) as Record<string, unknown>[];
      const code = token['@_code'] as string;
      if (code === 'IF' && children.length === 3) {
        return (
          `IF(${renderFormula(children[0], variableMap, ckfMap, rkfMap, localMemberMap, depth + 1)}, ` +
          `${renderFormula(children[1], variableMap, ckfMap, rkfMap, localMemberMap, depth + 1)}, ` +
          `${renderFormula(children[2], variableMap, ckfMap, rkfMap, localMemberMap, depth + 1)})`
        );
      }
      return `${code}(${children.map((c) => renderFormula(c, variableMap, ckfMap, rkfMap, localMemberMap, depth + 1)).join(', ')})`;
    }
    case 'Qry:FormulaIObjectOperand':
      return (token['@_infoObject'] as string) ?? '?';
    case 'Qry:FormulaMemberOperand': {
      const memberId = token['@_member'] as string;
      const opType = token['@_operandType'] as string;
      if (opType === 'Variable') {
        return variableMap.get(memberId)?.technicalName ?? memberId;
      }
      if (opType === 'Member') {
        return localMemberMap.get(memberId) ?? ckfMap.get(memberId)?.technicalName ?? rkfMap.get(memberId)?.technicalName ?? memberId;
      }
      return ckfMap.get(memberId)?.technicalName ?? rkfMap.get(memberId)?.technicalName ?? memberId;
    }
    case 'Qry:FormulaConstant':
      return String(token['@_value'] ?? '');
    default:
      return '?';
  }
}

function countMembersRecursive(node: Record<string, unknown>): number {
  const children = ensureArray(node['Qry:childMembers']) as Record<string, unknown>[];
  let count = children.length;
  for (const c of children) {
    count += countMembersRecursive(c);
  }
  return count;
}

function buildLocalMemberMap(members: unknown[]): Map<string, string> {
  const map = new Map<string, string>();
  function collect(memberList: unknown[]) {
    for (const m of memberList as Record<string, unknown>[]) {
      const id = m['@_id'] as string | undefined;
      const desc = ((m['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? id ?? '';
      if (id) map.set(id, desc);
      const children = [...ensureArray(m['Qry:childMembers']), ...ensureArray(m['Qry:childFormulas'])];
      if (children.length > 0) collect(children);
    }
  }
  collect(members);
  return map;
}

const shiftOf = (v: unknown): number => (v === undefined || v === '' ? 0 : Number(v));

function parseSelectionGroups(
  groups: unknown[],
  ckfMap: Map<string, { technicalName: string; description: string }>,
  rkfMap: Map<string, { technicalName: string; description: string }>,
  variableMap?: Map<string, { technicalName: string }>
): Record<string, unknown>[] {
  return (groups as Record<string, unknown>[]).map((g) => {
    const tokens = ensureArray(g['Qry:tokens']) as Record<string, unknown>[];
    const parsedTokens = tokens.map((t) => {
      const tType = t['@_xsi:type'] as string;
      if (tType === 'Qry:SelectionTokenForComponent') {
        const compId = t['@_component'] as string;
        const ckfEntry = ckfMap.get(compId);
        const rkfEntry = rkfMap.get(compId);
        const entry = ckfEntry ?? rkfEntry;
        return {
          tokenType: 'SelectionTokenForComponent',
          componentId: compId,
          componentTechnicalName: entry?.technicalName ?? compId,
          componentType: ckfEntry ? 'CKF' : 'RKF',
        };
      }
      if (tType === 'Qry:SelectionVariable') {
        const varId = (t['@_variable'] as string) ?? '';
        const varTok: Record<string, unknown> = {
          tokenType: 'SelectionVariable',
          selectionType: (t['@_selectionType'] as string) ?? '',
          exclude: t['@_exclude'] === 'true' || t['@_exclude'] === true,
          variable: variableMap?.get(varId)?.technicalName ?? varId,
        };
        const operator = t['@_operator'] as string | undefined;
        if (operator && operator !== 'Equal') varTok['operator'] = operator;
        if (shiftOf(t['@_shift'])) varTok['offset'] = shiftOf(t['@_shift']);
        const hierarchy = t['@_hierarchyName'] as string | undefined;
        if (hierarchy) varTok['hierarchy'] = hierarchy;
        return varTok;
      }
      const boundVariable = (bound: Record<string, unknown> | undefined): string | undefined => {
        if (!bound || bound['Qry:type'] !== 'VariableCIN') return undefined;
        return variableMap?.get(String(bound['Qry:variable'] ?? ''))?.technicalName ?? String(bound['Qry:value'] ?? '');
      };
      const fromValue = t['Qry:fromValue'] as Record<string, unknown> | undefined;
      const fromVariable = boundVariable(fromValue);
      const tok: Record<string, unknown> = {
        tokenType: 'SelectionRange',
        selectionType: (t['@_selectionType'] as string) ?? '',
        operator: (t['@_operator'] as string) ?? '',
        exclude: t['@_exclude'] === 'true' || t['@_exclude'] === true,
        value: fromVariable ? '' : String(fromValue?.['Qry:value'] ?? ''),
      };
      if (fromVariable) {
        tok['fromVariable'] = fromVariable;
        if (shiftOf(t['@_fromShift'])) tok['offset'] = shiftOf(t['@_fromShift']);
      }
      const toValue = t['Qry:toValue'] as Record<string, unknown> | undefined;
      if (toValue && tok['selectionType'] !== 'nodes') {
        const toVariable = boundVariable(toValue);
        if (toVariable) {
          tok['highVariable'] = toVariable;
          if (shiftOf(t['@_toShift'])) tok['highOffset'] = shiftOf(t['@_toShift']);
        } else {
          tok['highValue'] = String(toValue['Qry:value'] ?? '');
        }
      }
      const internalValue = fromValue?.['@_internalValue'] as string | undefined;
      if (internalValue) tok['internalValue'] = internalValue;
      const fromValueDesc = t['@_fromValueDesc'] as string | undefined;
      if (fromValueDesc) tok['valueDesc'] = fromValueDesc;
      const hierarchy = t['@_hierarchyName'] as string | undefined;
      if (hierarchy) tok['hierarchy'] = hierarchy;
      // Version and key date of the hierarchy: attributes on a node, a hierarchy reference on a node variable.
      const reference = t['Qry:hierarchyReference'] as Record<string, Record<string, unknown> | undefined> | undefined;
      const fixed = (attr: string, element: string): string | undefined => {
        if (t[`@_${attr}Flag`] === 'Value') return String(t[`@_${attr}`] ?? '') || undefined;
        const ref = reference?.[element];
        return ref?.['Qry:type'] === 'Value' ? String(ref['Qry:value'] ?? '') || undefined : undefined;
      };
      const hierarchyVersion = fixed('hierarchyVersion', 'Qry:version');
      if (hierarchyVersion) tok['hierarchyVersion'] = hierarchyVersion;
      const hierarchyDate = fixed('hierarchyDateTo', 'Qry:dateTo');
      if (hierarchyDate && !/^0+$/.test(hierarchyDate)) tok['hierarchyDate'] = hierarchyDate;
      // A text node names 0HIER_NODE in toValue, a value node with the nodes below it its
      // InfoObject; a value node alone has none.
      if (tok['selectionType'] === 'nodes') {
        const nodeInfoObject = String(toValue?.['Qry:value'] ?? '');
        if (toValue === undefined) tok['valueNode'] = true;
        else if (nodeInfoObject && nodeInfoObject !== '0HIER_NODE') {
          tok['valueNode'] = true;
          tok['subtree'] = true;
        }
      }
      return tok;
    });
    return {
      infoObject: (g['@_infoObject'] as string) ?? '',
      description: (g['@_description'] as string) ?? '',
      constantSelection: g['@_constantSelection'] === 'true' || g['@_constantSelection'] === true,
      tokens: parsedTokens,
    };
  });
}

/** True when a settings element is absent or carries the server's default marker. */
function isDefaultSetting(node: Record<string, unknown> | undefined): boolean {
  if (!node) return true;
  return node['@_default'] === 'true' || node['@_default'] === true;
}

/**
 * Collect the explicitly set attributes of a settings element (all attributes
 * except the `default` marker), or undefined when the element is at its default.
 * Used for settings whose attribute set is not fully known from observed
 * documents, so that whatever the server writes is reported rather than dropped.
 */
function explicitSettingAttrs(node: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (isDefaultSetting(node)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node!)) {
    if (k === '@_default' || !k.startsWith('@_')) continue;
    out[k.slice(2)] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Currency translation or unit conversion of a member, in the field names the write tools
 * take. type_variables are the variables the conversion type itself is defined with.
 */
export function parseMemberConversion(
  node: Record<string, unknown> | undefined,
  variableMap: Map<string, { technicalName: string }>
): Record<string, unknown> | undefined {
  const attrs = explicitSettingAttrs(node);
  if (!attrs || !attrs['type']) return undefined;
  const name = (id: unknown) => variableMap.get(String(id))?.technicalName ?? String(id);
  const out: Record<string, unknown> = { type: String(attrs['type']) };
  if (attrs['target'] !== undefined) out['target'] = String(attrs['target']);
  if (attrs['variable'] !== undefined) out['target_variable'] = name(attrs['variable']);
  const typeVariables = ['targetVariable', 'sourceVariable', 'exchangeRateVariable', 'dateVariable', 'timeShiftVariable']
    .filter((k) => attrs[k] !== undefined)
    .map((k) => name(attrs[k]));
  if (typeVariables.length > 0) out['type_variables'] = typeVariables;
  return out;
}

/**
 * Result and single value calculation of a member, in the field names the write tools
 * take. undefined while the member uses the default calculation.
 */
export function parseMemberCalculation(node: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (isDefaultSetting(node)) return undefined;
  const bool = (v: unknown) => v === true || v === 'true';
  const out: Record<string, unknown> = {
    result_as: (node!['@_resultAs'] as string) ?? 'blank',
    single_values_as: (node!['@_singleValuesAs'] as string) ?? 'blank',
    apply_to_result: bool(node!['Qry:applyToResult']),
    cumulation: bool(node!['Qry:cumulation']),
  };
  if (node!['Qry:aggrDirection'] !== undefined) out['aggr_direction'] = node!['Qry:aggrDirection'];
  return out;
}

/**
 * Exception aggregation of a query member or a reusable CKF, in the shape the write tools
 * take back unchanged. undefined when the member aggregates by its standard behaviour.
 * The multi-value and exclude fields only appear when they carry information, so the
 * common single-characteristic case stays a two-field object.
 */
export function parseExceptionAggregation(
  member: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  const node = member?.['Qry:exceptionAggregation'];
  if (!node || typeof node !== 'object') return undefined;
  const ea = node as Record<string, unknown>;
  const type = ea['@_type'];
  if (type === undefined || type === '') return undefined;
  const refs = ensureArray(ea['Qry:referenceCharacteristic'])
    .map((r) => (r !== null && typeof r === 'object' ? (r as Record<string, unknown>)['#text'] : r))
    .map((r) => String(r ?? '').trim())
    .filter(Boolean);
  const result: Record<string, unknown> = { type: String(type) };
  if (refs.length > 0) result['reference_characteristic'] = refs[0];
  if (refs.length > 1) result['reference_characteristics'] = refs;
  if (ea['@_exclude'] === 'true' || ea['@_exclude'] === true) result['exclude'] = true;
  return result;
}

/** Compact text form of an exception aggregation, e.g. "SUM(IOBJ_NAME)". */
export function formatExceptionAggregation(ea: Record<string, unknown> | undefined): string {
  if (!ea) return '';
  const refs = (ea['reference_characteristics'] as string[] | undefined) ??
    (ea['reference_characteristic'] ? [String(ea['reference_characteristic'])] : []);
  return `${ea['type']}(${ea['exclude'] === true ? 'all except ' : ''}${refs.join(', ')})`;
}

/**
 * Planning properties of a structure member: input readiness and disaggregation.
 * Input readiness is what makes a member usable in a planning query; it is carried
 * by a nested Qry:planning element, not by an attribute on the member itself.
 * Both settings report "default" when the server marks them as such.
 *
 * The lock flag is deliberately not reported as a separate property: it is not in
 * the document at all, and a metadata-table cross-check over input-ready and
 * locked members of a live planning query showed it following input readiness
 * without exception. The same check showed the "no subtotals" flag set on every
 * member including generated ones, so it is server-derived rather than modelled.
 */
export function parseMemberPlanning(
  member: Record<string, unknown>,
  localMemberMap?: Map<string, string>
): Record<string, unknown> | undefined {
  const planningNode = member['Qry:planning'] as Record<string, unknown> | undefined;
  if (!planningNode) return undefined;
  const inputModeNode = planningNode['Qry:inputMode'] as Record<string, unknown> | undefined;
  const disaggNode = planningNode['Qry:disaggregation'] as Record<string, unknown> | undefined;
  const planning: Record<string, unknown> = {
    inputMode: isDefaultSetting(inputModeNode) ? 'default' : ((inputModeNode!['@_type'] as string) ?? 'default'),
    disaggregation: isDefaultSetting(disaggNode) ? 'default' : ((disaggNode!['@_type'] as string) ?? 'default'),
  };
  const disaggRef = disaggNode?.['@_reference'] as string | undefined;
  if (disaggRef) planning['disaggregationReference'] = localMemberMap?.get(disaggRef) ?? disaggRef;
  const dataRef = disaggNode?.['@_dataReference'] as string | undefined;
  if (dataRef) planning['disaggregationDataExtension'] = localMemberMap?.get(dataRef) ?? dataRef;
  return planning;
}

function parseMemberRecursive(
  member: Record<string, unknown>,
  variableMap: Map<string, { technicalName: string }>,
  ckfMap: Map<string, { technicalName: string; description: string }>,
  rkfMap: Map<string, { technicalName: string; description: string }>,
  localMemberMap: Map<string, string>
): Record<string, unknown> {
  const mType = member['@_xsi:type'] as string;
  const id = (member['@_id'] as string) ?? '';
  const descNode = member['Qry:description'] as Record<string, unknown> | undefined;
  const desc = (descNode?.['@_value'] as string) ?? '';
  const shortDesc = descNode?.['@_shortValue'] as string | undefined;
  const visibility = ((member['Qry:hidden'] as Record<string, unknown> | undefined)?.['@_type'] as string) ?? 'showAlways';
  const isFormula = mType === 'Qry:MemberFormula' || mType === 'Qry:MemberFormulaInverse';

  const result: Record<string, unknown> = {
    id,
    type: isFormula ? mType.replace('Qry:', '') : 'MemberSelection',
    description: desc,
    visibility,
  };
  if (shortDesc) result['shortDescription'] = shortDesc;

  // An inverse formula names the member the entered value is written back to.
  if (mType === 'Qry:MemberFormulaInverse') {
    const inverseFor = member['@_member'] as string | undefined;
    if (inverseFor) result['inverseFor'] = localMemberMap.get(inverseFor) ?? inverseFor;
  }

  const flatPosition = member['@_flatPosition'];
  if (flatPosition !== undefined) result['flatPosition'] = Number(flatPosition);
  if (member['@_constSelection'] !== undefined) {
    result['constantSelection'] = member['@_constSelection'] === 'true' || member['@_constSelection'] === true;
  }

  const decimalsNode = member['Qry:decimals'] as Record<string, unknown> | undefined;
  if (!isDefaultSetting(decimalsNode)) result['decimals'] = Number(decimalsNode!['@_number']);
  const collision = member['@_formulaCollision'];
  if (collision !== undefined && collision !== 'none') result['formula_collision'] = String(collision);
  const isTrue = (v: unknown) => v === true || v === 'true';
  if (member['Qry:mapName'] !== undefined && member['Qry:mapName'] !== '') result['technical_name'] = String(member['Qry:mapName']);
  const emphasizeNode = member['Qry:emphasize'] as Record<string, unknown> | undefined;
  if (!isDefaultSetting(emphasizeNode)) result['emphasize'] = isTrue(emphasizeNode!['@_emphasize']);
  if (member['Qry:childMembers'] !== undefined) result['node_expanded'] = isTrue(member['Qry:nodeExpanded']);
  const calcNote = member['@_calcNote'];
  if (calcNote !== undefined && calcNote !== '') result['calculation_priority'] = Number(calcNote);
  const signInversionNode = member['Qry:signInversion'] as Record<string, unknown> | undefined;
  if (!isDefaultSetting(signInversionNode)) {
    result['signInversion'] = signInversionNode!['@_invert'] === 'true' || signInversionNode!['@_invert'] === true;
  }
  const scaling = explicitSettingAttrs(member['Qry:scaling'] as Record<string, unknown> | undefined);
  if (scaling) result['scaling'] = scaling;
  for (const kind of ['currency', 'unit'] as const) {
    const conversion = parseMemberConversion(member[`Qry:${kind}Conversion`] as Record<string, unknown> | undefined, variableMap);
    if (conversion) result[`${kind}_conversion`] = conversion;
  }
  const calculation = parseMemberCalculation(member['Qry:calculation'] as Record<string, unknown> | undefined);
  if (calculation) result['calculation'] = calculation;
  const planning = parseMemberPlanning(member, localMemberMap);
  if (planning) result['planning'] = planning;
  const exceptionAggregation = parseExceptionAggregation(member);
  if (exceptionAggregation) result['exceptionAggregation'] = exceptionAggregation;

  if (isFormula) {
    const formulaDef = member['Qry:formulaDefinition'] as Record<string, unknown> | undefined;
    const formulaToken = formulaDef?.['Qry:formulaToken'] as Record<string, unknown> | undefined;
    result['formula'] = formulaToken ? renderFormula(formulaToken, variableMap, ckfMap, rkfMap, localMemberMap) : '';
  } else {
    result['selections'] = parseSelectionGroups(ensureArray(member['Qry:groups']), ckfMap, rkfMap, variableMap);
    const defaultHint = member['Qry:defaultHint'] as Record<string, unknown> | undefined;
    if ((defaultHint?.['Qry:type'] as string) === 'CINLink') {
      const hintValue = defaultHint?.['Qry:value'] as string | undefined;
      if (hintValue) {
        const ckfEntry = ckfMap.get(hintValue);
        const rkfEntry = rkfMap.get(hintValue);
        const entry = ckfEntry ?? rkfEntry;
        if (entry) {
          // The component's own exception aggregation is reported apart from the member's:
          // a formula that references the component computes with the component's setting,
          // never with one set on the member that shows it.
          const componentEa = (ckfEntry as { exceptionAggregation?: Record<string, unknown> } | undefined)
            ?.exceptionAggregation;
          result['referencedComponent'] = {
            technicalName: entry.technicalName,
            description: entry.description,
            componentType: ckfEntry ? 'CKF' : 'RKF',
            ...(componentEa ? { exceptionAggregation: componentEa } : {}),
          };
        }
      }
    }
  }

  const childMembersRaw = ensureArray(member['Qry:childMembers']) as Record<string, unknown>[];
  if (childMembersRaw.length > 0) {
    result['childMembers'] = childMembersRaw.map((cm) =>
      parseMemberRecursive(cm, variableMap, ckfMap, rkfMap, localMemberMap)
    );
  }

  // Inverse formulas sit beside the child members and carry the write-back rule an
  // input-ready formula needs; without them an input-ready formula cannot be posted to.
  const childFormulasRaw = ensureArray(member['Qry:childFormulas']) as Record<string, unknown>[];
  if (childFormulasRaw.length > 0) {
    result['childFormulas'] = childFormulasRaw.map((cf) =>
      parseMemberRecursive(cf, variableMap, ckfMap, rkfMap, localMemberMap)
    );
  }

  return result;
}

function parseDimElement(
  elem: Record<string, unknown>,
  variableMap: Map<string, { technicalName: string }>,
  ckfMap: Map<string, { technicalName: string; description: string }>,
  rkfMap: Map<string, { technicalName: string; description: string }>
): Record<string, unknown> {
  const type = elem['@_xsi:type'] as string;
  if (type === 'Qry:CustomDimension') {
    const membersRaw = ensureArray(elem['Qry:members']) as Record<string, unknown>[];
    const localMemberMap = buildLocalMemberMap(membersRaw);
    let memberCount = membersRaw.length;
    for (const m of membersRaw) {
      memberCount += countMembersRecursive(m);
    }
    const members = membersRaw.map((m) => parseMemberRecursive(m, variableMap, ckfMap, rkfMap, localMemberMap));
    return {
      type: 'CustomDimension',
      technicalName: (elem['@_technicalName'] as string) ?? (elem['Qry:mapName'] !== undefined ? String(elem['Qry:mapName']) : ''),
      description: ((elem['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
      reusable: elem['@_reusable'] === 'true' || elem['@_reusable'] === true,
      suppressZeros: elem['@_suppressZeros'] === 'true' || elem['@_suppressZeros'] === true,
      visibility: (elem['Qry:visibility'] as string | undefined) ?? 'Standard',
      memberCount,
      members,
    };
  }
  const additionalInfo = elem['Qry:additionalInfo'] as Record<string, unknown> | undefined;
  const kvPairs = ensureArray(additionalInfo?.['Qry:keyValuePairs']) as Record<string, unknown>[];
  const infoObjectTypeKv = kvPairs.find((kv) => kv['@_key'] === 'infoObjectType');
  const result: Record<string, unknown> = {
    type: 'Dimension',
    infoObjectName: (elem['@_infoObjectName'] as string) ?? '',
    description: ((elem['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
  };
  if (infoObjectTypeKv) result.infoObjectType = infoObjectTypeKv['@_value'];
  const attributes = parseDisplayAttributes(elem);
  if (attributes.length > 0) result.displayAttributes = attributes;
  return result;
}

/** The display attributes of a layout characteristic, in their order. */
export function parseDisplayAttributes(elem: Record<string, unknown>): Record<string, unknown>[] {
  const selection = elem['Qry:attributeSelection'] as Record<string, unknown> | undefined;
  if (!selection || typeof selection !== 'object') return [];
  return (ensureArray(selection['Qry:tokens']) as Record<string, unknown>[]).map((t) => {
    const presentation = t['Qry:valuePresentation'] as Record<string, unknown> | undefined;
    const explicit = presentation && typeof presentation === 'object' && String(presentation['@_default']) === 'false';
    return {
      attribute: String(t['@_attribute'] ?? ''),
      ...(String(t['@_hidden']) === 'true' ? { hidden: true } : {}),
      ...(explicit && presentation['@_presentAs'] ? { displayAs: String(presentation['@_presentAs']) } : {}),
      ...(explicit && presentation['@_textPresentation'] && presentation['@_textPresentation'] !== 'standard'
        ? { textType: String(presentation['@_textPresentation']) }
        : {}),
    };
  });
}

export function formatDisplayAttributes(attributes: Record<string, unknown>[]): string {
  return attributes.map((a) => {
    const notes = [a['displayAs'], a['textType'] ? `${a['textType']} text` : undefined, a['hidden'] ? 'hidden' : undefined].filter(Boolean);
    return notes.length > 0 ? `${a['attribute']} (${notes.join(', ')})` : String(a['attribute']);
  }).join(', ');
}

export interface DimHierarchy {
  name?: string;
  variable?: string;
  active: boolean;
  version?: string;
  versionVariable?: string;
  keyDate?: string;
  keyDateVariable?: string;
  options: string[];
}

/**
 * The display hierarchy of a layout characteristic, or undefined when none is assigned.
 * Expects a block parsed with parseTagValue off: hierarchy names and key dates are
 * strings such as "0001" or "00000000" that a value-parsing pass turns into numbers.
 */
export function parseDimHierarchy(
  hier: Record<string, unknown> | undefined,
  variableMap: Map<string, { technicalName: string }>,
): DimHierarchy | undefined {
  if (!hier || typeof hier !== 'object') return undefined;
  const param = (tag: string): { value: string; type: string } | undefined => {
    const el = hier[`Qry:${tag}`] as Record<string, unknown> | undefined;
    if (!el || typeof el !== 'object' || el['Qry:value'] === undefined) return undefined;
    return { value: String(el['Qry:value']), type: String(el['Qry:type'] ?? 'Value') };
  };
  const name = param('name');
  if (!name || name.value === '') return undefined;
  const result: DimHierarchy = { active: hier['@_active'] === 'true', options: [] };
  const fromVariable = (p: { type: string }) => p.type === 'VariableCIN' || p.type === 'Variable';
  const variableName = (p: { value: string }) => variableMap.get(p.value)?.technicalName ?? p.value;
  if (fromVariable(name)) result.variable = variableName(name);
  else result.name = name.value;
  const version = param('version');
  if (version && version.value !== '') {
    if (fromVariable(version)) result.versionVariable = variableName(version);
    else result.version = version.value;
  }
  const dateTo = param('dateTo');
  if (dateTo && dateTo.value !== '') {
    if (fromVariable(dateTo)) result.keyDateVariable = variableName(dateTo);
    else result.keyDate = dateTo.value;
  }

  const explicit = (tag: string): Record<string, unknown> | undefined => {
    const el = hier[`Qry:${tag}`] as Record<string, unknown> | undefined;
    return el && typeof el === 'object' && el['@_default'] === 'false' ? el : undefined;
  };
  const level = explicit('expandToLevel');
  if (level?.['@_level']) result.options.push(`expanded to level ${Number(level['@_level'])}`);
  const position = explicit('positionOfChildNodes');
  if (position) result.options.push(`child nodes ${position['@_up'] === 'true' ? 'above' : 'below'}`);
  const postable = explicit('valuesOfPostableNodes');
  if (postable) result.options.push(`${postable['@_show'] === 'true' ? 'show' : 'hide'} values of postable nodes`);
  const suppress = explicit('suppressNodes');
  if (suppress) result.options.push(`single-child nodes ${suppress['@_suppress'] === 'true' ? 'suppressed' : 'shown'}`);
  const sorting = explicit('sorting');
  if (sorting?.['@_sortBy']) result.options.push(`sorted by ${sorting['@_sortBy']} ${sorting['@_sortDirection'] ?? 'Ascending'}`);
  return result;
}

export function formatDimHierarchy(h: DimHierarchy): string {
  const parts = [`${h.variable ? `variable ${h.variable}` : h.name} (${h.active ? 'active' : 'assigned, not active'})`];
  if (h.version) parts.push(`version ${h.version}`);
  if (h.versionVariable) parts.push(`version from variable ${h.versionVariable}`);
  if (h.keyDate) parts.push(`key date ${h.keyDate}`);
  if (h.keyDateVariable) parts.push(`key date from variable ${h.keyDateVariable}`);
  parts.push(...h.options);
  return `Hierarchy: ${parts.join(', ')}`;
}

/**
 * The value help and refresh settings a layout characteristic carries explicitly, in the
 * field names the write tool takes.
 */
export function parseDimAccessSettings(elem: Record<string, unknown> | undefined): string[] {
  if (!elem || typeof elem !== 'object') return [];
  const out: string[] = [];
  for (const [tag, field] of [
    ['f4accessVariables', 'access_type'],
    ['f4accessNavigation', 'filter_value_selection'],
    ['refreshVariables', 'refresh_variables'],
    ['readMode', 'new_lines_value_help'],
  ] as const) {
    const el = elem[`Qry:${tag}`] as Record<string, unknown> | undefined;
    if (el && typeof el === 'object' && String(el['@_default']) === 'false' && el['@_type']) out.push(`${field}=${String(el['@_type'])}`);
  }
  return out;
}

/**
 * Render the members of a structure as indented lines, one per member, with the
 * child members and inverse formulas nested underneath. Only explicitly set
 * properties are appended, so a line stays short unless the member actually
 * deviates from the server defaults.
 */
/**
 * What a selection member shows, in one line: the key figure or reusable component first,
 * then the characteristic restrictions. The key figure is a restriction on the 1KYFNM
 * pseudo-characteristic, which is how the query model stores it; a reader looking at a
 * member described as "Quantity" otherwise has no way to see which key figure it is.
 */
export function formatMemberSelection(selections: Record<string, unknown>[]): string {
  const measures: string[] = [];
  const restrictions: string[] = [];
  for (const g of selections) {
    const iobj = String(g['infoObject'] ?? '');
    if (g['constantSelection'] === true && iobj !== '1KYFNM') restrictions.push(`${iobj} constant selection`);
    for (const t of (g['tokens'] as Record<string, unknown>[] | undefined) ?? []) {
      if (t['tokenType'] === 'SelectionTokenForComponent') {
        measures.push(`${t['componentType']} ${t['componentTechnicalName']}`);
        continue;
      }
      const not = t['exclude'] ? 'NOT ' : '';
      const inHierarchy = t['hierarchy']
        ? ` in hierarchy ${t['hierarchy']}` +
          (t['hierarchyVersion'] ? ` version ${String(t['hierarchyVersion'])}` : '') +
          (t['hierarchyDate'] ? ` on ${String(t['hierarchyDate'])}` : '')
        : '';
      if (t['tokenType'] === 'SelectionVariable') {
        const kind = t['selectionType'] === 'nodes' ? 'node variable' : 'variable';
        const compare = t['operator'] ? ` ${String(t['operator'])} ` : '=';
        restrictions.push(`${not}${iobj}${compare}${kind} ${t['variable']}${signed(t['offset'])}${inHierarchy}`);
        continue;
      }
      const value = t['fromVariable'] ? `variable ${String(t['fromVariable'])}${signed(t['offset'])}` : String(t['value'] ?? '');
      if (iobj === '1KYFNM' || t['selectionType'] === 'keyFigure') {
        measures.push(value);
        continue;
      }
      if (t['selectionType'] === 'nodes') {
        const kind = t['valueNode'] ? 'value node' : 'node';
        restrictions.push(`${not}${iobj}=${kind} ${value}${t['subtree'] ? ' with subtree' : ''}${inHierarchy}`);
        continue;
      }
      const op = t['operator'] === 'Equal' ? '=' : ` ${String(t['operator'] ?? '')} `;
      const high = t['highVariable']
        ? ` .. variable ${String(t['highVariable'])}${signed(t['highOffset'])}`
        : t['highValue'] !== undefined ? ` .. ${String(t['highValue'])}` : '';
      restrictions.push(`${not}${iobj}${op}${value}${high}`);
    }
  }
  return [...measures, ...restrictions].join(', ');
}

/** Readable names for the provider types a query can sit on. */
const PROVIDER_LABELS: Record<string, string> = {
  HCPR: 'CompositeProvider',
  ALVL: 'AggregationLevel',
  ADSO: 'aDSO',
  MPRO: 'MultiProvider',
  CUBE: 'InfoCube',
  ODSO: 'DataStore object (classic)',
  IOBJ: 'InfoObject',
};

/** The settings of a member or cell that differ from the default, as short labels. */
function memberFlags(m: Record<string, unknown>): string[] {
  {
    const flags: string[] = [];
    if (m['visibility'] && m['visibility'] !== 'showAlways') flags.push(`visibility=${m['visibility']}`);
    const planning = m['planning'] as Record<string, unknown> | undefined;
    if (planning && planning['inputMode'] !== 'default') flags.push(`inputMode=${planning['inputMode']}`);
    if (planning && planning['disaggregation'] !== 'default') {
      const ref = planning['disaggregationReference'];
      const data = planning['disaggregationDataExtension'];
      flags.push(`disaggregation=${planning['disaggregation']}${ref ? ` → ${ref}` : ''}${data ? ` (data extension ${data})` : ''}`);
    }
    if (m['technical_name']) flags.push(`technicalName=${m['technical_name']}`);
    if (m['emphasize'] === true) flags.push('emphasized');
    if (m['node_expanded'] === false) flags.push('collapsed');
    if (m['calculation_priority'] !== undefined) flags.push(`priority=${m['calculation_priority']}`);
    if (m['decimals'] !== undefined) flags.push(`decimals=${m['decimals']}`);
    if (m['formula_collision']) flags.push(`formula collision=${m['formula_collision']}`);
    const scaling = m['scaling'] as Record<string, unknown> | undefined;
    if (scaling?.['number'] !== undefined) flags.push(`scaling=${scaling['number']}`);
    const calc = m['calculation'] as Record<string, unknown> | undefined;
    if (calc) {
      if (calc['result_as'] !== 'blank') flags.push(`resultAs=${calc['result_as']}`);
      if (calc['single_values_as'] !== 'blank') flags.push(`singleValuesAs=${calc['single_values_as']}`);
      flags.push(`applyToResult=${calc['apply_to_result']}`);
      if (calc['cumulation']) flags.push('cumulated');
      if (calc['aggr_direction'] && calc['aggr_direction'] !== 'blank') flags.push(`direction=${calc['aggr_direction']}`);
    }
    for (const kind of ['currency', 'unit'] as const) {
      const conv = m[`${kind}_conversion`] as Record<string, unknown> | undefined;
      if (!conv) continue;
      const target = conv['target'] ?? (conv['target_variable'] ? `variable ${conv['target_variable']}` : undefined);
      const typeVariables = conv['type_variables'] as string[] | undefined;
      flags.push(`${kind}Conversion=${conv['type']}${target ? ` → ${target}` : ''}${typeVariables ? ` (variables ${typeVariables.join(', ')})` : ''}`);
    }
    const memberEa = m['exceptionAggregation'] as Record<string, unknown> | undefined;
    if (memberEa) flags.push(`exc.agg=${formatExceptionAggregation(memberEa)}`);
    const refComp = m['referencedComponent'] as Record<string, unknown> | undefined;
    const refEa = refComp?.['exceptionAggregation'] as Record<string, unknown> | undefined;
    if (refEa) flags.push(`${refComp!['technicalName']} exc.agg=${formatExceptionAggregation(refEa)}`);
    // The server writes an explicit "not inverted" on every member; only the
    // inverting case carries information for a reader.
    if (m['signInversion'] === true) flags.push('signInversion=true');
    if (m['constantSelection'] === true) flags.push('constantSelection=true');
    if (m['inverseFor']) flags.push(`inverseFor=${m['inverseFor']}`);
    return flags;
  }
}

function renderMemberLines(members: unknown[], indent: string, lines: string[]): void {
  for (const m of members as Record<string, unknown>[]) {
    const flags = memberFlags(m);
    const label = m['description'] ? String(m['description']) : String(m['id'] ?? '');
    lines.push(`${indent}${label}  [${m['type']}]${flags.length > 0 ? '  ' + flags.join('  ') : ''}`);
    if (m['formula']) lines.push(`${indent}  Formula: ${m['formula']}`);
    const selection = formatMemberSelection((m['selections'] as Record<string, unknown>[] | undefined) ?? []);
    if (selection) lines.push(`${indent}  Selection: ${selection}`);
    const children = [
      ...((m['childMembers'] as unknown[]) ?? []),
      ...((m['childFormulas'] as unknown[]) ?? []),
    ];
    if (children.length > 0) renderMemberLines(children, indent + '  ', lines);
  }
}

/** The variables and filter sections of a query document, shared by queries and planning filters. */
export function renderVariablesAndFilter(q: Record<string, unknown>, lines: string[]): void {
  const s = (v: unknown) => (v != null && v !== '' ? String(v) : '—');
  const variables = q['variables'] as unknown[] ?? [];
  if (variables.length > 0) {
    lines.push('');
    lines.push('── Variables ──');
    for (const v of variables as Record<string, unknown>[]) {
      lines.push(`  ${s(v['technicalName'])}  ${s(v['description'])}`);
      lines.push(`    InfoObject: ${s(v['infoObject'])}  Type: ${s(v['type'])}  ProcType: ${s(v['procType'])}`);
      lines.push(`    InputType: ${s(v['inputType'])}  Represents: ${s(v['represents'])}`);
      const usedIn = (v['usedIn'] as string[] | undefined) ?? [];
      lines.push(usedIn.length > 0
        ? `    Used in: ${usedIn.join('; ')}`
        : '    Used in: no use found in the query definition');
    }
  }

  const reusable = q['reusableFilter'] as { technicalName: string; description: string; filter: unknown[] } | undefined;
  const sections: { title: string; filter: unknown[] }[] = [{ title: '── Filter ──', filter: q['filter'] as unknown[] ?? [] }];
  if (reusable) {
    sections.push({
      title: `── Reusable filter ${reusable.technicalName}${reusable.description ? ` — ${reusable.description}` : ''} ──`,
      filter: reusable.filter,
    });
  }
  for (const { title, filter } of sections) {
    if (filter.length === 0) continue;
    lines.push('');
    lines.push(title);
    for (const f of filter as Record<string, unknown>[]) {
      const fixed: string[] = [];
      const defaults: string[] = [];
      for (const fv of (f['fixedValues'] as Record<string, unknown>[] | undefined) ?? []) {
        (fv['default'] === true ? defaults : fixed).push(formatFilterValue(fv));
      }
      for (const v of (f['variables'] as Record<string, unknown>[] | undefined) ?? []) {
        (v['default'] === true ? defaults : fixed).push(formatFilterVariable(v));
      }
      if (fixed.length > 0 || defaults.length === 0) {
        lines.push(`  ${s(f['infoObject'])}: ${fixed.length > 0 ? fixed.join(', ') : '(no restriction)'}`);
      }
      if (defaults.length > 0) lines.push(`  ${s(f['infoObject'])} (default values): ${defaults.join(', ')}`);
    }
  }
}

const signed = (n: unknown) => (typeof n === 'number' && n !== 0 ? ` ${n > 0 ? '+' : ''}${n}` : '');

/** One fixed value, interval or hierarchy node of a filter, as the reader prints it. */
export function formatFilterValue(fv: Record<string, unknown>): string {
  const prefix = fv['exclude'] === true ? 'exclude ' : '';
  const desc = (key: string) => (fv[key] ? ` (${String(fv[key])})` : '');
  if (fv['node']) {
    const kind = fv['node'] === 'value' ? 'value node' : 'node';
    return `${prefix}${kind} ${String(fv['value'])}${desc('valueDesc')}${fv['hierarchy'] ? ` in hierarchy ${String(fv['hierarchy'])}` : ''}`;
  }
  const low = fv['variable']
    ? `variable ${String(fv['variable'])}${signed(fv['offset'])}`
    : `${String(fv['value'] ?? '')}${desc('valueDesc')}`;
  if (fv['highValue'] === undefined && !fv['highVariable']) return `${prefix}${String(fv['operator'] || 'Equal')} ${low}`;
  const high = fv['highVariable']
    ? `variable ${String(fv['highVariable'])}${signed(fv['highOffset'])}`
    : `${String(fv['highValue'])}${desc('highValueDesc')}`;
  return `${prefix}${String(fv['operator'] || 'Between')} ${low} .. ${high}`;
}

/** One variable of a filter, with what the token adds to it: operator, offset, exclusion. */
export function formatFilterVariable(v: Record<string, unknown>): string {
  const prefix = v['exclude'] === true ? 'exclude ' : '';
  const operator = v['operator'] && v['operator'] !== 'Equal' ? `${String(v['operator'])} ` : '';
  const kind = v['node'] === true ? 'node variable' : 'variable';
  const desc = v['description'] ? ` (${String(v['description'])})` : '';
  const hierarchy = v['hierarchy'] ? ` in hierarchy ${String(v['hierarchy'])}` : '';
  return `${prefix}${operator}${kind} ${String(v['technicalName'])}${signed(v['offset'])}${desc}${hierarchy}`;
}

function renderQueryText(q: Record<string, unknown>): string {
  const lines: string[] = [];
  const s = (v: unknown) => (v != null && v !== '' ? String(v) : '—');
  const bool = (v: unknown) => (v === true || v === 'true') ? 'yes' : 'no';

  lines.push(`Query: ${s(q['name'])} — ${s(q['description'])}`);
  lines.push(`InfoProvider: ${s(q['infoProvider'])} (${s(q['providerType'])}${q['providerTlogo'] ? `, ${q['providerTlogo']}` : ''})`);
  lines.push(`InfoArea: ${s(q['infoArea'])}  Package: ${s(q['package'])}`);
  if (q['compuid']) lines.push(`Component UID: ${q['compuid']}`);
  lines.push(`Status: ${s(q['status'])}  Changed: ${s(q['changedAt'])}  By: ${s(q['responsible'])}`);
  if (q['versionNote']) lines.push(`Note: ${q['versionNote']}`);

  const settings = q['settings'] as Record<string, unknown> ?? {};
  const zs = settings['zeroSuppression'] as Record<string, unknown> ?? {};
  const rp = settings['resultPosition'] as Record<string, unknown> ?? {};
  lines.push('');
  lines.push('── Settings ──');
  lines.push(`  Zero suppression: rows=${bool(zs['rows'])}  columns=${bool(zs['columns'])}  mode=${s(zs['mode'])}`);
  lines.push(`  Result position: top=${bool(rp['onTop'])}  left=${bool(rp['onLeft'])}`);
  lines.push(`  RFC=${bool(settings['rfcEnabled'])}  OData=${bool(settings['odataSupport'])}  EasyQuery=${bool(settings['easyQuery'])}  HanaView=${bool(settings['hanaView'])}  UsedAsInfoProvider=${bool(settings['usedAsInfoProvider'])}`);
  lines.push(`  Sign presentation: ${s(settings['signPresentation'])}`);
  const kd = settings['keyDate'] as Record<string, unknown> | undefined;
  if (kd) {
    const kdText = kd['kind'] === 'variable'
      ? `variable ${s(kd['variable'])}${kd['description'] ? ` (${kd['description']})` : ''}`
      : kd['kind'] === 'fixed' ? `fixed ${s(kd['date'])}` : 'system date';
    lines.push(`  Key date: ${kdText}`);
  }
  const runtime = (settings['runtimeProperties'] as Record<string, unknown>[] | undefined) ?? [];
  if (runtime.length > 0) {
    lines.push('  Runtime properties set on the query (all others follow the InfoProvider):');
    for (const r of runtime) {
      const value = typeof r['value'] === 'boolean' ? bool(r['value']) : `"${s(r['value'])}"`;
      lines.push(`    ${s(r['property'])} = ${value}${r['description'] ? ` (${s(r['description'])})` : ''}${r['label'] ? `  — ${s(r['label'])}` : ''}`);
    }
  }

  renderVariablesAndFilter(q, lines);

  const rows = q['rows'] as unknown[] ?? [];
  const columns = q['columns'] as unknown[] ?? [];
  const free = q['freeCharacteristics'] as unknown[] ?? [];

  // Label for a layout element: technical name → InfoObject name → description →
  // "1KYFNM structure" (a key figure CustomDimension often carries none of the first three).
  const dimLabel = (d: Record<string, unknown>) => {
    if (d['technicalName']) return String(d['technicalName']);
    if (d['infoObjectName']) return String(d['infoObjectName']);
    if (d['description']) return String(d['description']);
    return '1KYFNM structure';
  };

  const dimLine = (d: Record<string, unknown>) => {
    const structureFlags: string[] = [];
    if (d['type'] === 'CustomDimension') {
      if (d['reusable']) structureFlags.push('reusable');
      if (d['visibility'] && d['visibility'] !== 'Standard') structureFlags.push(`visibility=${s(d['visibility'])}`);
      if (d['suppressZeros'] === false) structureFlags.push('zero suppression off');
    }
    lines.push(
      `    ${dimLabel(d)}  ${s(d['description'])}  [${s(d['type'])}]${structureFlags.length > 0 ? '  ' + structureFlags.join('  ') : ''}`
    );
    if (d['hierarchy']) lines.push(`      ${formatDimHierarchy(d['hierarchy'] as DimHierarchy)}`);
    const accessSettings = (d['accessSettings'] as string[]) ?? [];
    if (accessSettings.length > 0) lines.push(`      Value access: ${accessSettings.join(', ')}`);
    const attributes = (d['displayAttributes'] as Record<string, unknown>[]) ?? [];
    if (attributes.length > 0) lines.push(`      Display attributes: ${formatDisplayAttributes(attributes)}`);
    const members = (d['members'] as unknown[]) ?? [];
    if (members.length > 0) renderMemberLines(members, '      ', lines);
  };

  lines.push('');
  lines.push('── Layout ──');
  lines.push(`  ROWS (${rows.length}):`);
  for (const r of rows as Record<string, unknown>[]) dimLine(r);
  lines.push(`  COLUMNS (${columns.length}):`);
  for (const c of columns as Record<string, unknown>[]) dimLine(c);
  lines.push(`  FREE (${free.length}):`);
  for (const f of free as Record<string, unknown>[]) dimLine(f);

  const ckfs = q['calculatedMeasures'] as unknown[] ?? [];
  if (ckfs.length > 0) {
    lines.push('');
    lines.push(`── Calculated Key Figures (${ckfs.length}) ──`);
    for (const c of ckfs as Record<string, unknown>[]) {
      lines.push(`  ${s(c['technicalName'])}  ${s(c['description'])}`);
      if (c['formula']) lines.push(`    Formula: ${s(c['formula'])}`);
      const ckfEa = c['exceptionAggregation'] as Record<string, unknown> | undefined;
      if (ckfEa) lines.push(`    Exception aggregation: ${formatExceptionAggregation(ckfEa)}`);
    }
  }

  const rkfs = q['restrictedMeasures'] as unknown[] ?? [];
  if (rkfs.length > 0) {
    lines.push('');
    lines.push(`── Restricted Key Figures (${rkfs.length}) ──`);
    for (const r of rkfs as Record<string, unknown>[]) {
      lines.push(`  ${s(r['technicalName'])}  ${s(r['description'])}`);
      const member = r['member'] as Record<string, unknown> | undefined;
      if (member?.['keyFigure']) lines.push(`    KeyFigure: ${s(member['keyFigure'])}`);
    }
  }

  const exceptions = q['exceptions'] as unknown[] ?? [];
  if (exceptions.length > 0) {
    lines.push('');
    lines.push(`── Exceptions (${exceptions.length}) ──`);
    for (const e of exceptions as Record<string, unknown>[]) {
      lines.push(
        `  ${s(e['description'])}  active=${bool(e['active'])}  beforeCalculations=${bool(e['evaluateBeforeListCalc'])}` +
        `  dataCells=${bool(e['affectsDataCells'])}`
      );
      const thresholds = e['thresholds'] as unknown[] ?? [];
      for (const t of thresholds as Record<string, unknown>[]) {
        const val = (v: unknown, isVar: unknown) => (isVar ? `variable ${s(v)}` : s(v));
        const to = t['toValue'] !== undefined ? ` and ${val(t['toValue'], t['toValueIsVariable'])}` : '';
        lines.push(`    Level ${s(t['alertLevel'])}: ${s(t['operator'])} ${val(t['value'], t['valueIsVariable'])}${to}`);
      }
      const cell = (key: string, fallback: string) => {
        const c = e[key] as { mode?: string; member?: string; memberDescription?: string } | undefined;
        if (!c) return fallback;
        return c.mode === 'GivenElement' ? `'${c.memberDescription || c.member}'` : c.mode === 'AllElements' ? 'all' : 'evaluated element';
      };
      const first = (e['firstStructure'] as string) || 'structure 1';
      const second = (e['secondStructure'] as string) || 'structure 2';
      lines.push(
        `    Evaluated on: ${first} ${cell('definedOnFirstStructure', 'all')}, ${second} ${cell('definedOnSecondStructure', 'all')}`
      );
      lines.push(
        `    Shown on: ${first} ${cell('shownOnFirstStructure', 'evaluated element')}, ` +
        `${second} ${cell('shownOnSecondStructure', 'evaluated element')}`
      );
      for (const r of e['cellRestrictions'] as Record<string, unknown>[] ?? []) {
        const value = r['value'] !== undefined ? ` ${r['valueIsVariable'] ? 'variable ' : ''}${s(r['value'])}` : '';
        lines.push(`    Cell restriction: ${s(r['infoobject'])} ${s(r['operator'])}${value}`);
      }
      if (e['affectsChasNotListed'] === 'onlyResult') lines.push('    Other characteristics: totals only');
      if (e['characteristicCells']) lines.push(`    Characteristic cells: ${s(e['characteristicCells'])}`);
    }
  }

  const conditions = q['conditions'] as unknown[] ?? [];
  if (conditions.length > 0) {
    lines.push('');
    lines.push(`── Conditions (${conditions.length}) ──`);
    for (const c of conditions as Record<string, unknown>[]) {
      const assigned = c['characteristics'] as string[] ?? [];
      const appliesTo = c['assignment'] === 'individual' ? assigned.join(', ') : s(c['assignment']);
      lines.push(`  ${s(c['description'])}  active=${bool(c['active'])}  ignoreNulls=${bool(c['ignoreNulls'])}  appliesTo=${appliesTo}`);
      for (const p of c['parameters'] as Record<string, unknown>[] ?? []) {
        const val = (v: unknown, isVar: unknown) => (isVar ? `variable ${s(v)}` : s(v));
        const to = p['toValue'] !== undefined ? ` and ${val(p['toValue'], p['toValueIsVariable'])}` : '';
        const members = (p['members'] as { id: string; description: string }[]).map((m) => `'${m.description || m.id}'`).join(' × ');
        lines.push(`    ${members}: ${s(p['operator'])} ${val(p['value'], p['valueIsVariable'])}${to}`);
      }
    }
  }

  const hasCells = q['hasCellDefinitions'] as boolean;
  if (hasCells) {
    const gridCells = q['gridCells'] as unknown[] ?? [];
    const helpCells = q['helpCells'] as unknown[] ?? [];
    lines.push('');
    lines.push(`── Cell Definitions ──`);
    lines.push(`  Grid cells: ${gridCells.length}  Help cells: ${helpCells.length}`);
    for (const hc of helpCells as Record<string, unknown>[]) {
      const flags = memberFlags((hc['settings'] as Record<string, unknown> | undefined) ?? {});
      lines.push(`  Help cell [${s(hc['type'])}] ${s(hc['description'])}  id=${s(hc['id'])}${flags.length > 0 ? '  ' + flags.join('  ') : ''}`);
      if (hc['formula']) lines.push(`    Formula: ${s(hc['formula'])}`);
      const sel = hc['selections'] as unknown[] | undefined;
      if (sel && sel.length > 0) lines.push(`    Selection: ${formatMemberSelection(sel as Record<string, unknown>[])}`);
    }
    for (const gc of gridCells as Record<string, unknown>[]) {
      const flags = memberFlags((gc['settings'] as Record<string, unknown> | undefined) ?? {});
      lines.push(
        `  Grid cell [${s(gc['type'])}] ${s(gc['coordinateMember1Description']) || s(gc['coordinateMember1'])} × ` +
        `${s(gc['coordinateMember2Description']) || s(gc['coordinateMember2'])}  "${s(gc['description'])}"  id=${s(gc['id'])}` +
        (flags.length > 0 ? '  ' + flags.join('  ') : '')
      );
      if (gc['formula']) lines.push(`    Formula: ${s(gc['formula'])}`);
      const sel = gc['selections'] as unknown[] | undefined;
      if (sel && sel.length > 0) lines.push(`    Selection: ${formatMemberSelection(sel as Record<string, unknown>[])}`);
    }
  }

  const priorities = q['priorities'] as Record<string, { name: string; priority: number }[]> | undefined;
  if (priorities && Object.keys(priorities).length > 0) {
    lines.push('');
    lines.push('── Priorities (highest first) ──');
    for (const [property, tokens] of Object.entries(priorities)) {
      lines.push(`  ${property}: ${tokens.map((t) => t.name).join(' > ')}`);
    }
  }

  return lines.join('\n');
}

/** The query document as `bw_get_query` reports it, before rendering. */
export function parseQueryDocument(
  xmlBody: string,
  queryName: string,
  versionNote?: string,
): Record<string, unknown> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    // A value such as a period reads as a number and would lose its form.
    tagValueProcessor: (tagName, value) => (tagName === 'Qry:value' ? undefined : value),
    isArray: (tagName) =>
      [
        'Qry:subComponents',
        'Qry:selections',
        'Qry:tokens',
        'Qry:members',
        'Qry:childMembers',
        'Qry:childFormulas',
        'Qry:free',
        'Qry:rows',
        'Qry:columns',
        'Qry:exceptions',
        'Qry:conditions',
        'Qry:gridCells',
        'Qry:helpCells',
        'Qry:groups',
        'Qry:childToken',
        'Qry:referenceCharacteristic',
        'atom:link',
      ].includes(tagName),
  });

  const parsed = parser.parse(xmlBody);
  const root = parsed['Qry:queryResource'] as Record<string, unknown>;

  // Step 1: Build subComponent maps
  const variableMap = new Map<string, { technicalName: string; description: string; infoObject: string; type: string; procType: string; inputType: string; represents: string; defaultSelection: unknown }>();
  const ckfMap = new Map<string, {
    technicalName: string;
    description: string;
    formulaDefinition: unknown;
    exceptionAggregation?: Record<string, unknown>;
  }>();
  const rkfMap = new Map<string, { technicalName: string; description: string; member: Record<string, unknown> | undefined }>();

  const subComponents = ensureArray(root['Qry:subComponents']) as Record<string, unknown>[];
  for (const sc of subComponents) {
    const scType = sc['@_xsi:type'] as string;
    const id = sc['@_id'] as string;
    if (scType === 'Qry:Variable') {
      variableMap.set(id, {
        technicalName: (sc['@_technicalName'] as string) ?? '',
        description: ((sc['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
        infoObject: (sc['@_infoObject'] as string) ?? '',
        type: (sc['Qry:type'] as string) ?? '',
        procType: (sc['Qry:procType'] as string) ?? '',
        inputType: (sc['Qry:inputType'] as string) ?? '',
        represents: (sc['Qry:represents'] as string) ?? '',
        defaultSelection: sc['Qry:defaultSelection'],
      });
    } else if (scType === 'Qry:CalculatedMeasure') {
      const member = sc['Qry:member'] as Record<string, unknown> | undefined;
      ckfMap.set(id, {
        technicalName: (sc['@_technicalName'] as string) ?? '',
        description: ((sc['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
        formulaDefinition: member?.['Qry:formulaDefinition'],
        exceptionAggregation: parseExceptionAggregation(member),
      });
    } else if (scType === 'Qry:RestrictedMeasure') {
      rkfMap.set(id, {
        technicalName: (sc['@_technicalName'] as string) ?? '',
        description: ((sc['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
        member: sc['Qry:member'] as Record<string, unknown> | undefined,
      });
    }
  }

  const variableUsage = collectVariableUsage(root, variableMap);

  // Step 3: Parse mainComponent metadata
  const mainComp = root['Qry:mainComponent'] as Record<string, unknown>;
  const entityProps = mainComp['Qry:entityProperties'] as Record<string, unknown>;
  const links = ensureArray(entityProps['atom:link']) as Record<string, unknown>[];
  const relatedLink = links.find((l) => l['@_rel'] === 'related');
  const href = (relatedLink?.['@_href'] as string) ?? '';

  // The link path carries the provider's TLOGO; a classic release links MultiProviders,
  // InfoCubes and classic DSOs as well.
  const providerTlogo = (href.match(/\/sap\/bw\/modeling\/([a-z]{4})\//)?.[1] ?? '').toUpperCase();
  const providerType = PROVIDER_LABELS[providerTlogo] ?? (providerTlogo || 'Unknown');

  const packageRef = entityProps['adtCore:packageRef'] as Record<string, unknown> | undefined;

  // Step 4: Variables in order of subComponents appearance
  const variables: Record<string, unknown>[] = [];
  for (const sc of subComponents) {
    if (sc['@_xsi:type'] !== 'Qry:Variable') continue;
    const v: Record<string, unknown> = {
      technicalName: (sc['@_technicalName'] as string) ?? '',
      description: ((sc['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
      infoObject: (sc['@_infoObject'] as string) ?? '',
      type: (sc['Qry:type'] as string) ?? '',
      procType: (sc['Qry:procType'] as string) ?? '',
      inputType: (sc['Qry:inputType'] as string) ?? '',
      represents: (sc['Qry:represents'] as string) ?? '',
      usedIn: variableUsage.get((sc['@_technicalName'] as string) ?? '') ?? [],
    };
    const defaultSel = sc['Qry:defaultSelection'] as Record<string, unknown> | undefined;
    if (defaultSel && defaultSel['@_fromValue'] !== undefined) {
      v['defaultValue'] = String(defaultSel['@_fromValue']);
    }
    variables.push(v);
  }

  // Step 5: Parse filter
  // A planning filter is a document of its own; its selections sit on the main component.
  const filterSection = mainComp['Qry:filter'] as Record<string, unknown> | undefined;
  const selections = ensureArray(filterSection ? filterSection['Qry:selections'] : mainComp['Qry:selections']) as Record<string, unknown>[];
  const filter: Record<string, unknown>[] = [];
  // A reusable filter the query uses sits inside its filter; the query's own selection of each
  // characteristic it restricts links to it and may carry no restriction of its own.
  const reusableSection = filterSection?.['Qry:filter'] as Record<string, unknown> | undefined;
  const reusableSelections = reusableSection ? (ensureArray(reusableSection['Qry:selections']) as Record<string, unknown>[]) : [];
  const reusableItems: Record<string, unknown>[] = [];
  const linksReusable = (sel: Record<string, unknown>) =>
    (sel['Qry:defaultHint'] as Record<string, unknown> | undefined)?.['Qry:type'] === 'CINLink';
  for (const [sel, into] of [
    ...reusableSelections.map((r) => [r, reusableItems] as const),
    ...selections.map((r) => [r, filter] as const),
  ]) {
    const usageType = (sel['@_usageType'] as string) ?? '';
    const tokens = ensureArray(sel['Qry:tokens']) as Record<string, unknown>[];
    if (usageType === 'asStartValue' && tokens.length === 0) continue;
    if (into === filter && tokens.length === 0 && linksReusable(sel)) continue;

    const infoObject = (sel['@_infoObject'] as string) ?? '';
    const localDim = sel['Qry:localDimension'] as Record<string, unknown> | undefined;
    const description = localDim
      ? ((localDim['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? infoObject
      : infoObject;

    const item: Record<string, unknown> = { infoObject, description, usageType };

    const isDefault = (t: Record<string, unknown>) =>
      ((t['@_usageType'] as string | undefined) ?? (usageType === 'asStartValue' ? 'asStartValue' : 'asFilter')) === 'asStartValue';
    const shift = (v: unknown) => (v === undefined || v === '' ? 0 : Number(v));
    const variableOf = (bound: Record<string, unknown> | undefined): string | undefined => {
      if (!bound || bound['Qry:type'] !== 'VariableCIN') return undefined;
      return variableMap.get(String(bound['Qry:variable'] ?? ''))?.technicalName ?? String(bound['Qry:value'] ?? '');
    };

    const fixedValues = tokens
      .filter((t) => t['@_xsi:type'] === 'Qry:SelectionRange')
      .map((t) => {
        const fromValue = t['Qry:fromValue'] as Record<string, unknown> | undefined;
        const fromVariable = variableOf(fromValue);
        const fv: Record<string, unknown> = {
          operator: (t['@_operator'] as string) ?? '',
          exclude: t['@_exclude'] === 'true' || t['@_exclude'] === true,
          value: fromVariable ? '' : String(fromValue?.['Qry:value'] ?? ''),
        };
        if (isDefault(t)) fv['default'] = true;
        if (fromVariable) {
          fv['variable'] = fromVariable;
          if (shift(t['@_fromShift'])) fv['offset'] = shift(t['@_fromShift']);
        }
        const fromValueDesc = t['@_fromValueDesc'] as string | undefined;
        if (fromValueDesc) fv['valueDesc'] = fromValueDesc;
        const toValue = t['Qry:toValue'] as Record<string, unknown> | undefined;
        if (t['@_selectionType'] === 'nodes') {
          // A text node names its node type in toValue; a value node of the hierarchy has none.
          fv['node'] = toValue === undefined ? 'value' : 'text';
          const hierarchy = t['@_hierarchyName'] as string | undefined;
          if (hierarchy) fv['hierarchy'] = hierarchy;
          return fv;
        }
        if (toValue) {
          const toVariable = variableOf(toValue);
          if (toVariable) {
            fv['highVariable'] = toVariable;
            if (shift(t['@_toShift'])) fv['highOffset'] = shift(t['@_toShift']);
          } else {
            fv['highValue'] = String(toValue['Qry:value'] ?? '');
          }
          const toValueDesc = t['@_toValueDesc'] as string | undefined;
          if (toValueDesc) fv['highValueDesc'] = toValueDesc;
        }
        return fv;
      });

    if (fixedValues.length > 0) item['fixedValues'] = fixedValues;

    const variableTokens = tokens
      .filter((t) => t['@_xsi:type'] === 'Qry:SelectionVariable')
      .map((t) => {
        const varId = String(t['@_variable'] ?? '');
        const varInfo = variableMap.get(varId);
        const v: Record<string, unknown> = {
          technicalName: varInfo?.technicalName ?? varId,
          description: varInfo?.description ?? '',
        };
        const operator = t['@_operator'] as string | undefined;
        if (operator && operator !== 'Equal') v['operator'] = operator;
        if (shift(t['@_shift'])) v['offset'] = shift(t['@_shift']);
        if (t['@_exclude'] === 'true' || t['@_exclude'] === true) v['exclude'] = true;
        if (isDefault(t)) v['default'] = true;
        if (t['@_selectionType'] === 'nodes') {
          v['node'] = true;
          const hierarchy = t['@_hierarchyName'] as string | undefined;
          if (hierarchy) v['hierarchy'] = hierarchy;
        }
        return v;
      });
    if (variableTokens.length > 0) {
      item['variable'] = { technicalName: variableTokens[0]['technicalName'], description: variableTokens[0]['description'] };
      item['variables'] = variableTokens;
    }

    into.push(item);
  }
  const reusableFilter = reusableSection
    ? {
      technicalName: (reusableSection['@_technicalName'] as string) ?? '',
      description: ((reusableSection['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
      filter: reusableItems,
    }
    : undefined;

  // Step 6: Parse layout
  const columnsRaw = ensureArray(mainComp['Qry:columns']) as Record<string, unknown>[];
  const rowsRaw = ensureArray(mainComp['Qry:rows']) as Record<string, unknown>[];
  const freeRaw = ensureArray(mainComp['Qry:free']) as Record<string, unknown>[];

  const literal = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false,
    isArray: (tagName) => ['Qry:free', 'Qry:rows', 'Qry:columns'].includes(tagName),
  }).parse(xmlBody)['Qry:queryResource']?.['Qry:mainComponent'] ?? {};
  const withHierarchy = (axis: string) => (dim: Record<string, unknown>, i: number) => {
    const elem = ensureArray(literal[axis])[i] as Record<string, unknown> | undefined;
    const hierarchy = parseDimHierarchy(elem?.['Qry:hierarchy'] as Record<string, unknown> | undefined, variableMap);
    const accessSettings = dim['type'] === 'CustomDimension' ? [] : parseDimAccessSettings(elem);
    return { ...dim, ...(hierarchy ? { hierarchy } : {}), ...(accessSettings.length > 0 ? { accessSettings } : {}) };
  };

  const columns = columnsRaw.map((elem) => parseDimElement(elem, variableMap, ckfMap, rkfMap)).map(withHierarchy('Qry:columns'));
  const rows = rowsRaw.map((elem) => parseDimElement(elem, variableMap, ckfMap, rkfMap)).map(withHierarchy('Qry:rows'));
  const freeCharacteristics = freeRaw.map((elem) => {
    const additionalInfo = elem['Qry:additionalInfo'] as Record<string, unknown> | undefined;
    const kvPairs = ensureArray(additionalInfo?.['Qry:keyValuePairs']) as Record<string, unknown>[];
    const infoObjectTypeKv = kvPairs.find((kv) => kv['@_key'] === 'infoObjectType');
    const result: Record<string, unknown> = {
      infoObjectName: (elem['@_infoObjectName'] as string) ?? '',
      description: ((elem['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
    };
    if (infoObjectTypeKv) result['infoObjectType'] = infoObjectTypeKv['@_value'];
    const attributes = parseDisplayAttributes(elem);
    if (attributes.length > 0) result['displayAttributes'] = attributes;
    return result;
  }).map(withHierarchy('Qry:free'));

  // Step 7: Calculated Measures (CKFs only)
  const calculatedMeasures: Record<string, unknown>[] = [];
  for (const [, ckf] of ckfMap) {
    const formulaDef = ckf.formulaDefinition as Record<string, unknown> | undefined;
    const formulaToken = formulaDef?.['Qry:formulaToken'] as Record<string, unknown> | undefined;
    calculatedMeasures.push({
      technicalName: ckf.technicalName,
      description: ckf.description,
      formula: formulaToken ? renderFormula(formulaToken, variableMap, ckfMap, rkfMap, new Map()) : '',
      ...(ckf.exceptionAggregation ? { exceptionAggregation: ckf.exceptionAggregation } : {}),
    });
  }

  // Step 8: Restricted Measures
  const restrictedMeasures: Record<string, unknown>[] = [];
  for (const [, rkf] of rkfMap) {
    restrictedMeasures.push({
      technicalName: rkf.technicalName,
      description: rkf.description,
      selections: parseSelectionGroups(ensureArray(rkf.member?.['Qry:groups']), ckfMap, rkfMap, variableMap),
    });
  }

  // Step 9: Exceptions
  const exceptionsRaw = ensureArray(mainComp['Qry:exceptions']) as Record<string, unknown>[];
  const exceptionDimensions = new Map<string, string>();
  for (const axis of ['Qry:rows', 'Qry:columns', 'Qry:free']) {
    for (const d of ensureArray(mainComp[axis]) as Record<string, unknown>[]) {
      if (d['@_id'] && d['@_infoObjectName']) exceptionDimensions.set(String(d['@_id']), String(d['@_infoObjectName']));
    }
  }
  const exceptions = exceptionsRaw.map((ex) => {
    const exTokens = ensureArray(ex['Qry:tokens']) as Record<string, unknown>[];
    const thresholds = exTokens.map((t) => {
      const fromValue = t['Qry:fromValue'] as Record<string, unknown> | undefined;
      const toValueNode = t['Qry:toValue'] as Record<string, unknown> | undefined;
      const threshold: Record<string, unknown> = {
        alertLevel: (t['@_alertLevel'] as string) ?? '',
        operator: (t['@_operator'] as string) ?? '',
        value: String(fromValue?.['Qry:value'] ?? ''),
      };
      if (fromValue?.['Qry:type'] === 'VariableCIN') threshold['valueIsVariable'] = true;
      const toVal = toValueNode?.['Qry:value'];
      if (toVal !== undefined) threshold['toValue'] = String(toVal);
      if (toValueNode?.['Qry:type'] === 'VariableCIN') threshold['toValueIsVariable'] = true;
      return threshold;
    });
    const cellMode = (tag: string) => {
      const node = ex[tag] as Record<string, unknown> | undefined;
      if (!node) return undefined;
      const member = node['Qry:member'] as string | undefined;
      return { mode: (node['Qry:dataCellMode'] as string) ?? '', ...(member ? { member } : {}) };
    };
    const exception: Record<string, unknown> = {
      id: (ex['@_id'] as string) ?? '',
      active: ex['@_active'] !== 'false' && ex['@_active'] !== false,
      evaluateBeforeListCalc: ex['@_evaluateBeforeListCalc'] !== 'false' && ex['@_evaluateBeforeListCalc'] !== false,
      affectsChasNotListed: (ex['@_affectsChasNotListed'] as string) ?? '',
      affectsDataCells: ex['@_affectsDataCells'] !== 'false' && ex['@_affectsDataCells'] !== false,
      description: ((ex['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
      thresholds,
    };
    if (ex['@_affectsChaCells'] === 'true' || ex['@_affectsChaCells'] === true) {
      exception['characteristicCells'] = String(ex['Qry:chaCell'] ?? 'Rows');
    }
    const cellRestrictions = (ensureArray(ex['Qry:cellRestrictions']) as Record<string, unknown>[]).map((r) => {
      const dimension = String(r['@_dimension'] ?? '');
      const operator = String(r['@_operator'] ?? 'Everything');
      const valueNode = r['Qry:restrictionValue'] as Record<string, unknown> | undefined;
      const raw = valueNode?.['Qry:value'];
      const restriction: Record<string, unknown> = {
        infoobject: exceptionDimensions.get(dimension) ?? dimension,
        operator,
      };
      if (raw !== undefined) restriction['value'] = operator === 'Level' ? String(raw).replace(/^0+(?=\d)/, '') : String(raw);
      if (valueNode?.['Qry:type'] === 'VariableCIN') restriction['valueIsVariable'] = true;
      return restriction;
    });
    if (cellRestrictions.length > 0) exception['cellRestrictions'] = cellRestrictions;
    const scope: [string, string][] = [
      ['definedOnFirstStructure', 'Qry:definedCellFirstStruc'],
      ['definedOnSecondStructure', 'Qry:definedCellSecondStruc'],
      ['shownOnFirstStructure', 'Qry:dataCellFirstStruc'],
      ['shownOnSecondStructure', 'Qry:dataCellSecondStruc'],
    ];
    for (const [key, tag] of scope) {
      const cell = cellMode(tag);
      if (cell) exception[key] = cell;
    }
    return exception;
  });

  const conditionsRaw = ensureArray(mainComp['Qry:conditions']) as Record<string, unknown>[];
  const conditions = conditionsRaw.map((cond) => ({
    id: (cond['@_id'] as string) ?? '',
    description: ((cond['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
    active: cond['@_active'] !== 'false' && cond['@_active'] !== false,
    ignoreNulls: cond['@_ignoreNulls'] === 'true' || cond['@_ignoreNulls'] === true,
    assignment: (cond['@_assignment'] as string) ?? 'allIndependently',
    characteristics: ensureArray(cond['Qry:assignedCharacteristics']).map((c) => String(c)),
    parameters: (ensureArray(cond['Qry:tokens']) as Record<string, unknown>[]).map((t) => {
      const fromValue = t['Qry:fromValue'] as Record<string, unknown> | undefined;
      const toValueNode = t['Qry:toValue'] as Record<string, unknown> | undefined;
      const members = ['Qry:firstMember', 'Qry:secondMember']
        .map((tag) => (t[tag] as Record<string, unknown> | undefined)?.['@_member'] as string | undefined)
        .filter((id): id is string => Boolean(id))
        .map((id) => ({ id, description: '' }));
      const parameter: Record<string, unknown> = {
        members,
        operator: (t['@_operator'] as string) ?? '',
        value: String(fromValue?.['Qry:value'] ?? ''),
      };
      if (fromValue?.['Qry:type'] === 'VariableCIN') parameter['valueIsVariable'] = true;
      const toVal = toValueNode?.['Qry:value'];
      if (toVal !== undefined) parameter['toValue'] = String(toVal);
      if (toValueNode?.['Qry:type'] === 'VariableCIN') parameter['toValueIsVariable'] = true;
      return parameter;
    }),
  }));

  // Step 10: Cell definitions
  const gridCellsRaw = ensureArray(mainComp['Qry:gridCells']) as Record<string, unknown>[];
  const helpCellsRaw = ensureArray(mainComp['Qry:helpCells']) as Record<string, unknown>[];
  const hasCellDefinitions = gridCellsRaw.length > 0 || helpCellsRaw.length > 0;

  // Cell coordinates and cell formula operands are ids; resolve them to the member
  // descriptions and cell labels a reader can match against the layout.
  const structureMemberNames = new Map<string, string>();
  const collectMembers = (nodes: Record<string, unknown>[]) => {
    for (const n of nodes) {
      const id = n['@_id'] as string | undefined;
      const desc = ((n['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '';
      if (id) structureMemberNames.set(id, desc || id);
      collectMembers(ensureArray(n['Qry:childMembers']) as Record<string, unknown>[]);
    }
  };
  const prioritiesNode = mainComp['Qry:priorities'] as Record<string, unknown> | undefined;
  const hasPriorities = prioritiesNode !== undefined && typeof prioritiesNode === 'object' &&
    Object.values(prioritiesNode).some((list) => list !== '' && list !== undefined && list !== null);
  if (hasCellDefinitions || hasPriorities || exceptions.length > 0 || conditions.length > 0) {
    for (const axis of [...ensureArray(mainComp['Qry:rows']), ...ensureArray(mainComp['Qry:columns'])] as Record<string, unknown>[]) {
      if (axis['@_xsi:type'] === 'Qry:CustomDimension') collectMembers(ensureArray(axis['Qry:members']) as Record<string, unknown>[]);
    }
  }
  const structureAxes = ([...ensureArray(mainComp['Qry:rows']), ...ensureArray(mainComp['Qry:columns'])] as Record<string, unknown>[])
    .filter((a) => a['@_xsi:type'] === 'Qry:CustomDimension');
  const firstStructureIdx = Math.max(0, structureAxes.findIndex((a) => a['@_id'] === mainComp['@_firstCustomDimension']));
  const structureName = (a: Record<string, unknown> | undefined) =>
    ((a?.['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '';
  const firstStructureName = structureName(structureAxes[firstStructureIdx]);
  const secondStructureName = structureName(structureAxes.find((_, i) => i !== firstStructureIdx));
  for (const cond of conditions) {
    for (const p of cond.parameters) {
      for (const m of p['members'] as { id: string; description: string }[]) m.description = structureMemberNames.get(m.id) ?? '';
    }
  }
  for (const ex of exceptions) {
    ex['firstStructure'] = firstStructureName;
    if (secondStructureName) ex['secondStructure'] = secondStructureName;
    for (const key of ['definedOnFirstStructure', 'definedOnSecondStructure', 'shownOnFirstStructure', 'shownOnSecondStructure']) {
      const cell = ex[key] as { member?: string; memberDescription?: string } | undefined;
      if (cell?.member) cell.memberDescription = structureMemberNames.get(cell.member) ?? '';
    }
  }
  const cellDescription = (c: Record<string, unknown>) =>
    ((c['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '';
  const cellLabels = new Map<string, string>();
  for (const hc of helpCellsRaw) cellLabels.set(hc['@_id'] as string, `[${cellDescription(hc) || (hc['@_id'] as string)}]`);
  for (const gc of gridCellsRaw) {
    const c1 = gc['Qry:coordinateMember1'] as string | undefined;
    const c2 = gc['Qry:coordinateMember2'] as string | undefined;
    const at = `${structureMemberNames.get(c1 ?? '') ?? c1} × ${structureMemberNames.get(c2 ?? '') ?? c2}`;
    cellLabels.set(gc['@_id'] as string, `[${at}]`);
  }
  const cellFormula = (c: Record<string, unknown>) => {
    const formulaDef = c['Qry:formulaDefinition'] as Record<string, unknown> | undefined;
    const formulaToken = formulaDef?.['Qry:formulaToken'] as Record<string, unknown> | undefined;
    return formulaToken ? renderFormula(formulaToken, variableMap, ckfMap, rkfMap, cellLabels) : '';
  };

  // A cell is a member in the query model and carries the same settings.
  const cellNames = new Map<string, string>([...structureMemberNames, ...cellLabels]);
  const SETTING_KEYS = [
    'visibility', 'decimals', 'technical_name', 'emphasize', 'signInversion', 'scaling', 'currency_conversion',
    'unit_conversion', 'calculation', 'planning', 'exceptionAggregation', 'constantSelection',
  ];
  const cellSettings = (c: Record<string, unknown>) => {
    // The backend returns the visibility of a formula cell twice.
    const node: Record<string, unknown> = { ...c, 'Qry:childMembers': undefined, 'Qry:childFormulas': undefined };
    for (const [key, value] of Object.entries(node)) if (Array.isArray(value) && key !== 'Qry:groups') node[key] = value[value.length - 1];
    const parsed = parseMemberRecursive(node, variableMap, ckfMap, rkfMap, cellNames);
    const settings: Record<string, unknown> = {};
    for (const key of SETTING_KEYS) if (parsed[key] !== undefined) settings[key] = parsed[key];
    if (settings['constantSelection'] !== true) delete settings['constantSelection'];
    return settings;
  };

  const priorities: Record<string, { id: string; name: string; priority: number }[]> = {};
  if (hasPriorities) {
    for (const [property, group] of Object.entries(PRIORITY_PROPERTIES)) {
      const list = prioritiesNode![`Qry:${group}`] as Record<string, unknown> | undefined;
      const tokens = (list && typeof list === 'object' ? ensureArray(list['Qry:tokens']) : []) as Record<string, unknown>[];
      if (tokens.length === 0) continue;
      priorities[property] = tokens
        .map((t) => {
          const id = String(t['@_id'] ?? '');
          return { id, name: cellNames.get(id) ?? id, priority: parseInt(String(t['@_priority'] ?? '0'), 10) || 0 };
        })
        .sort((a, b) => b.priority - a.priority);
    }
  }

  const gridCells = gridCellsRaw.map((gc) => {
    const gcType = gc['@_xsi:type'] as string;
    const coord1 = (gc['Qry:coordinateMember1'] as string) ?? '';
    const coord2 = (gc['Qry:coordinateMember2'] as string) ?? '';
    const cell: Record<string, unknown> = {
      id: (gc['@_id'] as string) ?? '',
      type: (gcType ?? '').replace(/^Qry:/, ''),
      description: cellDescription(gc),
      coordinateMember1: coord1,
      coordinateMember1Description: structureMemberNames.get(coord1) ?? '',
      coordinateMember2: coord2,
      coordinateMember2Description: structureMemberNames.get(coord2) ?? '',
    };
    if (gcType === 'Qry:FormulaCell') cell['formula'] = cellFormula(gc);
    if (gcType === 'Qry:SelectionCell') cell['selections'] = parseSelectionGroups(ensureArray(gc['Qry:groups']), ckfMap, rkfMap, variableMap);
    const settings = cellSettings(gc);
    if (Object.keys(settings).length > 0) cell['settings'] = settings;
    return cell;
  });

  const helpCells = helpCellsRaw.map((hc) => {
    const hcType = hc['@_xsi:type'] as string;
    const cell: Record<string, unknown> = {
      id: (hc['@_id'] as string) ?? '',
      type: (hcType ?? '').replace(/^Qry:/, ''),
      description: cellDescription(hc),
    };
    if (hcType === 'Qry:FormulaCell') cell['formula'] = cellFormula(hc);
    else cell['selections'] = parseSelectionGroups(ensureArray(hc['Qry:groups']), ckfMap, rkfMap, variableMap);
    const settings = cellSettings(hc);
    if (Object.keys(settings).length > 0) cell['settings'] = settings;
    return cell;
  });

  // Step 11: Query-level settings
  const zeroSuppr = mainComp['Qry:zeroSuppression'] as Record<string, unknown> | undefined;
  const planningNode = mainComp['Qry:planning'] as Record<string, unknown> | undefined;
  const resultPosNode = mainComp['Qry:resultPosition'] as Record<string, unknown> | undefined;
  const zeroSuppression: Record<string, unknown> = {
    rows: zeroSuppr?.['@_rows'] === 'true' || zeroSuppr?.['@_rows'] === true,
    columns: zeroSuppr?.['@_columns'] === 'true' || zeroSuppr?.['@_columns'] === true,
  };
  if (zeroSuppr?.['@_mode']) zeroSuppression['mode'] = zeroSuppr['@_mode'] as string;
  const runtimeProps = mainComp['Qry:runtimeProperties'] as Record<string, unknown> | undefined;
  const settings: Record<string, unknown> = {
    usedAsInfoProvider: runtimeProps?.['@_infoProviderSupport'] === 'true' || runtimeProps?.['@_infoProviderSupport'] === true,
    rfcEnabled: mainComp['@_rfcEnabled'] === 'true' || mainComp['@_rfcEnabled'] === true,
    easyQuery: mainComp['@_easyQuery'] === 'true' || mainComp['@_easyQuery'] === true,
    hanaView: mainComp['@_hanaView'] === 'true' || mainComp['@_hanaView'] === true,
    odataSupport: mainComp['@_odataSupport'] === 'true' || mainComp['@_odataSupport'] === true,
    suppressRepeatedKeyValues: mainComp['@_suppressRepeatedKeyValues'] === 'true' || mainComp['@_suppressRepeatedKeyValues'] === true,
    showScalingFactor: mainComp['@_showScalingFactor'] === 'true' || mainComp['@_showScalingFactor'] === true,
    signPresentation: (mainComp['@_signPresentation'] as string) ?? '',
    keyDate: parseKeyDate(mainComp['Qry:keyDate'], variableMap),
    zeroSuppression,
    planning: {
      inputMode: planningNode?.['@_inputMode'] === 'true' || planningNode?.['@_inputMode'] === true,
      symmetrical: planningNode?.['@_symmetrical'] === 'true' || planningNode?.['@_symmetrical'] === true,
      newLines: planningNode?.['@_newLines'] === 'true' || planningNode?.['@_newLines'] === true,
      readPosted: planningNode?.['@_readPosted'] === 'true' || planningNode?.['@_readPosted'] === true,
    },
    resultPosition: {
      onTop: resultPosNode?.['@_onTop'] === 'true' || resultPosNode?.['@_onTop'] === true,
      onLeft: resultPosNode?.['@_onLeft'] === 'true' || resultPosNode?.['@_onLeft'] === true,
    },
  };

  const output: Record<string, unknown> = {
    name: (mainComp['@_technicalName'] as string) ?? queryName.toUpperCase(),
    description: ((mainComp['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
    compuid: (mainComp['@_id'] as string) ?? '',
    infoProvider: (mainComp['@_providerName'] as string) ?? '',
    providerType,
    ...(providerTlogo ? { providerTlogo } : {}),
    package: (packageRef?.['@_adtCore:name'] as string) ?? '',
    infoArea: stripInfoAreaSentinel((entityProps['infoArea'] as string) ?? ''),
    // A query has no activation step: the A version is written on every save. The server's
    // objectStatus has been seen reporting "inactive" for a query whose A version exists and
    // opens with full content, so the status reflects which version was actually read.
    status: versionNote ? 'inactive (no A version, M version shown)' : 'active',
    responsible: (entityProps['@_adtCore:responsible'] as string) ?? '',
    changedAt: (entityProps['@_adtCore:changedAt'] as string) ?? '',
    createdAt: (entityProps['@_adtCore:createdAt'] as string) ?? '',
    timestamp: (mainComp['@_timestamp'] as string) ?? '',
    settings,
    variables,
    filter,
    ...(reusableFilter ? { reusableFilter } : {}),
    columns,
    rows,
    freeCharacteristics,
    calculatedMeasures,
    restrictedMeasures,
    exceptions,
    conditions,
    hasCellDefinitions,
    gridCells,
    helpCells,
    ...(Object.keys(priorities).length > 0 ? { priorities } : {}),
  };

  if (versionNote) output['versionNote'] = versionNote;
  return output;
}

type VariableRef = { technicalName: string; description: string };

/**
 * The key date of the query: the system date unless a fixed date or a variable is set.
 * A variable is referenced by its subcomponent id, with its technical name alongside.
 */
export function parseKeyDate(
  node: unknown,
  variableMap: Map<string, VariableRef>,
): Record<string, unknown> {
  if (!node || typeof node !== 'object') return { kind: 'systemDate' };
  const kd = node as Record<string, unknown>;
  const varId = kd['Qry:variable'] as string | undefined;
  const value = kd['Qry:value'] as string | undefined;
  if (varId) {
    const v = variableMap.get(String(varId));
    return {
      kind: 'variable',
      variable: v?.technicalName || (value ? String(value) : String(varId)),
      description: v?.description ?? '',
    };
  }
  if (value !== undefined && value !== '') return { kind: 'fixed', date: String(value) };
  return { kind: 'systemDate' };
}

const ownDescription = (n: Record<string, unknown>) =>
  ((n['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '';

/**
 * Where each variable of the query is used, keyed by technical name.
 *
 * A variable declared in the query but referenced nowhere in its body reads as unused, and
 * is soon deleted — although the key date or a formula may depend on it. So every
 * reference to a variable's id is collected, wherever in the document it sits, and named
 * after the part of the query that holds it; a part this reader does not know is still
 * reported by its element name rather than dropped. Text variables are referenced by name
 * in a description (`&NAME&`) and are found there.
 */
export function collectVariableUsage(
  root: Record<string, unknown>,
  variableMap: Map<string, VariableRef>,
): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  for (const v of variableMap.values()) usage.set(v.technicalName, []);
  const byName = new Map([...variableMap.values()].map((v) => [v.technicalName.toUpperCase(), v.technicalName]));
  const add = (name: string, where: string) => {
    const list = usage.get(name);
    if (list && !list.includes(where)) list.push(where);
  };

  const label = (tag: string, node: Record<string, unknown>, context: string): string => {
    const desc = ownDescription(node);
    const tech = (node['@_technicalName'] as string) || (node['@_infoObjectName'] as string) || '';
    const io = (node['@_infoObject'] as string) || '';
    const named = (kind: string) => `${kind} "${desc || tech || io || (node['@_id'] as string) || ''}"`;
    switch (tag) {
      case 'Qry:keyDate': return 'key date';
      case 'Qry:filter': return 'filter';
      case 'Qry:selections':
        if (context === 'filter') {
          return node['@_usageType'] === 'asStartValue' ? `default value of ${io}` : `filter on ${io}`;
        }
        return io ? `${context}, restriction on ${io}` : context;
      case 'Qry:tokens':
        return context.startsWith('filter on ') && node['@_usageType'] === 'asStartValue'
          ? `default value of ${context.slice('filter on '.length)}`
          : context;
      case 'Qry:rows':
      case 'Qry:columns':
      case 'Qry:free': return `layout, ${tech || desc || 'structure'}`;
      case 'Qry:members':
      case 'Qry:childMembers': return named('structure member');
      case 'Qry:formulaDefinition': return `${context} (formula)`;
      case 'Qry:exceptions': return named('exception');
      case 'Qry:conditions': return named('condition');
      case 'Qry:gridCells':
      case 'Qry:helpCells': return named('cell');
      default: return context;
    }
  };

  const walk = (node: unknown, context: string, ownId?: string) => {
    if (Array.isArray(node)) {
      for (const n of node) walk(n, context, ownId);
      return;
    }
    if (node === null || typeof node !== 'object') {
      const v = node === undefined || node === null ? undefined : variableMap.get(String(node));
      if (v && String(node) !== ownId) add(v.technicalName, context);
      return;
    }
    const obj = node as Record<string, unknown>;
    const desc = ownDescription(obj);
    for (const m of desc.matchAll(/&([A-Z0-9_/]+)&/gi)) {
      const name = byName.get(m[1].toUpperCase());
      if (name) add(name, `text of ${context}`);
    }
    for (const [key, value] of Object.entries(obj)) {
      if (key.startsWith('@_')) {
        if (key === '@_id' || key === '@_xsi:type') continue;
        const v = variableMap.get(String(value));
        if (v && String(value) !== ownId) add(v.technicalName, context);
        continue;
      }
      if (key === '#text') {
        walk(value, context, ownId);
        continue;
      }
      // A description lists the ids of the text variables it names; the name is counted above.
      if (key === 'Qry:description') continue;
      const children = Array.isArray(value) ? value : [value];
      for (const child of children) {
        const childLabel = child && typeof child === 'object'
          ? label(key, child as Record<string, unknown>, context)
          : (key === 'Qry:keyDate' ? 'key date' : context);
        walk(child, childLabel, ownId);
      }
    }
  };

  const main = root['Qry:mainComponent'] as Record<string, unknown> | undefined;
  if (main) walk(main, 'query');
  for (const sc of ensureArray(root['Qry:subComponents']) as Record<string, unknown>[]) {
    const scType = (sc['@_xsi:type'] as string) ?? '';
    const tech = (sc['@_technicalName'] as string) ?? '';
    const kind = scType === 'Qry:CalculatedMeasure' ? 'CKF'
      : scType === 'Qry:RestrictedMeasure' ? 'RKF'
      : scType === 'Qry:Variable' ? 'variable'
      : scType.replace(/^Qry:/, '').toLowerCase() || 'component';
    walk(sc, `${kind} ${tech}`, sc['@_id'] as string | undefined);
  }
  return usage;
}

export async function bwGetQuery(queryName: string, format: 'text' | 'raw' = 'text'): Promise<string> {
  const client = createClientFromEnv();

  const basePath = `/sap/bw/modeling/query/${bwSeg(queryName)}`;
  let xmlBody: string;
  let versionNote: string | undefined;

  const accept = queryAccept();
  try {
    const result = await client.get(`${basePath}/a`, accept);
    xmlBody = result.body;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('HTTP 404')) {
      const result = await client.get(`${basePath}/m`, accept);
      xmlBody = result.body;
      versionNote = 'inactive version returned';
    } else {
      throw err;
    }
  }

  const output = parseQueryDocument(xmlBody, queryName, versionNote);
  const runtimeAttrs = readRuntimeAttributes(xmlBody);
  let runtimeRules: RuntimeRule[] = [];
  let runtimeViews = describeRuntimeProperties(runtimeAttrs, runtimeRules);
  if (runtimeViews.length > 0) {
    // The rules only add the texts; the overrides are shown without them when they cannot be read.
    try {
      runtimeRules = await fetchRuntimeRules(client, queryName);
      runtimeViews = describeRuntimeProperties(runtimeAttrs, runtimeRules);
    } catch {
      /* keep the codes */
    }
    (output['settings'] as Record<string, unknown>)['runtimeProperties'] = runtimeViews;
  }
  if (format === 'raw') return JSON.stringify(output, null, 2);
  return renderQueryText(output);
}

/** Escape a string for use in an XML attribute value or text node. */
function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface CreateQueryArgs {
  query_name: string;
  infoprovider?: string;
  description?: string;
  copy_from?: string;
  package?: string;
  transport?: string;
}

/** InfoProvider a query document is defined on, or undefined when the document names none. */
export function queryProvider(doc: string): string | undefined {
  const mainOpen = doc.match(/<Qry:mainComponent\b[^>]*>/)?.[0] ?? '';
  return mainOpen.match(/\bproviderName="([^"]+)"/)?.[1]?.toUpperCase();
}

/**
 * bw_create_query — create a new, consistent BW Query (TLOGO ELEM) on an
 * InfoProvider, in package $TMP unless another is given. With copy_from, the new query is created as a full
 * copy of an existing query (the server copies the entire source content). The server takes the
 * InfoProvider of a copy from the source and ignores the one in the request, so a copy onto
 * another InfoProvider is refused before anything is created.
 *
 * Wire protocol per payloads/query_create.md (and payloads/query_copy.md for the
 * copy variant):
 * 1. GET iprovexists           → validate the InfoProvider
 * 2. GET queryint compexist    → name check + server-generated ELEMUID
 * 3. POST comp/enq action=lock → lockHandle (activity_context CREA)
 * 4. POST query/{name}/a       → create (fresh client, session isolation);
 *                                copy adds copyFromObjectName={SOURCE_UPPER}
 * 5. GET query/{name}/a        → verify persistence and read back the InfoProvider
 * 6. POST comp/enq action=unlock
 */
export async function bwCreateQuery(
  client: BwClient,
  args: CreateQueryArgs
): Promise<string> {
  const nameUpper = args.query_name.toUpperCase();
  const nameLower = args.query_name.toLowerCase();
  const description = args.description ?? args.query_name;
  const copyFromUpper = args.copy_from?.toUpperCase();
  const copyFromLower = args.copy_from?.toLowerCase();
  const pkg = (args.package ?? '$TMP').toUpperCase();
  const transport = args.transport?.trim().toUpperCase();
  if (transport && pkg === '$TMP') {
    throw new Error('transport is only meaningful together with a transportable package.');
  }

  // Resolve the InfoProvider. A copy stays on the InfoProvider of its source.
  let iprovUpper: string;
  let sourceRead: SaveRead | undefined;
  if (copyFromLower) {
    const srcExist = await client.rawGet(
      `/sap/bw/modeling/queryint?action=compexist&compid=${copyFromLower}&type=ELEM`,
      { 'bwmt-level': '50' });
    if (srcExist.headers['compexist'] !== 'true') {
      throw new Error(`Source query '${copyFromUpper}' does not exist (compexist != true).`);
    }
    // The backend copies the texts of the session language only, so the copy runs in the
    // language readForSave picks for the source.
    sourceRead = await readForSave(`/sap/bw/modeling/query/${bwSeg(copyFromLower)}/a`, queryAccept(), copyFromLower, 'copy');
    const sourceProvider = queryProvider(sourceRead.body);
    if (!sourceProvider) {
      throw new Error(
        `Could not derive the InfoProvider from source query '${copyFromUpper}' ` +
        `(no providerName on its mainComponent).`
      );
    }
    const requested = args.infoprovider?.trim().toUpperCase();
    if (requested && requested !== sourceProvider) {
      throw new Error(
        `Query '${copyFromUpper}' is defined on InfoProvider '${sourceProvider}' and cannot be copied to ` +
        `'${requested}': BW creates a copy on the InfoProvider of its source. Nothing was created. ` +
        `Omit infoprovider to copy the query on '${sourceProvider}', or create '${nameUpper}' on '${requested}' ` +
        `without copy_from and build it with bw_update_query_layout, bw_update_query_filter and ` +
        `bw_update_query_key_figures.`
      );
    }
    iprovUpper = sourceProvider;
  } else {
    if (!args.infoprovider) {
      throw new Error('infoprovider is required when copy_from is not set.');
    }
    iprovUpper = args.infoprovider.toUpperCase();
  }

  // Step 1: Validate the InfoProvider.
  const iprovResult = await client.rawGet(
    `/sap/bw/modeling/comp/iprovexists?iprov=${encodeURIComponent(iprovUpper)}`,
    { 'bwmt-level': '50' });
  if (iprovResult.headers['exists'] !== 'true') {
    throw new Error(`InfoProvider '${iprovUpper}' does not exist.`);
  }
  const infoproviderTlogo = iprovResult.headers['tlogo'] ?? '';
  const infoarea = iprovResult.headers['infoarea'] ?? '';

  // Step 2: Name check + server-side UID generation.
  const existResult = await client.rawGet(
    `/sap/bw/modeling/queryint?action=compexist&compid=${nameLower}&type=ELEM`,
    { 'bwmt-level': '50' });
  if (existResult.headers['compexist'] === 'true') {
    throw new Error(`A component named '${nameUpper}' already exists.`);
  }
  const elemuid = existResult.headers['elemuid'];
  if (!elemuid) {
    throw new Error(`compexist did not return an ELEMUID header. Headers: ${JSON.stringify(existResult.headers)}`);
  }

  // Both lookups may send requests of their own on this client; after the lock, a classic
  // release ends the session holding it, and the create is refused with an invalid handle.
  const masterSystem = await resolveMasterSystem(client);
  const responsible  = await resolveLogonUser(client);

  // Step 3: Lock (CREA) on the primary client — the enqueue endpoint differs
  // from the generic /{type}/{name} lock, so client.lock() cannot be reused.
  const csrfToken = await client.getCsrfToken();
  const lockResponse = await client.rawPost(
    `/sap/bw/modeling/comp/enq/${bwSeg(nameLower)}?action=lock&compuid=${elemuid}`,
    '',
    {
      'activity_context': 'CREA',
      'Accept': QUERY_ACCEPT_LIST,
      'bwmt-level': '50',
      'x-csrf-token': csrfToken,
      ...lockSessionHeader(),
    });
  const lockHandleMatch = lockResponse.body.match(/<LOCK_HANDLE>([^<]+)<\/LOCK_HANDLE>/);
  if (!lockHandleMatch) {
    throw new Error(`No <LOCK_HANDLE> in lock response:\n${lockResponse.body}`);
  }
  const lockHandle = lockHandleMatch[1];

  // Helper: unlock on the primary client's enqueue session, tolerating failures.
  const unlock = async () => {
    await client.rawPost(
      `/sap/bw/modeling/comp/enq/${bwSeg(nameLower)}?action=unlock&compuid=${elemuid}`,
      '',
      { 'bwmt-level': '50', 'x-csrf-token': await client.getCsrfToken() });
  };

  try {
    // Step 4: Build the create XML (see payloads/query_create.md).
    const language     = sourceRead?.saveLanguage ?? process.env.BW_LANGUAGE ?? 'DE';
    const timestamp    = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const descEsc      = escapeXml(description);

    const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<Qry:queryResource xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:Qry="http://www.sap.com/bw/Query.ecore" xmlns:adtcore="http://www.sap.com/adt/core">
  <Qry:schemaVersion>1.0</Qry:schemaVersion>
  <Qry:mainComponent xsi:type="Qry:Query" id="${elemuid}" componentVersion="110" providerName="${iprovUpper}" reusable="true" technicalName="${nameUpper}" sheetId="!VIRTUAL-003">
    <Qry:description default="false" value="${descEsc}"/>
    <Qry:entityProperties adtcore:changedAt="${timestamp}" adtcore:changedBy="${responsible}" adtcore:createdAt="${timestamp}" adtcore:createdBy="${responsible}" adtcore:description="${descEsc}" adtcore:language="${language}" adtcore:name="${nameUpper}" adtcore:type="ELEM" adtcore:masterLanguage="${language}" adtcore:masterSystem="${masterSystem}" adtcore:responsible="${responsible}">
      <adtcore:packageRef adtcore:packageName="${escapeXml(pkg)}" adtcore:type="ELEM"/>
    </Qry:entityProperties>
    <Qry:priorities>
      <Qry:scaling/>
      <Qry:decimals/>
      <Qry:convTarget/>
      <Qry:currencyType/>
      <Qry:signInversion/>
      <Qry:emphasize/>
      <Qry:formulaCollision/>
      <Qry:singleValuesAs/>
      <Qry:showCumulated/>
      <Qry:localAggregation/>
      <Qry:inputMode/>
      <Qry:unitType/>
      <Qry:disaggregation/>
    </Qry:priorities>
    <Qry:resultPosition/>
    <Qry:uniDispHierRows/>
    <Qry:uniDispHierCols/>
    <Qry:filter id="!VIRTUAL-001"/>
  </Qry:mainComponent>
</Qry:queryResource>`;

    // Step 5: Create POST on a fresh client (session isolation from the lock).
    const client2 = createClientFromEnv(sourceRead?.saveLanguage);
    const csrf2 = await client2.getCsrfToken();
    // Copy adds copyFromObjectName={SOURCE_UPPER} before compuid (payloads/query_copy.md).
    const copyParam = copyFromUpper ? `copyFromObjectName=${copyFromUpper}&` : '';
    const corrParam = transport ? `corrNr=${encodeURIComponent(transport)}&` : '';
    const createResponse = await client2.rawPost(
      `/sap/bw/modeling/query/${bwSeg(nameLower)}/a?${copyParam}compuid=${elemuid}&${corrParam}lockHandle=${lockHandle}`,
      xmlBody,
      {
        'Development-Class': pkg,
        'ELEMUID': elemuid,
        'Content-Type': `application/xml, ${queryWriteMediaType()}`,
        'Accept': queryAccept(),
        'bwmt-level': '50',
        'x-csrf-token': csrf2,
      });

    // Step 6: Parse the atom feed check result. Only messageType "Error" is a
    // failure; "Information" and "Warning" mean success.
    const checkMessages: string[] = [];
    const errorTitles: string[] = [];
    const entryRegex = /<atom:entry>([\s\S]*?)<\/atom:entry>/g;
    let entryMatch: RegExpExecArray | null;
    while ((entryMatch = entryRegex.exec(createResponse.body)) !== null) {
      const entry = entryMatch[1];
      const messageType = entry.match(/messageType="([^"]*)"/)?.[1] ?? '';
      let title = entry.match(/<atom:title>([\s\S]*?)<\/atom:title>/)?.[1]?.trim() ?? '';
      // The server checks the copy but fills the name of the source into the "is consistent" message.
      if (copyFromUpper && messageType === 'Information') {
        title = title.split(/(\s+)/).map((word) => (word === copyFromUpper ? nameUpper : word)).join('');
      }
      if (title) checkMessages.push(title);
      if (messageType === 'Error') errorTitles.push(title || '(no title)');
    }
    if (errorTitles.length > 0) {
      throw new Error(`Query creation reported errors: ${errorTitles.join('; ')}`);
    }

    // Step 7: Verify persistence with a GET (same Accept header as bwGetQuery).
    let actualProvider: string | undefined;
    try {
      const created = await client.get(`/sap/bw/modeling/query/${bwSeg(nameLower)}/a`, queryAccept());
      actualProvider = queryProvider(created.body);
    } catch (verifyErr) {
      throw new Error(
        `Query '${nameUpper}' was not persisted after creation ` +
        `(GET /sap/bw/modeling/query/${nameLower}/a failed): ${verifyErr}`
      );
    }
    if (actualProvider !== iprovUpper) {
      throw new Error(
        `Query '${nameUpper}' was created, but ` +
        (actualProvider
          ? `on InfoProvider '${actualProvider}' instead of '${iprovUpper}'.`
          : `the InfoProvider it is defined on could not be read back (expected '${iprovUpper}').`) +
        ` The query exists; check it with bw_get_query and delete it with bw_delete if it is not wanted.`
      );
    }

    // Step 8: Unlock.
    try {
      await unlock();
    } catch (unlockErr) {
      process.stderr.write(`Warning: failed to unlock query/${nameLower} after creation: ${unlockErr}\n`);
    }

    const textNotes = sourceRead
      ? [...(sourceRead.note ? [sourceRead.note] : []), ...emptyTextNote(sourceRead.body, sourceRead.language, 'copy')]
      : [];

    return JSON.stringify({
      success: true,
      query_name: nameUpper,
      infoprovider: actualProvider,
      infoprovider_tlogo: infoproviderTlogo,
      infoarea,
      elemuid,
      package: pkg,
      ...(transport ? { transport } : {}),
      ...(pkg !== '$TMP' && !transport
        ? { note: `No transport was given: the query is assigned to package ${pkg} but not recorded in a transport request.` }
        : {}),
      ...(copyFromUpper ? { copied_from: copyFromUpper } : {}),
      ...(sourceRead?.saveLanguage ? { copy_language: sourceRead.saveLanguage } : {}),
      check_messages: checkMessages,
      ...(textNotes.length ? { text_notes: textNotes } : {}),
      message: copyFromUpper
        ? `Query '${nameUpper}' created as a copy of '${copyFromUpper}' on InfoProvider '${actualProvider}' ` +
          `in package ${pkg}, including the full source content (layout, filter, variables, key figures).`
        : `Query '${nameUpper}' created empty and consistent on InfoProvider '${actualProvider}' ` +
          `in package ${pkg}. It has no rows, columns, or key figures yet.`,
    });
  } catch (err) {
    // The lock was acquired; attempt to release it before rethrowing.
    try {
      await unlock();
    } catch (unlockErr) {
      process.stderr.write(`Warning: failed to unlock query/${nameLower} after error: ${unlockErr}\n`);
    }
    throw err;
  }
}
