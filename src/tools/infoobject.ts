import { BwClient, MEDIA_TYPES, createClientFromEnv, freshRead, bwSeg, bwEscapeName } from '../bw-client.js';
import { resolveLogonUser } from './logon_user.js';
import { cachedPlatform } from '../platform.js';
import { bwXref } from './search.js';
import {
  applyKeyFigureProperties, applyCharacteristicProperties as applyCharacteristicGeneralProperties, applyAttributeOnly, applyInfoProvider, applyXxlAttributes,
  KEY_FIGURE_PROPERTY_KEYS, CHARACTERISTIC_PROPERTY_KEYS, type KeyFigureProperties, type CharacteristicProperties,
} from './infoobject_properties.js';

/**
 * The full characteristic document a classic backend expects in the create POST.
 *
 * BW/4HANA ignores the create body and takes its values from the PUT that follows; a
 * classic release reads the body and refuses a stub. The element order and the empty
 * elements are not decoration — they are the document the resource validates against,
 * taken from an Eclipse BWMT trace of the same operation on 7.5.
 */
function characteristicCreateXml(o: {
  name: string;
  infoArea: string;
  description: string;
  dataType: string;
  length: number;
  conversionRoutine: string;
  withMasterData: boolean;
  withTexts: boolean;
  language: string;
  responsible: string;
  referencedXml?: string;
}): string {
  const conv = o.conversionRoutine ? ` conversionRoutine="${o.conversionRoutine}"` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<InfoObject:infoObject xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:InfoObject="http://www.sap.com/bw/modeling/BwIobj.ecore" xmlns:adtcore="http://www.sap.com/adt/core" xsi:type="InfoObject:Characteristic" name="${o.name}" shortDescriptionSet="false"${conv} objectSpecificDataType="${o.dataType}">
  <infoObjectType>CHA</infoObjectType>
  <dataElement/>
  <dataType>${o.dataType}</dataType>
  <longDescription>${o.description}</longDescription>
  <shortDescription>${o.description}</shortDescription>
  <tlogoProperties adtcore:language="${o.language}" adtcore:name="${o.name}" adtcore:type="IOBJ" adtcore:masterLanguage="${o.language}" adtcore:responsible="${o.responsible}">
    <infoArea>${o.infoArea}</infoArea>
  </tlogoProperties>
  ${o.referencedXml ?? '<referencedInfoObject/>'}
  <length>${o.length}</length>
  <displayProperties><display>2</display><selection>0</selection></displayProperties>
  <queryFilterValue forQueryDefinition="D"/>
  <baseUnitOfMeasure/>
  <unitsOfMeasureForCharacteristic/>
  <currencyAttribute/>
  <dataStoreObjectForAuthorityCheck/>
  <masterDataProperties withMasterData="${o.withMasterData}"><timeDependentAttributeSIDTable/><attributeSIDTable/><xxlAttributeTable/><masterDataView/><masterDataTable/><timeDependentMasterDataTable/></masterDataProperties>
  <textProperties languageDependentTextAvailable="false" shortTextAvailable="${o.withTexts}" withTexts="${o.withTexts}"><textTable/></textProperties>
  <masterDataAccess readClass="" sapHanaPackage="" sapHanaView=""/>
  <hierarchyProperties/>
  <bexMap><geographicalAttribute/></bexMap>
  <externalSAPHANAView><masterDataView/><infoProviderView/></externalSAPHANAView>
  <runtimeProperties/>
  <sidTable/>
  <masterDataRoutine/>
</InfoObject:infoObject>`;
}

// ── KYF: objectSpecificDataType → keyfigureType / semantics ──────────────────

export const KYF_TYPE_MAP: Record<string, { keyfigureType: string; semantics: string }> = {
  DEC:  { keyfigureType: 'NUM', semantics: 'NUM' },
  CURR: { keyfigureType: 'AMO', semantics: 'AMO' },
  FLTP: { keyfigureType: 'NUM', semantics: 'NUM' },
  QUAN: { keyfigureType: 'QUA', semantics: 'QUA' },
  DATS: { keyfigureType: 'DAT', semantics: 'DAT' },
  INT4: { keyfigureType: 'INT', semantics: 'INT4' },
  INT8: { keyfigureType: 'INT', semantics: 'INT8' },
  TIMS: { keyfigureType: 'NUM', semantics: 'NUM' },
};

// ── CHA: lower case flag (RSDCHABAS-LOWERCASE) ───────────────────────────────

/**
 * Set withLowerCaseLetters on the Characteristic root element.
 *
 * The attribute is absent from the XML of a characteristic that does not allow lower
 * case, so it has to be added rather than replaced in that case.
 */
export function setLowerCase(xml: string, lowerCase: boolean): string {
  if (/\bwithLowerCaseLetters="/.test(xml)) {
    return xml.replace(/\bwithLowerCaseLetters="[^"]*"/, `withLowerCaseLetters="${lowerCase}"`);
  }
  if (!lowerCase) return xml;
  return xml.replace(/(<\w+:infoObject\b)/, `$1 withLowerCaseLetters="true"`);
}

// ── bwCreateInfoObject ────────────────────────────────────────────────────────

export interface CreateInfoObjectArgs {
  infoobject_type?: 'CHA' | 'KYF' | 'UNI' | 'XXL';
  /** UNI: a currency (data type CUKY) or a unit of measure (data type UNIT). */
  unit_type?: 'currency' | 'unit';
  /** XXL: STRG (string), SSTR (short string) or RSTR (raw string). */
  xxl_data_type?: string;
  /** XXL: the MIME type of the content, for a raw string. */
  mime_type?: string;
  name: string;
  info_area: string;
  description: string;
  // CHA
  data_type?: string;
  length?: number;
  conversion_routine?: string;
  with_master_data?: boolean;
  with_texts?: boolean;
  lower_case?: boolean;
  referenced_infoobject?: string;
  // KYF
  object_specific_data_type?: string;
  aggregation_type?: string;
  fixed_unit?: string;
  fixed_currency?: string;
  unit_currency_infoobject?: string;
  // compound parent InfoObjects — CHA only; order matters (matches BW compound order)
  compound_infoobjects?: string[];
  // common
  package?: string;
  transport?: string;
}

function validateUnitCurrencyArgs(
  args: { fixed_unit?: string; fixed_currency?: string; unit_currency_infoobject?: string },
  isKyf: boolean
): void {
  if (!args.unit_currency_infoobject) return;
  if (!isKyf) {
    throw new Error('unit_currency_infoobject applies to Key Figures (KYF) only.');
  }
  if (args.fixed_unit || args.fixed_currency) {
    throw new Error(
      'unit_currency_infoobject and fixed_unit/fixed_currency exclude each other: a key figure has either ' +
      'a fixed unit/currency or takes it from a unit characteristic.'
    );
  }
}

/**
 * Point a key figure at the unit characteristic that supplies its unit or currency, the way
 * BWMT writes it, and drop any fixed unit or currency — BW accepts only one of the two.
 */
export function setUnitCurrencyReference(xml: string, infoObject: string): string {
  const ref = `<unitCurrencyInfoObjectRef name="${infoObject.toUpperCase()}" infoObjectType="UNI"/>`;
  const out = xml
    .replace(/<fixedUnit>[^<]*<\/fixedUnit>/, '')
    .replace(/<fixedCurrency>[^<]*<\/fixedCurrency>/, '')
    .replace(/<fixedUnit\s*\/>/, '')
    .replace(/<fixedCurrency\s*\/>/, '');
  const pattern = /<unitCurrencyInfoObjectRef\b[^>]*?(?:\/>|>[\s\S]*?<\/unitCurrencyInfoObjectRef>)/;
  if (pattern.test(out)) return out.replace(pattern, ref);
  if (out.includes('<displayProperties')) return out.replace('<displayProperties', `${ref}<displayProperties`);
  throw new Error('Cannot place the unit/currency reference: the key figure XML has no <unitCurrencyInfoObjectRef> or <displayProperties> element.');
}

/**
 * bw_create_infoobject — create a new InfoObject (CHA or KYF, inactive).
 *
 * KYF flow (POST body accepted by API — no PUT needed):
 * 1. Lock (CREA, stateful_enqueue)  → lockHandle
 * 2. Create-POST with full KYF body → object created with correct values
 * 3. Unlock
 * 4. Return lockHandle="" (KYF activation requires no lock)
 *
 * CHA flow (POST body ignored — PUT required):
 * 1. Lock (CREA, stateful_enqueue)  → lockHandle
 * 2. Create-POST (minimal body)     → object created with server defaults
 * 3. GET /iobj/{name}/m             → server-enriched XML + timestamp header
 * 4. Lock (normal, no CREA)         → same lockHandle returned (CREA lock still active)
 * 5. PUT /iobj/{name}/m             → GET response with desired values substituted
 * 6. Return lockHandle for caller to use with bw_activate
 */
/** What a new characteristic takes from the characteristic it references. */
export interface CharacteristicReference {
  name: string;
  dataType: string;
  length: number;
  conversionRoutine: string;
  lowerCase: boolean;
  withMasterData: boolean;
  withTexts: boolean;
  /** The `<textProperties>` open tag of the referenced characteristic. */
  textTag?: string;
}

/**
 * Read what a reference characteristic takes over, and check that the reference can be made.
 * Type, length, conversion routine, lowercase handling, master data and texts belong to the
 * referenced characteristic; an argument that says otherwise is refused, not overwritten.
 */
export function characteristicReference(name: string, xml: string, args: CreateInfoObjectArgs): CharacteristicReference {
  const facts = parseInfoObjectFacts(name, xml);
  if (facts.objectType !== 'CHA') {
    throw new Error(`referenced_infoobject '${facts.name}' is of type ${facts.objectType}; a reference needs a characteristic (CHA).`);
  }
  if (facts.referencedInfoObject) {
    throw new Error(
      `referenced_infoobject '${facts.name}' is itself a reference to ${facts.referencedInfoObject}. ` +
      `Reference ${facts.referencedInfoObject} instead.`
    );
  }
  const props = parseInfoObjectProps(xml);
  const root = xml.match(/<\w+:infoObject\b[^>]*>/)?.[0] ?? '';
  const textTag = xml.match(/<textProperties(\s[^>]*)?>/)?.[0];
  const ref: CharacteristicReference = {
    name: facts.name,
    dataType: props.dataType.toUpperCase(),
    length: Number(props.length),
    conversionRoutine: props.conversionRoutine,
    lowerCase: /\blowerCase="true"/.test(root),
    withMasterData: /\bwithMasterData="true"/.test(xml.match(/<masterDataProperties(\s[^>]*)?>/)?.[0] ?? ''),
    withTexts: /\bwithTexts="true"/.test(textTag ?? ''),
    textTag,
  };
  const clash: string[] = [];
  const differs = (label: string, given: string | number | boolean | undefined, taken: string | number | boolean) => {
    if (given === undefined) return;
    if (String(given).toUpperCase() !== String(taken).toUpperCase()) clash.push(`${label} ${given === '' ? '""' : given} (${ref.name}: ${taken === '' ? '""' : taken})`);
  };
  differs('data_type', args.data_type, ref.dataType);
  differs('length', args.length, ref.length);
  differs('conversion_routine', args.conversion_routine, ref.conversionRoutine);
  differs('lower_case', args.lower_case, ref.lowerCase);
  differs('with_master_data', args.with_master_data, ref.withMasterData);
  differs('with_texts', args.with_texts, ref.withTexts);
  if (clash.length) {
    throw new Error(
      `A reference characteristic takes its type, master data and texts from ${ref.name}. ` +
      `Leave these out or match them: ${clash.join(', ')}.`
    );
  }
  return ref;
}

const referencedInfoObjectXml = (ref: CharacteristicReference): string =>
  `<referencedInfoObject name="${ref.name}" infoObjectType="CHA"/>`;

export async function bwCreateInfoObject(
  client: BwClient,
  args: CreateInfoObjectArgs
): Promise<string> {
  const isobjType = (args.infoobject_type ?? 'CHA').toUpperCase() as 'CHA' | 'KYF' | 'UNI' | 'XXL';
  const nameLower = args.name.toLowerCase();
  const nameUpper = args.name.toUpperCase();
  const pkg = args.package ?? '$TMP';
  const desc = args.description;
  const infoArea = args.info_area.toUpperCase();

  if (isobjType === 'KYF' && args.lower_case !== undefined) {
    throw new Error('lower_case applies to Characteristics (CHA) only — remove it for a Key Figure.');
  }
  validateUnitCurrencyArgs(args, isobjType === 'KYF');
  if (args.referenced_infoobject && isobjType !== 'CHA') {
    throw new Error('referenced_infoobject applies to Characteristics (CHA) only.');
  }
  // Read the referenced characteristic through its own session, before anything is locked.
  let reference: CharacteristicReference | undefined;
  if (args.referenced_infoobject) {
    const refName = args.referenced_infoobject.toUpperCase();
    let refXml: string;
    try {
      refXml = (await createClientFromEnv().get(`/sap/bw/modeling/iobj/${bwSeg(refName.toLowerCase())}/a`, MEDIA_TYPES['iobj'])).body;
    } catch (err) {
      if (/HTTP 404/.test(String((err as Error).message))) {
        throw new Error(`referenced_infoobject '${refName}' does not exist in an active version.`);
      }
      throw err;
    }
    reference = characteristicReference(refName, refXml, args);
  }
  const responsible = await resolveLogonUser(client);

  // Step 1: Lock with CREA headers (stateful_enqueue session)
  const lockHandle = await client.lock('iobj', nameLower, {
    activity_context: 'CREA',
    parent_name: infoArea,
    parent_type: 'AREA',
  }, 'stateful_enqueue');

  // A failed step must not leave the CREA lock behind; on success a characteristic keeps it
  // for bw_activate, as before.
  try {
    // ── UNI and XXL: the POST body is the whole definition ──────────────────────
    if (isobjType === 'UNI' || isobjType === 'XXL') {
      const language = process.env.BW_LANGUAGE ?? 'DE';
      const text = desc.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const header = (xsiType: string, attributes: string, typeElements: string) =>
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<InfoObject:infoObject xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
        `xmlns:InfoObject="http://www.sap.com/bw/modeling/BwIobj.ecore" xmlns:adtcore="http://www.sap.com/adt/core" ` +
        `xsi:type="InfoObject:${xsiType}" name="${nameUpper}" shortDescriptionSet="false"${attributes}>` +
        `${typeElements}<longDescription>${text}</longDescription><shortDescription>${text}</shortDescription>` +
        `<tlogoProperties adtcore:language="${language}" adtcore:name="${nameUpper}" adtcore:type="IOBJ" ` +
        `adtcore:masterLanguage="${language}" adtcore:responsible="${responsible}"><infoArea>${infoArea}</infoArea></tlogoProperties>`;
      let body: string;
      const result: Record<string, unknown> = {
        success: true, infoobjectType: isobjType, name: nameUpper, infoArea: args.info_area, description: desc, package: pkg, lockHandle: '',
      };
      if (isobjType === 'UNI') {
        // A unit InfoObject refers to the currency or the unit of measure of the system, as the wizard sets it.
        const currency = (args.unit_type ?? 'currency') === 'currency';
        body = header('Unit', ` unitType="${currency ? 'CUR' : 'UNI'}"`,
          `<infoObjectType>UNI</infoObjectType><dataElement/><dataType>${currency ? 'CUKY' : 'UNIT'}</dataType>`) +
          `<referencedInfoObject name="${currency ? '0CURRENCY' : '0UNIT'}"/><displayProperties/><sidTable/></InfoObject:infoObject>`;
        result['unitType'] = currency ? 'currency' : 'unit';
      } else {
        const dataType = (args.xxl_data_type ?? 'STRG').toUpperCase();
        if (!['STRG', 'SSTR', 'RSTR'].includes(dataType)) {
          throw new Error(`An XXL InfoObject has the data type STRG, SSTR or RSTR, not ${dataType}.`);
        }
        const mime = args.mime_type ? ` mimeType="${args.mime_type.replace(/"/g, '&quot;')}"` : '';
        body = header('XXLInfoObject', ` objectSpecificDataType="${dataType}"${mime}`,
          `<infoObjectType>XXL</infoObjectType><dataElement/><dataType>${dataType}</dataType>`) +
          `<referencedInfoObject/></InfoObject:infoObject>`;
        result['dataType'] = dataType;
      }
      await client.create('iobj', nameLower, lockHandle, body, { 'Development-Class': pkg });
      await client.unlock('iobj', nameLower);
      result['message'] = `InfoObject '${nameUpper}' created (inactive). Call bw_activate with lock_handle="" to activate.`;
      return JSON.stringify(result);
    }

    // ── KYF: POST body accepted — fixedUnit/fixedCurrency via GET+PUT ────────────
    if (isobjType === 'KYF') {
      const ost = (args.object_specific_data_type ?? 'DEC').toUpperCase();
      const mapped = KYF_TYPE_MAP[ost];
      const keyfigureType = mapped?.keyfigureType ?? ost;
      const semantics = mapped?.semantics ?? ost;
      const aggregationType = (args.aggregation_type ?? 'SUM').toUpperCase();

      // SAP ignores fixedUnit/fixedCurrency in the POST body — omit them here
      const language = process.env.BW_LANGUAGE ?? 'DE';
      const kyfXml = `<?xml version="1.0" encoding="UTF-8"?>
  <InfoObject:infoObject
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xmlns:InfoObject="http://www.sap.com/bw/modeling/BwIobj.ecore"
    xmlns:adtcore="http://www.sap.com/adt/core"
    xsi:type="InfoObject:Keyfigure"
    name="${nameUpper}"
    shortDescriptionSet="false"
    keyFigureSemantic="_"
    keyfigureType="${keyfigureType}"
    objectSpecificDataType="${ost}">
    <infoObjectType>KYF</infoObjectType>
    <dataElement/>
    <longDescription>${desc}</longDescription>
    <shortDescription>${desc}</shortDescription>
    <tlogoProperties adtcore:language="${language}" adtcore:name="${nameUpper}" adtcore:type="IOBJ"
      adtcore:masterLanguage="${language}" adtcore:responsible="${responsible}">
      <infoArea>${infoArea}</infoArea>
    </tlogoProperties>
    <referencedInfoObject/>
    <semantics>${semantics}</semantics>
    <aggregationType>${aggregationType}</aggregationType>
    <exceptionAggregation>
      <referencedCharacteristic/>
    </exceptionAggregation>
    <displayProperties/>
    <inventoryContext/>
    <elimination/>
    <stockCoverageProperties calculationType="B">
      <referencedStockKeyfigure/>
      <referencedDemandKeyfigure/>
      <timeGranularityOfStockCoverage/>
    </stockCoverageProperties>
  </InfoObject:infoObject>`;

      await client.create('iobj', nameLower, lockHandle, kyfXml, { 'Development-Class': pkg });
      await client.unlock('iobj', nameLower);

      // fixedUnit / fixedCurrency / unit-currency reference: SAP only accepts these via PUT after creation
      if (args.fixed_unit || args.fixed_currency || args.unit_currency_infoobject) {
        const freshClient = createClientFromEnv();
        const getResult = await freshClient.get(`/sap/bw/modeling/iobj/${bwSeg(nameLower)}/m`, MEDIA_TYPES['iobj']);
        const timestamp = getResult.headers['timestamp'] ?? getResult.headers['TIMESTAMP'];
        let xml = getResult.body;

        const putLockHandle = await client.lock('iobj', nameLower, undefined, 'stateful_enqueue');

        if (args.fixed_unit) {
          const unit = args.fixed_unit.toUpperCase();
          xml = xml.replace('<unitCurrencyInfoObjectRef', `<fixedUnit>${unit}</fixedUnit><unitCurrencyInfoObjectRef`);
        }
        if (args.fixed_currency) {
          const cur = args.fixed_currency.toUpperCase();
          xml = xml.replace('<unitCurrencyInfoObjectRef', `<fixedCurrency>${cur}</fixedCurrency><unitCurrencyInfoObjectRef`);
        }
        if (args.unit_currency_infoobject) {
          xml = setUnitCurrencyReference(xml, args.unit_currency_infoobject);
        }

        await freshClient.put('iobj', nameLower, putLockHandle, xml, timestamp, args.transport);
        await client.unlock('iobj', nameLower);
      }

      const kyfResult: Record<string, unknown> = {
        success: true,
        infoobjectType: 'KYF',
        name: nameUpper,
        infoArea: args.info_area,
        description: desc,
        package: pkg,
        lockHandle: '',
        objectSpecificDataType: ost,
        keyfigureType,
        semantics,
        aggregationType,
      };
      if (args.fixed_unit) kyfResult['fixedUnit'] = args.fixed_unit.toUpperCase();
      if (args.fixed_currency) kyfResult['fixedCurrency'] = args.fixed_currency.toUpperCase();
      if (args.unit_currency_infoobject) kyfResult['unitCurrencyInfoObject'] = args.unit_currency_infoobject.toUpperCase();
      kyfResult['message'] = `InfoObject '${nameUpper}' created (inactive). Call bw_activate with lock_handle="" to activate.`;

      return JSON.stringify(kyfResult);
    }

    // ── CHA: POST body ignored — GET + PUT required ────────────────────────────

    // Step 2: Create-POST — API ignores body, creates object with defaults
    //
    // Except on a classic release, which reads it: there the minimal body is rejected
    // outright ("the object name must not be empty"), because nothing can be derived from
    // it. The wizard in Eclipse BWMT posts the whole object on 7.5, so this does too — the
    // GET and PUT below still run and apply everything this body does not carry.
    const minimalXml = `<?xml version="1.0" encoding="UTF-8"?><iobj:infoObject xmlns:iobj="http://www.sap.com/bw/modeling/BwIobj.ecore" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="iobj:Characteristic" name="${nameUpper}"/>`;
    const createXml = cachedPlatform()?.platform === 'classic'
      ? characteristicCreateXml({
          name: nameUpper,
          infoArea,
          description: desc,
          dataType: reference?.dataType ?? (args.data_type ?? 'CHAR').toUpperCase(),
          length: reference?.length ?? args.length ?? 10,
          conversionRoutine: reference ? reference.conversionRoutine : args.conversion_routine
            ?? (((args.data_type ?? 'CHAR').toUpperCase() === 'CHAR' || (args.data_type ?? 'CHAR').toUpperCase() === 'NUMC') ? 'ALPHA' : ''),
          withMasterData: reference ? reference.withMasterData : args.with_master_data ?? false,
          withTexts: reference ? reference.withTexts : args.with_texts ?? false,
          language: process.env.BW_LANGUAGE ?? 'DE',
          responsible,
          referencedXml: reference ? referencedInfoObjectXml(reference) : undefined,
        })
      : minimalXml;
    await client.create('iobj', nameLower, lockHandle, createXml, { 'Development-Class': pkg });

    // Step 3: GET server-created object (defaults) to obtain enriched XML + timestamp
    const getResult = await client.get(`/sap/bw/modeling/iobj/${bwSeg(nameLower)}/m`, MEDIA_TYPES['iobj']);
    const timestamp = getResult.headers['timestamp'] ?? getResult.headers['TIMESTAMP'];

    // Step 4: Lock again (stateful_enqueue) — same session, server returns same lockHandle
    await client.lock('iobj', nameLower, undefined, 'stateful_enqueue');

    // Step 5: Build PUT body — substitute desired values into the GET response
    let putXml = getResult.body;

    // Remove fieldName attribute — it tells SAP the DDIC field already exists with the old
    // type/length, causing SAP to ignore dataType/length changes in the PUT body.
    putXml = putXml.replace(/\s+fieldName="[^"]*"/, '');
    // Normalise masterDataAccess — GET returns type="GEN" but PUT expects explicit empty attrs
    putXml = putXml.replace(/<masterDataAccess[^/]*\/>/, '<masterDataAccess readClass="" sapHanaPackage="" sapHanaView=""/>');

    const chaDataType = reference?.dataType ?? (args.data_type ?? 'CHAR').toUpperCase();
    const chaLength = reference?.length ?? args.length ?? 10;
    const defaultConv = (chaDataType === 'CHAR' || chaDataType === 'NUMC') ? 'ALPHA' : '';
    const chaConv = reference ? reference.conversionRoutine : args.conversion_routine ?? defaultConv;
    const withMasterData = reference ? reference.withMasterData : args.with_master_data ?? false;
    const withTexts = reference ? reference.withTexts : args.with_texts ?? false;
    const lowerCase = reference ? reference.lowerCase : args.lower_case ?? false;

    // Root element attributes
    putXml = putXml.replace(/\bobjectSpecificDataType="[^"]*"/, `objectSpecificDataType="${chaDataType}"`);
    putXml = putXml.replace(/\boutputLength="[^"]*"/, `outputLength="${chaLength}"`);
    if (/\bconversionRoutine="/.test(putXml)) {
      putXml = putXml.replace(/\bconversionRoutine="[^"]*"/, `conversionRoutine="${chaConv}"`);
    } else if (chaConv) {
      // Add conversionRoutine attribute to root element if not present
      putXml = putXml.replace(/(<iobj:infoObject\b)/, `$1 conversionRoutine="${chaConv}"`);
    }
    putXml = setLowerCase(putXml, lowerCase);
    // CHA child elements
    putXml = putXml.replace(/<dataType>[^<]*<\/dataType>/, `<dataType>${chaDataType}</dataType>`);
    putXml = putXml.replace(/<length>[^<]*<\/length>/, `<length>${chaLength}</length>`);

    // masterDataProperties — GET response has NO withMasterData attribute; PUT must add it
    putXml = putXml.replace(
      /<masterDataProperties(\s[^>]*)?>/,
      `<masterDataProperties withMasterData="${withMasterData}">`
    );

    if (reference) {
      const element = referencedInfoObjectXml(reference);
      const pattern = /<referencedInfoObject\b[^>]*?(?:\/>|>[\s\S]*?<\/referencedInfoObject>)/;
      if (pattern.test(putXml)) {
        putXml = putXml.replace(pattern, element);
      } else if (putXml.includes('<length>')) {
        putXml = putXml.replace('<length>', `${element}<length>`);
      } else {
        throw new Error('Cannot place the reference: the characteristic XML has no <referencedInfoObject> or <length> element.');
      }
    }

    // textProperties — set withTexts / shortTextAvailable / languageDependentTextAvailable
    if (reference?.textTag) {
      putXml = putXml.replace(/<textProperties(\s[^>]*)?>/, reference.textTag);
    } else if (withTexts) {
      putXml = putXml.replace(
        /<textProperties(\s[^>]*)?>/,
        `<textProperties shortTextAvailable="true" withTexts="true">`
      );
    } else {
      putXml = putXml.replace(
        /<textProperties(\s[^>]*)?>/,
        `<textProperties languageDependentTextAvailable="false" shortTextAvailable="false" withTexts="false">`
      );
    }

    // Common substitutions — descriptions, InfoArea, texts element, hana mapping
    // SAP XML texts use 1-letter language codes (D, E, F…); BW_LANGUAGE may be ISO (DE, EN…)
    const ISO_TO_SAP: Record<string, string> = {
      DE: 'D', EN: 'E', FR: 'F', IT: 'I', ES: 'S', NL: 'N', PT: 'P',
      RU: 'R', JA: 'J', KO: 'K', ZH: '1', PL: 'L', CS: 'C',
    };
    const bwLangRaw = process.env.BW_LANGUAGE;
    const bwLangSap = bwLangRaw
      ? (ISO_TO_SAP[bwLangRaw.toUpperCase()] ?? bwLangRaw)
      : undefined;
    putXml = putXml.replace(/<longDescription>[^<]*<\/longDescription>/, `<longDescription>${desc}</longDescription>`);
    putXml = putXml.replace(/<shortDescription>[^<]*<\/shortDescription>/, `<shortDescription>${desc}</shortDescription>`);
    putXml = putXml.replace(/(<texts\b[^/]*?)longText="[^"]*"/, `$1longText="${desc}"`);
    putXml = putXml.replace(/(<texts\b[^/]*?)shortText="[^"]*"/, `$1shortText="${desc}"`);
    if (bwLangSap) {
      putXml = putXml.replace(/(<texts\b[^/]*?)language="[^"]*"/, `$1language="${bwLangSap}"`);
    }
    putXml = putXml.replace(/\badtcore:description="[^"]*"/, `adtcore:description="${desc}"`);
    putXml = putXml.replace(/<infoArea>[^<]*<\/infoArea>/, `<infoArea>${infoArea}</infoArea>`);
    putXml = putXml.replace(/(<sourceField\b[^/]*?)\bdescription="[^"]*"/, `$1description="${desc}"`);
    putXml = putXml.replace(/(<sourceField\b[^/]*?)\bshortDescription="[^"]*"/, `$1shortDescription="${desc}"`);

    // Step 6: Insert compoundParent elements if compound_infoobjects is provided (CHA only)
    if (args.compound_infoobjects && args.compound_infoobjects.length > 0) {
      const freshClient = createClientFromEnv();
      const compoundParentElements: string[] = [];
      for (const parent of args.compound_infoobjects) {
        const parentLower = parent.toLowerCase();
        const parentUpper = parent.toUpperCase();
        const parentGet = await freshClient.get(`/sap/bw/modeling/iobj/${bwSeg(parentLower)}/a`, MEDIA_TYPES['iobj']);
        const parentXml = parentGet.body;
        const parentProps = parseInfoObjectProps(parentXml);
        const parentLongDescMatch = parentXml.match(/<longDescription>([^<]+)<\/longDescription>/);
        const parentDescription = parentLongDescMatch?.[1] ?? parentProps.label;
        compoundParentElements.push(
          `<compoundParent` +
          ` description="${parentDescription}"` +
          ` infoObjectType="CHA"` +
          ` name="${parentUpper}"` +
          ` ref="../../${bwEscapeName(parentLower)}/a/model.iobj#//"` +
          ` dataType="${parentProps.dataType}"` +
          ` length="${parentProps.length}">` +
          `<referencedCharacteristic xsi:type="iobj:ReferencedInfoObject" description=""/>` +
          `</compoundParent>`
        );
      }
      const compoundParentXml = compoundParentElements.join('\n') + '\n';
      const insertionPoints = [
        '<externalSAPHANAView',
        '<runtimeProperties',
        '<sidTable',
        '</iobj:infoObject>',
      ];
      let inserted = false;
      for (const point of insertionPoints) {
        if (putXml.includes(point)) {
          putXml = putXml.replace(point, compoundParentXml + point);
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        throw new Error('Could not find insertion point for compoundParent elements in PUT XML');
      }
    }

    // Step 7: PUT — applies the correct values
    await client.put('iobj', nameLower, lockHandle, putXml, timestamp, args.transport);

    // BW accepts a reference it does not keep, so the result names only what a read confirms.
    if (reference) {
      const back = await createClientFromEnv().get(`/sap/bw/modeling/iobj/${bwSeg(nameLower)}/m?forceCacheUpdate=true`, MEDIA_TYPES['iobj']);
      const kept = parseInfoObjectFacts(nameUpper, back.body).referencedInfoObject;
      if (kept !== reference.name) {
        throw new Error(
          `BW did not keep the reference: after the save '${nameUpper}' references ${kept ?? 'nothing'}, not ${reference.name}. ` +
          `'${nameUpper}' exists as an inactive stand-alone characteristic; delete it with bw_delete before trying again.`
        );
      }
    }

    const resultExtra: Record<string, unknown> = {
      dataType: chaDataType,
      length: chaLength,
      conversionRoutine: chaConv,
      withMasterData,
      withTexts,
      lowerCase,
    };
    if (reference) resultExtra['referencedInfoObject'] = reference.name;
    if (args.compound_infoobjects?.length) resultExtra['compoundParents'] = args.compound_infoobjects.map(p => p.toUpperCase());

    return JSON.stringify({
      success: true,
      infoobjectType: 'CHA',
      name: nameUpper,
      infoArea: args.info_area,
      description: desc,
      package: pkg,
      lockHandle,
      ...resultExtra,
      message: `InfoObject '${nameUpper}' created (inactive). Call bw_activate with lock_handle="${lockHandle}" to activate.`,
    });
  } catch (err) {
    await client.unlock('iobj', nameLower).catch(() => {/* best effort */});
    throw err;
  }
}

// ── InfoObject props (used by adso/transformation tools) ─────────────────────

export interface InfoObjectProps {
  conversionRoutine: string;
  label: string;
  dataType: string;
  length: string;
}

/**
 * Parse key properties from an InfoObject XML response.
 * Used by bw_update_adso and bw_update_transformation.
 */
export function parseInfoObjectProps(xml: string): InfoObjectProps {
  const convMatch = xml.match(/conversionRoutine="([^"]+)"/);
  const shortDescMatch = xml.match(/<shortDescription>([^<]+)<\/shortDescription>/);
  const dataTypeMatch = xml.match(/<dataType>([^<]+)<\/dataType>/);
  const lengthMatch = xml.match(/<length>([^<]+)<\/length>/);

  return {
    conversionRoutine: convMatch?.[1] ?? '',
    label: shortDescMatch?.[1] ?? '',
    dataType: dataTypeMatch?.[1] ?? 'CHAR',
    length: lengthMatch?.[1] ?? '20',
  };
}

/** What the editors need to know about an InfoObject before they use it as a field or an attribute. */
export interface InfoObjectFacts {
  name: string;
  /** CHA, KYF, TIM, UNI or XXL. */
  objectType: string;
  /** Compounding parents of the InfoObject itself, in compounding order. */
  compoundParents: string[];
  compounded: boolean;
  attributeOnly: boolean;
  highCardinality: boolean;
  /** Unit InfoObject of a key figure that takes its unit or currency per record. */
  unitInfoObject?: string;
  /** InfoObject this one references, if any; its attributes are then inherited and fixed. */
  referencedInfoObject?: string;
  xml: string;
}

export function parseInfoObjectFacts(name: string, xml: string): InfoObjectFacts {
  const root = xml.match(/<\w+:infoObject\b[^>]*>/)?.[0] ?? '';
  // An attribute carries the compounding parents of its own InfoObject; only the ones
  // outside the attribute elements belong to this InfoObject.
  const own = xml.replace(/<attributeN\b[^>]*[^/]>[\s\S]*?<\/attributeN>/g, '');
  const compoundParents = [...own.matchAll(/<compoundParent\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1].toUpperCase());
  return {
    name: name.toUpperCase(),
    objectType: xml.match(/<infoObjectType>([^<]+)<\/infoObjectType>/)?.[1] ?? 'CHA',
    compoundParents,
    compounded: compoundParents.length > 0,
    attributeOnly: /\battributeOnly="true"/.test(root),
    highCardinality: /<highCardinality>true<\/highCardinality>/.test(xml),
    unitInfoObject: xml.match(/<unitCurrencyInfoObjectRef\b[^>]*\bname="([^"]+)"/)?.[1]?.toUpperCase(),
    referencedInfoObject: xml.match(/<referencedInfoObject\b[^>]*\bname="([^"]+)"/)?.[1]?.toUpperCase(),
    xml,
  };
}

// ── bwUpdateInfoObject ────────────────────────────────────────────────────────

export interface AttributeDef {
  name: string;
  type: 'DIS' | 'NAV';
  timeDependent?: boolean;
  displayInQuery?: boolean;
  useTextOfOriginalCharacteristic?: boolean;
  /** Navigation attribute: its own description in place of the text of the characteristic. */
  navigationDescription?: string;
  /** Navigation attribute: its own short description (up to 20 characters). */
  navigationShortDescription?: string;
  /** Navigation attribute: relevant for the authorization check. */
  authorizationRelevant?: boolean;
  /** Position of the attribute in the value help; 0 leaves it out. */
  f4HelpOrder?: number;
}

export interface UpdateInfoObjectArgs extends KeyFigureProperties, CharacteristicProperties {
  name: string;
  attribute_only?: boolean;
  usable_as_infoprovider?: boolean;
  /** Replaces the compounding: the complete list of compounding parents in order; [] removes it. */
  compound_infoobjects?: string[];
  /** Replaces the whole list of XXL attributes; [] removes them, undefined keeps them. */
  xxl_attributes?: string[];
  /** Replaces the whole attribute list; [] removes all attributes, undefined keeps them. */
  attributes?: AttributeDef[];
  description?: string;
  lower_case?: boolean;
  fixed_unit?: string;
  fixed_currency?: string;
  unit_currency_infoobject?: string;
  with_master_data?: boolean;
  with_texts?: boolean;
  short_text?: boolean;
  medium_text?: boolean;
  long_text?: boolean;
  extra_long_text?: boolean;
  texts_language_dependent?: boolean;
  texts_time_dependent?: boolean;
  with_hierarchies?: boolean;
  hierarchy_version_dependent?: boolean;
  hierarchy_time_dependency?: 'none' | 'entire_hierarchy' | 'structure';
  hierarchy_intervals?: boolean;
  hierarchy_reverse_sign?: boolean;
  transport?: string;
}

/**
 * Set the description in the logon language only. The server serves one <texts> element per
 * maintained language (D, E, …); writing into the first one, as this tool used to, overwrote the
 * text of the original language whenever the logon language was another one (an English text
 * landed in the German entry and the English one stayed empty). The entry of the logon language
 * is changed, or added when the object has none yet; all other languages stay as they are.
 * The logon language comes from the served document (adtcore:language), else BW_LANGUAGE.
 */
export function patchDescriptionInLogonLanguage(xml: string, description: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const desc = esc(description);
  const shortText = esc(description.slice(0, 20));
  const ISO_TO_SAP: Record<string, string> = {
    DE: 'D', EN: 'E', FR: 'F', IT: 'I', ES: 'S', NL: 'N', PT: 'P',
    RU: 'R', JA: 'J', KO: 'K', ZH: '1', PL: 'L', CS: 'C',
  };
  const iso = (xml.match(/\badtcore:language="([^"]+)"/)?.[1] ?? process.env.BW_LANGUAGE ?? 'DE').toUpperCase();
  const lang = ISO_TO_SAP[iso] ?? iso;

  // Top-level descriptions and adtcore:description reflect the logon language.
  xml = xml.replace(/<longDescription>[^<]*<\/longDescription>/, `<longDescription>${desc}</longDescription>`);
  xml = xml.replace(/<shortDescription>[^<]*<\/shortDescription>/, `<shortDescription>${shortText}</shortDescription>`);
  xml = xml.replace(/\badtcore:description="[^"]*"/, `adtcore:description="${desc}"`);

  const entry = new RegExp(`<texts\\b(?=[^>]*\\blanguage="${lang}")[^>]*/>`);
  const newEntry = `<texts language="${lang}" shortText="${shortText}" longText="${desc}"/>`;
  if (entry.test(xml)) {
    xml = xml.replace(entry, newEntry);
  } else {
    const all = [...xml.matchAll(/<texts\b[^>]*\/>/g)];
    if (all.length > 0) {
      const last = all[all.length - 1];
      const at = (last.index ?? 0) + last[0].length;
      xml = xml.slice(0, at) + newEntry + xml.slice(at);
    } else {
      xml = xml.replace(/(<\/shortDescription>)/, `$1${newEntry}`);
    }
  }
  return xml;
}

/** Value of an attribute on the opening tag of the first element of that name. */
function openTagAttr(xml: string, element: string, attr: string): string | undefined {
  const open = xml.match(new RegExp(`<${element}\\b[^>]*>`))?.[0];
  return open?.match(new RegExp(`\\b${attr}="([^"]*)"`))?.[1];
}

/** Set attributes on the opening tag of the first element of that name; the rest of it stays. */
export function patchOpenTag(xml: string, element: string, attrs: Record<string, string | undefined>): string {
  const re = new RegExp(`<${element}\\b[^>]*>`);
  const open = xml.match(re)?.[0];
  if (!open) return xml;
  let patched = open;
  for (const [attr, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    const existing = new RegExp(`\\b${attr}="[^"]*"`);
    patched = existing.test(patched)
      ? patched.replace(existing, `${attr}="${value}"`)
      : patched.replace(/\s*(\/?>)$/, ` ${attr}="${value}"$1`);
  }
  return xml.replace(open, patched);
}

const HIERARCHY_TIME_DEPENDENCY: Record<string, string> = {
  none: 'NONE',
  entire_hierarchy: 'TIME_DEPENDENT',
  structure: 'TIME_DEPENDENT_STRUCTURE',
};

/**
 * Master data, text and hierarchy properties of a characteristic, with the rules of the
 * modeling tools: switching texts on selects the short text when no text length is chosen,
 * the extra long text goes with the long text, a hierarchy that is not time-dependent has
 * no temporal join.
 */
export function applyCharacteristicProperties(xml: string, args: UpdateInfoObjectArgs): { xml: string; notes: string[] } {
  const notes: string[] = [];
  const bool = (v: boolean | undefined) => (v === undefined ? undefined : String(v));
  const flag = (element: string, attr: string) => openTagAttr(xml, element, attr) === 'true';

  if (args.with_master_data !== undefined) {
    xml = patchOpenTag(xml, 'masterDataProperties', { withMasterData: String(args.with_master_data) });
  }

  const textArgs = [args.with_texts, args.short_text, args.medium_text, args.long_text, args.extra_long_text,
    args.texts_language_dependent, args.texts_time_dependent];
  if (textArgs.some((v) => v !== undefined)) {
    const withTexts = args.with_texts ?? flag('textProperties', 'withTexts');
    const lengths = {
      shortTextAvailable: args.short_text ?? flag('textProperties', 'shortTextAvailable'),
      mediumTextAvailable: args.medium_text ?? flag('textProperties', 'mediumTextAvailable'),
      longTextAvailable: args.long_text ?? flag('textProperties', 'longTextAvailable'),
    };
    let extraLong = args.extra_long_text ?? flag('textProperties', 'longTextXLAvailable');
    if (extraLong && !lengths.longTextAvailable) {
      if (args.extra_long_text) {
        throw new Error('extra_long_text needs the long text: pass long_text true as well.');
      }
      extraLong = false;
      notes.push('The extra long text was switched off with the long text.');
    }
    const anyLength = lengths.shortTextAvailable || lengths.mediumTextAvailable || lengths.longTextAvailable;
    if (!withTexts && [args.short_text, args.medium_text, args.long_text, args.extra_long_text,
      args.texts_language_dependent, args.texts_time_dependent].some((v) => v === true)) {
      throw new Error('The text settings need texts: pass with_texts true as well.');
    }
    if (withTexts && !anyLength) {
      if ([args.short_text, args.medium_text, args.long_text].some((v) => v === false) && args.with_texts !== true) {
        throw new Error('A characteristic with texts needs at least one text length (short_text, medium_text or long_text).');
      }
      lengths.shortTextAvailable = true;
      notes.push('The short text was selected, since a characteristic with texts needs a text length.');
    }
    xml = patchOpenTag(xml, 'textProperties', {
      withTexts: String(withTexts),
      shortTextAvailable: String(withTexts && lengths.shortTextAvailable),
      mediumTextAvailable: String(withTexts && lengths.mediumTextAvailable),
      longTextAvailable: String(withTexts && lengths.longTextAvailable),
      longTextXLAvailable: String(withTexts && extraLong),
      languageDependentTextAvailable: withTexts ? bool(args.texts_language_dependent) : 'false',
      timeDependentTextAvailable: withTexts ? bool(args.texts_time_dependent) : 'false',
    });
  }

  const hierarchyArgs = [args.with_hierarchies, args.hierarchy_version_dependent, args.hierarchy_time_dependency,
    args.hierarchy_intervals, args.hierarchy_reverse_sign];
  if (hierarchyArgs.some((v) => v !== undefined)) {
    const withHierarchies = args.with_hierarchies ?? flag('hierarchyProperties', 'withHierarchies');
    if (!withHierarchies && (args.hierarchy_version_dependent || args.hierarchy_intervals || args.hierarchy_reverse_sign ||
      (args.hierarchy_time_dependency !== undefined && args.hierarchy_time_dependency !== 'none'))) {
      throw new Error('The hierarchy settings need hierarchies: pass with_hierarchies true as well.');
    }
    const timeDependency = args.hierarchy_time_dependency !== undefined
      ? HIERARCHY_TIME_DEPENDENCY[args.hierarchy_time_dependency]
      : undefined;
    const structure = (timeDependency ?? openTagAttr(xml, 'hierarchyProperties', 'timeDependency')) === 'TIME_DEPENDENT_STRUCTURE';
    xml = patchOpenTag(xml, 'hierarchyProperties', {
      withHierarchies: String(withHierarchies),
      versionDependent: withHierarchies ? bool(args.hierarchy_version_dependent) : 'false',
      timeDependency: withHierarchies ? timeDependency : 'NONE',
      invervalsPermitted: withHierarchies ? bool(args.hierarchy_intervals) : 'false',
      reverseSignForNodes: withHierarchies ? bool(args.hierarchy_reverse_sign) : 'false',
      // The temporal join exists for a time-dependent structure only.
      temporalHierarchyJoin: !withHierarchies || !structure
        ? (openTagAttr(xml, 'hierarchyProperties', 'temporalHierarchyJoin') !== undefined ? 'false' : undefined)
        : undefined,
    });
  }
  return { xml, notes };
}

/**
 * One attribute element, self-closing or with child elements. The attribute part must not run
 * over the slash of a self-closing tag, or that element swallows everything up to the closing
 * tag of the next attribute that has children.
 */
const ATTRIBUTE_ELEMENT = /<attributeN\b(?:[^>/]|\/(?!>))*(?:\/>|>[\s\S]*?<\/attributeN>)/g;

interface ActivationOutcome {
  ok: boolean;
  messages: string[];
}

/** Activate and say what the server said: an activation that fails returns a feed, not an HTTP error. */
async function activateInfoObject(nameLower: string, lockHandle: string): Promise<ActivationOutcome> {
  const feed = await createClientFromEnv().activate('iobj', nameLower, lockHandle);
  const decode = (s: string) =>
    s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const entries = [...feed.matchAll(/<atom:entry>([\s\S]*?)<\/atom:entry>/g)].map((m) => ({
    error: /messageType=["']Error["']/.test(m[1]),
    text: decode(m[1].match(/<atom:title>([^<]*)<\/atom:title>/)?.[1] ?? ''),
  }));
  const failed = entries.some((e) => e.error) || /messageType=["']Error["']/.test(feed);
  return {
    ok: !failed,
    messages: [...new Set((failed ? entries.filter((e) => e.error) : entries).map((e) => e.text).filter(Boolean))],
  };
}

async function readActiveInfoObject(nameLower: string): Promise<string | undefined> {
  return createClientFromEnv().get(`/sap/bw/modeling/iobj/${bwSeg(nameLower)}/a`, MEDIA_TYPES['iobj'])
    .then((r) => r.body, () => undefined);
}

/** The active document without the values that change on every read or save. */
export function comparableInfoObject(xml: string): string {
  return xml.replace(/\s[\w:]*(?:[cC]hangedAt|[cC]hangedBy|[cC]reatedAt|[tT]imestamp|[lL]astChanged)="[^"]*"/g, '');
}

/**
 * A refused activation does not always leave the active version alone: BW can activate the
 * InfoObject itself and then fail on a dependent object, such as the dictionary view of a
 * CompositeProvider, which leaves that object and its provider inactive. The active version is
 * therefore read again and compared, and the objects using the InfoObject that are now inactive
 * are named, so that the answer says what really changed.
 */
async function notActivated(client: BwClient, nameUpper: string, outcome: ActivationOutcome, activeBefore: string | undefined): Promise<string> {
  const activeAfter = await readActiveInfoObject(nameUpper.toLowerCase());
  const changed = activeBefore !== undefined && activeAfter !== undefined &&
    comparableInfoObject(activeBefore) !== comparableInfoObject(activeAfter);
  const inactiveUsers = changed
    ? (await bwXref(client, 'IOBJ', nameUpper).catch(() => ''))
      .split('\n')
      .map((line) => line.match(/^\s*\d+\.\s+(\S+)\s+\(([A-Z]+)\)\s+—\s+inactive\b/))
      .filter((m): m is RegExpMatchArray => m !== null)
      .map((m) => `${m[1]} (${m[2]})`)
    : [];
  const errors = outcome.messages.join(' ') || 'the activation reported an error.';
  return JSON.stringify({
    success: false,
    name: nameUpper,
    saved: true,
    activated: changed,
    messages: outcome.messages,
    ...(inactiveUsers.length > 0 ? { inactive_dependents: inactiveUsers } : {}),
    message: changed
      ? `InfoObject '${nameUpper}' was activated, but the activation failed on an object using it: ${errors} ` +
        (inactiveUsers.length > 0
          ? `These objects using it are now inactive and need to be activated again: ${inactiveUsers.join(', ')}.`
          : 'Check the objects using it; some may have become inactive.')
      : `InfoObject '${nameUpper}' was saved but not activated: ${errors} ` +
        'The active version is unchanged; the inactive version holds the change. Correct it with another call.',
  });
}

/**
 * bw_update_infoobject — change a characteristic (attributes, master data, texts, hierarchies,
 * description, lower case) or a key figure (unit, currency, description), then activate.
 *
 * Flow: lock → GET /m → apply → PUT → activate → unlock (in finally). The activation result is
 * read: a refused activation leaves the change in the inactive version and is reported as such.
 *
 * Attributes follow the modeling tools:
 * - an attribute that stays with the same type is kept as the server serves it; a new one, or
 *   one whose type changes, is written as a new attribute and the server derives the rest;
 * - the InfoObject type of the attribute comes from the attribute InfoObject (a key figure, a
 *   unit or a time characteristic can be a display attribute);
 * - a navigation attribute must be a characteristic or time characteristic that is not
 *   attribute-only;
 * - the compounding parents of an attribute and the unit InfoObject of a key figure attribute
 *   come along as display attributes;
 * - attributes need master data, which is switched on with the first attribute.
 */
export async function bwUpdateInfoObject(
  client: BwClient,
  args: UpdateInfoObjectArgs
): Promise<string> {
  const nameLower = args.name.toLowerCase();
  const nameUpper = args.name.toUpperCase();
  // Omitting attributes leaves the existing list untouched — otherwise a change to any
  // other property (description, lower_case) would silently drop every attribute.
  const replaceAttributes = args.attributes !== undefined;
  const requested = (args.attributes ?? []).map((a) => ({ ...a, name: a.name.trim().toUpperCase() }));
  const characteristicOnly: Array<[keyof UpdateInfoObjectArgs, string]> = [
    ['lower_case', 'lower_case'], ['attributes', 'attributes'], ['with_master_data', 'with_master_data'],
    ['with_texts', 'with_texts'], ['short_text', 'short_text'], ['medium_text', 'medium_text'], ['long_text', 'long_text'],
    ['extra_long_text', 'extra_long_text'], ['texts_language_dependent', 'texts_language_dependent'],
    ['texts_time_dependent', 'texts_time_dependent'], ['with_hierarchies', 'with_hierarchies'],
    ['hierarchy_version_dependent', 'hierarchy_version_dependent'], ['hierarchy_time_dependency', 'hierarchy_time_dependency'],
    ['hierarchy_intervals', 'hierarchy_intervals'], ['hierarchy_reverse_sign', 'hierarchy_reverse_sign'],
    ['usable_as_infoprovider', 'usable_as_infoprovider'],
  ];

  if (replaceAttributes) {
    const seen = new Set<string>();
    for (const attr of requested) {
      if (attr.name === nameUpper) throw new Error(`InfoObject '${nameUpper}' cannot be its own attribute.`);
      if (seen.has(attr.name)) throw new Error(`Attribute ${attr.name} is listed twice.`);
      seen.add(attr.name);
    }
  }

  // Step 1: Lock with the original client (holds the lock session)
  const lockHandle = await client.lock('iobj', nameLower, undefined, 'stateful_enqueue');
  const notes: string[] = [];
  const propertyChanges: string[] = [];
  const addedDependencies: Array<{ attribute: string; needed_by: string; as: string }> = [];
  let attributes: AttributeDef[] = requested;

  try {
    // Step 2: GET current XML — fresh session to avoid SAP session state pollution
    const freshClient = createClientFromEnv();
    const getResult = await freshClient.get(`/sap/bw/modeling/iobj/${bwSeg(nameLower)}/m`, MEDIA_TYPES['iobj']);
    const timestamp = getResult.headers['timestamp'] ?? getResult.headers['TIMESTAMP'];
    let xml = getResult.body;
    const activeBefore = await readActiveInfoObject(nameLower);

    // ── KYF fast path: only patch fixedUnit / fixedCurrency / description ─────
    const isKyf = /<infoObjectType>KYF<\/infoObjectType>/.test(xml);
    validateUnitCurrencyArgs(args, isKyf);
    if (isKyf) {
      const given = characteristicOnly.filter(([key]) => args[key] !== undefined).map(([, param]) => param);
      if (given.length > 0) {
        throw new Error(`InfoObject '${nameUpper}' is a Key Figure — ${given.join(', ')} appl${given.length === 1 ? 'ies' : 'y'} to Characteristics (CHA) only.`);
      }
      if (args.description) {
        xml = patchDescriptionInLogonLanguage(xml, args.description);
      }
      const characteristicProps: string[] = CHARACTERISTIC_PROPERTY_KEYS.filter((key) => args[key] !== undefined);
      if (args.xxl_attributes !== undefined) characteristicProps.push('xxl_attributes');
      if (characteristicProps.length > 0) {
        throw new Error(`InfoObject '${nameUpper}' is a Key Figure — ${characteristicProps.join(', ')} appl${characteristicProps.length === 1 ? 'ies' : 'y'} to Characteristics (CHA) only.`);
      }
      const keyFigure = applyKeyFigureProperties(xml, args);
      xml = keyFigure.xml;
      const finalType = /<iobj:infoObject\b[^>]*\skeyfigureType="([^"]*)"/.exec(xml)?.[1] ?? '';
      const typeChanged = keyFigure.changes.some((c) => c.startsWith('key figure type'));
      if (args.fixed_currency && finalType !== 'AMO') {
        throw new Error(`fixed_currency applies to amount key figures; '${nameUpper}' has the type ${finalType}. Pass key_figure_type "amount" to change it.`);
      }
      if (args.fixed_unit && finalType !== 'QUA') {
        throw new Error(`fixed_unit applies to quantity key figures; '${nameUpper}' has the type ${finalType}. Pass key_figure_type "quantity" to change it.`);
      }
      if (args.unit_currency_infoobject && finalType !== 'AMO' && finalType !== 'QUA') {
        throw new Error(`unit_currency_infoobject applies to amount and quantity key figures; '${nameUpper}' has the type ${finalType}.`);
      }
      if (typeChanged && (finalType === 'AMO' || finalType === 'QUA') && !args.fixed_currency && !args.fixed_unit && !args.unit_currency_infoobject) {
        throw new Error(
          `An ${finalType === 'AMO' ? 'amount' : 'quantity'} key figure needs its ${finalType === 'AMO' ? 'currency' : 'unit'}: pass ` +
          `${finalType === 'AMO' ? 'fixed_currency' : 'fixed_unit'} or unit_currency_infoobject with the type change.`,
        );
      }
      if (args.fixed_unit) {
        const unit = args.fixed_unit.toUpperCase();
        if (/<fixedUnit>/.test(xml)) {
          xml = xml.replace(/<fixedUnit>[^<]*<\/fixedUnit>/, `<fixedUnit>${unit}</fixedUnit>`);
        } else {
          xml = xml.replace('<unitCurrencyInfoObjectRef', `<fixedUnit>${unit}</fixedUnit><unitCurrencyInfoObjectRef`);
        }
      }
      if (args.fixed_currency) {
        const cur = args.fixed_currency.toUpperCase();
        if (/<fixedCurrency>/.test(xml)) {
          xml = xml.replace(/<fixedCurrency>[^<]*<\/fixedCurrency>/, `<fixedCurrency>${cur}</fixedCurrency>`);
        } else {
          xml = xml.replace('<unitCurrencyInfoObjectRef', `<fixedCurrency>${cur}</fixedCurrency><unitCurrencyInfoObjectRef`);
        }
      }
      if (args.unit_currency_infoobject) {
        xml = setUnitCurrencyReference(xml, args.unit_currency_infoobject);
      }
      if (args.fixed_currency) keyFigure.changes.push(`fixed currency ${args.fixed_currency.toUpperCase()}`);
      if (args.fixed_unit) keyFigure.changes.push(`fixed unit ${args.fixed_unit.toUpperCase()}`);
      if (args.unit_currency_infoobject) keyFigure.changes.push(`unit/currency from ${args.unit_currency_infoobject.toUpperCase()}`);
      const onlyAttribute = applyAttributeOnly(xml, args.attribute_only);
      xml = onlyAttribute.xml;
      keyFigure.changes.push(...onlyAttribute.changes);
      await freshClient.put('iobj', nameLower, lockHandle, xml, timestamp, args.transport);
      const outcome = await activateInfoObject(nameLower, lockHandle);
      if (!outcome.ok) return notActivated(client, nameUpper, outcome, activeBefore);
      return JSON.stringify({
        success: true,
        name: nameUpper,
        message:
          `InfoObject '${nameUpper}' (KYF) updated and activated` +
          `${keyFigure.changes.length > 0 ? `: ${keyFigure.changes.join(', ')}` : ''}.`,
        ...(keyFigure.changes.length > 0 ? { changed: keyFigure.changes } : {}),
      });
    }

    const keyFigureOnly = KEY_FIGURE_PROPERTY_KEYS.filter((key) => key !== 'data_type' && args[key] !== undefined);
    if (keyFigureOnly.length > 0) {
      throw new Error(`InfoObject '${nameUpper}' is not a Key Figure — ${keyFigureOnly.join(', ')} appl${keyFigureOnly.length === 1 ? 'ies' : 'y'} to Key Figures (KYF) only.`);
    }

    const own = parseInfoObjectFacts(nameUpper, xml);
    // The server serves a compounded attribute with its compounding parents as child elements.
    // Those are derived and are not accepted back, so an attribute is kept as its opening tag
    // only; the parents are remembered for the dependency rules below.
    const existingAttributes = new Map<string, string>();
    const existingParents = new Map<string, string[]>();
    for (const m of xml.matchAll(ATTRIBUTE_ELEMENT)) {
      const open = m[0].match(/^<attributeN\b[^>]*>/)?.[0] ?? m[0];
      const name = open.match(/\bname="([^"]+)"/)?.[1] ?? '';
      existingAttributes.set(name, open.endsWith('/>') ? open : open.replace(/>$/, '/>'));
      existingParents.set(name, [...m[0].matchAll(/<compoundParent\b[^>]*\bname="([^"]+)"/g)].map((p) => p[1].toUpperCase()));
    }

    // Step 3: Master data, texts, hierarchies
    const withMasterDataNow = openTagAttr(xml, 'masterDataProperties', 'withMasterData') === 'true';
    if (args.with_master_data === false) {
      const remaining = replaceAttributes ? requested.length : existingAttributes.size;
      if (remaining > 0) {
        throw new Error(
          `InfoObject '${nameUpper}' has ${remaining} attribute(s), which need master data. ` +
          'Pass attributes: [] in the same call to remove them with the master data.',
        );
      }
    }
    const props = applyCharacteristicProperties(xml, args);
    xml = props.xml;
    notes.push(...props.notes);

    // Step 4: Build the attribute elements.
    const attrXmlParts: string[] = [];
    if (replaceAttributes) {
      const changesList =
        requested.length !== existingAttributes.size || requested.some((a) => !existingAttributes.has(a.name));
      if (own.referencedInfoObject && changesList) {
        throw new Error(
          `InfoObject '${nameUpper}' references ${own.referencedInfoObject} and takes its attributes from there; ` +
          'attributes cannot be added or removed here. Change them on the referenced InfoObject.',
        );
      }

      // The modeling tools bring along what an attribute cannot stand without.
      const facts = new Map<string, InfoObjectFacts>();
      const readFacts = async (name: string): Promise<InfoObjectFacts> => {
        let f = facts.get(name);
        if (!f) {
          const got = await freshClient.get(`/sap/bw/modeling/iobj/${bwSeg(name.toLowerCase())}/a`, MEDIA_TYPES['iobj']);
          f = parseInfoObjectFacts(name, got.body);
          facts.set(name, f);
        }
        return f;
      };
      const listed = new Set(requested.map((a) => a.name));
      const complete: AttributeDef[] = [];
      const parentsOf = async (name: string): Promise<string[]> =>
        existingParents.get(name) ?? (await readFacts(name)).compoundParents;
      for (const attr of requested) {
        const dependencies: Array<[string, string]> =
          (await parentsOf(attr.name)).map((p) => [p, 'compounding parent'] as [string, string]);
        if (!existingAttributes.has(attr.name)) {
          const f = await readFacts(attr.name);
          if (f.objectType === 'KYF' && f.unitInfoObject) dependencies.push([f.unitInfoObject, 'unit or currency']);
        }
        for (const [dependency, as] of dependencies) {
          if (listed.has(dependency) || dependency === nameUpper) continue;
          // The compounding parent of a navigation attribute has to navigate as well.
          complete.push({ name: dependency, type: as === 'compounding parent' && attr.type === 'NAV' ? 'NAV' : 'DIS' });
          listed.add(dependency);
          addedDependencies.push({ attribute: dependency, needed_by: attr.name, as });
        }
        complete.push(attr);
      }
      attributes = complete;
      for (const attr of attributes.filter((a) => a.type === 'NAV')) {
        const displayParents = (await parentsOf(attr.name)).filter((p) =>
          p !== nameUpper && attributes.find((a) => a.name === p)?.type !== 'NAV');
        if (displayParents.length > 0) {
          throw new Error(
            `${attr.name} is compounded to ${displayParents.join(', ')}: a navigation attribute needs its compounding ` +
            `parent as navigation attribute too. List ${displayParents.join(', ')} with type "NAV" as well.`,
          );
        }
      }

      for (const attr of attributes) {
        const attrLower = attr.name.toLowerCase();
        const existing = existingAttributes.get(attr.name);
        const existingType = existing?.match(/\btype="([^"]+)"/)?.[1] ?? (existing ? 'DIS' : undefined);

        if (attr.type === 'NAV' && existingType !== 'NAV') {
          const f = await readFacts(attr.name);
          if (f.objectType !== 'CHA' && f.objectType !== 'TIM') {
            throw new Error(
              `${attr.name} cannot be a navigation attribute: it is a ${f.objectType} InfoObject, and only ` +
              'characteristics and time characteristics navigate. Use type "DIS".',
            );
          }
          if (f.attributeOnly) {
            throw new Error(
              `${attr.name} cannot be a navigation attribute: the InfoObject is defined as attribute only. Use type "DIS".`,
            );
          }
        }

        const navigationOnly = [
          ['navigation_description', attr.navigationDescription],
          ['navigation_short_description', attr.navigationShortDescription],
          ['authorization_relevant', attr.authorizationRelevant],
        ].filter(([, value]) => value !== undefined).map(([key]) => key as string);
        if (attr.type !== 'NAV' && navigationOnly.length > 0) {
          throw new Error(`${attr.name} is a display attribute — ${navigationOnly.join(', ')} appl${navigationOnly.length === 1 ? 'ies' : 'y'} to navigation attributes (type "NAV") only.`);
        }
        if ((attr.navigationShortDescription?.length ?? 0) > 20) {
          throw new Error(`The short description of navigation attribute ${attr.name} can have 20 characters, not ${attr.navigationShortDescription?.length}.`);
        }
        if (attr.f4HelpOrder !== undefined && (!Number.isInteger(attr.f4HelpOrder) || attr.f4HelpOrder < 0 || attr.f4HelpOrder > 99)) {
          throw new Error(`f4_help_order of ${attr.name} is a whole number from 0 to 99.`);
        }
        // An own description replaces the text of the characteristic, as the editor's switch does.
        const ownText = attr.navigationDescription !== undefined || attr.navigationShortDescription !== undefined;
        const useOriginalText = attr.useTextOfOriginalCharacteristic ?? (ownText ? false : undefined);
        if (ownText && useOriginalText === true) {
          throw new Error(`${attr.name}: a navigation description of its own does not go with use_text_of_original_characteristic true.`);
        }
        const escAttr = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const detail: Array<[string, string | undefined]> = [
          ['navigationAttributeDescription', attr.navigationDescription === undefined ? undefined : escAttr(attr.navigationDescription)],
          ['navigationAttributeShortDescription', attr.navigationShortDescription === undefined ? undefined : escAttr(attr.navigationShortDescription)],
          ['shortDescriptionSet', attr.navigationShortDescription === undefined ? undefined : 'true'],
          ['authorizationRelevant', attr.authorizationRelevant === undefined ? undefined : String(attr.authorizationRelevant)],
          ['f4HelpOrder', attr.f4HelpOrder === undefined ? undefined : String(attr.f4HelpOrder)],
        ];
        const overridden =
          attr.displayInQuery !== undefined ||
          useOriginalText !== undefined ||
          attr.timeDependent !== undefined ||
          detail.some(([, value]) => value !== undefined);
        if (existing && existingType === attr.type && !overridden) {
          attrXmlParts.push(existing.replace(/\bref="[^"]*"/, `ref="${bwEscapeName(attr.name)}.iobj#//"`));
          continue;
        }
        if (existing && existingType === attr.type) {
          // Same attribute, same type: only the properties named change.
          let patched = existing.replace(/\bref="[^"]*"/, `ref="${bwEscapeName(attr.name)}.iobj#//"`);
          const set = (key: string, value: boolean | undefined) => {
            if (value === undefined) return;
            patched = new RegExp(`\\b${key}="[^"]*"`).test(patched)
              ? patched.replace(new RegExp(`\\b${key}="[^"]*"`), `${key}="${value}"`)
              : patched.replace(/^<attributeN\b/, `<attributeN ${key}="${value}"`);
          };
          set('timeDependent', attr.timeDependent);
          set('displayInQuery', attr.displayInQuery);
          if (attr.type === 'NAV') set('useTextOfOriginalCharacteristic', useOriginalText);
          for (const [key, value] of detail) {
            if (value === undefined) continue;
            patched = new RegExp(`\\b${key}="[^"]*"`).test(patched)
              ? patched.replace(new RegExp(`\\b${key}="[^"]*"`), `${key}="${value}"`)
              : patched.replace(/^<attributeN\b/, `<attributeN ${key}="${value}"`);
          }
          attrXmlParts.push(patched);
          continue;
        }

        const f = await readFacts(attr.name);
        const propsOfAttr = parseInfoObjectProps(f.xml);
        const esc = (s: string) => s.replace(/"/g, '&quot;');
        const description = f.xml.match(/<longDescription>([^<]+)<\/longDescription>/)?.[1] ?? propsOfAttr.label;
        const lengthAttr = /<length>[^<]+<\/length>/.test(f.xml) ? ` length="${propsOfAttr.length}"` : '';
        attrXmlParts.push(
          `<attributeN` +
          ` description="${esc(description)}"` +
          ` infoObjectType="${f.objectType}"` +
          ` name="${attr.name}"` +
          ` ref="../../${bwEscapeName(attrLower)}/a/model.iobj#//"` +
          ` shortDescription="${esc(propsOfAttr.label)}"` +
          ` dataType="${propsOfAttr.dataType}"` +
          ` displayInQuery="${attr.displayInQuery ?? true}"` +
          ` f4HelpOrder="${attr.f4HelpOrder ?? 0}"` +
          detail.filter(([key, value]) => key !== 'f4HelpOrder' && value !== undefined).map(([key, value]) => ` ${key}="${value}"`).join('') +
          ` hasAttributes="false"` +
          lengthAttr +
          ` partOfIndex="false"` +
          ` sidKeyFigure="false"` +
          (attr.timeDependent ? ` timeDependent="true"` : '') +
          ` type="${attr.type}"` +
          ` useTextOfOriginalCharacteristic="${useOriginalText ?? true}"/>`
        );
      }

      if (attributes.length > 0 && args.with_master_data === undefined && !withMasterDataNow) {
        xml = patchOpenTag(xml, 'masterDataProperties', { withMasterData: 'true' });
        notes.push('Master data was switched on, since attributes need it.');
      }

      // Step 5: Remove all existing attribute elements
      xml = xml.replace(new RegExp(`\\s*${ATTRIBUTE_ELEMENT.source}`, 'g'), '');

      // Step 6: The server keeps one hanaAttributeMapping type="02" block per attribute and
      // adds the blocks of new attributes itself on activation, as BWMT relies on. A single
      // block listing several attributes, as this tool used to write, fails the save; only
      // the blocks of dropped attributes are removed here.
      const kept = new Set(attributes.map((a) => a.name));
      xml = xml.replace(/\s*<hanaAttributeMapping type="02">([\s\S]*?)<\/hanaAttributeMapping>/g, (block, body: string) => {
        const name = body.match(/<sourceField\b[^>]*\bname="([^"]+)"/)?.[1];
        return name && kept.has(name) ? block : '';
      });

      // Step 7: Insert new attributeN elements before <runtimeProperties
      if (attrXmlParts.length > 0) {
        const attrBlock = attrXmlParts.join('\n') + '\n';
        xml = xml.replace(/(<runtimeProperties)/, attrBlock + '$1');
      }
    }

    if (args.lower_case !== undefined) {
      xml = setLowerCase(xml, args.lower_case);
    }
    const general = applyCharacteristicGeneralProperties(xml, args);
    const onlyAttribute = applyAttributeOnly(general.xml, args.attribute_only);
    const asProvider = applyInfoProvider(onlyAttribute.xml, args.usable_as_infoprovider);
    const xxl = applyXxlAttributes(asProvider.xml, args.xxl_attributes);
    xml = xxl.xml;
    propertyChanges.push(...general.changes, ...onlyAttribute.changes, ...asProvider.changes, ...xxl.changes);

    if (args.compound_infoobjects !== undefined) {
      const parents = args.compound_infoobjects.map((p) => p.trim().toUpperCase()).filter(Boolean);
      if (parents.includes(nameUpper)) throw new Error(`InfoObject '${nameUpper}' cannot be compounded to itself.`);
      const twice = parents.find((p, i) => parents.indexOf(p) !== i);
      if (twice) throw new Error(`Compounding parent ${twice} is listed twice.`);
      // The compounding parents of the InfoObject itself are the ones outside its attributes;
      // a compounded attribute carries its own parents as child elements.
      const attributeRanges = [...xml.matchAll(new RegExp(ATTRIBUTE_ELEMENT.source, 'g'))].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
      const own = [...xml.matchAll(/<compoundParent\b(?:[^>\/]|\/(?!>))*(?:\/>|>[\s\S]*?<\/compoundParent>)/g)]
        .filter((m) => !attributeRanges.some(([from, to]) => (m.index ?? 0) >= from && (m.index ?? 0) < to));
      const now = own.map((m) => m[0].match(/\bname="([^"]+)"/)?.[1]?.toUpperCase() ?? '');
      if (now.length !== parents.length || now.some((p, i) => p !== parents[i])) {
        const elements: string[] = [];
        for (const parent of parents) {
          const got = await freshClient.get(`/sap/bw/modeling/iobj/${bwSeg(parent.toLowerCase())}/a`, MEDIA_TYPES['iobj']);
          const type = got.body.match(/<infoObjectType>([^<]+)<\/infoObjectType>/)?.[1] ?? '';
          if (type !== 'CHA' && type !== 'TIM' && type !== 'UNI') {
            throw new Error(`${parent} cannot be a compounding parent: it is a ${type || 'unknown'} InfoObject, not a characteristic.`);
          }
          if (/<iobj:infoObject\b[^>]*\sattributeOnly="true"/.test(got.body)) {
            throw new Error(`${parent} cannot be a compounding parent: the InfoObject is defined as attribute only.`);
          }
          const props = parseInfoObjectProps(got.body);
          const text = (got.body.match(/<longDescription>([^<]+)<\/longDescription>/)?.[1] ?? props.label).replace(/"/g, '&quot;');
          elements.push(
            `<compoundParent description="${text}" infoObjectType="${type}" name="${parent}" ` +
            `ref="../../${bwEscapeName(parent.toLowerCase())}/a/model.iobj#//" dataType="${props.dataType}" length="${props.length}">` +
            `<referencedCharacteristic xsi:type="iobj:ReferencedInfoObject" description=""/></compoundParent>`,
          );
        }
        for (const m of [...own].reverse()) xml = xml.slice(0, m.index ?? 0) + xml.slice((m.index ?? 0) + m[0].length);
        const point = ['<attributeN', '<externalSAPHANAView', '<runtimeProperties', '<sidTable', '</iobj:infoObject>'].find((p) => xml.includes(p));
        if (!point) throw new Error('Could not find the place of the compounding in the InfoObject document.');
        xml = xml.replace(point, elements.join('') + point);
        propertyChanges.push(parents.length > 0 ? `compounded to ${parents.join(', ')}` : 'compounding removed');
      }
    }

    // Patch description if provided
    if (args.description) {
      xml = patchDescriptionInLogonLanguage(xml, args.description);
    }

    // Step 8: PUT full XML — same fresh session as GET
    await freshClient.put('iobj', nameLower, lockHandle, xml, timestamp, args.transport);

    // Step 9: Activate — another fresh session (mirrors TRFN pattern)
    let outcome = await activateInfoObject(nameLower, lockHandle);
    // A changed compounding rebuilds the master data tables. Together with other table changes
    // the first activation can stop at a field the rebuild has not created yet, and the next
    // one goes through, so it is tried once more before the failure is reported.
    if (!outcome.ok && propertyChanges.some((change) => change.startsWith('compound'))) {
      outcome = await activateInfoObject(nameLower, lockHandle);
      if (outcome.ok) notes.push('The activation took two runs, as BW rebuilt the master data tables for the new compounding.');
    }
    if (!outcome.ok) return notActivated(client, nameUpper, outcome, activeBefore);

    // BW derives the output length for some data types, so the stored one is reported.
    if (args.output_length !== undefined) {
      const active = await createClientFromEnv().get(`/sap/bw/modeling/iobj/${bwSeg(nameLower)}/a`, MEDIA_TYPES['iobj']);
      const stored = active.body.match(/<iobj:infoObject\b[^>]*\soutputLength="(\d+)"/)?.[1];
      if (stored !== undefined && stored !== String(args.output_length)) {
        notes.push(`BW set the output length to ${stored}, not ${args.output_length}: it derives it from the data type and the length.`);
      }
    }
  } finally {
    // Unlock with the original lock-session client
    await client.unlock('iobj', nameLower).catch(() => undefined);
  }

  const changes: string[] = [];
  if (replaceAttributes) changes.push(`${attributes.length} attribute(s)`);
  if (args.lower_case !== undefined) changes.push(`lowerCase=${args.lower_case}`);
  if (args.description) changes.push('description');
  changes.push(...propertyChanges);
  if (args.with_master_data !== undefined) changes.push(`master data ${args.with_master_data ? 'on' : 'off'}`);
  if ([args.with_texts, args.short_text, args.medium_text, args.long_text, args.extra_long_text,
    args.texts_language_dependent, args.texts_time_dependent].some((v) => v !== undefined)) changes.push('text properties');
  if ([args.with_hierarchies, args.hierarchy_version_dependent, args.hierarchy_time_dependency,
    args.hierarchy_intervals, args.hierarchy_reverse_sign].some((v) => v !== undefined)) changes.push('hierarchy properties');

  const result: Record<string, unknown> = { success: true, name: nameUpper };
  if (replaceAttributes) {
    result['attributeCount'] = attributes.length;
    result['attributes'] = attributes.map((a) => ({ name: a.name, type: a.type }));
  }
  if (addedDependencies.length > 0) {
    result['added_dependencies'] = addedDependencies;
    notes.push(
      'Also added as attributes: ' +
      addedDependencies.map((d) => `${d.attribute} (${d.as} of ${d.needed_by})`).join(', ') + '.',
    );
  }
  if (args.lower_case !== undefined) result['lowerCase'] = args.lower_case;
  result['message'] =
    `InfoObject '${nameUpper}' updated and activated` +
    (changes.length > 0 ? ` (${changes.join(', ')}).` : '.') +
    (notes.length > 0 ? ` ${notes.join(' ')}` : '');

  return JSON.stringify(result);
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * bw_get_infoobject — read an InfoObject definition (inactive version).
 * Returns raw XML + object status from response headers.
 */
export async function bwGetInfoObject(
  client: BwClient,
  infoObjectName: string
): Promise<string> {
  const accept = MEDIA_TYPES['iobj'];
  const path = `/sap/bw/modeling/iobj/${bwSeg(infoObjectName)}/m`;
  const result = await freshRead(path, accept);
  const status = result.headers['object_status'] ?? result.headers['OBJECT_STATUS'] ?? 'unknown';
  return `InfoObject: ${infoObjectName.toUpperCase()}\nStatus: ${status}\n\n${result.body}`;
}
