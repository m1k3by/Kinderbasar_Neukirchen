import { Prisma } from '@prisma/client';
import { prisma } from '@/app/lib/prisma';
import { fileTypeOrPdf } from '@/app/lib/posts';

export const dynamic = 'force-dynamic';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export async function GET(request: Request) {
  try {
    const origin = new URL(request.url).origin;
    const posts = await prisma.post.findMany({
      where: { isPublished: true },
      orderBy: { publishedAt: 'desc' },
      take: 20,
      select: { id: true, title: true, body: true, fileType: true, publishedAt: true },
    });
    // RSS 2.0 verlangt die Länge im enclosure. Die Datenbank misst sie, statt dass jeder Abruf
    // des öffentlichen Feeds bis zu 20 Anhänge lädt.
    const fileSizes = posts.length > 0
      ? await prisma.$queryRaw<{ id: string; fileSize: number | null }[]>`
          SELECT id, octet_length("fileData") AS "fileSize" FROM "Post" WHERE id IN (${Prisma.join(posts.map(p => p.id))})
        `
      : [];
    const fileSizeById = new Map(fileSizes.map(row => [row.id, row.fileSize]));
    const items = posts
      .map(p => {
        const fileSize = fileSizeById.get(p.id);
        const enclosure = fileSize != null
          ? `\n      <enclosure url="${esc(`${origin}/api/posts/${p.id}/datei`)}" type="${esc(fileTypeOrPdf(p.fileType))}" length="${fileSize}"/>`
          : '';
        return `    <item>
      <title>${esc(p.title)}</title>
      <description>${esc(p.body)}</description>
      <pubDate>${(p.publishedAt ?? new Date(0)).toUTCString()}</pubDate>
      <guid isPermaLink="false">${esc(p.id)}</guid>
      <link>${esc(`${origin}/neuigkeiten/${p.id}`)}</link>${enclosure}
    </item>`;
      })
      .join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Kinderbasar Neukirchen – Neuigkeiten</title>
    <link>${esc(origin)}/</link>
    <description>Neuigkeiten vom Kinderbasar Neukirchen</description>
    <language>de-de</language>
    <atom:link href="${esc(origin)}/feed.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
    return new Response(xml, {
      headers: {
        'Content-Type': 'application/rss+xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      },
    });
  } catch (error) {
    console.error('GET /feed.xml error:', error);
    return new Response('Fehler', { status: 500 });
  }
}
