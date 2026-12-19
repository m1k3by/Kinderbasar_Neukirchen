import { describe, it, expect, vi, beforeEach } from 'vitest';

const prismaMock = vi.hoisted(() => ({ post: { findMany: vi.fn() }, $queryRaw: vi.fn() }));
vi.mock('@/app/lib/prisma', () => ({ prisma: prismaMock }));

import { GET } from '@/app/feed.xml/route';

const get = () => GET(new Request('https://basar.example/feed.xml'));

/** SQL-Text des getaggten Template-Aufrufs, normalisiert auf einfache Leerzeichen. */
function sqlOfQueryRaw(): string {
  const strings = prismaMock.$queryRaw.mock.calls[0][0] as string[];
  return strings.join(' ? ').replace(/\s+/g, ' ').trim();
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.post.findMany.mockResolvedValue([
    {
      id: 'a1',
      title: `T <&> "'`,
      body: 'Zeile <b>1</b> & 2',
      fileType: 'image/png',
      publishedAt: new Date('2026-11-01T10:00:00Z'),
    },
    { id: 'b2', title: 'Ohne Datei', body: 'x', fileType: null, publishedAt: new Date('2026-10-01T10:00:00Z') },
  ]);
  prismaMock.$queryRaw.mockResolvedValue([
    { id: 'a1', fileSize: 8 },
    { id: 'b2', fileSize: null },
  ]);
});

describe('GET /feed.xml', () => {
  it('fragt nur veröffentlichte Beiträge ab, neueste 20', async () => {
    await get();
    const arg = prismaMock.post.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ isPublished: true });
    expect(arg.orderBy).toEqual({ publishedAt: 'desc' });
    expect(arg.take).toBe(20);
  });

  // Der Feed ist öffentlich. Mit fileData lud jeder Abruf bis zu 20 Anhänge zu je 4 MB, nur
  // um deren Länge zu drucken.
  it('lädt keine Dateiinhalte, die Länge kommt aus einer einzigen Abfrage mit octet_length', async () => {
    await get();
    expect(prismaMock.post.findMany.mock.calls[0][0].select).toEqual({
      id: true, title: true, body: true, fileType: true, publishedAt: true,
    });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlOfQueryRaw()).toBe('SELECT id, octet_length("fileData") AS "fileSize" FROM "Post" WHERE id IN ( ? )');
    expect(prismaMock.$queryRaw.mock.calls[0][1].values).toEqual(['a1', 'b2']);
  });

  it('ohne Beiträge keine Längenabfrage', async () => {
    prismaMock.post.findMany.mockResolvedValue([]);
    const res = await get();
    expect(res.status).toBe(200);
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });

  it('Cache-Control für CDN-Cache', async () => {
    const res = await get();
    expect(res.headers.get('Cache-Control')).toBe('public, s-maxage=300, stale-while-revalidate=600');
  });

  it('Content-Type RSS und absolute URLs', async () => {
    const res = await get();
    expect(res.headers.get('Content-Type')).toBe('application/rss+xml; charset=utf-8');
    const xml = await res.text();
    expect(xml).toContain('<rss version="2.0"');
    expect(xml).toContain('<atom:link href="https://basar.example/feed.xml" rel="self"');
    expect(xml).toContain('<link>https://basar.example/neuigkeiten/a1</link>');
    expect(xml).toContain('<guid isPermaLink="false">a1</guid>');
    expect(xml).toContain('<pubDate>Sun, 01 Nov 2026 10:00:00 GMT</pubDate>');
  });

  it('escaped alle fünf Zeichen in Titel und Text', async () => {
    const xml = await (await get()).text();
    expect(xml).toContain('<title>T &lt;&amp;&gt; &quot;&apos;</title>');
    expect(xml).toContain('Zeile &lt;b&gt;1&lt;/b&gt; &amp; 2');
    expect(xml).not.toContain('<b>');
  });

  it('enclosure nur bei Datei, mit Länge', async () => {
    const xml = await (await get()).text();
    expect(xml.match(/<enclosure /g)).toHaveLength(1);
    expect(xml).toContain(
      '<enclosure url="https://basar.example/api/posts/a1/datei" type="image/png" length="8"/>',
    );
  });

  it('enclosure: fileType null (Altzeile) -> application/pdf', async () => {
    prismaMock.post.findMany.mockResolvedValue([
      { id: 'c3', title: 'Alt', body: 'x', fileType: null, publishedAt: new Date() },
    ]);
    prismaMock.$queryRaw.mockResolvedValue([{ id: 'c3', fileSize: 5 }]);
    const xml = await (await get()).text();
    expect(xml).toContain('type="application/pdf" length="5"');
  });
});
