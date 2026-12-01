/**
 * Consistency check of a query component — a query, a reusable structure, a filter, a
 * restricted or calculated key figure, a variable — as the modeling tools offer it in expert
 * mode. The service reads the stored definition and reports what does not fit together; it
 * changes nothing.
 */
import { BwClient, bwSeg } from '../bw-client.js';

const CHECK_ACCEPT = 'application/vnd.sap.bw.modeling.compchkrep+xml';

const COMPONENT_TYPES: Record<string, string> = {
  REP: 'query',
  VAR: 'variable',
  SOB: 'filter',
  STR: 'structure',
  CKF: 'calculated key figure',
  RKF: 'restricted key figure',
};

/** The definition tables the service counts rows of, in the order it reports them. */
const TABLE_SIZES: Array<[attribute: string, label: string]> = [
  ['szComp', 'components'],
  ['szGlobV', 'variables'],
  ['szElem', 'elements'],
  ['szProp', 'element properties'],
  ['szPrio', 'priorities'],
  ['szAttr', 'attributes'],
  ['szText', 'texts'],
  ['szXREF', 'cross references'],
  ['szSelect', 'selections'],
  ['szRange', 'selection ranges'],
  ['szCell', 'cells'],
  ['szCalc', 'formula definitions'],
];

const PROBLEM_TYPES: Record<string, string> = {
  ORPHANED_XREF_TARGET: 'a cross reference points to an element that does not exist',
  FIRST_FML_OPERAND_MISSING: 'the first operand of a formula step does not exist',
  SECOND_FML_OPERAND_MISSING: 'the second operand of a formula step does not exist',
};

export interface CheckedComponent {
  name: string;
  id: string;
  type: string;
  version: string;
  componentVersion: string;
  infoProvider: string;
  lastChangedBy: string;
  lastChangedAt: string;
}

export interface RepairElement {
  id: string;
  refId: string;
  problemType: string;
  table: string;
  definitionType: string;
  subDefinitionType: string;
  repairable: boolean;
  deleteOperation: boolean;
  subElement: boolean;
  exists: boolean;
}

export interface CheckResult {
  component: CheckedComponent;
  returnCode: string;
  subComponents: CheckedComponent[];
  tableSizes: Array<{ label: string; rows: number }>;
  missingElements: string[];
  repairElements: RepairElement[];
  messages: string[];
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)="([^"]*)"/g)) {
    out[m[1].replace(/^.*:/, '')] = m[2]
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }
  return out;
}

function component(a: Record<string, string>): CheckedComponent {
  return {
    name: a.name ?? '',
    id: a.id ?? '',
    type: a.compType ?? '',
    version: a.version ?? '',
    componentVersion: a.componentVersion ?? '',
    infoProvider: a.infoProvider ?? '',
    lastChangedBy: a.lastChangedBy ?? '',
    lastChangedAt: a.lastChangedAt ?? '',
  };
}

/** Parse the answer of the check service. Throws when it is not a check result. */
export function parseCheckResult(xml: string): CheckResult {
  const root = xml.match(/<(?:\w+:)?component\b[^>]*>/)?.[0];
  if (!root) throw new Error(`The check service answered without a component: ${xml.slice(0, 300)}`);
  const rootAttributes = attributes(root);
  const context = attributes(xml.match(/<(?:\w+:)?context\b[^>]*>/)?.[0] ?? '');

  const messagesBlock = xml.match(/<(?:\w+:)?messages\b[^>]*>([\s\S]*?)<\/(?:\w+:)?messages>/)?.[1] ?? '';
  const messages: string[] = [];
  for (const m of messagesBlock.matchAll(/<(?:\w+:)?\w+\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?\w+>)/g)) {
    const a = attributes(m[1]);
    const body = (m[2] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const textOf = a.text ?? a.message ?? a.msgtext ?? body;
    const kind = a.type ?? a.msgty ?? a.severity ?? '';
    const key = [a.msgid ?? a.id, a.msgno ?? a.number].filter(Boolean).join(' ');
    const line = [kind && `[${kind}]`, textOf, key && `(${key})`].filter(Boolean).join(' ');
    if (line) messages.push(line);
  }

  return {
    component: component(rootAttributes),
    returnCode: rootAttributes.returnCode ?? '',
    subComponents: [...xml.matchAll(/<(?:\w+:)?subComponent\b[^>]*>/g)].map((m) => component(attributes(m[0]))),
    tableSizes: TABLE_SIZES.map(([attribute, label]) => ({ label, rows: Number(context[attribute] ?? 0) })),
    missingElements: [...xml.matchAll(/<(?:\w+:)?missingElement\b[^>]*>/g)].map((m) => attributes(m[0]).id ?? '').filter(Boolean),
    repairElements: [...xml.matchAll(/<(?:\w+:)?repairElement\b[^>]*>/g)].map((m) => {
      const a = attributes(m[0]);
      return {
        id: a.id ?? '',
        refId: a.refId ?? '',
        problemType: a.problemType ?? '',
        table: a.tableName ?? '',
        definitionType: a.deftp ?? '',
        subDefinitionType: a.subdeftp ?? '',
        repairable: a.repairable === 'true',
        deleteOperation: a.deleteOp === 'true',
        subElement: a.subElement === 'true',
        exists: a.exists === 'true',
      };
    }),
    messages,
  };
}

const typeLabel = (c: CheckedComponent): string => COMPONENT_TYPES[c.type] ?? (c.type || 'component');

function changedAt(value: string): string {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : value;
}

export interface LinkedComponents {
  linked: boolean;
  /** False when the system does not offer the lookup. */
  known: boolean;
}

export function formatCheckResult(result: CheckResult, linked: LinkedComponents, backupTimestamp?: string): string {
  const c = result.component;
  const problems = result.missingElements.length + result.repairElements.length;
  const lines = [
    `Check of ${typeLabel(c)} ${c.name} (version ${c.version || '?'})${c.infoProvider ? ` on InfoProvider ${c.infoProvider}` : ''}: ` +
      (problems === 0 && result.returnCode === '0' ? 'no problems found.' : `${problems} problem(s), return code ${result.returnCode || '?'}.`),
    `Last changed ${changedAt(c.lastChangedAt) || '?'} by ${c.lastChangedBy || '?'}.${backupTimestamp ? ` A backup version exists, written ${changedAt(backupTimestamp)}.` : ''}`,
  ];
  if (result.subComponents.length > 0) {
    lines.push(`Reusable components it uses (${result.subComponents.length}): ${result.subComponents.map((s) => `${typeLabel(s)} ${s.name}`).join(', ')}`);
  }
  const sizes = result.tableSizes.filter((t) => t.rows > 0);
  if (sizes.length > 0) lines.push(`Stored definition: ${sizes.map((t) => `${t.rows} ${t.label}`).join(', ')}`);
  if (result.missingElements.length > 0) {
    lines.push('', `Missing elements (${result.missingElements.length}): referenced in the definition, but not stored.`, ...result.missingElements.map((id) => `- ${id}`));
  }
  if (result.repairElements.length > 0) {
    lines.push('', `Inconsistent entries (${result.repairElements.length}):`);
    for (const r of result.repairElements) {
      const what = PROBLEM_TYPES[r.problemType] ?? r.problemType;
      const detail = [
        r.table && `table ${r.table}`,
        r.refId && `refers to ${r.refId}`,
        r.definitionType && `type ${r.definitionType}${r.subDefinitionType ? `/${r.subDefinitionType}` : ''}`,
        r.repairable ? `repairable${r.deleteOperation ? ' by deleting the entry' : ''}` : 'not repairable automatically',
      ].filter(Boolean);
      lines.push(`- ${r.id}: ${what} (${detail.join(', ')})`);
    }
  }
  if (result.messages.length > 0) lines.push('', 'Messages:', ...result.messages.map((m) => `- ${m}`));
  if (linked.known) {
    lines.push(
      '',
      linked.linked
        ? `Linked components: yes. ${c.name} is linked with copies on other InfoProviders, and a change to it is carried over to them when they are synchronized.`
        : 'Linked components: none.',
    );
  }
  return lines.join('\n');
}

/** Whether a component has linked copies on other InfoProviders. */
export async function readLinkedComponents(client: BwClient, componentName: string): Promise<LinkedComponents> {
  try {
    const response = await client.rawGet(`/sap/bw/modeling/compreplication/repdeps/${bwSeg(componentName.toLowerCase())}?isuid=false`, { Accept: '*/*' });
    const value = response.headers['haslinkedcomps'];
    return { linked: value === 'true', known: value !== undefined };
  } catch {
    return { linked: false, known: false };
  }
}

/** The note a save carries when the saved component has linked copies, as the modeling tools ask before a change. */
export async function linkedComponentsNote(client: BwClient, componentName: string): Promise<string[]> {
  const { linked } = await readLinkedComponents(client, componentName);
  if (!linked) return [];
  return [
    `${componentName.toUpperCase()} is linked with copies on other InfoProviders. They do not follow this change by themselves: ` +
      'synchronize the linked components in the modeling tools to carry it over.',
  ];
}

export interface CheckQueryComponentArgs {
  component_name: string;
  version?: 'M' | 'A' | 'B';
  format?: 'text' | 'raw';
}

export async function bwCheckQueryComponent(client: BwClient, args: CheckQueryComponentArgs): Promise<string> {
  const name = args.component_name?.trim();
  if (!name) throw new Error('component_name is required.');
  const version = args.version ? `?objvers=${encodeURIComponent(args.version.toUpperCase())}` : '';
  let response;
  try {
    response = await client.rawGet(`/sap/bw/modeling/comp/checkrepair/${bwSeg(name.toLowerCase())}${version}`, { Accept: CHECK_ACCEPT });
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const said = raw.match(/<message\b[^>]*>([^<]+)<\/message>/)?.[1];
    if (!said) throw error;
    throw new Error(`The check of ${name.toUpperCase()} was refused: ${said}. The name must be that of a query, structure, filter, key figure or variable.`);
  }
  if (args.format === 'raw') return response.body;
  const result = parseCheckResult(response.body);
  if (!result.component.id) {
    return `${name.toUpperCase()} has no version ${(args.version ?? 'M').toUpperCase()}, so there is nothing to check.`;
  }
  return formatCheckResult(result, await readLinkedComponents(client, name), response.headers['backuptimestmp']);
}
