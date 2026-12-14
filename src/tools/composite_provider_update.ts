import {
  BwClient,
  MEDIA_TYPES,
  createClientFromEnv,
  freshRead,
  bwSeg,
  bwEscapeName,
  bwUnescapeName,
} from '../bw-client.js';
import { enterScope, leaveScope, nodeOfInput } from './composite_provider_nodes.js';
import {
  NameUsage,
  NewElementDefaults,
  SourceFieldMeta,
  buildTargetElementXml,
  compositeInlineType,
  extractProviderNameFromInput,
  fetchCompositeSourceFields,
  parseHanaViewName,
  directlyUsedNames,
  ensureGroupDeclared,
  groupRef,
  joinKeyTargets,
  resolveGroup,
  resolveNameUsage,
  withGlobalElementName,
} from './composite_provider.js';

/** Resolved per call, not once at import — see the note on adsoAccept() in adso.ts. */
const hcprAccept = (): string => MEDIA_TYPES['hcpr'];
const IPROV_ACCEPT = 'application/vnd.sap.bw.modeling.iprov-v1_14_0+xml';

export type CompositeProviderFieldAction = 'add_field' | 'remove_field';

interface CompositeInput {
  /** Full `<input ...>...</input>` block as it appears in the model. */
  block: string;
  alias: string;
  /** Upper case for a BW provider; "<package>::<view>" in its own case for a SAP HANA view. */
  providerName: string;
}

function attr(source: string, key: string): string {
  return source.match(new RegExp(`\\b${key.replace(':', '\\:')}="([^"]*)"`))?.[1] ?? '';
}

/** Literal replace of the first occurrence — String.replace would expand `$` patterns. */
function replaceOnce(haystack: string, needle: string, replacement: string): string {
  const idx = haystack.indexOf(needle);
  if (idx === -1) return haystack;
  return haystack.slice(0, idx) + replacement + haystack.slice(idx + needle.length);
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim().toUpperCase())
    .filter(Boolean);
}

/**
 * Split the model into the part before the first `<input` (holding all `<element>` blocks)
 * and the rest. Elements placed after an input are not part of the CP field list.
 */
function splitAtFirstInput(xml: string): { head: string; tail: string } {
  const idx = xml.indexOf('<input');
  if (idx === -1) return { head: xml, tail: '' };
  return { head: xml.slice(0, idx), tail: xml.slice(idx) };
}

/**
 * The provider inputs of the view node. An input that reads from a view node below is not a
 * provider and is left out. The provider comes from `<entity>`: the `name` attribute is cut
 * to 30 characters, which loses the end of a long SAP HANA view name.
 */
export function parseInputs(xml: string): CompositeInput[] {
  const inputs: CompositeInput[] = [];
  const re = /<input\b[\s\S]*?<\/input>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const block = m[0];
    if (nodeOfInput(block)) continue;
    const openTag = block.match(/<input\b[^>]*>/)?.[0] ?? '';
    const fromEntity = extractProviderNameFromInput(block);
    const providerName = fromEntity && parseHanaViewName(fromEntity)
      ? fromEntity
      : (fromEntity ?? bwUnescapeName(attr(openTag, 'name'))).toUpperCase();
    inputs.push({ block, alias: attr(openTag, 'alias'), providerName });
  }
  return inputs;
}

/** Extract the `<element>` block of one field from a part provider or CP model. */
function findElement(xml: string, fieldName: string): string | null {
  const re = new RegExp(`<element\\b[^>]*\\bname="${fieldName}"[^>]*>[\\s\\S]*?<\\/element>`, 'g');
  const match = re.exec(xml);
  if (match) return match[0];
  const selfClosing = new RegExp(`<element\\b[^>]*\\bname="${fieldName}"[^>]*\\/>`).exec(xml);
  return selfClosing ? selfClosing[0] : null;
}

/**
 * Build the CP `<element>` from the corresponding element of a part provider
 * (`/infoprov/{name}/a?view=dt`).
 *
 * The provider view carries more than the CP model accepts: `<dataElementName>` inside
 * `<inlineType>`, the display / selection entries of `<localProperties>`, `<atom:link>` and
 * `<consumptionViewProperties>` are all server-side annotations and are left out.
 * `<semantics>` is deliberately not generated — the server derives it.
 */
function isKeyFigureElement(providerElement: string): boolean {
  return (
    /consumptionViewProperties\b[^>]*objectType="KYF"/.test(providerElement) ||
    /<localProperties\b[^>]*LocalKeyfigureProperties/.test(providerElement)
  );
}

function buildCompositeElement(
  providerElement: string,
  fieldName: string,
  nameUsage: NameUsage | undefined,
  group: string
): string {
  const openTag = providerElement.match(/<element\b[^>]*?>/)?.[0] ?? '';
  const isKeyFigure = isKeyFigureElement(providerElement);

  const aggregationBehavior = attr(openTag, 'aggregationBehavior');
  const conversionRoutine = attr(openTag, 'conversionRoutine');
  const outputLengthRaw = attr(openTag, 'outputLength');
  const outputLength = outputLengthRaw.replace(/^0+(?=\d)/, '');
  const label = providerElement.match(/<endUserTexts\b[^>]*\blabel="([^"]*)"/)?.[1] ?? '';

  const inlineOpen = compositeInlineType(providerElement);
  const inlineAttrs = ['name', 'length', 'precision', 'scale', 'semanticType']
    .map((key) => {
      const value = attr(inlineOpen, key);
      return value ? ` ${key}="${value}"` : '';
    })
    .join('');
  const direct = nameUsage === 'direct';
  const inlineType = withGlobalElementName(`<inlineType${inlineAttrs}/>`, direct ? fieldName : undefined);

  const attrs = [
    ` xsi:type="BwCore:BwElement"`,
    ` name="${fieldName}"`,
    ` infoObjectName="${fieldName}"`,
    ` dimension="${groupRef(group)}"`,
    aggregationBehavior ? ` aggregationBehavior="${aggregationBehavior}"` : '',
    conversionRoutine ? ` conversionRoutine="${conversionRoutine}"` : '',
    outputLength ? ` outputLength="${outputLength}"` : '',
  ].join('');

  // A directly used InfoObject brings its authorization relevance along, so the local
  // override is left out the way BWMT drops it when switching to direct usage.
  const localProperties = isKeyFigure
    ? '<localProperties xsi:type="BwCore:LocalKeyfigureProperties"/>'
    : direct
      ? '<localProperties xsi:type="BwCore:LocalCharacteristicProperties"/>'
      : '<localProperties xsi:type="BwCore:LocalCharacteristicProperties">' +
        '<authorizationRelevant>N</authorizationRelevant>' +
        '</localProperties>';

  return (
    `<element${attrs}>` +
    `<endUserTexts label="${label}"/>` +
    inlineType +
    localProperties +
    '<associationType>1</associationType>' +
    '</element>'
  );
}

function buildMapping(fieldName: string, sourceName = fieldName): string {
  return `<mapping xsi:type="Type:ElementMapping" targetName="${fieldName}" sourceName="${sourceName}"/>`;
}

/** Append a mapping as the last child of one specific `<input>` block. */
function appendMapping(xml: string, input: CompositeInput, fieldName: string, sourceName?: string): string {
  const updatedBlock = input.block.replace(/<\/input>$/, () => `${buildMapping(fieldName, sourceName)}</input>`);
  const result = replaceOnce(xml, input.block, updatedBlock);
  input.block = updatedBlock;
  return result;
}

function removeCompositeElement(xml: string, fieldName: string): string {
  const { head, tail } = splitAtFirstInput(xml);
  const element = findElement(head, fieldName);
  const strippedHead = element ? replaceOnce(head, element, '') : head;
  const mappingRe = new RegExp(`<mapping\\b[^>]*\\btargetName="${fieldName}"[^>]*\\/>`, 'g');
  return strippedHead + tail.replace(mappingRe, '');
}

/**
 * bw_update_composite_provider — add or remove one or more fields of a CompositeProvider.
 *
 * Read-modify-write on the complete `/m` model: the PUT body is the model as read, with the
 * `<element>` list and the `<mapping>` entries of the affected `<input>` blocks edited.
 * A field needs both parts — an element without a mapping stays empty at runtime, and
 * activation does not warn about it.
 *
 * Metadata for a new element comes from the part provider view (`/infoprov/{name}/a?view=dt`),
 * not from the InfoObject: that is where aggregation behaviour and output length are defined as
 * the provider sees them, and reading it proves the field exists in that provider.
 *
 * Returns the lockHandle so the caller can invoke bw_activate next.
 */
export async function bwUpdateCompositeProvider(
  client: BwClient,
  compositeProviderName: string,
  infoObjectName: string,
  action: CompositeProviderFieldAction = 'add_field',
  sourceProviders?: string,
  transport?: string,
  defaults: NewElementDefaults = {}
): Promise<string> {
  const cpUpper = compositeProviderName.toUpperCase();
  const fieldNames = splitList(infoObjectName);
  const providerFilter = splitList(sourceProviders).map(bwUnescapeName);

  if (fieldNames.length === 0) {
    return JSON.stringify({
      success: false,
      message: 'No field name given. Pass one or more InfoObject names in info_object_name.',
    });
  }

  const cpPath = `/sap/bw/modeling/hcpr/${bwSeg(compositeProviderName)}/m`;
  const cpResult = await freshRead(cpPath, hcprAccept());
  const timestamp = cpResult.headers['timestamp'] ?? cpResult.headers['TIMESTAMP'];
  let xml = enterScope(cpResult.body);

  const inputs = parseInputs(xml);
  const processed: string[] = [];
  const skipped: Array<{ field: string; reason: string }> = [];
  const mapped: Array<{ field: string; part_providers: string[] }> = [];
  const compoundingParents: Array<{ field: string; parent: string }> = [];

  if (action === 'remove_field') {
    for (const field of fieldNames) {
      const { head } = splitAtFirstInput(xml);
      if (!findElement(head, field)) {
        skipped.push({ field, reason: `not present in CompositeProvider ${cpUpper}` });
        continue;
      }
      // A compounded field needs its compounding parent as a field of the CompositeProvider.
      const children = [...head.matchAll(/<element\b[^>]*>[\s\S]*?<\/element>/g)]
        .filter((e) => new RegExp(`<compoundInfoObject>#\\/\\/\\/[^<]*\\/${field}<\\/compoundInfoObject>`).test(e[0]))
        .map((e) => attr(e[0].match(/<element\b[^>]*>/)?.[0] ?? '', 'name'))
        .filter((name) => name && !fieldNames.includes(name));
      if (children.length > 0) {
        throw new Error(
          `${field} is the compounding parent of ${children.join(', ')}; a compounded field needs it. ` +
          'Remove the compounded fields in the same call, or first.',
        );
      }
      // A join key pair needs a target field both sides are mapped onto; without it the
      // CompositeProvider does not activate.
      const carried = joinKeyTargets(xml).filter((k) => k.commonTargets.length === 1 && k.commonTargets[0] === field);
      if (carried.length > 0) {
        throw new Error(
          `${field} is the common target field of the join condition ` +
          carried.map((k) => `${k.leftKey} (${k.leftAlias}) = ${k.rightKey} (${k.rightAlias})`).join(', ') +
          `; the join needs it. Remove or change the join condition first ("remove_join" or "update_join").`,
        );
      }
      xml = removeCompositeElement(xml, field);
      processed.push(field);
    }
  } else {
    const candidates = providerFilter.length
      ? inputs.filter(
          (input) =>
            providerFilter.includes(input.providerName.toUpperCase()) ||
            providerFilter.includes(input.alias.toUpperCase())
        )
      : inputs;

    if (candidates.length === 0) {
      return JSON.stringify({
        success: false,
        message:
          `None of the given source providers is a part provider of ${cpUpper}. ` +
          `Available: ${inputs.map((i) => `${i.providerName} (${i.alias})`).join(', ')}`,
      });
    }

    // One fresh reader session for all part provider reads: a provider changed earlier through
    // the shared client could otherwise be served from a stale session buffer.
    const providerReader = createClientFromEnv();
    const providerViews = new Map<string, string>();
    // A SAP HANA view is not an InfoProvider: its fields come from the SAP HANA repository.
    const hanaFields = new Map<string, SourceFieldMeta[]>();
    const readHanaView = async (name: string): Promise<SourceFieldMeta[]> => {
      const cached = hanaFields.get(name);
      if (cached !== undefined) return cached;
      const fields = (await fetchCompositeSourceFields(name)).fields;
      hanaFields.set(name, fields);
      return fields;
    };
    const nodeName = xml.match(/<viewNode\b[^>]*\bname="([^"]*)"/)?.[1] ?? '';
    const readProvider = async (name: string): Promise<string> => {
      const cached = providerViews.get(name);
      if (cached !== undefined) return cached;
      const result = await providerReader.get(
        `/sap/bw/modeling/infoprov/${encodeURIComponent(bwEscapeName(name))}/a?view=dt`,
        IPROV_ACCEPT
      );
      providerViews.set(name, result.body);
      return result.body;
    };

    // A compounded field needs its compounding parent as a field of the CompositeProvider;
    // the modeling tools add the parents along with it.
    const queue = [...fieldNames];
    const queuedParents = new Set<string>();
    while (queue.length > 0) {
      const field = queue.shift()!;
      const { head } = splitAtFirstInput(xml);
      if (findElement(head, field)) {
        if (!queuedParents.has(field)) skipped.push({ field, reason: `already present in CompositeProvider ${cpUpper}` });
        continue;
      }

      const hits: Array<{ input: CompositeInput; element: string }> = [];
      const viewHits: Array<{ input: CompositeInput; field: SourceFieldMeta }> = [];
      for (const input of candidates) {
        if (parseHanaViewName(input.providerName)) {
          const viewField = (await readHanaView(input.providerName)).find((f) => f.sourceName.toUpperCase() === field);
          if (viewField) viewHits.push({ input, field: viewField });
          continue;
        }
        const providerElement = findElement(await readProvider(input.providerName), field);
        if (providerElement) hits.push({ input, element: providerElement });
      }

      const missingParents = hits.length === 0 ? [] :
        [...hits[0].element.matchAll(/<compoundInfoObject>#\/\/\/([^<]+)<\/compoundInfoObject>/g)]
          .map((c) => c[1])
          .filter((parent) => !findElement(head, parent) && !queuedParents.has(parent));
      if (missingParents.length > 0) {
        for (const parent of missingParents) {
          queuedParents.add(parent);
          compoundingParents.push({ field, parent });
        }
        queue.unshift(...missingParents, field);
        continue;
      }

      if (hits.length === 0 && viewHits.length === 0) {
        skipped.push({
          field,
          reason: `not found in part provider(s) ${candidates.map((i) => i.providerName).join(', ')}`,
        });
        continue;
      }

      const nameUsage = resolveNameUsage(defaults.nameUsage, field, hits.length ? field : undefined);
      if (nameUsage === 'direct' && directlyUsedNames(xml).has(field)) {
        skipped.push({ field, reason: `InfoObject ${field} is already used directly by another element` });
        continue;
      }
      const isKeyFigure = hits.length ? isKeyFigureElement(hits[0].element) : viewHits[0].field.isKeyFigure;
      const group = resolveGroup(xml, defaults.dimension, isKeyFigure, cpUpper);
      // A field of a BW provider is an InfoObject; a field of a SAP HANA view is not, unless
      // a BW provider of the same CompositeProvider brings it as one.
      const elementXml = hits.length
        ? buildCompositeElement(hits[0].element, field, nameUsage, group)
        : buildTargetElementXml(viewHits[0].field, field, nodeName, () => undefined, { nameUsage, group });
      const idx = xml.indexOf('<input');
      xml = idx === -1 ? xml.replace('</viewNode>', () => `${elementXml}</viewNode>`)
                       : xml.slice(0, idx) + elementXml + xml.slice(idx);
      xml = ensureGroupDeclared(xml, group);

      for (const hit of hits) xml = appendMapping(xml, hit.input, field);
      for (const hit of viewHits) xml = appendMapping(xml, hit.input, field, hit.field.sourceName);

      processed.push(field);
      mapped.push({ field, part_providers: [...hits, ...viewHits].map((h) => h.input.providerName) });
    }
  }

  if (processed.length === 0) {
    return JSON.stringify({
      success: false,
      message: `No field changed in CompositeProvider ${cpUpper}.`,
      skipped,
    });
  }

  const lockHandle = await client.lock('hcpr', compositeProviderName);
  try {
    await client.put('hcpr', compositeProviderName, lockHandle, leaveScope(xml), timestamp, transport);
  } catch (err) {
    await client.unlock('hcpr', compositeProviderName).catch(() => {/* ignore unlock error */});
    throw err;
  }

  const verb = action === 'remove_field' ? 'removed from' : 'added to';
  const result: Record<string, unknown> = {
    success: true,
    message:
      `${processed.join(', ')} ${verb} CompositeProvider ${cpUpper}. Call bw_activate to activate.` +
      (compoundingParents.length
        ? ' Added along, since a compounded field needs its compounding parent: ' +
          compoundingParents.map((c) => `${c.parent} (parent of ${c.field})`).join(', ') + '.'
        : ''),
    lock_handle: lockHandle,
    composite_provider_name: cpUpper,
    object_type: 'hcpr',
    processed,
  };
  if (mapped.length > 0) result['mapped'] = mapped;
  if (compoundingParents.length > 0) result['compounding_parents_added'] = compoundingParents;
  if (skipped.length > 0) result['skipped'] = skipped;
  return JSON.stringify(result);
}
