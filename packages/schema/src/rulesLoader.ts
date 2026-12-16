import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { StandardCatalogSchema, type StandardCatalog } from './standards.js';

const here = dirname(fileURLToPath(import.meta.url));
const rulesDir = resolve(here, '..', 'rules');

export const EolEntrySchema = z.object({
  major: z.string().min(1),
  eol: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  lts: z.boolean(),
});

export const EolCatalogSchema = z.object({
  catalog_version: z.string().min(1),
  approaching_eol_days: z.number().int().positive(),
  runtimes: z.object({
    node: z.array(EolEntrySchema),
    python: z.array(EolEntrySchema),
    go: z.array(EolEntrySchema),
  }),
  spdx_apache2_compatible: z.array(z.string().min(1)),
  spdx_incompatible: z.array(z.string().min(1)),
});
export type EolCatalog = z.infer<typeof EolCatalogSchema>;

export function loadDefaultStandardsCatalog(): StandardCatalog {
  const raw = readFileSync(resolve(rulesDir, 'default-rules.yaml'), 'utf8');
  return parseStandardsCatalogYaml(raw);
}

export function parseStandardsCatalogYaml(yamlText: string): StandardCatalog {
  const parsed: unknown = parseYaml(yamlText);
  return StandardCatalogSchema.parse(parsed);
}

export function loadEolCatalog(): EolCatalog {
  const raw = readFileSync(resolve(rulesDir, 'eol-catalog.json'), 'utf8');
  const parsed: unknown = JSON.parse(raw);
  return EolCatalogSchema.parse(parsed);
}
