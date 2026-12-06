// Looks up an element the extension's own HTML always contains; a missing one is a packaging bug.
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`ReelShelf: missing #${id}`);
  return element as T;
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
