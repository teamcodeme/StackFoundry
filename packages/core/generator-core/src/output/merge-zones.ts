import { MERGE_ZONE_MARKERS } from '../layout/project-layout.js';

const [START, END] = MERGE_ZONE_MARKERS.custom;
/** A marker line: any comment prefix (`//`, `#`, `<!--`), the marker, an id, optional comment suffix. */
const MARKER = new RegExp(`^(.*?)(${START}|${END}) ([A-Za-z0-9_.-]+)(.*)$`);

export interface Zone {
  readonly id: string;
  /** Lines between the start and end markers, joined with \n (no trailing newline handling). */
  readonly body: string;
}

/** Read every `stackfoundry-custom-start <id>` ... `stackfoundry-custom-end <id>` zone. Malformed zones throw. */
export function readZones(text: string): Map<string, string> {
  const zones = new Map<string, string>();
  const lines = text.split('\n');
  let open: { id: string; from: number } | undefined;
  lines.forEach((line, i) => {
    const m = MARKER.exec(line);
    if (!m) return;
    const [, , kind, id] = m;
    if (kind === START) {
      if (open) throw new Error(`merge zone '${id}' starts inside zone '${open.id}' (line ${i + 1})`);
      if (zones.has(id!)) throw new Error(`merge zone '${id}' appears twice`);
      open = { id: id!, from: i + 1 };
    } else {
      if (!open || open.id !== id) throw new Error(`merge zone end '${id}' without a matching start (line ${i + 1})`);
      zones.set(id!, lines.slice(open.from, i).join('\n'));
      open = undefined;
    }
  });
  if (open) throw new Error(`merge zone '${open.id}' is not closed`);
  return zones;
}

/** Put the bodies of `existing`'s zones into the same zones of `generated`. Zones the generator dropped are returned. */
export function mergeZones(generated: string, existing: string): { readonly text: string; readonly dropped: readonly string[] } {
  const keep = readZones(existing);
  readZones(generated); // validate
  const lines = generated.split('\n');
  const out: string[] = [];
  const used = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const m = MARKER.exec(lines[i]!);
    out.push(lines[i]!);
    if (m && m[2] === START && keep.has(m[3]!)) {
      const id = m[3]!;
      used.add(id);
      const body = keep.get(id)!;
      if (body.length) out.push(...body.split('\n'));
      while (i + 1 < lines.length && !(MARKER.exec(lines[i + 1]!)?.[2] === END)) i++;
    }
  }
  const dropped = [...keep.entries()].filter(([id, body]) => !used.has(id) && body.trim() !== '').map(([id]) => id);
  return { text: out.join('\n'), dropped };
}

/** The text with every zone emptied: the part of a shared file the generator owns. */
export function stripZones(text: string): string {
  const out: string[] = [];
  let inside = false;
  for (const line of text.split('\n')) {
    const m = MARKER.exec(line);
    if (m?.[2] === END) inside = false;
    if (!inside) out.push(line);
    if (m?.[2] === START) inside = true;
  }
  return out.join('\n');
}
