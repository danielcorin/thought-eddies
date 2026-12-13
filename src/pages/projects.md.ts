import type { APIRoute } from 'astro';
import {
  createErrorResponse,
  createMarkdownResponse,
} from '@utils/markdownEndpoints';
import timeline from '../data/project-timeline.json';
import type { TimelineData } from '@components/ProjectTimeline';

export const prerender = true;

const data = timeline as unknown as TimelineData;
const num = new Intl.NumberFormat('en-US');

// The Markdown copy of /projects, the project timeline.
export const GET: APIRoute = async () => {
  try {
    const years = [
      ...new Set(data.projects.map((p) => p.first.slice(0, 4))),
    ].sort();
    const named = data.projects.filter((p) => p.name);

    let content = `# Projects

My software projects since ${years[0]}, as of ${data.asOf}. Projects with a public repository or a write-up are named; the rest are counted by category. Lines added excludes lockfiles, data files, and generated code.

## Projects started per year

| Category | ${years.join(' | ')} |
| --- | ${years.map(() => '---:').join(' | ')} |
`;
    data.categories.forEach((category, i) => {
      const counts = years.map(
        (y) =>
          data.projects.filter((p) => p.category === i && p.first.startsWith(y))
            .length
      );
      content += `| ${category} | ${counts.join(' | ')} |\n`;
    });

    content += `\n## Public projects\n\n| Project | Category | First commit | Last commit | Commits | Lines added |\n| --- | --- | --- | --- | ---: | ---: |\n`;
    for (const p of named) {
      const link = p.page ? `[${p.name}](${p.page})` : `[${p.name}](${p.url})`;
      content += `| ${link} | ${data.categories[p.category]} | ${p.first} | ${p.last} | ${num.format(p.commits)} | ${num.format(p.added)} |\n`;
    }

    return createMarkdownResponse(content);
  } catch (error) {
    return createErrorResponse(error);
  }
};
