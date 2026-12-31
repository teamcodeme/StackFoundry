/** Names in the generated Java code. */
import type { ProjectModel } from '../nest/model.js';

const WORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto',
  'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch',
  'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null', '_',
]);
/** Packages that belong to the language, or that the class loader refuses. */
const TAKEN_PACKAGES = new Set(['java', 'javax', 'jdk', 'sun']);

/** Classes that every file sees. An entity or an enum of that name would hide them. */
export const TAKEN_CLASSES: readonly string[] = ['Boolean', 'Double', 'Long', 'Object', 'Override', 'String'];

/** The package of a project: `my-shop` -> `myshop.api`. */
export function basePackage(m: Pick<ProjectModel, 'name'>): string {
  const name = m.name.replaceAll('-', '');
  return `${WORDS.has(name) || TAKEN_PACKAGES.has(name) ? `${name}service` : name}.api`;
}

/** The package of an entity: its name without dashes. */
export function entityPackage(m: Pick<ProjectModel, 'name' | 'domain'>, kebab: string): string {
  return `${basePackage(m)}.modules.${packageName(m.domain, 'domain')}.${packageName(kebab, 'entity')}`;
}

export function packageName(kebab: string, otherwise: string): string {
  const name = kebab.replaceAll('-', '');
  return WORDS.has(name) ? name + otherwise : name;
}

/** Where the source of a class is, below apps/api. */
export const sourceOf = (folder: string, name: string): string => `src/main/java/${folder.replaceAll('.', '/')}/${name}.java`;

/** A field and its accessors. `values` names a parameter next to the fields. */
export const fieldName = (property: string): string => (WORDS.has(property) || property === 'values' ? `${property}Value` : property);
export const upperFirst = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** A constant of an enum. `stored` names the field of one with other names than the database. */
export const constant = (value: string): string => (WORDS.has(value) || value === 'stored' ? `${value}_` : value);
