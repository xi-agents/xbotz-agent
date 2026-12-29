// Copy synced docs (../docs, ../skills) into Starlight's content dir.
// One source of truth stays at repo root; generated copies are gitignored.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(site, '..');
const out = join(site, 'src/content/docs');

rmSync(join(out, 'docs'), { recursive: true, force: true });
mkdirSync(join(out, 'docs'), { recursive: true });
cpSync(join(root, 'docs'), join(out, 'docs'), { recursive: true });

// SKILL.md frontmatter is skill metadata, not Starlight's; swap in a title.
const skill = readFileSync(join(root, 'skills/xbotz-agent/SKILL.md'), 'utf8');
const body = skill.replace(/^---\n[\s\S]*?\n---\n/, '');
writeFileSync(
  join(out, 'skill.md'),
  `---\ntitle: xbotz-agent skill\ndescription: Agent playbook for driving a running xbotz server over MCP + events webhook.\n---\n\n${body}`,
);
console.log('prepare-content: docs + skill copied');
