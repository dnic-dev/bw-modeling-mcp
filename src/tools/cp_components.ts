import { XMLParser } from 'fast-xml-parser';
import { BwClient, bwSeg, stripInfoAreaSentinel } from '../bw-client.js';
import {
  ckfAccept,
  rkfAccept,
  structureAccept,
  variableAccept,
  parseExceptionAggregation,
  parseMemberCalculation,
  parseMemberPlanning,
} from './query.js';
import { parseDecimal, userDecimalSeparator, parseDefaultValues, parseHierarchyDefault } from './variable.js';

// ── XML Parser ───────────────────────────────────────────────────────────────

const ALWAYS_ARRAY = new Set([
  'Qry:subComponents',
  'Qry:groups',
  'Qry:tokens',
  'Qry:members',
  'Qry:childMembers',
  'Qry:childToken',
  'Qry:referenceCharacteristic',
  'atom:link',
]);

function makeParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    isArray: (tagName) => ALWAYS_ARRAY.has(tagName),
  });
}

// ── Utilities ────────────────────────────────────────────────────────────────

function ensureArray(val: unknown): unknown[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function authoringLabel(code: string): string {
  if (code === 'T') return 'Eclipse';
  if (code === '3') return 'Query Designer';
  return code;
}

type ComponentEntry = { technicalName: string; description: string };

function buildSubComponentMaps(subComponents: Record<string, unknown>[]): {
  ckfMap: Map<string, ComponentEntry>;
  rkfMap: Map<string, ComponentEntry>;
} {
  const ckfMap = new Map<string, ComponentEntry>();
  const rkfMap = new Map<string, ComponentEntry>();
  for (const sc of subComponents) {
    const id = sc['@_id'] as string | undefined;
    if (!id) continue;
    const scType = sc['@_xsi:type'] as string;
    const technicalName = (sc['@_technicalName'] as string) ?? '';
    const description =
      ((sc['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '';
    // A formula variable shares the id lookup with the CKFs; operandType="Variable" on the
    // operand is what tells the two apart.
    if (scType === 'Qry:CalculatedMeasure' || scType === 'Qry:Variable') ckfMap.set(id, { technicalName, description });
    else if (scType === 'Qry:RestrictedMeasure') rkfMap.set(id, { technicalName, description });
  }
  return { ckfMap, rkfMap };
}

// ── Formula rendering (same approach as query.ts renderFormula) ──────────────

function renderFormula(
  token: Record<string, unknown>,
  ckfMap: Map<string, ComponentEntry>,
  rkfMap: Map<string, ComponentEntry>,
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
        const left = renderFormula(children[0], ckfMap, rkfMap, localMemberMap, depth + 1);
        const right = renderFormula(children[1], ckfMap, rkfMap, localMemberMap, depth + 1);
        return `(${left} ${token['@_code']} ${right})`;
      }
      return `(${token['@_code']})`;
    }
    case 'Qry:FormulaPrefixOperator': {
      const children = ensureArray(token['Qry:childToken']) as Record<string, unknown>[];
      const code = token['@_code'] as string;
      if (code === 'IF' && children.length === 3) {
        return (
          `IF(${renderFormula(children[0], ckfMap, rkfMap, localMemberMap, depth + 1)}, ` +
          `${renderFormula(children[1], ckfMap, rkfMap, localMemberMap, depth + 1)}, ` +
          `${renderFormula(children[2], ckfMap, rkfMap, localMemberMap, depth + 1)})`
        );
      }
      return `${code}(${children
        .map((c) => renderFormula(c, ckfMap, rkfMap, localMemberMap, depth + 1))
        .join(', ')})`;
    }
    case 'Qry:FormulaIObjectOperand':
      return (token['@_infoObject'] as string) ?? '?';
    case 'Qry:FormulaMemberOperand': {
      const memberId = token['@_member'] as string;
      const opType = token['@_operandType'] as string;
      if (opType === 'Member') {
        return (
          localMemberMap.get(memberId) ??
          ckfMap.get(memberId)?.technicalName ??
          rkfMap.get(memberId)?.technicalName ??
          memberId
        );
      }
      return ckfMap.get(memberId)?.technicalName ?? rkfMap.get(memberId)?.technicalName ?? memberId;
    }
    case 'Qry:FormulaConstant':
      return String(token['@_value'] ?? '');
    default:
      return '?';
  }
}

// ── Formula tree (round-trippable counterpart to the rendered string) ────────

/**
 * Convert a formula token into the same node syntax the write tools accept
 * (`bw_create_ckf`, `bw_update_ckf`), so a formula can be read, edited and written
 * back without parsing the rendered string.
 *
 * Component operands resolve to `{ type: "component", component_name }` via the
 * embedded sub-components; an id that has no sub-component entry (an unusual but
 * possible state) is passed through as `component_id` so the caller still sees it.
 */
function formulaToTree(
  token: Record<string, unknown>,
  ckfMap: Map<string, ComponentEntry>,
  rkfMap: Map<string, ComponentEntry>,
  depth = 0
): Record<string, unknown> {
  if (depth > 50) return { type: 'unknown', reason: 'max depth exceeded' };
  const type = token['@_xsi:type'] as string | undefined;
  switch (type) {
    case 'Qry:FormulaInfixOperator':
    case 'Qry:FormulaPrefixOperator':
      return {
        type: 'operator',
        code: (token['@_code'] as string) ?? '',
        operands: (ensureArray(token['Qry:childToken']) as Record<string, unknown>[]).map((c) =>
          formulaToTree(c, ckfMap, rkfMap, depth + 1)
        ),
      };
    case 'Qry:FormulaIObjectOperand':
      return { type: 'key_figure', name: (token['@_infoObject'] as string) ?? '' };
    case 'Qry:FormulaMemberOperand': {
      const memberId = token['@_member'] as string;
      const name = ckfMap.get(memberId)?.technicalName ?? rkfMap.get(memberId)?.technicalName;
      if (token['@_operandType'] === 'Variable') {
        return name ? { type: 'variable', variable_name: name } : { type: 'variable', variable_id: memberId };
      }
      return name ? { type: 'component', component_name: name } : { type: 'component', component_id: memberId };
    }
    case 'Qry:FormulaConstant':
      return { type: 'constant', value: token['@_value'] ?? '' };
    default:
      return { type: 'unknown', xsi_type: type ?? '' };
  }
}

// ── Metadata extraction (common to CKF, RKF, Structure) ─────────────────────

function extractMetadata(
  mainComp: Record<string, unknown>
): {
  timestamp: string;
  authored_by: string;
  created_by: string;
  created_at: string;
  changed_by: string;
  changed_at: string;
  package: string;
  info_area: string;
} {
  const entityProps = (mainComp['Qry:entityProperties'] ?? {}) as Record<string, unknown>;
  const packageRef = entityProps['adtCore:packageRef'] as Record<string, unknown> | undefined;
  const rawInfoArea = entityProps['infoArea'];
  const infoArea = typeof rawInfoArea === 'string' ? stripInfoAreaSentinel(rawInfoArea) : '';

  return {
    timestamp: (mainComp['@_timestamp'] as string) ?? '',
    authored_by: authoringLabel((mainComp['@_authoringTool'] as string) ?? ''),
    created_by: (entityProps['@_adtCore:createdBy'] as string) ?? '',
    created_at: (entityProps['@_adtCore:createdAt'] as string) ?? '',
    changed_by: (entityProps['@_adtCore:changedBy'] as string) ?? '',
    changed_at: (entityProps['@_adtCore:changedAt'] as string) ?? '',
    package: (packageRef?.['@_adtCore:name'] as string) ?? '',
    info_area: infoArea,
  };
}

/**
 * Text content of an element the parser may have returned as a string, as an object with
 * attributes, or as an empty element (`<Qry:hierarchyName/>` parses to an empty string).
 */
function textOf(node: unknown): string {
  if (node === undefined || node === null) return '';
  if (typeof node === 'object') return String((node as Record<string, unknown>)['#text'] ?? '');
  return String(node);
}

function componentDescription(comp: Record<string, unknown>): string {
  const descNode = comp['Qry:description'] as Record<string, unknown> | undefined;
  if (descNode?.['@_value']) return descNode['@_value'] as string;
  const entityProps = comp['Qry:entityProperties'] as Record<string, unknown> | undefined;
  return (entityProps?.['@_adtCore:description'] as string) ?? '';
}

function dependencyType(xsiType: string): string {
  if (xsiType === 'Qry:CalculatedMeasure') return 'CKF';
  if (xsiType === 'Qry:Variable') return 'Variable';
  return 'RKF';
}

function buildDependencies(
  subComponents: Record<string, unknown>[]
): Array<{ technical_name: string; description: string; type: string }> {
  return subComponents.map((sc) => ({
    technical_name: (sc['@_technicalName'] as string) ?? '',
    description:
      ((sc['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ?? '',
    type: dependencyType(sc['@_xsi:type'] as string),
  }));
}

const isTrue = (v: unknown): boolean => v === true || v === 'true';

/** Folder and the display settings of a reusable key figure that differ from the default. */
function measureSettings(mainComp: Record<string, unknown>, member: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const folder = mainComp['@_folder'];
  if (folder !== undefined && folder !== '') out['folder'] = String(folder);
  if (!member) return out;
  const props = memberProperties(member);
  // On a classic release the member of a reusable key figure repeats the component name here.
  delete props['technical_name'];
  if (Object.keys(props).length > 0) out['properties'] = props;
  return out;
}

/** The display and planning settings of a member that differ from the default, in the names the write tools take. */
function memberProperties(member: Record<string, unknown>, localMemberMap?: Map<string, string>): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  const own = (tag: string): Record<string, unknown> | undefined => {
    const el = member[`Qry:${tag}`];
    return el && typeof el === 'object' && !isTrue((el as Record<string, unknown>)['@_default'])
      ? (el as Record<string, unknown>)
      : undefined;
  };
  const decimals = own('decimals')?.['@_number'];
  if (decimals !== undefined) props['decimals'] = Number(decimals);
  const scaling = own('scaling')?.['@_number'];
  if (scaling !== undefined) props['scaling'] = Number(scaling);
  const sign = own('signInversion');
  if (sign && isTrue(sign['@_invert'])) props['sign_inversion'] = true;
  const emphasize = own('emphasize');
  if (emphasize && isTrue(emphasize['@_emphasize'])) props['emphasize'] = true;
  const hidden = own('hidden')?.['@_type'];
  if (hidden !== undefined) props['hidden'] = String(hidden);
  if (isTrue(member['@_constSelection'])) props['constant_selection'] = true;
  for (const kind of ['currency', 'unit'] as const) {
    const conversion = own(`${kind}Conversion`);
    if (!conversion?.['@_type']) continue;
    const target = conversion['@_target'];
    props[`${kind}_conversion`] = { type: String(conversion['@_type']), ...(target !== undefined && target !== '' ? { target: String(target) } : {}) };
  }
  const planning = parseMemberPlanning(member, localMemberMap);
  if (planning?.['inputMode'] !== undefined && planning['inputMode'] !== 'default') props['input_mode'] = planning['inputMode'];
  if (planning?.['disaggregation'] !== undefined && planning['disaggregation'] !== 'default') {
    props['disaggregation'] = planning['disaggregation'];
    if (planning['disaggregationReference']) props['disaggregation_reference'] = planning['disaggregationReference'];
    if (planning['disaggregationDataExtension']) props['disaggregation_data_extension'] = planning['disaggregationDataExtension'];
  }
  const technicalName = member['Qry:mapName'];
  if (technicalName !== undefined && technicalName !== '') props['technical_name'] = String(technicalName);
  if (member['Qry:childMembers'] !== undefined) props['node_expanded'] = isTrue(member['Qry:nodeExpanded']);
  const calculation = parseMemberCalculation(member['Qry:calculation'] as Record<string, unknown> | undefined);
  if (calculation) props['calculation'] = calculation;
  const collision = member['@_formulaCollision'];
  if (collision !== undefined && collision !== 'none') props['formula_collision'] = String(collision);
  return props;
}

// ── bw_get_ckf ───────────────────────────────────────────────────────────────

export async function bwGetCkf(client: BwClient, componentName: string): Promise<string> {
  const path = `/sap/bw/modeling/ckf/${bwSeg(componentName)}/a`;
  const { body } = await client.get(path, ckfAccept());

  const parser = makeParser();
  const parsed = parser.parse(body);
  const root = parsed['Qry:queryResource'] as Record<string, unknown>;

  const subComponents = ensureArray(root['Qry:subComponents']) as Record<string, unknown>[];
  const { ckfMap, rkfMap } = buildSubComponentMaps(subComponents);

  const mainComp = root['Qry:mainComponent'] as Record<string, unknown>;
  const technicalName = (mainComp['@_technicalName'] as string) ?? componentName.toUpperCase();
  const providerName = (mainComp['@_providerName'] as string) ?? '';
  const description = componentDescription(mainComp);

  // Formula: mainComponent → Qry:member → Qry:formulaDefinition → Qry:formulaToken
  const member = mainComp['Qry:member'] as Record<string, unknown> | undefined;
  const formulaDef = member?.['Qry:formulaDefinition'] as Record<string, unknown> | undefined;
  const formulaToken = formulaDef?.['Qry:formulaToken'] as Record<string, unknown> | undefined;
  const formula = formulaToken ? renderFormula(formulaToken, ckfMap, rkfMap, new Map()) : '';
  const formulaTree = formulaToken ? formulaToTree(formulaToken, ckfMap, rkfMap) : null;
  const exceptionAggregation = parseExceptionAggregation(member);

  const dependencies = buildDependencies(subComponents);

  return JSON.stringify(
    {
      object_type: 'ckf',
      technical_name: technicalName,
      description,
      provider_name: providerName,
      component_type: 'CKF',
      ...extractMetadata(mainComp),
      ...measureSettings(mainComp, member),
      formula,
      formula_tree: formulaTree,
      // null rather than absent, so "standard aggregation" is a stated fact and not a gap.
      exception_aggregation: exceptionAggregation ?? null,
      dependency_count: dependencies.length,
      dependencies,
    },
    null,
    2
  );
}

// ── bw_get_rkf ───────────────────────────────────────────────────────────────

export async function bwGetRkf(client: BwClient, componentName: string): Promise<string> {
  const path = `/sap/bw/modeling/rkf/${bwSeg(componentName)}/a`;
  const { body } = await client.get(path, rkfAccept());

  const parser = makeParser();
  const parsed = parser.parse(body);
  const root = parsed['Qry:queryResource'] as Record<string, unknown>;

  const subComponents = ensureArray(root['Qry:subComponents']) as Record<string, unknown>[];
  const { ckfMap, rkfMap } = buildSubComponentMaps(subComponents);

  const mainComp = root['Qry:mainComponent'] as Record<string, unknown>;
  const technicalName = (mainComp['@_technicalName'] as string) ?? componentName.toUpperCase();
  const providerName = (mainComp['@_providerName'] as string) ?? '';
  const description = componentDescription(mainComp);

  const member = mainComp['Qry:member'] as Record<string, unknown> | undefined;
  const groups = ensureArray(member?.['Qry:groups']) as Record<string, unknown>[];

  let baseMeasure = '';
  const filters: Array<{
    infoObject: string;
    operator: string;
    exclude: boolean;
    values: string[];
    high?: string;
    variable?: string;
    hierarchy?: string;
    constant_selection?: boolean;
  }> = [];
  const variableNames = new Map<string, string>();
  for (const sc of subComponents) {
    if (sc['@_xsi:type'] === 'Qry:Variable') variableNames.set(String(sc['@_id']), String(sc['@_technicalName'] ?? sc['@_id']));
  }

  for (const g of groups) {
    const infoObject = (g['@_infoObject'] as string) ?? '';
    const tokens = ensureArray(g['Qry:tokens']) as Record<string, unknown>[];

    if (infoObject === '1KYFNM') {
      const token = tokens[0];
      if (!token) continue;
      const tType = token['@_xsi:type'] as string;
      if (tType === 'Qry:SelectionTokenForComponent') {
        const compId = token['@_component'] as string;
        baseMeasure =
          ckfMap.get(compId)?.technicalName ??
          rkfMap.get(compId)?.technicalName ??
          compId;
      } else if (tType === 'Qry:SelectionRange') {
        // Direct base IOBJ key figure
        const fromValue = token['Qry:fromValue'] as Record<string, unknown> | undefined;
        baseMeasure = (fromValue?.['Qry:value'] as string) ?? '';
      }
    } else {
      // Characteristic filter — one entry per SelectionRange token
      for (const token of tokens) {
        const fromValue = token['Qry:fromValue'] as Record<string, unknown> | undefined;
        const internalValue =
          (fromValue?.['@_internalValue'] as string) ??
          (fromValue?.['Qry:value'] as string) ??
          '';
        const toValue = token['Qry:toValue'] as Record<string, unknown> | undefined;
        const isNode = token['@_selectionType'] === 'nodes';
        // On a hierarchy node the upper bound holds the node's InfoObject, not a value.
        const high = isNode ? undefined : ((toValue?.['@_internalValue'] as string) ?? (toValue?.['Qry:value'] as string));
        const variableId = token['@_variable'] as string | undefined;
        filters.push({
          infoObject,
          operator: (token['@_operator'] as string) ?? '',
          exclude: token['@_exclude'] === 'true' || token['@_exclude'] === true,
          values: internalValue ? [String(internalValue)] : [],
          ...(high !== undefined && high !== '' ? { high: String(high) } : {}),
          ...(variableId ? { variable: variableNames.get(variableId) ?? variableId } : {}),
          ...(isNode && token['@_hierarchyName'] ? { hierarchy: String(token['@_hierarchyName']) } : {}),
          ...(isTrue(g['@_constantSelection']) ? { constant_selection: true } : {}),
        });
      }
    }
  }

  const dependencies = buildDependencies(subComponents);

  return JSON.stringify(
    {
      object_type: 'rkf',
      technical_name: technicalName,
      description,
      provider_name: providerName,
      component_type: 'RKF',
      ...extractMetadata(mainComp),
      ...measureSettings(mainComp, member),
      base_measure: baseMeasure,
      filters,
      dependency_count: dependencies.length,
      dependencies,
    },
    null,
    2
  );
}

// ── bw_get_structure ─────────────────────────────────────────────────────────

function buildLocalMemberMap(members: Record<string, unknown>[]): Map<string, string> {
  const map = new Map<string, string>();
  function collect(list: Record<string, unknown>[]) {
    for (const m of list) {
      const id = m['@_id'] as string | undefined;
      const desc =
        ((m['Qry:description'] as Record<string, unknown> | undefined)?.['@_value'] as string) ??
        id ??
        '';
      if (id) map.set(id, desc);
      const children = ensureArray(m['Qry:childMembers']) as Record<string, unknown>[];
      if (children.length > 0) collect(children);
    }
  }
  collect(members);
  return map;
}

function parseMember(
  member: Record<string, unknown>,
  position: number,
  ckfMap: Map<string, ComponentEntry>,
  rkfMap: Map<string, ComponentEntry>,
  localMemberMap: Map<string, string>
): Record<string, unknown> {
  const mType = member['@_xsi:type'] as string;
  const id = (member['@_id'] as string) ?? '';
  const descNode = member['Qry:description'] as Record<string, unknown> | undefined;
  const desc = (descNode?.['@_value'] as string) ?? '';
  const memberType = mType === 'Qry:MemberFormula' ? 'Formula' : 'Selection';

  const result: Record<string, unknown> = { id, description: desc, member_type: memberType, position };

  if (mType === 'Qry:MemberFormula') {
    const formulaDef = member['Qry:formulaDefinition'] as Record<string, unknown> | undefined;
    const formulaToken = formulaDef?.['Qry:formulaToken'] as Record<string, unknown> | undefined;
    result['formula'] = formulaToken
      ? renderFormula(formulaToken, ckfMap, rkfMap, localMemberMap)
      : '';
  } else {
    const groups = ensureArray(member['Qry:groups']) as Record<string, unknown>[];
    let referencedComponent: string | undefined;
    const characteristicFilters: Array<{ infoObject: string; values: string[]; constant_selection?: boolean }> = [];

    for (const g of groups) {
      const infoObject = (g['@_infoObject'] as string) ?? '';
      const tokens = ensureArray(g['Qry:tokens']) as Record<string, unknown>[];

      if (infoObject === '1KYFNM') {
        const token = tokens[0];
        if (!token) continue;
        const tType = token['@_xsi:type'] as string;
        if (tType === 'Qry:SelectionTokenForComponent') {
          const compId = token['@_component'] as string;
          referencedComponent =
            ckfMap.get(compId)?.technicalName ??
            rkfMap.get(compId)?.technicalName ??
            compId;
        } else if (tType === 'Qry:SelectionRange') {
          const fromValue = token['Qry:fromValue'] as Record<string, unknown> | undefined;
          referencedComponent = (fromValue?.['Qry:value'] as string) ?? '';
        }
      } else {
        const values = tokens
          .map((t) => {
            const fv = t['Qry:fromValue'] as Record<string, unknown> | undefined;
            return (fv?.['@_internalValue'] as string) ?? (fv?.['Qry:value'] as string) ?? '';
          })
          .filter(Boolean);
        if (values.length > 0) {
          characteristicFilters.push({ infoObject, values, ...(isTrue(g['@_constantSelection']) ? { constant_selection: true } : {}) });
        }
      }
    }

    if (referencedComponent !== undefined) result['referenced_component'] = referencedComponent;
    if (characteristicFilters.length > 0) result['characteristic_filters'] = characteristicFilters;
  }

  const properties = memberProperties(member, localMemberMap);
  if (Object.keys(properties).length > 0) result['properties'] = properties;

  const childMembersRaw = ensureArray(member['Qry:childMembers']) as Record<string, unknown>[];
  if (childMembersRaw.length > 0) {
    result['child_members'] = childMembersRaw.map((cm, idx) =>
      parseMember(cm, idx + 1, ckfMap, rkfMap, localMemberMap)
    );
  }

  return result;
}

export async function bwGetStructure(client: BwClient, componentName: string): Promise<string> {
  const path = `/sap/bw/modeling/structure/${bwSeg(componentName)}/a`;
  const { body } = await client.get(path, structureAccept());

  const parser = makeParser();
  const parsed = parser.parse(body);
  const root = parsed['Qry:queryResource'] as Record<string, unknown>;

  const subComponents = ensureArray(root['Qry:subComponents']) as Record<string, unknown>[];
  const { ckfMap, rkfMap } = buildSubComponentMaps(subComponents);

  const mainComp = root['Qry:mainComponent'] as Record<string, unknown>;
  const technicalName = (mainComp['@_technicalName'] as string) ?? componentName.toUpperCase();
  const providerName = (mainComp['@_providerName'] as string) ?? '';
  const description = componentDescription(mainComp);

  const membersRaw = ensureArray(mainComp['Qry:members']) as Record<string, unknown>[];
  const localMemberMap = buildLocalMemberMap(membersRaw);
  const members = membersRaw.map((m, idx) =>
    parseMember(m, idx + 1, ckfMap, rkfMap, localMemberMap)
  );

  const dependencies = buildDependencies(subComponents);

  return JSON.stringify(
    {
      object_type: 'structure',
      technical_name: technicalName,
      description,
      provider_name: providerName,
      visibility: (mainComp['Qry:visibility'] as string | undefined) ?? 'Standard',
      suppress_zeros: mainComp['@_suppressZeros'] === 'true' || mainComp['@_suppressZeros'] === true,
      ...extractMetadata(mainComp),
      members,
      dependency_count: dependencies.length,
      dependencies,
    },
    null,
    2
  );
}

// ── bw_get_variable ──────────────────────────────────────────────────────────

/** The default value a variable document carries in defaultValues, as BW shows it. */
export function formulaDefaultText(body: string): string | undefined {
  const block = body.match(/<Qry:defaultValues>([\s\S]*?)<\/Qry:defaultValues>/)?.[1];
  return block?.match(/<Qry:fromValue\b[^>]*>[\s\S]*?<Qry:value>([^<]*)<\/Qry:value>/)?.[1];
}

/**
 * Dimension and default value of a formula variable. BW shows the default in the logon
 * user's decimal notation ("2,50000"), so a fractional value is converted back only when
 * that notation can be read; otherwise the text is reported as it came.
 */
async function formulaVariableDetails(
  client: BwClient,
  mainComp: Record<string, unknown>,
  body: string
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { dimension: (mainComp['@_dimIndicator'] as string) ?? '' };
  const keyOf = (el: unknown) => (el && typeof el === 'object' ? (el as Record<string, unknown>)['@_key'] : undefined);
  const currency = keyOf(mainComp['Qry:currency']);
  const unit = keyOf(mainComp['Qry:unit']);
  if (currency) out.currency = String(currency);
  if (unit) out.unit = String(unit);
  const text = formulaDefaultText(body);
  if (text === undefined || text === '') return out;
  if (/^-?\d+-?$/.test(text.trim())) {
    out.default_value = parseDecimal(text, '.');
    return out;
  }
  const separator = await userDecimalSeparator(client);
  const value = separator ? parseDecimal(text, separator) : undefined;
  if (value !== undefined) out.default_value = value;
  else out.default_value_text = text;
  return out;
}

/**
 * Read a reusable BW Variable off its own modeling resource.
 *
 * The reason this reader exists is verification, not convenience. The modeling API
 * accepts an enum literal it does not know, stores its default and still reports the
 * object as consistent (see references/bw-enum-literale-und-stille-coercion.md), and
 * bw_create_variable passes five such literals. Without a way to read the object back,
 * a processing type that quietly fell back to the default is invisible, and reading the
 * variable through a query does not help: bw_get_query resolves the technical name of a
 * variable reference, never its definition.
 *
 * A variable that BW considers inconsistent answers the GET with HTTP 500 and names the
 * component in the message, so the failure is reported as it comes rather than smoothed
 * over — an inconsistent variable is a finding, not a read error.
 */
export async function bwGetVariable(
  client: BwClient,
  variableName: string,
  format: 'text' | 'raw' = 'text'
): Promise<string> {
  const path = `/sap/bw/modeling/variable/${bwSeg(variableName.toLowerCase())}/a`;
  const { body } = await client.get(path, variableAccept());
  if (format === 'raw') return body;

  const parser = makeParser();
  const parsed = parser.parse(body);
  const root = parsed['Qry:queryResource'] as Record<string, unknown>;
  const mainComp = root['Qry:mainComponent'] as Record<string, unknown> | undefined;
  if (!mainComp) {
    throw new Error(`Response for variable '${variableName.toUpperCase()}' has no main component.`);
  }

  const replacementPath = mainComp['Qry:replacementPath'] as Record<string, unknown> | undefined;
  const replacementPathType = replacementPath?.['@_type'] as string | undefined;

  // Hierarchy details only carry meaning on a hierarchy variable; on a characteristic
  // value variable the backend fills them with empty elements and a zero date. The date
  // arrives as "00000000" and the parser reads it as a number, so the all-zero check runs
  // on the digits rather than on the string the document carried.
  const hierarchyName = textOf(mainComp['Qry:hierarchyName']);
  const hierarchyVersion = textOf(mainComp['Qry:version']);
  const rawDateTo = textOf(mainComp['Qry:dateTo']);
  const hierarchyDateTo = /^0*$/.test(rawDateTo) ? '' : rawDateTo;

  const variableType = textOf(mainComp['Qry:type']);
  const formula = variableType === 'Formula' ? await formulaVariableDetails(client, mainComp, body) : {};
  const defaultValues = parseDefaultValues(body);

  return JSON.stringify(
    {
      object_type: 'variable',
      technical_name: (mainComp['@_technicalName'] as string) ?? variableName.toUpperCase(),
      description: componentDescription(mainComp),
      info_object: (mainComp['@_infoObject'] as string) ?? '',
      variable_type: variableType,
      ...formula,
      processing_type: textOf(mainComp['Qry:procType']),
      represents: textOf(mainComp['Qry:represents']),
      input_type: textOf(mainComp['Qry:inputType']),
      ready_for_input: mainComp['@_readyForInput'] === 'true' || mainComp['@_readyForInput'] === true,
      reusable: mainComp['@_reusable'] === 'true' || mainComp['@_reusable'] === true,
      ...(replacementPathType ? { replacement_path: replacementPathType } : {}),
      ...(replacementPathType && (variableType === 'Text' || variableType === 'Formula' || replacementPath?.['@_name'])
        ? {
            ...(variableType === 'Formula' && mainComp['@_attribute'] ? { replacement_attribute: String(mainComp['@_attribute']) } : {}),
            replacement_interval: (replacementPath?.['@_interval'] as string) ?? '',
            offset_start: Number(replacementPath?.['@_offsetStart'] ?? 0),
            offset_length: Number(replacementPath?.['@_offsetLength'] ?? 0),
            ...(replacementPath?.['@_name'] ? { replacement_variable: replacementPath['@_name'] } : {}),
          }
        : {}),
      ...(variableType === 'CharacteristicValue' && defaultValues.length > 0 ? { default_values: defaultValues } : {}),
      ...(variableType === 'Hierarchy' || variableType === 'HierarchyNodes' ? parseHierarchyDefault(body) : {}),
      ...(hierarchyName ? { hierarchy_name: hierarchyName } : {}),
      ...(hierarchyVersion ? { hierarchy_version: hierarchyVersion } : {}),
      ...(hierarchyDateTo ? { hierarchy_date_to: hierarchyDateTo } : {}),
      uid: (mainComp['@_id'] as string) ?? '',
      ...extractMetadata(mainComp),
    },
    null,
    2
  );
}
