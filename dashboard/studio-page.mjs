import { catalog } from './chart.mjs';

// The page lists only the countries still being collected.
export function renderStudio(html, countries = catalog.countries) {
  const studioCatalog = JSON.stringify({ ...catalog, countries }).replaceAll('<', '\\u003c');
  return html.replace('<!-- studio-catalog -->', () =>
    '<script id="studioCatalog" type="application/json">' + studioCatalog + '</script>');
}
