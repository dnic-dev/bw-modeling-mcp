/**
 * A query document carries the definitions of the variables and reusable components it
 * uses as subComponents next to the main component. One that nothing refers to any more
 * stays part of the query: an unused variable is still asked for when the query starts.
 * The modeling tools clear these out after every change, and so does every save here.
 */

interface SubComponent {
  start: number;
  end: number;
  id: string;
  label: string;
}

function listSubComponents(doc: string): SubComponent[] {
  const mainStart = doc.indexOf('<Qry:mainComponent');
  const head = mainStart === -1 ? '' : doc.slice(0, mainStart);
  const found: SubComponent[] = [];
  const re = /<Qry:subComponents\b[^>]*?(\/>|>)/g;
  for (let m = re.exec(head); m; m = re.exec(head)) {
    let end = m.index + m[0].length;
    if (m[1] === '>') {
      const close = head.indexOf('</Qry:subComponents>', end);
      if (close === -1) break;
      end = close + '</Qry:subComponents>'.length;
      re.lastIndex = end;
    }
    const id = m[0].match(/\sid="([^"]+)"/)?.[1];
    if (!id) continue;
    found.push({ start: m.index, end, id, label: m[0].match(/\stechnicalName="([^"]+)"/)?.[1] ?? id });
  }
  return found;
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Remove the subComponents nothing refers to, repeatedly: a variable used only by a
 * component that goes is unused too. Any occurrence of the id elsewhere in the document
 * counts as a reference.
 */
export function dropOrphanedSubComponents(doc: string): { doc: string; removed: string[] } {
  let out = doc;
  const removed: string[] = [];
  for (;;) {
    const orphan = listSubComponents(out).find((s) => {
      const rest = out.slice(0, s.start) + out.slice(s.end);
      return !new RegExp(`(?<![A-Za-z0-9])${escapeRegex(s.id)}(?![A-Za-z0-9])`).test(rest);
    });
    if (!orphan) return { doc: out, removed };
    out = out.slice(0, orphan.start) + out.slice(orphan.end);
    removed.push(orphan.label);
  }
}

export function orphanNote(removed: string[]): string[] {
  if (removed.length === 0) return [];
  return [`Taken out of the definition because nothing uses ${removed.length === 1 ? 'it' : 'them'} any more: ${removed.join(', ')}.`];
}
