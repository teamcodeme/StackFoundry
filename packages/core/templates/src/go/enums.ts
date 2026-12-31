import type { EnumModel } from '../nest/model.js';
import { GENERATED_GO, doc, prose, rows, str } from './code.js';
import { Names, constant } from './names.js';

/** The Go names of the enums: one package holds them all, so a type and a constant may not share a name. */
export interface EnumNames { type(name: string): string; constant(name: string, value: string): string }

export function enumNames(enums: readonly EnumModel[]): EnumNames {
  const names = new Names(enums.map(x => x.name));
  const constants = new Map(enums.map(x => [x.name, new Map(x.values.map(v => [v.name, names.take(x.name + constant(v.name))]))]));
  return { type: name => name, constant: (name, value) => constants.get(name)!.get(value)! };
}

/** internal/enums/<enum>.generated.go */
export function enumFile(e: EnumModel, names: EnumNames): string {
  return `${GENERATED_GO}

// Package enums holds the types of fields that allow only certain values.
package enums

${doc(e.name, e.doc, 'names one of the values below.')}
type ${e.name} string

// The values of ${e.name}, as they are in requests, answers and the database.
const (
${rows(e.values.map(v => ({ comment: v.doc ? `// ${prose(v.doc)}` : undefined, cells: [names.constant(e.name, v.name), `${e.name} = ${str(v.name)}`] }))).map(line => `\t${line}`).join('\n')}
)
`;
}
