'use strict';

function createListPagination(bars, heading, redraw, pageSize = 100) {
  let page = 1, pageCount = 1, previousScope;

  function goTo(nextPage) {
    if (nextPage === page || nextPage < 1 || nextPage > pageCount) return;
    page = nextPage;
    redraw();
  }
  function navigate(nextPage) {
    goTo(nextPage);
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  }
  const controls = bars.map((bar, index) => {
    const range = document.createElement('span');
    range.className = 'page-range';
    if (index === 0) range.setAttribute('aria-live', 'polite');
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.textContent = '이전';
    previous.setAttribute('aria-label', '이전 페이지');
    previous.onclick = () => navigate(page - 1);
    const select = document.createElement('select');
    select.setAttribute('aria-label', '페이지 선택');
    select.onchange = () => navigate(Number(select.value));
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = '다음';
    next.setAttribute('aria-label', '다음 페이지');
    next.onclick = () => navigate(page + 1);
    bar.append(range, previous, select, next);
    return { bar, range, previous, select, next };
  });

  return {
    slice(items, scope) {
      if (scope !== previousScope) page = 1;
      previousScope = scope;
      pageCount = Math.max(1, Math.ceil(items.length / pageSize));
      page = Math.min(page, pageCount);
      const start = (page - 1) * pageSize;
      const end = Math.min(start + pageSize, items.length);
      for (const { bar, range, previous, select, next } of controls) {
        bar.hidden = pageCount === 1;
        if (bar.hidden) continue;
        range.textContent = (start + 1).toLocaleString('ko-KR') + '–' + end.toLocaleString('ko-KR') +
          ' / ' + items.length.toLocaleString('ko-KR');
        if (select.options.length !== pageCount) {
          select.replaceChildren(...Array.from({ length: pageCount }, (_, i) =>
            new Option((i + 1) + ' / ' + pageCount + '페이지', String(i + 1))));
        }
        select.value = String(page);
        previous.disabled = page === 1;
        next.disabled = page === pageCount;
      }
      return items.slice(start, end);
    },
    first: () => goTo(1),
    last: () => goTo(pageCount),
  };
}
