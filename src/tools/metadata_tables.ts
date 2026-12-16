import { BwClient, MEDIA_TYPES, bwSeg } from '../bw-client.js';
import { fetchDtpFilter, HELPER_PATH, type DtpFilter } from '../helper.js';
import {
  queryTable,
  sqlLiteral,
  inListBatches,
  toDisplayName,
  formatStamp,
  durationSeconds,
  SAP_LANGUAGE,
  pickText,
  type Row,
} from './metadata_sql.js';

// Re-exported because they were part of this module before the split, and both the
// offline tests and the other readers import them from here.
export { parseDataPreview, queryTable, inListBatches, formatStamp, durationSeconds } from './metadata_sql.js';
export type { Row } from './metadata_sql.js';
import {
  readPlanningFunction,
  readPlanningSequence,
  readPlanningProperties,
  readDataSlices,
} from './metadata_planning.js';
import { readChainLog } from './metadata_chainlog.js';
import { readAnalysisProcess } from './metadata_apd.js';
import { readInfoPackage } from './metadata_infopackage.js';
import { programVariantLines } from './program_variant.js';

/**
 * Read BW object definitions straight from their metadata tables, through the ADT
 * DataPreview service.
 *
 * This is the fallback for object types that the connected system does not publish as a
 * REST resource — on classic BW (7.5) that is transformations, DTPs, classic DSOs,
 * InfoCubes and MultiProviders. Read-only by nature: creating or changing these objects
 * needs the BW framework, not table access.
 *
 * Every statement in this module is fixed in code. Nothing is assembled from caller input
 * beyond the object name, which is escaped before use.
 */

// ── Load history (RSSTATMANPART / RSBKREQUEST) ──────────────────────────────

/**
 * RSSTATMANPART-STATUS, from domain RSSTATUS. The values are SAP icon codes, which say
 * nothing on their own — the raw code is kept alongside the text so a status this map
 * does not know is still visible rather than swallowed.
 */
const REQUEST_STATUS: Record<string, string> = {
  '@08@': 'green  (ended successfully)',
  '@09@': 'yellow (incomplete)',
  '@0A@': 'red    (incorrect processing)',
};

/**
 * RSSTATMANPART-UPDMODE, from domain RSUPDMODE. Deliberately separate from the DTP's own
 * UPDATE_MODES: RSBKDTP-UPDMODE is domain RSBKUPDMODE and has a different value set.
 */
const REQUEST_UPDATE_MODES: Record<string, string> = {
  C: 'Delta init',
  D: 'Delta',
  F: 'Full',
  I: 'Opening balance',
  R: 'Repeat',
};

/**
 * The load history of one data target, as the request management ("Manage") view shows it.
 *
 * RSSTATMANPART is the per-target request status and covers every load path — DTP as well
 * as InfoPackage — for InfoCubes, DataStore objects and InfoObject master data and texts
 * alike. RSBKREQUEST adds what only a DTP run knows (who started it, and how long it took)
 * and is joined on RSBKREQUEST-REQUEST = RSSTATMANPART-RNR; a request loaded by an
 * InfoPackage simply has no counterpart there and is reported without that detail.
 *
 * Best effort by default: a target whose history cannot be read yields no section rather
 * than failing the whole object read. `strict` is for the caller whose entire answer is
 * this section — there, silence would read as "never loaded" and the reason must surface.
 */
async function loadHistorySection(
  client: BwClient,
  dataTarget: string,
  limit = 10,
  strict = false,
): Promise<string[]> {
  const name = sqlLiteral(dataTarget.trim().toUpperCase());
  let requests: Row[];
  let total: Row[];
  try {
    // Sequential, not parallel: the second statement spends the CSRF token the first one
    // may already have rotated, and one avoidable retry per read is not worth the overlap.
    requests = await queryTable(
      client,
      `SELECT rnr, status, updmode, datum_anf, zeit_anf, anz_recs, insert_recs, ` +
        `source_dta, source_dta_type, stornoflag, archivflag FROM rsstatmanpart ` +
        `WHERE dta = '${name}' ORDER BY datum_anf DESCENDING, zeit_anf DESCENDING`,
      limit,
    );
    total = await queryTable(client, `SELECT count(*) AS cnt FROM rsstatmanpart WHERE dta = '${name}'`, 1);
  } catch (err) {
    if (strict) throw err;
    return [];
  }

  const out: string[] = [''];
  if (requests.length === 0) {
    out.push('── Load History ──');
    out.push('  no requests (never loaded, or the history has been deleted)');
    return out;
  }

  const count = Number(total[0]?.CNT ?? requests.length);
  const shown =
    count > requests.length
      ? `${requests.length} most recent of ${count} requests`
      : `${count} request${count === 1 ? '' : 's'}`;
  out.push(`── Load History (${shown}, newest first) ──`);

  // Only DTP requests appear here; an InfoPackage load has no RSBKREQUEST row.
  let runs = new Map<string, Row>();
  try {
    const rows = await queryTable(
      client,
      `SELECT request, uname, tstmp_start, tstmp_finish, linesread, linestransferred ` +
        `FROM rsbkrequest WHERE tgt = '${name}' ORDER BY requid DESCENDING`,
      Math.max(limit * 2, 20),
    );
    runs = new Map(rows.filter((r) => r.REQUEST).map((r) => [r.REQUEST, r]));
  } catch {
    // Enrichment is optional — the status rows above already carry the essentials.
  }

  for (const r of requests) {
    const status = REQUEST_STATUS[r.STATUS] ?? `unknown (${r.STATUS})`;
    const mode = REQUEST_UPDATE_MODES[r.UPDMODE] ?? r.UPDMODE ?? '';
    const flags = [
      r.STORNOFLAG === 'X' ? 'CANCELLED' : '',
      r.ARCHIVFLAG === 'X' ? 'archived' : '',
    ].filter(Boolean);
    out.push('');
    out.push(`  ${r.RNR}${flags.length ? `   [${flags.join(', ')}]` : ''}`);
    out.push(`      Status:   ${status}  [${r.STATUS}]`);
    out.push(`      Mode:     ${mode}${r.UPDMODE ? ` (${r.UPDMODE})` : ''}`);
    const run = runs.get(r.RNR);
    const started = formatStamp(r.DATUM_ANF, r.ZEIT_ANF);
    const by = run?.UNAME ? `  by ${run.UNAME}` : '';
    const took = run ? durationSeconds(run.TSTMP_START, run.TSTMP_FINISH) : '';
    out.push(`      Started:  ${started}${by}${took ? `  (${took})` : ''}`);
    out.push(`      Records:  ${r.ANZ_RECS ?? '?'} transferred / ${r.INSERT_RECS ?? '?'} added`);
    if (r.SOURCE_DTA) {
      // A DataSource source is stored as name plus logical system, padded apart; and the
      // status table spells that type DTASRC where every other table says RSDS.
      const src = r.SOURCE_DTA.replace(/\s+/g, ' ').trim();
      const srcType = r.SOURCE_DTA_TYPE === 'DTASRC' ? 'RSDS' : r.SOURCE_DTA_TYPE || '';
      out.push(`      Source:   ${srcType} ${src}`.trimEnd());
    }
  }
  return out;
}

// ── Transformation (TRFN) ───────────────────────────────────────────────────

/**
 * All fields of the transformation target.
 *
 * Needed because target fields that receive nothing have no rule at all in the tables —
 * the REST API synthesises a "no update" entry for them from the target structure, and
 * without this the field list would silently omit them. Best effort: a target whose
 * structure cannot be read simply yields no extra entries rather than failing the read.
 */
async function targetFieldNames(client: BwClient, type: string, name: string): Promise<string[]> {
  const t = type.trim().toUpperCase();
  try {
    if (t === 'ADSO') {
      const { body } = await client.get(
        `/sap/bw/modeling/adso/${bwSeg(name.trim())}/m`,
        MEDIA_TYPES['adso'],
      );
      return [...body.matchAll(/<element\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1]);
    }
    if (t === 'ODSO') {
      const rows = await queryTable(
        client,
        `SELECT iobjnm FROM rsdodsoiobj WHERE odsobject = '${sqlLiteral(name.trim().toUpperCase())}' ` +
          `AND objvers = 'A'`,
        2000,
      );
      return rows.map((r) => r.IOBJNM).filter(Boolean);
    }
    if (t === 'CUBE') {
      const rows = await queryTable(
        client,
        `SELECT iobjnm FROM rsdcubeiobj WHERE infocube = '${sqlLiteral(name.trim().toUpperCase())}' ` +
          `AND objvers = 'A'`,
        2000,
      );
      return rows.map((r) => r.IOBJNM).filter(Boolean);
    }
  } catch {
    // Target structure is an enrichment, never a reason to fail the transformation read.
  }
  return [];
}

/**
 * Whether ABAP source holds more than the editor's template: comment lines and the
 * "insert your code here" placeholder alone are what an untouched global part contains.
 */
function hasStatements(code: string): boolean {
  return code
    .split('\n')
    .map((l) => l.trim())
    .some((l) => l && !l.startsWith('*') && !l.startsWith('"') && !/insert your code here/i.test(l));
}

async function readTransformation(client: BwClient, tranId: string): Promise<string> {
  const id = sqlLiteral(tranId.toUpperCase());
  const scope = `tranid = '${id}' AND objvers = 'A'`;

  const [header] = await queryTable(client, `SELECT * FROM rstran WHERE ${scope}`, 1);
  if (!header) {
    return `Transformation ${tranId} not found (no active version in RSTRAN).`;
  }

  const [texts, rules, steps, fields, constants, routines] = await Promise.all([
    queryTable(client, `SELECT langu, txtlg FROM rstrant WHERE ${scope}`, 20),
    queryTable(client, `SELECT ruleid, seqnr, groupid, ruletype, aggr FROM rstranrule WHERE ${scope}`, 500),
    queryTable(client, `SELECT ruleid, stepid, steptype FROM rstranrulestep WHERE ${scope}`, 500),
    queryTable(
      client,
      `SELECT segid, ruleid, stepid, paramtype, fieldnm, fieldtype, keyflag, ruleposit ` +
        `FROM rstranfield WHERE ${scope}`,
      2000,
    ),
    queryTable(client, `SELECT ruleid, stepid, value FROM rstranstepcnst WHERE ${scope}`, 200),
    // No CODE column here: BW/4HANA carries the source inline, BW 7.5 does not. Both keep
    // it in RSAABAP under CODEID, so that is the one path that works on either release.
    queryTable(client, `SELECT ruleid, stepid, kind, codeid FROM rstransteprout WHERE ${scope}`, 100),
  ]);

  // RSTRAN carries the code IDs of the start/end/expert routines directly. Relying on those
  // rather than on RSTRANSTEPROUT.KIND matters: the KIND values differ between releases.
  const codeIds = [
    ...new Set(
      [
        header.GLBCODE,
        header.GLBCODE2,
        header.STARTROUTINE,
        header.ENDROUTINE,
        header.EXPERT,
        ...routines.map((r) => r.CODEID),
      ].filter(
        Boolean,
      ),
    ),
  ];
  const sources = await Promise.all(
    codeIds.map((codeId) =>
      queryTable(
        client,
        `SELECT line_no, line FROM rsaabap WHERE codeid = '${sqlLiteral(codeId)}' ` +
          `AND objvers = 'A' ORDER BY line_no ASCENDING`,
        5000,
      ).then((lines) => [codeId, lines.map((l) => l.LINE).join('\n')] as const),
    ),
  );
  const codeOf = new Map(sources);

  /**
   * Fields belonging to one rule, by side: PARAMTYPE 0 is inbound, 1 is outbound.
   * RSTRANSTEPMAP would give the same answer via segment/position pairs, but only for
   * rules whose ports it records — a start routine, for instance, lists its 14 inbound
   * fields here and nothing there.
   */
  const fieldsOf = (ruleId: string, paramType: string): string[] =>
    fields
      .filter((f) => f.RULEID === ruleId && f.PARAMTYPE === paramType && f.FIELDNM)
      .sort((a, b) => Number(a.RULEPOSIT) - Number(b.RULEPOSIT))
      .map((f) => toDisplayName(f.FIELDNM));

  const out: string[] = [];
  out.push(`Transformation: ${header.TRANID}`);
  out.push(`Source: metadata tables (read-only — this system publishes no REST resource for TRFN)`);
  out.push(`Status: ${header.OBJSTAT === 'ACT' ? 'active' : header.OBJSTAT || '?'}`);
  const text = pickText(texts, client);
  if (text) out.push(`Description: ${text}`);
  out.push(`ABAP Program: ${header.TRANPROG || '(none)'}`);
  out.push(`Source: ${header.SOURCETYPE} ${header.SOURCENAME}`);
  out.push(`Target: ${header.TARGETTYPE} ${header.TARGETNAME}`);
  if (header.IS_SHADOW === 'X') out.push('NOTE: this is a shadow transformation.');

  // ── Routines ──
  out.push('');
  out.push('── Routines ──');
  // The global declarations come first: a routine that buffers a lookup across data packages
  // keeps the buffer here, and its table kind and key decide how the lookup behaves.
  const globals: [string, string][] = [
    ['globalPart', header.GLBCODE],
    ['globalPart2', header.GLBCODE2],
  ];
  for (const [label, codeId] of globals) {
    const code = codeId ? codeOf.get(codeId) ?? '' : '';
    if (!hasStatements(code)) {
      out.push(`  ${label}: (none)`);
      continue;
    }
    out.push(`  ${label}: (code id ${codeId})`);
    out.push(indent(code));
  }
  const named: [string, string][] = [
    ['startRoutine', header.STARTROUTINE],
    ['endRoutine', header.ENDROUTINE],
    ['expertRoutine', header.EXPERT],
  ];
  for (const [label, codeId] of named) {
    if (!codeId) {
      out.push(`  ${label}: (none)`);
      continue;
    }
    out.push(`  ${label}: (code id ${codeId})`);
    out.push(indent(codeOf.get(codeId) ?? '(no source lines found in RSAABAP)'));
  }
  // Anything else with source attached: field routines, formulas, and whatever a given
  // release calls them — the header only covers start/end/expert.
  const headerIds = new Set([header.STARTROUTINE, header.ENDROUTINE, header.EXPERT].filter(Boolean));
  for (const r of routines) {
    if (headerIds.has(r.CODEID)) continue;
    const code = codeOf.get(r.CODEID);
    if (!code?.trim()) continue;
    out.push(`  ${r.KIND || 'routine'} (rule ${r.RULEID}, step ${r.STEPID}, code id ${r.CODEID}):`);
    out.push(indent(code));
  }

  // ── Field mappings ──
  out.push('');
  out.push('── Field Mappings ──');
  const stepTypeOf = new Map(steps.map((s) => [s.RULEID, s.STEPTYPE]));
  const constantOf = new Map(constants.map((c) => [c.RULEID, c.VALUE]));
  const sorted = [...rules].sort((a, b) => Number(a.SEQNR) - Number(b.SEQNR));
  const mappedTargets = new Set<string>();
  for (const rule of sorted) {
    const sources = fieldsOf(rule.RULEID, '0');
    const targets = fieldsOf(rule.RULEID, '1');
    targets.forEach((t) => mappedTargets.add(t));
    const type = rule.RULETYPE || stepTypeOf.get(rule.RULEID) || '?';
    const constant = constantOf.get(rule.RULEID);
    const label = constant !== undefined ? `${type} = "${constant}"` : type;
    const aggr = rule.AGGR?.trim();
    out.push(
      `  [${label}]  ${sources.length ? sources.join(', ') : '(none)'}  →  ` +
        `${targets.length ? targets.join(', ') : '(none)'}${aggr ? `  {AGGREGATION: ${aggr}}` : ''}`,
    );
  }

  const allTargets = await targetFieldNames(client, header.TARGETTYPE, header.TARGETNAME);
  const notUpdated = allTargets.map(toDisplayName).filter((f) => !mappedTargets.has(f));
  for (const field of notUpdated) {
    out.push(`  [NOUPDATE]  (none)  →  ${field}`);
  }

  // ── Field lists ──
  for (const [label, paramType] of [['Source Fields', '0'], ['Target Fields', '1']] as const) {
    const seen = new Map<string, Row>();
    for (const f of fields) {
      if (f.PARAMTYPE !== paramType || !f.FIELDNM) continue;
      if (!seen.has(f.FIELDNM)) seen.set(f.FIELDNM, f);
    }
    const all = [...seen.values()];
    const keys = all.filter((f) => f.KEYFLAG === 'X').map((f) => toDisplayName(f.FIELDNM));
    const values = all.filter((f) => f.KEYFLAG !== 'X').map((f) => toDisplayName(f.FIELDNM));
    const extra = paramType === '1' ? notUpdated : [];
    out.push('');
    out.push(`── ${label} (${all.length + extra.length}) ──`);
    if (keys.length) out.push(`  Key fields (${keys.length}): ${keys.join(', ')}`);
    if (values.length) out.push(`  Value fields (${values.length}): ${values.join(', ')}`);
    if (extra.length) out.push(`  Not updated (${extra.length}): ${extra.join(', ')}`);
  }

  return out.join('\n');
}

function indent(code: string): string {
  return code
    .split('\n')
    .map((line) => `      ${line}`)
    .join('\n');
}

// ── DTP (DTPA) ──────────────────────────────────────────────────────────────

const UPDATE_MODES: Record<string, string> = {
  D: 'Delta',
  F: 'Full',
  I: 'Init',
  N: 'Init without data transfer',
};

const ERROR_HANDLING: Record<string, string> = {
  '0': 'no update, no reporting',
  '1': 'update valid records, no reporting',
  '2': 'update valid records, reporting possible',
  _: 'deactivated',
};

/**
 * The TLOGO type of one end of a DTP path, as RSTRAN spells it. RSBKDTP carries both its own
 * token (SRCTP/TGTTP) and the TLOGO (SRCTLOGO/TGTTLOGO); only the latter is comparable to
 * RSTRAN. Falling back to the former is a last resort, so it is capped at the width of
 * RSTRAN's CHAR(4) type columns — an over-long literal terminates the DataPreview service.
 */
function tlogoOf(tlogo: string | undefined, fallback: string | undefined): string {
  return (tlogo || '').trim() || (fallback || '').trim().slice(0, 4);
}

async function readDtp(client: BwClient, dtpName: string): Promise<string> {
  const name = sqlLiteral(dtpName.trim().toUpperCase());
  const scope = `dtp = '${name}' AND objvers = 'A'`;

  // Two narrow reads rather than one wide one: SELECT * does not return every column, and
  // a long column list runs into the statement length limit of the DataPreview service.
  const [[path], [settings]] = await Promise.all([
    queryTable(
      client,
      `SELECT dtp, src, srctp, srctlogo, tgt, tgttp, tgttlogo, activfl FROM rsbkdtp WHERE ${scope}`,
      1,
    ),
    queryTable(
      client,
      `SELECT updmode, processmode, errorhandling, noaggr, number_at_err, autoqualok, ` +
        `tstpnm, timestmp FROM rsbkdtp WHERE ${scope}`,
      1,
    ),
  ]);
  if (!path) return `DTP ${dtpName} not found (no active version in RSBKDTP).`;
  const header: Row = { ...path, ...(settings ?? {}) };

  const texts = await queryTable(client, `SELECT langu, txtlg FROM rsbkdtpt WHERE ${scope}`, 20);

  /**
   * The DTP stores its path (source and target), not the transformation — BW resolves that
   * at runtime from the objects on both ends. Deriving it the same way keeps the output
   * comparable to the REST tool, which shows it under "overview".
   *
   * The comparison runs on RSBKDTP's TLOGO columns, not on SRCTP/TGTTP. Those two are the
   * DTP's own CHAR(6) vocabulary (a DataSource is `DTASRC` there) while RSTRAN types are
   * TLOGO in CHAR(4) (`RSDS`). Comparing the former against the latter both misses every
   * DataSource-fed DTP and, because the literal is longer than the column, terminates the
   * DataPreview service with a truncation dump rather than returning no rows.
   */
  const transformations = await queryTable(
    client,
    `SELECT tranid, sourcetype, sourcename, targettype, targetname FROM rstran ` +
      `WHERE objvers = 'A' AND sourcetype = '${sqlLiteral(tlogoOf(header.SRCTLOGO, header.SRCTP))}' ` +
      `AND sourcename = '${sqlLiteral(header.SRC)}' ` +
      `AND targettype = '${sqlLiteral(tlogoOf(header.TGTTLOGO, header.TGTTP))}' ` +
      `AND targetname = '${sqlLiteral(header.TGT)}'`,
    10,
  );

  const out: string[] = [];
  out.push(`DTP: ${header.DTP}`);
  out.push('Source: metadata tables (read-only — this system publishes no REST resource for DTPA)');
  out.push(`Status: ${header.ACTIVFL === 'X' ? 'active' : 'inactive'}`);
  // RSBKDTPT is frequently empty — the REST API then derives the description from the
  // path, and so does this.
  const text = pickText(texts, client) || `${header.SRC} -> ${header.TGT}`;
  out.push(`Description: ${text}`);
  out.push('');
  out.push(`Source: ${header.SRCTLOGO || header.SRCTP} ${header.SRC}`);
  out.push(`Target: ${header.TGTTLOGO || header.TGTTP} ${header.TGT}`);
  if (transformations.length === 1) {
    out.push(`Transformation: ${transformations[0].TRANID}`);
  } else if (transformations.length > 1) {
    out.push(`Transformations (${transformations.length}): ${transformations.map((t) => t.TRANID).join(', ')}`);
  } else {
    out.push('Transformation: (none found for this source/target pair)');
  }

  out.push('');
  out.push('── Extraction Settings ──');
  out.push(`  Mode:            ${UPDATE_MODES[header.UPDMODE] ?? header.UPDMODE} (${header.UPDMODE})`);
  if (header.DELTAONLYONCE === 'X') out.push('  Delta:           only once');
  if (header.INITSIMU === 'X') out.push('  Init:            simulation (without data transfer)');
  out.push(`  Processing:      mode ${header.PROCESSMODE}`);
  out.push(
    `  Error handling:  ${ERROR_HANDLING[header.ERRORHANDLING] ?? header.ERRORHANDLING}` +
      `  (max ${header.NUMBER_AT_ERR} errors per package)`,
  );
  out.push(`  Aggregation:     ${header.NOAGGR === 'X' ? 'no aggregation' : 'aggregated'}`);
  out.push(`  Auto quality OK: ${header.AUTOQUALOK === 'X' ? 'yes' : 'no'}`);
  if (header.AUTORESTART === 'X') out.push('  Auto restart:    yes');

  out.push('');
  out.push(`Last changed: ${header.TIMESTMP} by ${header.TSTPNM}`);

  out.push('');
  const filter = await fetchDtpFilter(client, dtpName);
  if (filter.kind === 'ok') {
    out.push(...renderDtpFilter(filter.filter));
  } else {
    if (filter.kind === 'failed') {
      // Installed and did not answer is a different situation from not installed, and the
      // note below would otherwise describe it wrongly.
      out.push(`The helper endpoint ${HELPER_PATH} is installed but did not answer for this`);
      out.push(`object: ${filter.reason}`);
      out.push('');
    }
    out.push('NOTE: filter selections, filter routines, the semantic group and the package sizes of');
    out.push('the definition are NOT readable this way. They are stored as a serialised ABAP object');
    out.push('in RSBKCMD-TPL_INSTANCE, not in relational columns — every RSBK selection table');
    out.push('(RSBKSELECT, RSBKDATAPAKSEL, RSSELDTP) is request scope, i.e. runtime, and shows what a');
    out.push('past load ran with rather than the definition. Reading them needs ABAP deserialisation:');
    out.push('use the SAP GUI, the REST endpoint on a system that publishes one, or install the');
    out.push('optional helper endpoint described in bw75/README.md.');
  }

  return out.join('\n');
}

/**
 * The filter as the helper endpoint reports it.
 *
 * Two things are worth keeping apart here and are easy to confuse: a selection with a fixed
 * value, and a field whose value a routine computes at run time. Only the second explains why
 * a load selected what it selected, which is the whole reason this section exists — a
 * request's selection values show the result, never the rule that produced them.
 */
function renderDtpFilter(f: DtpFilter): string[] {
  const out: string[] = ['── Filter ──'];

  if (!f.selections.length && !f.dynamic.length) {
    out.push('  no filter set');
  }
  for (const s of f.selections) {
    const range = s.high ? `${s.low} .. ${s.high}` : s.low;
    out.push(`  ${s.field.padEnd(22)} ${s.sign} ${s.option} ${range}`);
  }
  for (const d of f.dynamic) {
    const by = d.sel_routine
      ? `routine "${d.sel_routine}"`
      : d.bex_variable
        ? `BEx variable ${d.bex_variable}`
        : `selection type ${d.sel_type}`;
    out.push(`  ${d.field.padEnd(22)} filled at run time by ${by}`);
  }

  for (const r of f.routines) {
    out.push('');
    // The entry without a field carries the declaration part shared by the routine.
    const scope = r.field ? `field ${r.field}` : 'declaration part';
    out.push(`  Routine "${r.sel_routine}" — ${scope}, code id ${r.codeid}, ${r.line_count} lines:`);
    for (const line of r.source.split('\n')) out.push(`    ${line}`);
  }

  out.push('');
  out.push(`  Package size:   min ${f.min_size}, max ${f.max_size}`);
  out.push(`  Semantic group: ${f.semantic_groups.length ? JSON.stringify(f.semantic_groups) : 'none'}`);
  out.push('');
  out.push(`Filter source: helper endpoint ${HELPER_PATH} (the metadata tables cannot answer this)`);

  return out;
}

// ── Classic DSO (ODSO) ──────────────────────────────────────────────────────

/** RSDODSO-ODSOTYPE. Blank is the classic standard DSO with active table and change log. */
const ODSO_TYPES: Record<string, string> = {
  '': 'Standard DataStore Object',
  W: 'Write-optimised DataStore Object',
  T: 'DataStore Object for direct update',
};

/**
 * The load history of an aDSO.
 *
 * Only the history, unlike the classic providers below: every release that has aDSOs also
 * publishes the `adso` REST resource, so the structure is read with bw_get_adso and there is
 * nothing here to duplicate. What is missing on a classic release is the request management
 * view — the BW/4HANA manage API behind bw_list_requests does not exist there, and that tool
 * is therefore not offered. This is the route to load status for an aDSO on such a system.
 *
 * Strict, because the history is the entire answer here: silence would read as "never
 * loaded" when in truth the table could not be read.
 */
async function readAdso(client: BwClient, adsoName: string): Promise<string> {
  const name = adsoName.trim().toUpperCase();
  const out = [
    `aDSO: ${name}`,
    '',
    'Structure, settings and field list: bw_get_adso — the REST resource exists on every release.',
    // Without this an aDSO read on BW/4HANA reports "no requests" for a provider that has
    // hundreds: RSSTATMANPART is the classic request store and stays empty there (verified —
    // 0 rows against 15k in RSPMREQUEST), and an empty section would read as "never loaded".
    'The history below is RSSTATMANPART, the request store of classic releases. On BW/4HANA it',
    'is empty by design — requests live in RSPMREQUEST there and are read with bw_list_requests.',
  ];
  const section = await loadHistorySection(client, name, 10, true);
  return [...out, ...section].join('\n');
}

// ── InfoObject details ──────────────────────────────────────────────────────

interface IobjDetail {
  /** RSDIOBJ-IOBJTP: CHA, KYF, TIM, UNI or DPA. */
  kind: string;
  /** "CHAR 5", "NUMC 6", "CURR", "QUAN" — a key figure's length lives in its domain, not here. */
  dataType: string;
  text: string;
}

const IOBJ_KINDS: Record<string, string> = {
  CHA: 'characteristic',
  KYF: 'key figure',
  TIM: 'time characteristic',
  UNI: 'unit',
  DPA: 'technical (package)',
};

/**
 * Kind, data type and text of each InfoObject a provider uses, in a handful of statements
 * for the whole list rather than one call per InfoObject. Texts come in the logon language,
 * English, or whatever exists — in that order.
 *
 * A characteristic's data type sits on its basic characteristic (RSDCHABAS), which is the
 * characteristic itself unless it references another. Best effort throughout: a detail that
 * cannot be read stays empty and the field list is still complete.
 */
export async function infoObjectDetails(client: BwClient, names: string[]): Promise<Map<string, IobjDetail>> {
  const details = new Map<string, IobjDetail>();
  const unique = [...new Set(names.map((n) => n.trim().toUpperCase()).filter(Boolean))];
  if (unique.length === 0) return details;
  for (const n of unique) details.set(n, { kind: '', dataType: '', text: '' });

  const run = async (build: (batch: string) => string, each: (r: Row) => void) => {
    for (const batch of inListBatches(unique, 150)) {
      try {
        for (const r of await queryTable(client, build(batch), 1000)) each(r);
      } catch {
        // An enrichment; the InfoObject names are listed regardless.
      }
    }
  };

  await run(
    (b) => `SELECT iobjnm, iobjtp FROM rsdiobj WHERE objvers = 'A' AND iobjnm IN (${b})`,
    (r) => { const d = details.get(r.IOBJNM); if (d) d.kind = r.IOBJTP; },
  );

  const basicOf = new Map<string, string>();
  await run(
    (b) => `SELECT chanm, chabasnm FROM rsdcha WHERE objvers = 'A' AND chanm IN (${b})`,
    (r) => basicOf.set(r.CHANM, r.CHABASNM || r.CHANM),
  );
  // Time characteristics and the data package characteristics have no RSDCHA entry; their
  // basic characteristic is themselves.
  for (const n of unique) {
    const kind = details.get(n)!.kind;
    if (!basicOf.has(n) && kind !== 'KYF') basicOf.set(n, n);
  }
  const basics = [...new Set(basicOf.values())];
  const basicType = new Map<string, string>();
  for (const batch of inListBatches(basics, 150)) {
    try {
      const rows = await queryTable(
        client,
        `SELECT chabasnm, datatp, intlen FROM rsdchabas WHERE objvers = 'A' AND chabasnm IN (${batch})`,
        1000,
      );
      for (const r of rows) basicType.set(r.CHABASNM, `${r.DATATP} ${Number(r.INTLEN)}`);
    } catch {
      // As above.
    }
  }
  for (const [cha, basic] of basicOf) {
    const d = details.get(cha);
    const t = basicType.get(basic);
    if (d && t) d.dataType = t;
  }

  await run(
    (b) => `SELECT kyfnm, datatp FROM rsdkyf WHERE objvers = 'A' AND kyfnm IN (${b})`,
    (r) => { const d = details.get(r.KYFNM); if (d) d.dataType = r.DATATP; },
  );

  const logon = SAP_LANGUAGE[(client.language ?? '').toUpperCase()];
  const rank = (langu: string) => (langu === logon ? 0 : langu === 'E' ? 1 : 2);
  const bestRank = new Map<string, number>();
  await run(
    (b) => `SELECT iobjnm, langu, txtsh, txtlg FROM rsdiobjt WHERE objvers = 'A' AND iobjnm IN (${b})`,
    (r) => {
      const text = (r.TXTLG || r.TXTSH || '').trim();
      const d = details.get(r.IOBJNM);
      if (!d || !text) return;
      const k = rank(r.LANGU);
      if (k < (bestRank.get(r.IOBJNM) ?? 9)) {
        bestRank.set(r.IOBJNM, k);
        d.text = text;
      }
    },
  );
  return details;
}

/** One InfoObject as a table row: name, kind, data type, text, plus optional trailing columns. */
function iobjRow(name: string, d: IobjDetail | undefined, extra = ''): string {
  return (
    `  ${toDisplayName(name).padEnd(12)} ${(IOBJ_KINDS[d?.kind ?? ''] ?? d?.kind ?? '').padEnd(20)} ` +
    `${(d?.dataType ?? '').padEnd(9)} ${d?.text ?? ''}${extra}`
  );
}

// ── Provider type lookup ────────────────────────────────────────────────────

/**
 * Where each provider type keeps its active definitions. A table missing on a release (the
 * aDSO and CompositeProvider tables before 7.4) fails its lookup, which then finds nothing.
 */
const PROVIDER_TABLES: { table: string; key: string; typeOf: (row: Row) => string; extra?: string }[] = [
  { table: 'rsdcube', key: 'infocube', extra: ', cubetype', typeOf: (r) => (r.CUBETYPE === 'M' ? 'MPRO' : 'CUBE') },
  { table: 'rsdodso', key: 'odsobject', typeOf: () => 'ODSO' },
  { table: 'rsoadso', key: 'adsonm', typeOf: () => 'ADSO' },
  { table: 'rsohcpr', key: 'hcprnm', typeOf: () => 'HCPR' },
  { table: 'rsdiobj', key: 'iobjnm', typeOf: () => 'IOBJ' },
];

/**
 * The TLOGO of each provider name, from whichever definition table holds it actively.
 *
 * A MultiProvider records its parts by name alone, and the name says nothing about the type:
 * reading a DSO part as an InfoCube answers "not found". Unresolved names are absent.
 */
export async function providerTypes(client: BwClient, names: string[]): Promise<Map<string, string>> {
  const types = new Map<string, string>();
  const unique = [...new Set(names.map((n) => n.trim().toUpperCase()).filter(Boolean))];
  for (const { table, key, extra, typeOf } of PROVIDER_TABLES) {
    const open = unique.filter((n) => !types.has(n));
    if (open.length === 0) break;
    for (const batch of inListBatches(open, 150)) {
      try {
        const rows = await queryTable(
          client,
          `SELECT ${key}${extra ?? ''} FROM ${table} WHERE objvers = 'A' AND ${key} IN (${batch})`,
          500,
        );
        for (const r of rows) types.set(r[key.toUpperCase()], typeOf(r));
      } catch {
        // The table does not exist on this release; the names stay open for the next one.
      }
    }
  }
  return types;
}

/** What to say when a provider is not where it was looked for, but exists as another type. */
async function otherTypeHint(client: BwClient, name: string, askedAs: string[]): Promise<string> {
  const found = (await providerTypes(client, [name])).get(name.trim().toUpperCase());
  if (!found || askedAs.includes(found)) return '';
  const how =
    found === 'ADSO' ? 'bw_get_adso (structure) or object_type="ADSO" (load history)' :
    found === 'HCPR' ? 'bw_get_composite_provider' :
    found === 'IOBJ' ? 'bw_get_infoobject' :
    `object_type="${found}"`;
  return ` ${name.trim().toUpperCase()} exists as ${found} — read it with ${how}.`;
}

async function readOdso(client: BwClient, odsoName: string): Promise<string> {
  const name = sqlLiteral(odsoName.trim().toUpperCase());
  const scope = `odsobject = '${name}' AND objvers = 'A'`;

  // Split into narrow reads: the DataPreview service caps statement length, and a wide
  // SELECT does not return every column.
  const [[head], [flags], texts, fields] = await Promise.all([
    queryTable(
      client,
      `SELECT odsobject, odsotype, infoarea, bexfl, insertonly, key_not_unique, ` +
        `tstpnm, timestmp FROM rsdodso WHERE ${scope}`,
      1,
    ),
    queryTable(
      client,
      `SELECT autoqualokfl, autoactivatefl, autoprocessfl, planning_mode, imofl, ` +
        `readmode, cachemode FROM rsdodso WHERE ${scope}`,
      1,
    ),
    queryTable(client, `SELECT langu, txtlg FROM rsdodsot WHERE ${scope}`, 20),
    queryTable(
      client,
      `SELECT posit, keyflag, iobjnm, odstable FROM rsdodsoiobj WHERE ${scope} ORDER BY posit ASCENDING`,
      2000,
    ),
  ]);

  if (!head) {
    return (
      `Classic DSO ${odsoName} not found (no active version in RSDODSO).` +
      (await otherTypeHint(client, odsoName, ['ODSO']))
    );
  }

  const out: string[] = [];
  out.push(`Classic DSO: ${head.ODSOBJECT}`);
  out.push('Source: metadata tables (read-only — BW/4HANA has no such object type, so this');
  out.push('        server offers no REST tool for it on any release)');
  const text = pickText(texts, client);
  if (text) out.push(`Description: ${text}`);
  out.push(`InfoArea:    ${head.INFOAREA || '(none)'}`);
  out.push(`Type:        ${ODSO_TYPES[head.ODSOTYPE] ?? `unknown (${head.ODSOTYPE})`}`);
  const activeTable = fields.find((f) => f.ODSTABLE)?.ODSTABLE;
  if (activeTable) out.push(`Active table: ${activeTable}`);

  out.push('');
  out.push('── Flags ──');
  const yn = (v: string) => (v === 'X' ? 'yes' : 'no');
  out.push(`  BEx reporting:        ${yn(head.BEXFL)}`);
  out.push(`  Insert only:          ${yn(head.INSERTONLY)}`);
  out.push(`  Unique data records:  ${head.KEY_NOT_UNIQUE === 'X' ? 'no (key not unique)' : 'yes'}`);
  if (flags) {
    out.push(`  Auto activate:        ${yn(flags.AUTOACTIVATEFL)}`);
    out.push(`  Auto quality OK:      ${yn(flags.AUTOQUALOKFL)}`);
    out.push(`  Auto further update:  ${yn(flags.AUTOPROCESSFL)}`);
    if (flags.PLANNING_MODE) out.push(`  Planning mode:        ${flags.PLANNING_MODE}`);
    out.push(`  Read / cache mode:    ${flags.READMODE || '-'} / ${flags.CACHEMODE || '-'}`);
  }

  const keys = fields.filter((f) => f.KEYFLAG === 'X');
  out.push('');
  out.push(`── Key Fields (${keys.length}) ──`);
  out.push(keys.length ? `  ${keys.map((f) => toDisplayName(f.IOBJNM)).join(', ')}` : '  (none)');
  out.push('');
  const odsoDetails = await infoObjectDetails(client, fields.map((f) => f.IOBJNM));
  out.push(`── Fields (${fields.length}) ──`);
  out.push(`  POS   KEY  ${'INFOOBJECT'.padEnd(12)} ${'KIND'.padEnd(20)} ${'TYPE'.padEnd(9)} TEXT`);
  for (const f of fields) {
    out.push(
      `  ${String(Number(f.POSIT)).padStart(3)}   ${f.KEYFLAG === 'X' ? ' X ' : '   '}` +
        iobjRow(f.IOBJNM, odsoDetails.get(f.IOBJNM)),
    );
  }

  out.push('');
  out.push(`Last changed: ${head.TIMESTMP} by ${head.TSTPNM}`);
  out.push(...(await loadHistorySection(client, odsoName)));
  return out.join('\n');
}

// ── InfoCube / MultiProvider (CUBE) ─────────────────────────────────────────

/** RSDCUBE-CUBETYPE, taken from domain RSCUBETYPE. */
const CUBE_TYPES: Record<string, string> = {
  B: 'Standard InfoCube',
  M: 'MultiProvider',
  V: 'Virtual InfoProvider',
  H: 'HybridProvider',
  A: 'Aggregate',
  R: 'Remote InfoCube',
  P: 'Append',
  C: 'CompositeProvider',
};

async function readCube(client: BwClient, cubeName: string): Promise<string> {
  const name = sqlLiteral(cubeName.trim().toUpperCase());
  const scope = `infocube = '${name}' AND objvers = 'A'`;

  const [[head], texts, fields, dimensions, dimFields] = await Promise.all([
    queryTable(
      client,
      `SELECT infocube, cubetype, cubesubtype, infoarea, activfl, objstat, funcname ` +
        `FROM rsdcube WHERE ${scope}`,
      1,
    ),
    queryTable(client, `SELECT langu, txtlg FROM rsdcubet WHERE ${scope}`, 20),
    queryTable(client, `SELECT posit, iobjnm FROM rsdcubeiobj WHERE ${scope} ORDER BY posit ASCENDING`, 2000),
    queryTable(
      client,
      `SELECT dimension, posit, tablnm, highcard, linitfl FROM rsddime WHERE ${scope} ORDER BY posit ASCENDING`,
      200,
    ),
    queryTable(client, `SELECT dimension, posit, iobjnm FROM rsddimeiobj WHERE ${scope}`, 2000),
  ]);

  if (!head) {
    return (
      `InfoProvider ${cubeName} not found (no active version in RSDCUBE).` +
      (await otherTypeHint(client, cubeName, ['CUBE', 'MPRO']))
    );
  }

  const isMulti = head.CUBETYPE === 'M';
  const out: string[] = [];
  out.push(`${isMulti ? 'MultiProvider' : 'InfoCube'}: ${head.INFOCUBE}`);
  out.push('Source: metadata tables (read-only — BW/4HANA has no such object type, so this');
  out.push('        server offers no REST tool for it on any release)');
  const text = pickText(texts, client);
  if (text) out.push(`Description: ${text}`);
  out.push(`InfoArea:    ${head.INFOAREA || '(none)'}`);
  out.push(`Type:        ${CUBE_TYPES[head.CUBETYPE] ?? `unknown (${head.CUBETYPE})`}` +
    `${head.CUBESUBTYPE ? ` / subtype ${head.CUBESUBTYPE}` : ''}`);
  out.push(`Status:      ${head.ACTIVFL === 'X' ? 'active' : 'inactive'}`);
  if (head.FUNCNAME) out.push(`Function module: ${head.FUNCNAME}`);

  if (isMulti) {
    const parts = await queryTable(
      client,
      `SELECT posit, partcube FROM rsdcubemulti WHERE ${scope} ORDER BY posit ASCENDING`,
      200,
    );
    const partTypes = await providerTypes(client, parts.map((p) => p.PARTCUBE));
    out.push('');
    out.push(`── Part Providers (${parts.length}) ──`);
    for (const p of parts) {
      const type = partTypes.get(p.PARTCUBE);
      out.push(`  ${String(Number(p.POSIT)).padStart(3)}  ${type ?? '????'}  ${p.PARTCUBE}${type ? '' : '   (type not resolved)'}`);
    }
    out.push('  Pass the type with the name to bw_xref or bw_read_metadata_tables to follow a part.');
  } else {
    // Dimensions only exist on cubes that physically store data.
    const byDimension = new Map<string, string[]>();
    for (const f of dimFields) {
      if (!byDimension.has(f.DIMENSION)) byDimension.set(f.DIMENSION, []);
      byDimension.get(f.DIMENSION)!.push(toDisplayName(f.IOBJNM));
    }
    out.push('');
    out.push(`── Dimensions (${dimensions.length}) ──`);
    for (const d of dimensions) {
      const flags = [d.HIGHCARD === 'X' ? 'high cardinality' : '', d.LINITFL === 'X' ? 'line item' : '']
        .filter(Boolean)
        .join(', ');
      out.push(`  ${d.DIMENSION}${d.TABLNM ? `  (${d.TABLNM})` : ''}${flags ? `  [${flags}]` : ''}`);
      const members = byDimension.get(d.DIMENSION) ?? [];
      if (members.length) out.push(`      ${members.join(', ')}`);
    }
  }

  // Characteristics and key figures apart: in a cube the key figures are otherwise only
  // recognisable by standing in no dimension.
  const cubeDetails = await infoObjectDetails(client, fields.map((f) => f.IOBJNM));
  const isKeyFigure = (n: string) => cubeDetails.get(n)?.kind === 'KYF';

  // A MultiProvider identifies each of its InfoObjects in some of its parts, not necessarily
  // all — that is what separates, say, an actuals part from a plan part.
  const sourcesOf = new Map<string, string[]>();
  if (isMulti) {
    for (const r of await queryTable(
      client,
      `SELECT iobjnm, partcube, partiobj FROM rsdicmultiiobj WHERE ${scope}`,
      5000,
    )) {
      const via = r.PARTIOBJ && r.PARTIOBJ !== r.IOBJNM ? `${r.PARTCUBE}.${toDisplayName(r.PARTIOBJ)}` : r.PARTCUBE;
      sourcesOf.set(r.IOBJNM, [...(sourcesOf.get(r.IOBJNM) ?? []), via]);
    }
  }
  const fromColumn = (n: string) => {
    if (!isMulti) return '';
    const from = sourcesOf.get(n);
    return from?.length ? `   ← ${from.sort().join(', ')}` : '   ← (identified in no part)';
  };

  const header = `  ${'INFOOBJECT'.padEnd(12)} ${'KIND'.padEnd(20)} ${'TYPE'.padEnd(9)} TEXT` +
    (isMulti ? '   ← IDENTIFIED IN' : '');
  const chars = fields.filter((f) => !isKeyFigure(f.IOBJNM));
  const kyfs = fields.filter((f) => isKeyFigure(f.IOBJNM));
  out.push('');
  out.push(`── Characteristics (${chars.length}) ──`);
  out.push(header);
  for (const f of chars) out.push(iobjRow(f.IOBJNM, cubeDetails.get(f.IOBJNM), fromColumn(f.IOBJNM)));
  out.push('');
  out.push(`── Key Figures (${kyfs.length}) ──`);
  out.push(header);
  for (const f of kyfs) out.push(iobjRow(f.IOBJNM, cubeDetails.get(f.IOBJNM), fromColumn(f.IOBJNM)));

  // A MultiProvider holds no data of its own — its parts do, and each is readable here.
  if (head.CUBETYPE !== 'M') out.push(...(await loadHistorySection(client, cubeName)));
  return out.join('\n');
}

// ── Process chain (RSPC) ────────────────────────────────────────────────────

interface ChainStep {
  type: string;
  variante: string;
  /** One RSPCCHAIN row per inbound link — a collector has several. */
  rows: Row[];
}

/** The event a step waits for or raises, as one comparable key. */
function eventKey(name: string | undefined, param: string | undefined): string {
  return `${(name ?? '').trim()}|${(param ?? '').trim()}`;
}

export interface ChainTopology {
  steps: Map<string, ChainStep>;
  /** Step key → the steps that must run before it, with the condition on the link. */
  predecessors: Map<string, { key: string; condition: string }[]>;
  /** Step keys in execution order: roots first, a collector after the branches it joins. */
  ordered: string[];
}

/**
 * Resolve RSPCCHAIN rows into steps, edges and an execution order.
 *
 * The table carries no edge list. Each row names the event the step waits for
 * (EVENT_START/EVENTP_START) and the events it raises when it ends green or red; an edge runs
 * from whoever raises an event to whoever waits for it. BACKLINK_* is a cache and is empty on
 * every chain seen so far, so the events are what gets matched.
 *
 * Exported for testing — and because the row order the table returns is not the order the chain
 * runs in, which is the whole point of computing this.
 */
export function buildChainTopology(rows: Row[]): ChainTopology {
  const steps = new Map<string, ChainStep>();
  const producer = new Map<string, { key: string; condition: string }>();
  for (const r of rows) {
    const key = `${r.TYPE}|${r.VARIANTE}`;
    const step = steps.get(key) ?? { type: r.TYPE, variante: r.VARIANTE, rows: [] };
    step.rows.push(r);
    steps.set(key, step);

    // GREEN_EQ_RED means the successor runs whatever the outcome — one link, not two.
    const bothWays = r.GREEN_EQ_RED === 'X';
    if (r.EVENTP_GREEN) {
      producer.set(eventKey(r.EVENT_GREEN, r.EVENTP_GREEN), {
        key,
        condition: bothWays ? 'always' : 'on success',
      });
    }
    if (r.EVENTP_RED) {
      producer.set(eventKey(r.EVENT_RED, r.EVENTP_RED), { key, condition: 'on error' });
    }
  }

  const predecessors = new Map<string, { key: string; condition: string }[]>();
  const successors = new Map<string, string[]>();
  for (const [key, step] of steps) {
    const preds: { key: string; condition: string }[] = [];
    for (const r of step.rows) {
      if (!r.EVENTP_START) continue;
      const from = producer.get(eventKey(r.EVENT_START, r.EVENTP_START));
      if (!from || from.key === key) continue;
      preds.push(from);
      successors.set(from.key, [...(successors.get(from.key) ?? []), key]);
    }
    predecessors.set(key, preds);
  }

  // Breadth-first from the steps nothing feeds, holding a step back while any predecessor is
  // still unplaced so a collector lands after the branches it joins. The queue guard stops the
  // hold from looping forever on a cycle.
  const ordered: string[] = [];
  const placed = new Set<string>();
  const roots = [...steps.keys()].filter((k) => (predecessors.get(k) ?? []).length === 0);
  const queue = roots.length > 0 ? [...roots] : [...steps.keys()].slice(0, 1);
  let held = 0;
  while (queue.length > 0) {
    const key = queue.shift() as string;
    if (placed.has(key)) continue;
    const preds = predecessors.get(key) ?? [];
    if (preds.some((p) => !placed.has(p.key)) && held < queue.length + 1) {
      queue.push(key);
      held += 1;
      continue;
    }
    held = 0;
    placed.add(key);
    ordered.push(key);
    for (const next of successors.get(key) ?? []) if (!placed.has(next)) queue.push(next);
  }
  // Anything the walk never reached still belongs in the output.
  for (const key of steps.keys()) if (!placed.has(key)) ordered.push(key);

  return { steps, predecessors, ordered };
}

/**
 * One variant parameter of a process chain step, as text.
 *
 * RSPCVARIANT-LOW is 45 characters wide and HIGH doubles as two different things. With
 * OPT = 'BT' the pair is a genuine range; with any other operator a filled HIGH is the
 * continuation of a value too long for LOW, and the two have to be joined without a
 * separator — rendering that as a range puts ".." in the middle of a URL. Values arrive
 * padded out of ABAP, so numbers come with leading blanks that mean nothing here.
 */
export function renderVariantValue(row: Row): string {
  const low = (row.LOW ?? '').trim();
  const high = (row.HIGH ?? '').trim();
  const value = !high ? low : row.OPT === 'BT' ? `${low}..${high}` : `${low}${high}`;
  return row.SIGN === 'E' ? `NOT ${value}` : value;
}

/**
 * Read a process chain from its tables.
 *
 * A step is identified by TYPE plus VARIANTE. A collector appears as several rows sharing that
 * pair and differing in LNR, one per incoming link, which is how a chain expresses "wait for
 * all of these". buildChainTopology turns that into steps, edges and an execution order.
 */
async function readProcessChain(client: BwClient, chainName: string): Promise<string> {
  const name = sqlLiteral(chainName.trim().toUpperCase());
  const scope = `chain_id = '${name}' AND objvers = 'A'`;

  const [[head], texts, rows] = await Promise.all([
    queryTable(
      client,
      `SELECT chain_id, objstat, activfl, tstpnm, timestmp, batchuser, keep_logs ` +
        `FROM rspcchainattr WHERE ${scope}`,
      1,
    ),
    queryTable(client, `SELECT langu, txtlg FROM rspcchaint WHERE ${scope}`, 20),
    queryTable(
      client,
      `SELECT type, variante, lnr, event_start, eventp_start, event_green, eventp_green, ` +
        `event_red, eventp_red, green_eq_red FROM rspcchain WHERE ${scope}`,
      2000,
    ),
  ]);

  if (rows.length === 0) {
    return `Process chain ${chainName.toUpperCase()} not found (no active version in RSPCCHAIN).`;
  }

  const { steps, predecessors, ordered } = buildChainTopology(rows);

  // ── Variant parameters and descriptions, in batches the statement can carry ──
  const variantNames = [...new Set([...steps.values()].map((s) => s.variante))].filter(Boolean);
  const params = new Map<string, Row[]>();
  const variantTexts = new Map<string, string>();
  for (const list of inListBatches(variantNames, 130)) {
    try {
      const [pRows, tRows] = await Promise.all([
        queryTable(
          client,
          `SELECT type, variante, fnam, sign, opt, low, high FROM rspcvariant ` +
            `WHERE objvers = 'A' AND variante IN (${list})`,
          2000,
        ),
        queryTable(
          client,
          `SELECT type, variante, langu, txtlg FROM rspcvariantt WHERE objvers = 'A' AND variante IN (${list})`,
          500,
        ),
      ]);
      for (const r of pRows) {
        const k = `${r.TYPE}|${r.VARIANTE}`;
        params.set(k, [...(params.get(k) ?? []), r]);
      }
      const byVariant = new Map<string, Row[]>();
      for (const r of tRows) {
        const k = `${r.TYPE}|${r.VARIANTE}`;
        byVariant.set(k, [...(byVariant.get(k) ?? []), r]);
      }
      for (const [k, rows] of byVariant) {
        const t = pickText(rows, client);
        if (t && !variantTexts.has(k)) variantTexts.set(k, t);
      }
    } catch {
      // Parameters are detail — the step list above stands without them.
    }
  }

  // The report variant of a program step holds what the program runs with; its values are
  // in the ABAP variant tables, not in RSPCVARIANT.
  const programValues = new Map<string, string[]>();
  for (const [key, rows] of params) {
    if (!key.startsWith('ABAP|')) continue;
    const program = rows.find((r) => r.FNAM === 'PROGRAM')?.LOW?.trim();
    const reportVariant = rows.find((r) => r.FNAM === 'VARIANT')?.LOW?.trim();
    if (program && reportVariant) {
      programValues.set(key, await programVariantLines(client, program, reportVariant, '        '));
    }
  }

  // ── Render ───────────────────────────────────────────────────────────────
  const out: string[] = [];
  out.push(`Process Chain: ${head?.CHAIN_ID ?? chainName.toUpperCase()}`);
  out.push('Source: metadata tables (read-only — this system publishes no REST resource for RSPC)');
  const text = pickText(texts, client);
  if (text) out.push(`Description: ${text}`);
  if (head) {
    out.push(`Status:      ${head.ACTIVFL === 'X' ? 'active' : 'inactive'}${head.OBJSTAT ? ` (${head.OBJSTAT})` : ''}`);
    if (head.BATCHUSER) out.push(`Batch user:  ${head.BATCHUSER}`);
    if (head.KEEP_LOGS) out.push(`Keep logs:   ${head.KEEP_LOGS} days`);
  }

  out.push('');
  out.push(`── Steps (${steps.size}, in execution order) ──`);
  const label = (key: string) => {
    const st = steps.get(key);
    return st ? `${st.type} ${st.variante}` : key;
  };
  for (const key of ordered) {
    const step = steps.get(key) as ChainStep;
    const desc = variantTexts.get(key);
    out.push('');
    out.push(`  ${step.type}  ${step.variante}${desc ? `  — ${desc}` : ''}`);
    const preds = predecessors.get(key) ?? [];
    if (preds.length === 0) {
      out.push('      Runs:     at the start of the chain');
    } else {
      for (const p of preds) out.push(`      After:    ${label(p.key)}  (${p.condition})`);
    }
    const values = (params.get(key) ?? []).filter((r) => r.LOW || r.HIGH);
    if (values.length > 0) {
      const rendered = values.map((r) => `${r.FNAM} = ${renderVariantValue(r)}`).join(', ');
      out.push(`      Variant:  ${rendered}`);
    }
    const reportValues = programValues.get(key);
    if (reportValues) {
      out.push('      Report variant values:');
      out.push(...reportValues);
    }
  }

  const unreachable = ordered.filter(
    (k) => (predecessors.get(k) ?? []).length === 0 && steps.get(k)?.type !== 'TRIGGER',
  );
  if (unreachable.length > 0) {
    out.push('');
    out.push(
      `NOTE: ${unreachable.length} step(s) have no predecessor and are not the TRIGGER — ` +
      `they are unreachable from the start unless another chain raises their start event: ` +
      `${unreachable.map(label).join(', ')}.`,
    );
  }

  return out.join('\n');
}

// ── Dispatcher ──────────────────────────────────────────────────────────────

const SUPPORTED = ['TRFN', 'DTPA', 'ADSO', 'ODSO', 'CUBE', 'MPRO', 'RSPC', 'PLSE', 'PLSQ', 'PLCR', 'PLDS', 'RSPCLOG', 'ANPR', 'ISIP'];

/**
 * Width of the key column each type is looked up by. A name wider than its column does not
 * come back empty: the DataPreview service terminates with a truncation dump ("a value was
 * lost while copying"), which reaches the caller as an opaque HTTP 500. Checking the length
 * first turns that into a statement about the name.
 */
const NAME_WIDTHS: Record<string, number> = {
  TRFN: 32,
  DTPA: 30,
  DTP: 30,
  ADSO: 30,
  ODSO: 30,
  CUBE: 30,
  MPRO: 30,
  RSPC: 30,
  // RSPLF_SRVNM and RSPLS_SEQNM are CHAR(20); the planning objects keyed by InfoProvider
  // follow RSINFOPROV at 30.
  PLSE: 20,
  PLSQ: 20,
  PLCR: 30,
  PLDS: 30,
  // RSPC_CHAIN and RSPC_LOGID are both CHAR(25); a pattern is checked before the width is.
  RSPCLOG: 25,
  ANPR: 30,
  // RSLDPIO-LOGDPID and -OLTPSOURCE, since a DataSource name is accepted too.
  ISIP: 30,
};

/**
 * bw_read_metadata_tables — read an object definition from the BW metadata tables.
 *
 * Use when the connected system does not publish a REST resource for the object type
 * (check with bw_system_profile). Requires ADT authorization for the DataPreview service.
 */
export async function bwReadMetadataTables(
  client: BwClient,
  objectType: string,
  objectName: string,
): Promise<string> {
  const type = objectType.trim().toUpperCase();
  const name = objectName?.trim() ?? '';
  if (!name) return 'object_name is required.';

  const width = NAME_WIDTHS[type];
  // A wildcard is a pattern, not a name, so the width of a single object does not apply.
  if (width && !name.includes('*') && name.length > width) {
    return (
      `"${name}" is ${name.length} characters, but an object name of type ${type} is at most ${width}. ` +
      `No object can carry this name — check the value that was passed.`
    );
  }

  switch (type) {
    case 'TRFN':
      return readTransformation(client, objectName.trim());
    case 'DTPA':
    case 'DTP':
      return readDtp(client, objectName.trim());
    case 'ADSO':
      return readAdso(client, objectName.trim());
    case 'ODSO':
      return readOdso(client, objectName.trim());
    case 'CUBE':
    case 'MPRO':
      return readCube(client, objectName.trim());
    case 'RSPC':
      return readProcessChain(client, objectName.trim());
    case 'PLSE':
      return readPlanningFunction(client, objectName.trim());
    case 'PLSQ':
      return readPlanningSequence(client, objectName.trim());
    case 'PLCR':
      return readPlanningProperties(client, objectName.trim());
    case 'PLDS':
      return readDataSlices(client, objectName.trim());
    case 'RSPCLOG':
      return readChainLog(client, objectName.trim());
    case 'ANPR':
      return readAnalysisProcess(client, objectName.trim());
    case 'ISIP':
      return readInfoPackage(client, objectName.trim());
    default:
      return (
        `Object type "${objectType}" is not supported yet. Supported: ${SUPPORTED.join(', ')}.`
      );
  }
}
