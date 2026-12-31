import type { EnumModel, ProjectModel } from '../nest/model.js';
import { GENERATED_JAVA, JavaFile, doc, str } from './code.js';
import { basePackage, constant } from './names.js';

export const enumPackage = (m: Pick<ProjectModel, 'name'>): string => `${basePackage(m)}.enums`;

/** <package>/enums/<Enum>.java */
export function enumFile(e: EnumModel, m: ProjectModel): string {
  const file = new JavaFile(enumPackage(m), [e.name]);
  // A name that Java keeps for itself is stored as it is, and called something else here.
  const renamed = e.values.some(v => constant(v.name) !== v.name);
  const values = e.values.map((v, i) => [
    ...(v.doc ? [doc(v.doc, '')] : []),
    `${constant(v.name)}${renamed ? `(${str(v.name)})` : ''}${i < e.values.length - 1 ? ',' : renamed ? ';' : ''}`,
  ].map(line => `    ${line}`).join('\n'));
  const text = file.use('java.lang.String');
  const names = `

    private final ${text} stored;

    ${e.name}(${text} stored) {
        this.stored = stored;
    }

    /** The name in requests, answers and the database. */
    @${file.use('java.lang.Override')}
    public ${text} toString() {
        return stored;
    }`;
  return file.text(GENERATED_JAVA, `${doc(e.doc, `The values of ${e.name}, as they are in requests, answers and the database.`)}\npublic enum ${e.name} {\n${values.join('\n')}${renamed ? names : ''}\n}`);
}
