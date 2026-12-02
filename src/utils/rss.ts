// h/t
// https://blog.damato.design/posts/astro-rss-mdx/
// https://github.com/SapphoSys/sapphic.moe/blob/bba42568f0371838ac4de9a2434ff84ca919ad1e/src/pages/rss.xml.ts

import rss from '@astrojs/rss';
import { getCollection, render } from 'astro:content';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { getContainerRenderer as getMDXRenderer } from '@astrojs/mdx/container-renderer';
import reactRenderer from '@astrojs/react/server.js';
import svelteRenderer from '@astrojs/svelte/server.js';
import { loadRenderers } from 'astro:container';

// Strip ANSI color codes from text
function stripAnsiCodes(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '').replace(/\[(\d+)m/g, '');
}

// Feed readers cannot hydrate islands. Drop scripts, styles, slot templates and
// anything marked data-feed="hide", and unwrap Astro's island elements so only
// the server-rendered HTML remains.
export function cleanFeedHtml(html: string): string {
  return (
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '')
      .replace(
        /<([a-z][a-z0-9-]*)\b[^>]*\bdata-feed="hide"[^>]*>[\s\S]*?<\/\1>/gi,
        ''
      )
      .replace(/<\/?astro-(?:island|slot|static-slot)\b[^>]*>/gi, '')
      // Author and generator notes, such as the one atop every link post.
      .replace(/<!--[\s\S]*?-->/g, '')
  );
}

// Add RSS footer with thank you message
export function addRSSFooter(htmlContent: string): string {
  return (
    htmlContent +
    `<hr style="margin-top: 2em; margin-bottom: 1em; border: none; border-top: 1px solid #ccc;" />
<p style="font-style: italic; color: #666;">Thanks for reading via RSS!</p>
`
  );
}

export async function generateRSSFeed(context: { site: string }) {
  // Set up MDX renderer
  const renderers = await loadRenderers([getMDXRenderer()]);
  const container = await AstroContainer.create({ renderers });

  container.addServerRenderer({
    name: '@astrojs/react',
    renderer: reactRenderer,
  });
  container.addServerRenderer({
    name: '@astrojs/svelte',
    renderer: svelteRenderer,
  });

  // Get posts, TILs, and RSS content that are not drafts
  const posts = await getCollection('posts', ({ data }) => !data.draft);
  const tils = await getCollection('til', ({ data }) => !data.draft);
  const rssContent = await getCollection('rss', ({ data }) => !data.draft);

  // Combine and sort all items by creation date
  const allItems = [...posts, ...tils, ...rssContent];
  const sortedItems = allItems.sort((a, b) => {
    // RSS content uses 'date' field, others use 'createdAt'
    const dateA = a.collection === 'rss' ? a.data.date : a.data.createdAt;
    const dateB = b.collection === 'rss' ? b.data.date : b.data.createdAt;
    return new Date(dateB).getTime() - new Date(dateA).getTime();
  });

  // Map items to RSS format with full content
  const items = await Promise.all(
    sortedItems.map(async (item) => {
      // Render MDX content to HTML
      let htmlContent = '';
      try {
        const { Content } = await render(item);
        htmlContent = await container.renderToString(Content);
        // Strip ANSI color codes that may be present in code blocks
        htmlContent = cleanFeedHtml(stripAnsiCodes(htmlContent));
      } catch (error) {
        console.warn(`Failed to render MDX for ${item.id}:`, error);
        htmlContent = `<p>${(item.data as Record<string, any>).description || ''}</p>`;
      }

      // Add RSS footer with thank you message
      htmlContent = addRSSFooter(htmlContent);

      // Determine the correct link path based on collection
      const linkPath =
        item.collection === 'posts'
          ? `/posts/${item.id}/`
          : item.collection === 'til'
            ? `/til/${item.id}/`
            : `/rss/${item.id}/`;

      // Use appropriate date field based on collection
      const pubDate =
        item.collection === 'rss' ? item.data.date : item.data.createdAt;

      const itemData = item.data as Record<string, any>;
      return {
        title: item.data.title,
        pubDate,
        description:
          (itemData.description as string | undefined) || item.data.title,
        link: linkPath,
        customData: `<content:encoded><![CDATA[${htmlContent}]]></content:encoded>`,
      };
    })
  );

  const response = await rss({
    title: 'Thought Eddies',
    description: 'An experimental digital garden by Dan Corin',
    site: context.site,
    items,
    xmlns: {
      content: 'http://purl.org/rss/1.0/modules/content/',
    },
    stylesheet: '/rss-style.css',
  });

  response.headers.set('Access-Control-Allow-Origin', '*');
  return response;
}
