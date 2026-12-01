// Assembles a cursor-paged method's pages until `nextCursor` is absent, or
// stops at the first reply that is not a page. A blank or repeated cursor
// answers `unavailable` so a broken responder can never spin in a loop.

export async function collectPages<
  Reply extends { status: string },
  Tag extends Reply['status'],
  Item,
>(
  readPage: (cursor?: string) => Promise<Reply>,
  tag: Tag,
  itemsOf: (page: Extract<Reply, { status: Tag }>) => readonly Item[],
): Promise<{ status: Tag; items: Item[] } | Exclude<Reply, { status: Tag }>> {
  const items: Item[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const reply = await readPage(cursor);
    if (reply.status !== tag) return reply as Exclude<Reply, { status: Tag }>;
    const page = reply as Extract<Reply, { status: Tag }> & { nextCursor?: string };
    items.push(...itemsOf(page));
    if (page.nextCursor === undefined) return { status: tag, items };
    if (page.nextCursor === '' || seen.has(page.nextCursor)) {
      return { status: 'unavailable' } as Exclude<Reply, { status: Tag }>;
    }
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
