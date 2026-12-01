import { catalog } from './chart.mjs';

const studioCatalog = JSON.stringify(catalog).replaceAll('<', '\\u003c');

export function renderStudio(html) {
  return html.replace('<!-- studio-catalog -->', () =>
    '<script id="studioCatalog" type="application/json">' + studioCatalog + '</script>');
}
