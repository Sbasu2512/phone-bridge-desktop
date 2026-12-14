// Copies the files TypeScript does not compile (page, styles, icons) next to the compiled code in out/src/.
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(join(root, 'out', 'src'), { recursive: true });
for (const name of ['index.html', 'styles.css', 'icons']) {
  await cp(join(root, 'src', name), join(root, 'out', 'src', name), { recursive: true });
}
