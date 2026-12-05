import type { Dict } from './i18n';
import { createClip, createCollection, listCollections, updateClip } from './db';

/**
 * Sample cards for first-run. Reuses the "getting started" collection when it
 * already exists, so repeated clicks never pile up duplicates.
 */
export async function seedDemoCards(t: Dict): Promise<number> {
  const collections = await listCollections();
  const col = collections.find((c) => c.name === t.welcomeDemoCollection)
    ?? await createCollection(t.welcomeDemoCollection);

  const rows: Array<[string, string]> = [
    [t.demoQ1, t.demoN1],
    [t.demoQ2, t.demoN2],
    [t.demoQ3, t.demoN3],
  ];

  for (const [quote, note] of rows) {
    const clip = await createClip({
      quote,
      note,
      tags: [t.demoTags],
      source: { url: 'https://example.com/marklet', title: 'Marklet · 示例 / Sample' },
    });
    await updateClip(clip.id, { collectionId: col.id });
  }
  return rows.length;
}