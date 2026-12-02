// When two person names in the diamonds may be the same person, so the diamond form and the Team
// page can suggest one name. A shared first name is not enough: "Julie Volden" and
// "Julie Ingemann Jensen" are two people.

const words = (name: string) => name.trim().toLowerCase().split(/\s+/).filter(Boolean);

/**
 * True when one name is the other ignoring case, or the other with more words after it:
 * "Daniel" and "Daniel Laursen", "Julie Ingemann" and "Julie Ingemann Jensen".
 */
export function maybeSamePerson(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w, i) => w === long[i]);
}

/**
 * The name in `others` that may be the same person as `name`, other than `name` itself. A name
 * that differs only in case wins over a longer or shorter one.
 */
export function similarName(name: string, others: string[]): string | null {
  const candidates = others.filter((k) => k !== name && maybeSamePerson(name, k));
  const x = name.trim().toLowerCase();
  return candidates.find((k) => k.trim().toLowerCase() === x) ?? candidates[0] ?? null;
}
