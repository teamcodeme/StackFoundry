/**
 * Patterns of the schema are JavaScript regular expressions, because the contract (JSON Schema) and the web clients use them
 * as they are. RE2, the engine of Go's regexp package and of RE2/J, has no look-around and no back-references, and reads some
 * escapes in another way. This writes the same pattern for RE2, or says why there is none.
 */
export type GoPattern = { readonly pattern: string; readonly error?: never } | { readonly error: string; readonly pattern?: never };

/** What `\s` means in JavaScript. */
const SPACE = '\\t\\n\\v\\f\\r \\x{A0}\\x{1680}\\x{2000}-\\x{200A}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}\\x{FEFF}';
const MOST_REPEATS = 1000;

class Unsupported extends Error {}

export function goPattern(source: string): GoPattern {
  try {
    return { pattern: convert(source) };
  } catch (error) {
    if (error instanceof Unsupported) return { error: error.message };
    throw error;
  }
}

function convert(source: string): string {
  let out = '';
  for (let i = 0; i < source.length;) {
    const rest = source.slice(i);
    if (rest.startsWith('\\')) {
      const escape = readEscape(rest, false);
      out += escape.text;
      i += escape.length;
    } else if (rest.startsWith('[')) {
      const set = readClass(rest);
      out += set.text;
      i += set.length;
    } else if (/^\(\?<?[=!]/.test(rest)) {
      throw new Unsupported('RE2 has no look-ahead and no look-behind');
    } else if (rest.startsWith('.')) {
      out += '[^\\n\\r\\x{2028}\\x{2029}]';
      i++;
    } else {
      const repeat = /^\{(\d+)(?:,(\d*))?\}/.exec(rest);
      if (repeat && [repeat[1], repeat[2]].some(n => Number(n ?? 0) > MOST_REPEATS)) throw new Unsupported(`RE2 repeats at most ${MOST_REPEATS} times`);
      out += repeat ? repeat[0] : rest[0]!;
      i += repeat ? repeat[0].length : 1;
    }
  }
  return out;
}

interface Part { readonly text: string; readonly length: number; /** Stands for several characters, such as \d. */ readonly many?: boolean }

const hex = (code: string): string => `\\x{${code.toUpperCase()}}`;

function readEscape(rest: string, inClass: boolean): Part {
  const unicode = /^\\u([0-9a-fA-F]{4})/.exec(rest) ?? /^\\x([0-9a-fA-F]{2})/.exec(rest);
  if (unicode) return { text: hex(unicode[1]!), length: unicode[0].length };
  const control = /^\\c([A-Za-z])/.exec(rest);
  if (control) return { text: hex((control[1]!.toUpperCase().charCodeAt(0) - 64).toString(16)), length: 3 };
  const char = rest[1];
  if (char === undefined) throw new Unsupported('the pattern ends with a backslash');
  if (/[1-9]/.test(char) || (char === 'k' && rest.includes('<'))) throw new Unsupported('RE2 has no back-references');
  if (/[dDwW]/.test(char)) return { text: `\\${char}`, length: 2, many: true };
  if (char === 's') return { text: inClass ? SPACE : `[${SPACE}]`, length: 2, many: true };
  // Inside a set Go cannot leave out a set: there its own \S has to do, which lacks only the rare spaces.
  if (char === 'S') return { text: inClass ? '\\S' : `[^${SPACE}]`, length: 2, many: true };
  if (/[nrtfv]/.test(char)) return { text: `\\${char}`, length: 2 };
  if (char === '0') return { text: '\\x{0}', length: 2 };
  if (/[bB]/.test(char)) return { text: inClass ? (char === 'b' ? '\\x{8}' : 'B') : `\\${char}`, length: 2 };
  if (/[A-Za-z]/.test(char)) return { text: char, length: 2 };
  // Go accepts a backslash only before ASCII punctuation.
  return { text: /[!-/:-@[-`{-~]/.test(char) ? `\\${char}` : char, length: 2 };
}

function readClass(rest: string): Part {
  if (rest.startsWith('[^]')) return { text: '(?s:.)', length: 3 };
  if (rest.startsWith('[]')) throw new Unsupported('an empty set matches nothing');
  const negated = rest.startsWith('[^');
  let i = negated ? 2 : 1;
  let text = negated ? '[^' : '[';
  let afterMany = false;
  while (i < rest.length && rest[i] !== ']') {
    if (rest[i] === '\\') {
      const escape = readEscape(rest.slice(i), true);
      text += escape.text;
      afterMany = escape.many === true;
      i += escape.length;
      continue;
    }
    // A dash next to a set such as \d is the character itself.
    const plainDash = rest[i] === '-' && (afterMany || /^-\\[dDwWsS]/.test(rest.slice(i)));
    text += rest[i] === '[' ? '\\[' : plainDash ? '\\-' : rest[i]!;
    afterMany = false;
    i++;
  }
  if (i >= rest.length) throw new Unsupported('a set is not closed');
  return { text: `${text}]`, length: i + 1 };
}
