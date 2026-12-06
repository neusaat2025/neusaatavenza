import { EXPENSE_CATEGORY_CATALOGUE } from './source-contract.js';
import { payrollEndpoint } from './delivery.js';

type CatalogueConfiguration = { capabilities?: string[]; categories: { code: string }[] };

/** Publish only missing definitions. HRMS owns existing availability and mappings. */
export async function publishMissingExpenseCategories(
  integration: { baseUrl: string; apiKey: string },
  configuration: CatalogueConfiguration,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  if (!configuration.capabilities?.includes('expense-catalogue-v1')) return [];
  const existing = new Set(configuration.categories.map(category => category.code));
  const categories = EXPENSE_CATEGORY_CATALOGUE.filter(category => !existing.has(category.code))
    .map(({ code, label }) => ({ code, label, active: true }));
  if (!categories.length) return [];
  const response = await fetcher(payrollEndpoint(integration.baseUrl, 'catalogues/expense-categories'), {
    method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${integration.apiKey}`, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ categories }),
  });
  if (!response.ok) throw Object.assign(new Error(
    `HRMS expense category synchronization returned HTTP ${response.status}. Check that the existing HRMS API key has the avenza:catalogue scope, then retry Sync now.`,
  ), { statusCode: 502 });
  return categories.map(category => category.code);
}

export function verifyPublishedExpenseCategories(configuration: CatalogueConfiguration, published: string[]) {
  const existing = new Set(configuration.categories.map(category => category.code));
  if (published.some(code => !existing.has(code))) throw Object.assign(new Error(
    'HRMS has not returned the published expense categories. Retry Sync now; the previous configuration remains in use.',
  ), { statusCode: 502 });
}
