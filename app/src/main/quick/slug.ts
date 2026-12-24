// Slugs for quick changes ("edit-<words>") and manual edits ("manual-<words>"), unique within the project.
import { SLUG_RE } from "../workers/manager";

/** Longest slug the worker manager accepts (SLUG_RE: 2–31 chars). */
const MAX_SLUG = 31;
/** Room kept for a "-NN" suffix. */
const SUFFIX_ROOM = 3;

/** Lower-case kebab of the first `maxWords` words: "Make the frog boss greener!" → "make-the-frog-boss-greener". */
export function kebabWords(title: string, maxWords = 5): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/'/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, maxWords)
    .join("-");
}

/** `<prefix>-<kebab of title>`, cut at a word boundary so a suffix still fits. Falls back to `<prefix>-change`. */
export function baseSlug(prefix: string, title: string): string {
  const words = kebabWords(title).split("-").filter(Boolean);
  let slug = prefix;
  for (const w of words) {
    const next = `${slug}-${w}`;
    if (next.length > MAX_SLUG - SUFFIX_ROOM) break;
    slug = next;
  }
  if (slug === prefix) slug = `${prefix}-change`;
  return slug.slice(0, MAX_SLUG - SUFFIX_ROOM).replace(/-+$/, "");
}

/** The first of `base`, `base-2`, `base-3`, … that `taken` says is free. */
export async function uniqueSlug(prefix: string, title: string, taken: (slug: string) => boolean | Promise<boolean>): Promise<string> {
  const base = baseSlug(prefix, title);
  for (let n = 1; n < 100; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!SLUG_RE.test(slug)) continue;
    if (!(await taken(slug))) return slug;
  }
  throw new Error(`Couldn't find a free name for "${title}". Remove some old workers and try again.`);
}
