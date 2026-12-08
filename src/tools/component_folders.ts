import { BwClient } from '../bw-client.js';
import { escapeXml, unescapeXml } from './query_update.js';

export type KeyFigureKind = 'rkf' | 'ckf';

const TREE_TYPE: Record<KeyFigureKind, string> = { rkf: 'SEL', ckf: 'CKF' };
const KIND_LABEL: Record<KeyFigureKind, string> = { rkf: 'restricted', ckf: 'calculated' };
const FOLDER_NAME_MAX = 30;

interface FolderLeaf {
  name: string;
  type: string;
  description: string;
  uid: string;
  timestamp: string;
  version: string;
}

interface FolderNode {
  name: string;
  type: string;
  description: string;
  folders: FolderNode[];
  keyFigures: FolderLeaf[];
}

export interface KeyFigureFolderTree {
  provider: string;
  infoArea: string;
  tlogo: string;
  roots: FolderNode[];
}

const treePath = (provider: string, readLeaves: boolean): string =>
  `/sap/bw/modeling/comp/tree?iprov=${encodeURIComponent(provider)}${readLeaves ? '&readleaves=true' : ''}`;

const attrOf = (tag: string, name: string): string =>
  unescapeXml(tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? '');

export function parseFolderTree(xml: string): KeyFigureFolderTree {
  const open = xml.match(/<tree\b[^>]*>/)?.[0];
  if (!open) throw new Error('The backend returned no key figure folder tree.');
  const tree: KeyFigureFolderTree = {
    provider: attrOf(open, 'infoprov'),
    infoArea: attrOf(open, 'infoarea'),
    tlogo: attrOf(open, 'tlogo'),
    roots: [],
  };
  const stack: FolderNode[] = [];
  for (const m of xml.matchAll(/<node\b[^>]*?\/?>|<\/node>|<leaf\b[^>]*?\/?>/g)) {
    const tag = m[0];
    if (tag === '</node>') {
      stack.pop();
      continue;
    }
    const parent = stack[stack.length - 1];
    if (tag.startsWith('<leaf')) {
      parent?.keyFigures.push({
        name: attrOf(tag, 'name'),
        type: attrOf(tag, 'type'),
        description: attrOf(tag, 'txt'),
        uid: attrOf(tag, 'compuid'),
        timestamp: attrOf(tag, 'timestamp'),
        version: attrOf(tag, 'componentVersion'),
      });
      continue;
    }
    const node: FolderNode = {
      name: attrOf(tag, 'name'),
      type: attrOf(tag, 'type'),
      description: attrOf(tag, 'txt'),
      folders: [],
      keyFigures: [],
    };
    (parent ? parent.folders : tree.roots).push(node);
    if (!tag.endsWith('/>')) stack.push(node);
  }
  return tree;
}

export function serializeFolderTree(tree: KeyFigureFolderTree): string {
  const a = (name: string, value: string): string => ` ${name}="${escapeXml(value)}"`;
  const node = (n: FolderNode): string =>
    `<node${a('name', n.name)}${a('type', n.type)}${a('txt', n.description)}>` +
    n.folders.map(node).join('') +
    n.keyFigures
      .map(
        (l) =>
          `<leaf${a('name', l.name)}${a('type', l.type)}${a('compuid', l.uid)}${a('timestamp', l.timestamp)}` +
          `${a('componentVersion', l.version)}${a('txt', l.description)}/>`
      )
      .join('') +
    '</node>';
  return (
    `<?xml version="1.0" encoding="utf-8"?><tree${a('infoprov', tree.provider)}` +
    (tree.infoArea ? a('infoarea', tree.infoArea) : '') +
    (tree.tlogo ? a('tlogo', tree.tlogo) : '') +
    `>${tree.roots.map(node).join('')}</tree>`
  );
}

export async function readFolderTree(client: BwClient, provider: string): Promise<KeyFigureFolderTree> {
  const { body } = await client.rawGet(treePath(provider.toUpperCase(), true), { Accept: 'application/xml' });
  return parseFolderTree(body);
}

const rootOf = (tree: KeyFigureFolderTree, kind: KeyFigureKind): FolderNode | undefined =>
  tree.roots.find((r) => r.type === TREE_TYPE[kind]);

const kindOf = (type: string): KeyFigureKind | undefined =>
  (Object.keys(TREE_TYPE) as KeyFigureKind[]).find((k) => TREE_TYPE[k] === type);

interface Located {
  node: FolderNode;
  parent: FolderNode;
  kind: KeyFigureKind;
}

function locate(tree: KeyFigureFolderTree, name: string): Located | undefined {
  const walk = (parent: FolderNode, kind: KeyFigureKind): Located | undefined => {
    for (const node of parent.folders) {
      if (node.name === name) return { node, parent, kind };
      const below = walk(node, kind);
      if (below) return below;
    }
    return undefined;
  };
  for (const root of tree.roots) {
    const kind = kindOf(root.type);
    const hit = kind && walk(root, kind);
    if (hit) return hit;
  }
  return undefined;
}

function folderNames(node: FolderNode | undefined): string[] {
  if (!node) return [];
  return node.folders.flatMap((f) => [f.name, ...folderNames(f)]);
}

export function normalizeFolderName(raw: unknown, what = 'Folder name'): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error(`${what} must be a non-empty string.`);
  const name = raw.trim().toUpperCase();
  if (name.length > FOLDER_NAME_MAX) {
    throw new Error(`${what} '${name}' is longer than ${FOLDER_NAME_MAX} characters; put the long text in the description.`);
  }
  return name;
}

/**
 * The folder a key figure is to be filed under, as the backend stores it. A name the
 * provider has no folder for is stored as well, and a restricted key figure filed that
 * way no longer shows up under the provider at all.
 */
export async function resolveKeyFigureFolder(
  client: BwClient,
  provider: string,
  kind: KeyFigureKind,
  folder: string
): Promise<string> {
  const name = normalizeFolderName(folder, 'folder');
  const tree = await readFolderTree(client, provider);
  const hit = locate(tree, name);
  if (hit?.kind === kind) return name;
  if (hit) {
    throw new Error(
      `Folder '${name}' on '${provider.toUpperCase()}' holds ${KIND_LABEL[hit.kind]} key figures, not ${KIND_LABEL[kind]} ones.`
    );
  }
  const known = folderNames(rootOf(tree, kind));
  throw new Error(
    `'${provider.toUpperCase()}' has no folder '${name}' for ${KIND_LABEL[kind]} key figures. ` +
      (known.length > 0 ? `Folders there: ${known.join(', ')}. ` : 'It has none yet. ') +
      'Create the folder with bw_update_key_figure_folders first.'
  );
}

// ── bw_get_key_figure_folders ───────────────────────────────────────────────

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);

function describeNode(node: FolderNode): Record<string, unknown> {
  return {
    key_figures: node.keyFigures.map((l) => ({ name: l.name, description: l.description })).sort(byName),
    folders: [...node.folders].sort(byName).map((f) => ({ name: f.name, description: f.description, ...describeNode(f) })),
  };
}

export function describeFolderTree(tree: KeyFigureFolderTree): Record<string, unknown> {
  const section = (kind: KeyFigureKind) => {
    const root = rootOf(tree, kind);
    return root ? describeNode(root) : { key_figures: [], folders: [] };
  };
  return {
    provider_name: tree.provider,
    restricted_key_figures: section('rkf'),
    calculated_key_figures: section('ckf'),
  };
}

export async function bwGetKeyFigureFolders(client: BwClient, providerName: string): Promise<string> {
  if (!providerName) throw new Error('provider_name is required.');
  return JSON.stringify(describeFolderTree(await readFolderTree(client, providerName)), null, 2);
}

// ── bw_update_key_figure_folders ────────────────────────────────────────────

export interface FolderOperation {
  action: 'create' | 'update' | 'delete';
  name: string;
  /** create: which key figures the folder holds; taken from the parent when one is given. */
  kind?: KeyFigureKind;
  description?: string;
  /** Folder the folder sits in; an empty string is the top level. */
  parent?: string;
  /** update: the new name of the folder. */
  new_name?: string;
}

export interface UpdateKeyFigureFoldersArgs {
  provider_name: string;
  operations: FolderOperation[];
}

const contains = (node: FolderNode, other: FolderNode): boolean =>
  node === other || node.folders.some((f) => contains(f, other));

function targetParent(tree: KeyFigureFolderTree, kind: KeyFigureKind, parent: string | undefined, what: string): FolderNode {
  if (parent === undefined || parent === '') {
    const root = rootOf(tree, kind);
    if (!root) throw new Error(`${what}: the provider offers no ${KIND_LABEL[kind]} key figures.`);
    return root;
  }
  const name = normalizeFolderName(parent, 'parent');
  const hit = locate(tree, name);
  if (!hit) throw new Error(`${what}: parent folder '${name}' does not exist.`);
  if (hit.kind !== kind) {
    throw new Error(`${what}: parent folder '${name}' holds ${KIND_LABEL[hit.kind]} key figures, not ${KIND_LABEL[kind]} ones.`);
  }
  return hit.node;
}

/** Apply the operations to the tree in place; returns one line per operation. */
export function applyFolderOperations(tree: KeyFigureFolderTree, operations: FolderOperation[]): string[] {
  if (!Array.isArray(operations) || operations.length === 0) throw new Error('operations must be a non-empty array.');
  const applied: string[] = [];
  for (const op of operations) {
    const name = normalizeFolderName(op.name, 'name');
    const what = `${op.action} '${name}'`;
    if (op.action === 'create') {
      if (locate(tree, name)) throw new Error(`${what}: a folder of that name exists already; names are unique per provider.`);
      const parentHit = op.parent ? locate(tree, normalizeFolderName(op.parent, 'parent')) : undefined;
      const kind = op.kind ?? parentHit?.kind;
      if (kind !== 'rkf' && kind !== 'ckf') throw new Error(`${what}: kind must be "rkf" or "ckf".`);
      const parent = targetParent(tree, kind, op.parent, what);
      parent.folders.push({ name, type: TREE_TYPE[kind], description: op.description ?? '', folders: [], keyFigures: [] });
      applied.push(`folder '${name}' created for ${KIND_LABEL[kind]} key figures${parent.name ? ` in '${parent.name}'` : ''}`);
    } else if (op.action === 'update') {
      const hit = locate(tree, name);
      if (!hit) throw new Error(`${what}: the folder does not exist.`);
      if (op.new_name === undefined && op.description === undefined && op.parent === undefined) {
        throw new Error(`${what}: pass new_name, description or parent.`);
      }
      const changes: string[] = [];
      if (op.parent !== undefined) {
        const parent = targetParent(tree, hit.kind, op.parent, what);
        if (contains(hit.node, parent)) throw new Error(`${what}: a folder cannot be moved into itself.`);
        if (parent !== hit.parent) {
          hit.parent.folders.splice(hit.parent.folders.indexOf(hit.node), 1);
          parent.folders.push(hit.node);
          changes.push(parent.name ? `moved into '${parent.name}'` : 'moved to the top level');
        }
      }
      if (op.description !== undefined) {
        hit.node.description = op.description;
        changes.push('description set');
      }
      if (op.new_name !== undefined) {
        const newName = normalizeFolderName(op.new_name, 'new_name');
        if (newName !== name) {
          if (locate(tree, newName)) throw new Error(`${what}: a folder '${newName}' exists already.`);
          hit.node.name = newName;
          changes.push(`renamed to '${newName}'`);
        }
      }
      applied.push(`folder '${name}': ${changes.length > 0 ? changes.join(', ') : 'unchanged'}`);
    } else if (op.action === 'delete') {
      const hit = locate(tree, name);
      if (!hit) throw new Error(`${what}: the folder does not exist.`);
      hit.parent.folders.splice(hit.parent.folders.indexOf(hit.node), 1, ...hit.node.folders);
      hit.parent.keyFigures.push(...hit.node.keyFigures);
      applied.push(
        `folder '${name}' deleted; its content moved ${hit.parent.name ? `into '${hit.parent.name}'` : 'to the top level'}`
      );
    } else {
      throw new Error(`Unknown action '${String((op as FolderOperation).action)}'; use create, update or delete.`);
    }
  }
  return applied;
}

const shape = (tree: KeyFigureFolderTree): string => JSON.stringify(describeFolderTree(tree));

export async function bwUpdateKeyFigureFolders(client: BwClient, args: UpdateKeyFigureFoldersArgs): Promise<string> {
  if (!args.provider_name) throw new Error('provider_name is required.');
  const provider = args.provider_name.toUpperCase();
  const tree = await readFolderTree(client, provider);
  const applied = applyFolderOperations(tree, args.operations);

  const csrfToken = await client.getCsrfToken();
  const { body } = await client.rawPut(treePath(provider, false), serializeFolderTree(tree), {
    'Content-Type': 'application/xml',
    'X-CSRF-Token': csrfToken,
  });
  const message = body.match(/<atom:entry\b[\s\S]*?<atom:title[^>]*>([^<]*)<\/atom:title>/)?.[1];

  // The backend reports success for a tree it stores only in part.
  const stored = await readFolderTree(client, provider);
  if (shape(stored) !== shape(tree)) {
    throw new Error(
      `The backend did not store the folders as sent${message ? ` (it answered: ${unescapeXml(message)})` : ''}. ` +
        `Folders now: ${JSON.stringify(describeFolderTree(stored))}`
    );
  }

  return JSON.stringify(
    {
      success: true,
      applied_operations: applied,
      ...(message ? { backend_message: unescapeXml(message) } : {}),
      ...describeFolderTree(stored),
    },
    null,
    2
  );
}
