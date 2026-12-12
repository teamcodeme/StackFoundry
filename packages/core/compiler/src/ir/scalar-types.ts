/** Scalar type names per dialect. */
import type { ScalarKind } from './schema.js';

export const JDL_TYPES: Readonly<Record<string, ScalarKind>> = {
  String: 'string', Integer: 'integer', Long: 'long', BigDecimal: 'decimal', Float: 'float', Double: 'double', Boolean: 'boolean',
  LocalDate: 'date', ZonedDateTime: 'zonedDateTime', Instant: 'instant', Duration: 'duration', UUID: 'uuid',
  Blob: 'blob', AnyBlob: 'blob', ImageBlob: 'imageBlob', TextBlob: 'text',
  // StackFoundry extensions to JDL (documented in the compatibility matrix)
  Json: 'json', JSON: 'json', LocalTime: 'time',
};

/** GDL type keywords are case-insensitive (keys are lower case). */
export const GDL_TYPES: Readonly<Record<string, ScalarKind>> = {
  string: 'string', text: 'text', int: 'integer', integer: 'integer', long: 'long', float: 'float', double: 'double',
  bigdecimal: 'decimal', bool: 'boolean', boolean: 'boolean', date: 'date', localdate: 'date', time: 'time',
  datetime: 'instant', instant: 'instant', zoneddatetime: 'zonedDateTime', duration: 'duration', uuid: 'uuid',
  json: 'json', jsonb: 'json', blob: 'blob', anyblob: 'blob', imageblob: 'imageBlob', textblob: 'text',
};

