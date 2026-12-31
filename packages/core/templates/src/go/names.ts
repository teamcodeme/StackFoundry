/** Names in the generated Go code. */

/** `loyaltyPoints` -> `LoyaltyPoints`, `blogId` -> `BlogID`. */
export const exported = (name: string): string => {
  const text = name.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => next?.toUpperCase() ?? '');
  return (text.charAt(0).toUpperCase() + text.slice(1)).replace(/Id$/, 'ID');
};

/** `IN_STOCK` -> `InStock`; names of one or two letters, such as `XL`, stay as they are. */
export const constant = (value: string): string =>
  (value.length <= 2 ? value : value.split(/[^A-Za-z0-9]+/).filter(Boolean).map(part => part.charAt(0).toUpperCase() + (part === part.toUpperCase() ? part.slice(1).toLowerCase() : part.slice(1))).join(''));

/** Gives out names once: a second `Size` becomes `Size2`. */
export class Names {
  private readonly taken: Set<string>;

  constructor(reserved: Iterable<string> = []) { this.taken = new Set(reserved); }

  take(name: string): string {
    let free = name;
    for (let i = 2; this.taken.has(free); i++) free = `${name}${i}`;
    this.taken.add(free);
    return free;
  }
}
