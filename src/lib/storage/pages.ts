// Assembles a cursor-paged method's pages until `nextCursor` is absent, or
// stops at the first reply that is not a page. A blank or repeated cursor, or
// a continuation page whose item keys overlap an already-seen item, answers
// `unavailable` so neither a broken responder nor a mixed-version continuation
// can spin in a loop or silently duplicate rows.

export async function collectPages<
  Reply extends { status: string },
  Tag extends Reply['status'],
  Item,
>(
  readPage: (cursor?: string) => Promise<Reply>,
  tag: Tag,
  itemsOf: (page: Extract<Reply, { status: Tag }>) => readonly Item[],
  keyOf?: (item: Item) => string,
): Promise<{ status: Tag; items: Item[] } | Exclude<Reply, { status: Tag }>> {
  const items: Item[] = [];
  const seenCursors = new Set<string>();
  const seenKeys = keyOf ? new Set<string>() : null;
  let cursor: string | undefined;
  for (;;) {
    const reply = await readPage(cursor);
    if (reply.status !== tag) return reply as Exclude<Reply, { status: Tag }>;
    const page = reply as Extract<Reply, { status: Tag }> & { nextCursor?: string };
    const pageItems = itemsOf(page);
    if (seenKeys && keyOf) {
      for (const item of pageItems) {
        const key = keyOf(item);
        if (seenKeys.has(key)) {
          return { status: 'unavailable' } as Exclude<Reply, { status: Tag }>;
        }
        seenKeys.add(key);
      }
    }
    items.push(...pageItems);
    if (page.nextCursor === undefined) return { status: tag, items };
    if (page.nextCursor === '' || seenCursors.has(page.nextCursor)) {
      return { status: 'unavailable' } as Exclude<Reply, { status: Tag }>;
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
