import fs from 'node:fs';
import path from 'node:path';

const [kindArg = 'til', ...titleParts] = process.argv.slice(2);
const kind = ['devlog', 'til', 'project'].includes(kindArg) ? kindArg : 'til';
const title = titleParts.join(' ').trim() || `Daily ${kind}`;

const today = new Date().toISOString().slice(0, 10);
const slug = title
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/(^-|-$)/g, '');

const outDir = path.resolve('src/content/blog');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, `${today}-${slug}.md`);

if (fs.existsSync(outPath)) {
  console.error(`Already exists: ${outPath}`);
  process.exit(1);
}

const body =
  kind === 'til'
    ? `Context:\n\n\`\`\`bash\n# command or snippet\n\`\`\`\n`
    : kind === 'project'
      ? `- Repo:\n- Demo:\n\n## Overview\n\n## Key Tradeoffs\n`
      : `## Shipped\n-\n\n## Bottleneck / Bug\n-\n\n## Next\n-\n`;

const content = `---
title: "${title.replace(/"/g, '\\"')}"
description: "Short takeaway from today's work."
pubDate: ${today}
tags: ["${kind}"]
kind: "${kind}"
---

${body}`;

fs.writeFileSync(outPath, content);
console.log(outPath);