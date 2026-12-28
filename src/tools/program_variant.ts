import { inflateRawSync } from 'node:zlib';
import type { BwClient } from '../bw-client.js';
import { queryTable, sqlLiteral, SAP_LANGUAGE, type Row } from './metadata_sql.js';

/**
 * Reads the values stored in an ABAP report variant (SE38 selection variant).
 *
 * There is no ADT or BW REST resource for variant contents. VARID lists the variants and
 * VARI holds each one as a compressed ABAP data cluster: relid VA carries the values of the
 * selection-screen fields, relid VB the variant catalogue — which field is protected or
 * hidden and which takes its value from a selection variable at runtime. Both are read
 * through DataPreview and decoded here.
 *
 * Only the format verified on Unicode systems is decoded. Anything else — another codepage,
 * an uncompressed cluster, a tag this parser does not know — ends in VariantFormatError, so a
 * variant is reported as unreadable instead of being shown with wrong values.
 */

export class VariantFormatError extends Error {}

// ── Decompression ────────────────────────────────────────────────────────────

/** Marker of the compressed payload; the four bytes before it hold the unpacked length. */
const COMPRESSION_MAGIC = Buffer.from([0x12, 0x1f, 0x9d]);
/** UTF-16LE, little-endian integers — the only layout verified so far. */
const SUPPORTED_CODEPAGE = '4103';

export interface ClusterRecord {
  CLUSTR: string;
  CLUSTD: string;
}

/**
 * Join the records of one cluster and inflate them.
 *
 * A cluster longer than one CLUSTD field continues in the next record (SRTF2 counts up) with
 * no header of its own, so the used bytes of each record are concatenated in order. The
 * compressed stream does not start on a byte boundary: its first two bits give the number of
 * filler bits that follow, and only after those does a raw deflate stream begin.
 */
export function inflateCluster(records: ClusterRecord[]): Buffer {
  const parts = records.map((r) => {
    const bytes = Buffer.from(r.CLUSTD, 'hex');
    const used = Number(r.CLUSTR);
    return Number.isFinite(used) && used > 0 ? bytes.subarray(0, used) : bytes;
  });
  const buf = Buffer.concat(parts);
  if (buf.length < 24 || buf[0] !== 0xff) {
    throw new VariantFormatError('the cluster does not start with the expected header');
  }
  const codepage = buf.subarray(8, 12).toString('latin1');
  if (codepage !== SUPPORTED_CODEPAGE) {
    throw new VariantFormatError(`codepage ${codepage} is not supported (only ${SUPPORTED_CODEPAGE}, UTF-16LE)`);
  }
  const at = buf.indexOf(COMPRESSION_MAGIC);
  if (at < 4 || at > 32) throw new VariantFormatError('the cluster is not compressed in the known format');
  const expected = buf.readUInt32LE(at - 4);

  let bit = (at + COMPRESSION_MAGIC.length + 1) * 8;
  const readBit = (): number => {
    const v = (buf[bit >> 3] >> (bit & 7)) & 1;
    bit++;
    return v;
  };
  const fillers = readBit() | (readBit() << 1);
  bit += fillers;

  const byte = bit >> 3;
  const shift = bit & 7;
  const aligned = Buffer.alloc(buf.length - byte);
  for (let i = 0; i < aligned.length; i++) {
    aligned[i] = ((buf[byte + i] >> shift) | ((buf[byte + i + 1] ?? 0) << (8 - shift))) & 0xff;
  }
  let out: Buffer;
  try {
    out = inflateRawSync(aligned, { finishFlush: 2 /* Z_SYNC_FLUSH */ });
  } catch (err) {
    throw new VariantFormatError(`the compressed data could not be unpacked (${(err as Error).message})`);
  }
  if (out.length !== expected) {
    throw new VariantFormatError(`unpacked ${out.length} bytes where the header announces ${expected}`);
  }
  return out;
}

// ── Data cluster parsing ─────────────────────────────────────────────────────

/** One elementary component of a table row; fillers are alignment gaps without a value. */
export interface ClusterComponent {
  type: number;
  decimals: number;
  length: number;
  filler: boolean;
}

export interface ClusterObject {
  name: string;
  kind: 'field' | 'table';
  type: number;
  decimals: number;
  length: number;
  /** Elementary components of a structured row, in memory order. */
  components?: ClusterComponent[];
  /** A field's bytes. */
  value?: Buffer;
  /** A table's rows, each rowLength bytes. */
  rows?: Buffer[];
}

const TAG_FIELD = 0x01;
const TAG_TABLE = 0x03;
const TAG_END = 0x04;
const TAG_COMPONENT = 0xaa;
const TAG_STRUCT_BEGIN = 0xad;
const TAG_STRUCT_END = 0xae;
const TAG_FILLER = 0xaf;
const TAG_DATA = 0xbc;
const TAG_DATA_END = 0xbd;
const TAG_TABLE_HEAD = 0xbe;
const TAG_TABLE_END = 0xbf;

/** Object header: tag, type, decimals, length, four unused bytes, name length, 20 reserved bytes. */
const HEADER_LENGTH = 32;

/**
 * Parse an ABAP data cluster as EXPORT ... TO DATABASE writes it.
 *
 * Objects follow each other until the end tag. A field carries its bytes between a data tag
 * and a data-end tag; a table carries a row description (its elementary components and
 * alignment fillers), then a head with row length and row count, then the rows in data
 * blocks. Lengths are big-endian; values are in the system's own byte order.
 */
export function parseDataCluster(buf: Buffer): ClusterObject[] {
  let p = 0;
  const fail = (what: string): never => {
    throw new VariantFormatError(`${what} at offset ${p} of the unpacked cluster`);
  };
  const need = (n: number) => {
    if (p + n > buf.length) fail('unexpected end of data');
  };
  const u8 = (): number => {
    need(1);
    return buf[p++];
  };
  const be32 = (): number => {
    need(4);
    const v = buf.readUInt32BE(p);
    p += 4;
    return v;
  };

  const components = (): ClusterComponent[] => {
    const out: ClusterComponent[] = [];
    for (;;) {
      const tag = u8();
      if (tag === TAG_COMPONENT || tag === TAG_FILLER) {
        const type = u8();
        const decimals = u8();
        const length = be32();
        out.push({ type, decimals, length, filler: tag === TAG_FILLER });
      } else if (tag === TAG_STRUCT_BEGIN) {
        p += 6;
        out.push(...components());
      } else if (tag === TAG_STRUCT_END) {
        p += 6;
        return out;
      } else {
        p--;
        return fail(`unknown component tag 0x${tag.toString(16)}`);
      }
    }
  };

  const objects: ClusterObject[] = [];
  while (p < buf.length) {
    const tag = u8();
    if (tag === TAG_END) break;
    if (tag !== TAG_FIELD && tag !== TAG_TABLE) {
      p--;
      fail(`unknown object tag 0x${tag.toString(16)}`);
    }
    const start = p - 1;
    const type = u8();
    const decimals = u8();
    const length = be32();
    p = start + 11;
    const nameLength = u8();
    p = start + HEADER_LENGTH;
    need(nameLength * 2);
    const name = buf.subarray(p, p + nameLength * 2).toString('utf16le');
    p += nameLength * 2;

    const obj: ClusterObject = { name, kind: tag === TAG_TABLE ? 'table' : 'field', type, decimals, length };
    if (buf[p] === TAG_STRUCT_BEGIN) {
      p += 7;
      obj.components = components();
    }

    if (tag === TAG_TABLE) {
      if (u8() !== TAG_TABLE_HEAD) {
        p--;
        fail(`table ${name} has no row head`);
      }
      const rowLength = be32();
      const rowCount = be32();
      const blocks: Buffer[] = [];
      for (;;) {
        const t = u8();
        if (t === TAG_TABLE_END) break;
        if (t === TAG_DATA_END) continue;
        if (t !== TAG_DATA) {
          p--;
          fail(`unknown tag 0x${t.toString(16)} in table ${name}`);
        }
        const l = be32();
        need(l);
        blocks.push(buf.subarray(p, p + l));
        p += l;
      }
      const data = Buffer.concat(blocks);
      if (rowLength === 0 || data.length !== rowLength * rowCount) {
        fail(`table ${name} holds ${data.length} bytes for ${rowCount} rows of ${rowLength}`);
      }
      obj.rows = [];
      for (let i = 0; i < rowCount; i++) obj.rows.push(data.subarray(i * rowLength, (i + 1) * rowLength));
    } else {
      if (u8() !== TAG_DATA) {
        p--;
        fail(`field ${name} has no data block`);
      }
      const l = be32();
      need(l);
      obj.value = buf.subarray(p, p + l);
      p += l;
      if (u8() !== TAG_DATA_END) {
        p--;
        fail(`field ${name} is not closed`);
      }
    }
    objects.push(obj);
  }
  return objects;
}

// ── Values ───────────────────────────────────────────────────────────────────

/** ABAP type codes as the cluster stores them, with the letter SE38 and the DDIC use. */
const TYPE_LETTER: Record<number, string> = {
  0: 'C', 1: 'D', 2: 'P', 3: 'T', 4: 'X', 6: 'N', 7: 'F', 8: 'I', 9: 'b', 10: 's',
};

export function typeLetter(type: number): string {
  return TYPE_LETTER[type] ?? `#${type}`;
}

function decodePacked(bytes: Buffer, decimals: number): string {
  const hex = bytes.toString('hex');
  const sign = hex[hex.length - 1];
  const digits = hex.slice(0, -1);
  if (!/^[0-9]*$/.test(digits) || !/[a-f]/.test(sign)) {
    throw new VariantFormatError(`packed value ${hex} is not valid BCD`);
  }
  const negative = sign === 'b' || sign === 'd';
  let int = digits.slice(0, digits.length - decimals).replace(/^0+(?=\d)/, '') || '0';
  const frac = decimals > 0 ? digits.slice(digits.length - decimals) : '';
  if (negative && /[1-9]/.test(int + frac)) int = `-${int}`;
  return frac ? `${int}.${frac}` : int;
}

/** One elementary value as text; character-like values lose their trailing blanks. */
export function decodeValue(type: number, decimals: number, bytes: Buffer): string {
  switch (type) {
    case 0:
    case 1:
    case 3:
    case 6:
      return bytes.toString('utf16le').replace(/\s+$/, '');
    case 2:
      return decodePacked(bytes, decimals);
    case 4:
      return bytes.toString('hex').toUpperCase();
    case 7:
      return bytes.length === 8 ? String(bytes.readDoubleLE(0)) : bytes.toString('hex').toUpperCase();
    case 8:
      return bytes.length === 4 ? String(bytes.readInt32LE(0)) : bytes.toString('hex').toUpperCase();
    case 9:
      return String(bytes.readUInt8(0));
    case 10:
      return bytes.length === 2 ? String(bytes.readInt16LE(0)) : bytes.toString('hex').toUpperCase();
    default:
      throw new VariantFormatError(`ABAP type code ${type} is not decoded`);
  }
}

/** The values of one table row, one per non-filler component. */
export function decodeRow(components: ClusterComponent[], row: Buffer): string[] {
  const out: string[] = [];
  let offset = 0;
  for (const c of components) {
    const bytes = row.subarray(offset, offset + c.length);
    offset += c.length;
    if (!c.filler) out.push(decodeValue(c.type, c.decimals, bytes));
  }
  if (offset !== row.length) {
    throw new VariantFormatError(`row components cover ${offset} of ${row.length} bytes`);
  }
  return out;
}

// ── Variant model ────────────────────────────────────────────────────────────

export interface SelectionRow {
  sign: string;
  option: string;
  low: string;
  high: string;
}

export interface DynamicValue {
  /** RVARI-VTYPE: T = TVARVC variable, D = dynamic date calculation, others as stored. */
  kind: string;
  name: string;
  /** Short text of the date calculation function. */
  label?: string;
  /** Offsets of a date calculation (VARIVDAT), one per row. */
  offsets?: { sign: string; option: string; low: number; high: number }[];
  /** Current content of a TVARVC variable. */
  current?: SelectionRow[];
}

export interface VariantField {
  name: string;
  kind: 'parameter' | 'select-option';
  type: string;
  value?: string;
  rows?: SelectionRow[];
  protected?: boolean;
  hidden?: boolean;
  dynamic?: DynamicValue;
}

export interface ProgramVariant {
  program: string;
  variant: string;
  client?: string;
  description?: string;
  createdBy?: string;
  createdOn?: string;
  changedBy?: string;
  changedOn?: string;
  protected: boolean;
  fields: VariantField[];
  notes: string[];
}

const SELECT_OPTION_SHAPE = (o: ClusterObject): boolean => {
  const values = (o.components ?? []).filter((c) => !c.filler);
  return values.length === 4 && values[0].type === 0 && values[0].length === 2 && values[1].type === 0 && values[1].length === 4;
};

/** Fields of the catalogue structure RVARI, in their DDIC order. */
const RVARI_FIELDS = [
  'NAME', 'NUMB', 'KIND', 'OLEN', 'TYPE', 'DBFIELD', 'PROTECTED', 'DB', 'LENGTH',
  'VTYPE', 'VNAME', 'APPENDAGE', 'INVISIBLE', 'XFLAG1', 'XFLAG2',
];
const VARIVDAT_FIELDS = ['SELNAME', 'SIGN', 'OPTION', 'LOW', 'HIGH'];

function tableRows(obj: ClusterObject | undefined, fields: string[]): Row[] | undefined {
  if (!obj?.rows || !obj.components) return undefined;
  const values = obj.components.filter((c) => !c.filler);
  if (values.length !== fields.length) return undefined;
  return obj.rows.map((r) => {
    const cells = decodeRow(obj.components as ClusterComponent[], r);
    return Object.fromEntries(fields.map((f, i) => [f, cells[i]]));
  });
}

/** Values (relid VA) as fields; the catalogue (relid VB) is applied by applyCatalogue. */
export function fieldsFromValues(objects: ClusterObject[]): { fields: VariantField[]; notes: string[] } {
  const fields: VariantField[] = [];
  const notes: string[] = [];
  for (const o of objects) {
    if (o.kind === 'field') {
      fields.push({ name: o.name, kind: 'parameter', type: typeLetter(o.type), value: decodeValue(o.type, o.decimals, o.value as Buffer) });
    } else if (SELECT_OPTION_SHAPE(o)) {
      const lowType = (o.components as ClusterComponent[]).filter((c) => !c.filler)[2];
      const rows = (o.rows ?? []).map((r) => {
        const [sign, option, low, high] = decodeRow(o.components as ClusterComponent[], r);
        return { sign, option, low, high };
      });
      fields.push({ name: o.name, kind: 'select-option', type: typeLetter(lowType.type), rows });
    } else {
      notes.push(`${o.name}: a table that is not a select-option is stored in the variant and not shown.`);
    }
  }
  return { fields, notes };
}

/** Mark protected, hidden and dynamic fields from the catalogue; returns what it could not read. */
export function applyCatalogue(fields: VariantField[], objects: ClusterObject[]): string[] {
  const catalogue = tableRows(objects.find((o) => o.name === '%_VARI40C'), RVARI_FIELDS);
  if (!catalogue) return ['The variant catalogue is not in the known layout: protection and selection variables are not shown.'];
  const offsets = tableRows(objects.find((o) => o.name === '%_VARIVDAT'), VARIVDAT_FIELDS) ?? [];
  const byName = new Map(fields.map((f) => [f.name, f]));
  for (const entry of catalogue) {
    const field = byName.get(entry.NAME);
    if (!field) continue;
    if (entry.PROTECTED === 'X') field.protected = true;
    if (entry.INVISIBLE === 'X') field.hidden = true;
    if (entry.VTYPE && entry.VNAME) {
      field.dynamic = { kind: entry.VTYPE, name: entry.VNAME };
      // VARIVDAT keeps entries of fields that no longer use a date calculation; only a field
      // the catalogue marks as one takes its offsets from there.
      if (entry.VTYPE === 'D') {
        field.dynamic.offsets = offsets
          .filter((o) => o.SELNAME === entry.NAME)
          .map((o) => ({ sign: o.SIGN, option: o.OPTION, low: Number(o.LOW), high: Number(o.HIGH) }));
      }
    }
  }
  return [];
}

// ── Reading ──────────────────────────────────────────────────────────────────

const SYSTEM_VARIANT = /^(CUS|SAP)&/;

function clientClause(client: string | undefined): string {
  return client ? ` USING CLIENT '${client}'` : '';
}

async function variantHeads(client: BwClient, program: string, variant: string | undefined, sysClient: string | undefined): Promise<Row[]> {
  const where = `report = '${sqlLiteral(program)}'${variant ? ` AND variant = '${sqlLiteral(variant)}'` : ''}`;
  return queryTable(
    client,
    `SELECT variant, environmnt, protected, ename, edat, aename, aedat FROM varid${clientClause(sysClient)} WHERE ${where}`,
    1000,
  );
}

async function variantTexts(client: BwClient, program: string, variant: string | undefined, sysClient: string | undefined): Promise<Map<string, string>> {
  const where = `report = '${sqlLiteral(program)}'${variant ? ` AND variant = '${sqlLiteral(variant)}'` : ''}`;
  const rows = await queryTable(client, `SELECT langu, variant, vtext FROM varit${clientClause(sysClient)} WHERE ${where}`, 2000);
  const logon = SAP_LANGUAGE[(client.language ?? '').toUpperCase()];
  const preferred = [logon, 'E', 'D'].filter(Boolean);
  const texts = new Map<string, string>();
  const rank = (l: string) => {
    const i = preferred.indexOf(l);
    return i < 0 ? preferred.length : i;
  };
  const best = new Map<string, number>();
  for (const r of rows) {
    if (!r.VTEXT) continue;
    const k = rank(r.LANGU);
    if (!best.has(r.VARIANT) || k < (best.get(r.VARIANT) as number)) {
      best.set(r.VARIANT, k);
      texts.set(r.VARIANT, r.VTEXT);
    }
  }
  return texts;
}

function stamp(date: string | undefined): string | undefined {
  const d = (date ?? '').trim();
  if (!/^\d{8}$/.test(d) || /^0+$/.test(d)) return undefined;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

/** Look up the system variant in client 000 when the logon client has no such variant. */
async function locate(client: BwClient, program: string, variant: string): Promise<{ head?: Row; sysClient?: string }> {
  const [head] = await variantHeads(client, program, variant, undefined);
  if (head) return { head };
  if (!SYSTEM_VARIANT.test(variant)) return {};
  const [sys] = await variantHeads(client, program, variant, '000');
  return sys ? { head: sys, sysClient: '000' } : {};
}

async function enrichDynamic(client: BwClient, fields: VariantField[]): Promise<void> {
  const dates = [...new Set(fields.filter((f) => f.dynamic?.kind === 'D').map((f) => (f.dynamic as DynamicValue).name))];
  const vars = [...new Set(fields.filter((f) => f.dynamic?.kind === 'T').map((f) => (f.dynamic as DynamicValue).name))];
  const logon = SAP_LANGUAGE[(client.language ?? '').toUpperCase()] ?? 'E';

  const labels = new Map<string, string>();
  for (const fn of dates) {
    try {
      const rows = await queryTable(client, `SELECT spras, stext FROM tftit WHERE funcname = '${sqlLiteral(fn)}'`, 20);
      const row = rows.find((r) => r.SPRAS === logon) ?? rows.find((r) => r.SPRAS === 'E') ?? rows[0];
      if (row?.STEXT) labels.set(fn, row.STEXT);
    } catch {
      // The label is a convenience; the function name stands on its own.
    }
  }
  const current = new Map<string, SelectionRow[]>();
  for (const name of vars) {
    try {
      const rows = await queryTable(client, `SELECT type, numb, sign, opti, low, high FROM tvarvc WHERE name = '${sqlLiteral(name)}'`, 200);
      current.set(
        name,
        rows
          .sort((a, b) => Number(a.NUMB) - Number(b.NUMB))
          .map((r) => ({ sign: r.SIGN, option: r.OPTI, low: r.LOW, high: r.HIGH })),
      );
    } catch {
      // Without the current value the variable name is still shown.
    }
  }
  for (const f of fields) {
    if (!f.dynamic) continue;
    if (f.dynamic.kind === 'D' && labels.has(f.dynamic.name)) f.dynamic.label = labels.get(f.dynamic.name);
    if (f.dynamic.kind === 'T') f.dynamic.current = current.get(f.dynamic.name) ?? [];
  }
}

/**
 * Read one variant: its header from VARID and VARIT, its values from VARI.
 *
 * Returns undefined when the program has no variant of that name. Throws VariantFormatError
 * when the variant exists but its values are stored in a format this reader does not know.
 */
export async function readProgramVariant(client: BwClient, programIn: string, variantIn: string): Promise<ProgramVariant | undefined> {
  const program = programIn.trim().toUpperCase();
  const variant = variantIn.trim().toUpperCase();
  const { head, sysClient } = await locate(client, program, variant);
  if (!head) return undefined;

  const [texts, records] = await Promise.all([
    variantTexts(client, program, variant, sysClient),
    queryTable(
      client,
      `SELECT relid, srtf2, clustr, clustd FROM vari${clientClause(sysClient)} ` +
        `WHERE report = '${sqlLiteral(program)}' AND variant = '${sqlLiteral(variant)}' AND relid IN ('VA','VB')`,
      5000,
    ),
  ]);

  const part = (relid: string): ClusterRecord[] =>
    records.filter((r) => r.RELID === relid).sort((a, b) => Number(a.SRTF2) - Number(b.SRTF2)) as unknown as ClusterRecord[];
  const va = part('VA');
  if (va.length === 0) throw new VariantFormatError('VARI holds no values (relid VA) for this variant');

  const { fields, notes } = fieldsFromValues(parseDataCluster(inflateCluster(va)));
  const vb = part('VB');
  if (vb.length > 0) {
    try {
      notes.push(...applyCatalogue(fields, parseDataCluster(inflateCluster(vb))));
    } catch (err) {
      if (!(err instanceof VariantFormatError)) throw err;
      notes.push(`The variant catalogue could not be read (${err.message}): protection and selection variables are not shown.`);
    }
  }
  await enrichDynamic(client, fields);

  const order = (f: VariantField) => (f.kind === 'parameter' ? 0 : 1);
  fields.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));

  return {
    program,
    variant,
    client: sysClient,
    description: texts.get(variant),
    createdBy: head.ENAME || undefined,
    createdOn: stamp(head.EDAT),
    changedBy: head.AENAME || undefined,
    changedOn: stamp(head.AEDAT),
    protected: head.PROTECTED === 'X',
    fields,
    notes,
  };
}

// ── Rendering ────────────────────────────────────────────────────────────────

/** A parameter counts as set when it differs from the initial value of its type. */
function isInitial(f: VariantField): boolean {
  if (f.kind === 'select-option') return (f.rows ?? []).length === 0;
  const v = f.value ?? '';
  if (v === '') return true;
  if (f.type === 'X') return /^0*$/.test(v);
  if (['I', 'b', 's', 'P', 'F', 'N', 'D', 'T'].includes(f.type)) return /^-?[0.]*$/.test(v) && !/[1-9]/.test(v);
  return false;
}

export function renderSelectionRow(r: SelectionRow): string {
  const high = r.option === 'BT' || r.option === 'NB' ? ` … ${r.high}` : '';
  return `${r.sign} ${r.option} ${r.low}${high}`;
}

function renderDynamic(d: DynamicValue): string[] {
  if (d.kind === 'T') {
    const rows = d.current ?? [];
    const now = rows.length === 0
      ? 'the variable has no entry in TVARVC'
      : rows.length === 1 && !rows[0].option
        ? `currently ${rows[0].low}`
        : `currently ${rows.map(renderSelectionRow).join('; ')}`;
    return [`at runtime from TVARVC variable ${d.name} (${now})`];
  }
  if (d.kind === 'D') {
    const label = d.label ? ` "${d.label}"` : '';
    const offsets = (d.offsets ?? []).map((o) =>
      o.option === 'BT' || o.option === 'NB' ? `${o.sign} ${o.option} ${o.low}/${o.high}` : `${o.sign} ${o.option} ${o.low}`,
    );
    return [`at runtime from date calculation ${d.name}${label}${offsets.length ? `, offsets ${offsets.join('; ')}` : ''}`];
  }
  return [`at runtime from selection variable ${d.name} (type ${d.kind})`];
}

const MAX_ROWS_IN_TEXT = 50;

/** The value lines of a variant, for the variant reader and for a process chain step. */
export function renderVariantFields(pv: ProgramVariant, indent: string): string[] {
  const out: string[] = [];
  const shown = pv.fields.filter((f) => !isInitial(f) || f.dynamic);
  const width = Math.max(8, ...shown.map((f) => f.name.length));
  for (const f of shown) {
    const flags = [f.protected ? 'protected' : '', f.hidden ? 'hidden' : ''].filter(Boolean);
    const suffix = flags.length ? `  (${flags.join(', ')})` : '';
    const pad = f.name.padEnd(width);
    if (f.kind === 'parameter') {
      out.push(`${indent}${pad} = ${f.value || "''"}${suffix}`);
    } else {
      const rows = f.rows ?? [];
      const first = rows.slice(0, MAX_ROWS_IN_TEXT);
      if (first.length === 0) out.push(`${indent}${pad}   (no rows)${suffix}`);
      first.forEach((r, i) => out.push(`${indent}${i === 0 ? pad : ' '.repeat(width)}   ${renderSelectionRow(r)}${i === 0 ? suffix : ''}`));
      if (rows.length > first.length) {
        out.push(`${indent}${' '.repeat(width)}   … ${rows.length - first.length} more rows (${rows.length} in all; format "raw" lists every row)`);
      }
    }
    if (f.dynamic) {
      for (const line of renderDynamic(f.dynamic)) out.push(`${indent}${' '.repeat(width)}   → ${line}`);
    }
  }
  if (shown.length === 0) out.push(`${indent}(every field of the variant is empty)`);
  return out;
}

export function formatProgramVariant(pv: ProgramVariant): string {
  const out: string[] = [];
  out.push(`Program Variant: ${pv.variant}`);
  out.push(`Program:         ${pv.program}`);
  if (pv.description) out.push(`Description:     ${pv.description}`);
  if (pv.client) out.push(`Client:          ${pv.client} (system variant)`);
  const created = [pv.createdBy, pv.createdOn].filter(Boolean).join(', ');
  if (created) out.push(`Created:         ${created}`);
  const changed = [pv.changedBy, pv.changedOn].filter(Boolean).join(', ');
  if (changed) out.push(`Changed:         ${changed}`);
  if (pv.protected) out.push('Protected:       yes (only the author may change it)');

  out.push('');
  out.push('── Values ──');
  out.push(...renderVariantFields(pv, '  '));
  const empty = pv.fields.filter((f) => isInitial(f) && !f.dynamic).map((f) => f.name);
  if (empty.length > 0) out.push(`  Empty: ${empty.join(', ')}`);
  const dynamic = pv.fields.filter((f) => f.dynamic);
  if (dynamic.length > 0) {
    out.push('');
    out.push('The value stored for a field marked "→ at runtime" is replaced when the program runs.');
  }
  if (pv.notes.length > 0) {
    out.push('');
    for (const n of pv.notes) out.push(`NOTE: ${n}`);
  }
  return out.join('\n');
}

async function listVariants(client: BwClient, program: string): Promise<string> {
  const heads = await variantHeads(client, program, undefined, undefined);
  const texts = await variantTexts(client, program, undefined, undefined);
  const out: string[] = [];
  if (heads.length === 0) {
    out.push(`Program ${program} has no variants in this client.`);
  } else {
    out.push(`Variants of program ${program} (${heads.length}):`);
    heads.sort((a, b) => a.VARIANT.localeCompare(b.VARIANT));
    const width = Math.max(...heads.map((h) => h.VARIANT.length));
    for (const h of heads) {
      const by = h.AENAME || h.ENAME;
      const on = stamp(h.AEDAT) ?? stamp(h.EDAT);
      const meta = [by, on].filter(Boolean).join(', ');
      out.push(`  ${h.VARIANT.padEnd(width)}  ${texts.get(h.VARIANT) ?? ''}${meta ? `  [${meta}]` : ''}${h.PROTECTED === 'X' ? '  (protected)' : ''}`);
    }
  }
  try {
    const system = (await variantHeads(client, program, undefined, '000')).filter((h) => SYSTEM_VARIANT.test(h.VARIANT));
    if (system.length > 0) {
      out.push('');
      out.push(`System variants in client 000: ${system.map((h) => h.VARIANT).sort().join(', ')}`);
    }
  } catch {
    // System variants are an addition; the client's own list stands without them.
  }
  out.push('');
  out.push('Pass report_variant to read the values of one variant.');
  return out.join('\n');
}

/**
 * The reader behind the tool: the values of one variant, or the variants of a program when
 * no variant is named.
 */
export async function bwGetProgramVariant(
  client: BwClient,
  programIn: string,
  variantIn: string | undefined,
  format: 'text' | 'raw' = 'text',
): Promise<string> {
  const program = (programIn ?? '').trim().toUpperCase();
  if (!program) throw new Error('program is required.');
  const variant = (variantIn ?? '').trim().toUpperCase();
  if (!variant) return listVariants(client, program);

  let pv: ProgramVariant | undefined;
  try {
    pv = await readProgramVariant(client, program, variant);
  } catch (err) {
    if (err instanceof VariantFormatError) {
      return `Variant ${variant} of program ${program} exists, but its values cannot be read: ${err.message}. ` +
        'They are not shown rather than shown wrong; SE38 displays them.';
    }
    throw err;
  }
  if (!pv) {
    return `Program ${program} has no variant ${variant}` +
      `${SYSTEM_VARIANT.test(variant) ? ' (looked in this client and in client 000)' : ' in this client'}. ` +
      'Omit report_variant to list the variants of the program.';
  }
  return format === 'raw' ? JSON.stringify(pv, null, 2) : formatProgramVariant(pv);
}

/**
 * The value lines for an ABAP step of a process chain. Never throws: a variant that cannot
 * be read becomes one line saying so, and the chain is read without it.
 */
export async function programVariantLines(client: BwClient, program: string, variant: string, indent: string): Promise<string[]> {
  try {
    const pv = await readProgramVariant(client, program, variant);
    if (!pv) return [`${indent}(variant ${variant.toUpperCase()} not found for program ${program.toUpperCase()})`];
    return renderVariantFields(pv, indent);
  } catch (err) {
    const why = err instanceof VariantFormatError ? err.message : (err as Error).message;
    return [`${indent}(values not readable: ${why})`];
  }
}
