import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// Docs are authored for the upstream Astro site root (/mcp/, /architecture/…);
// rewrite to this site's /xbotz-agent/docs/… paths at build time.
function rewriteLinks() {
  const walk = (node) => {
    if (node.tagName === 'a' && node.properties?.href) {
      let href = node.properties.href;
      if (/^\/(mcp|architecture)(\/|$)/.test(href)) {
        href = `/xbotz-agent/docs${href.endsWith('/') ? href : href + '/'}`;
      } else if (href.endsWith('events-receiver/README.md')) {
        href = 'https://github.com/xi-agents/xbotz-agent/tree/main/events-receiver';
      } else if (/^\.\/[\w-]+\.md$/.test(href)) {
        href = `../${href.slice(2, -3)}/`;
      }
      node.properties.href = href;
    }
    node.children?.forEach(walk);
  };
  return (tree) => walk(tree);
}

export default defineConfig({
  site: 'https://xi-agents.github.io',
  base: '/xbotz-agent',
  markdown: { rehypePlugins: [rewriteLinks] },
  integrations: [
    starlight({
      title: 'xbotz-agent',
      description: 'Skill, MCP and events-webhook docs for external agents driving a running xbotz server.',
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/xi-agents/xbotz-agent' }],
      sidebar: [
        { label: 'Skill', slug: 'skill' },
        {
          label: 'MCP',
          items: [
            { label: 'Overview', slug: 'docs/mcp' },
            { label: 'Bot Config', slug: 'docs/mcp/config' },
            { label: 'Events Webhook', slug: 'docs/mcp/webhook' },
          ],
        },
        { label: 'Events Receiver', slug: 'docs/architecture/events-receiver' },
      ],
    }),
  ],
});
