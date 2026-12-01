'use strict';

const listPageSizes = [20, 50, 100];
let preferredListPageSize = 20;
try {
  const saved = Number(localStorage.getItem('everycoll.pageSize'));
  if (listPageSizes.includes(saved)) preferredListPageSize = saved;
} catch { /* The selection also works when browser storage is unavailable. */ }

function createListPagination(bars, heading, redraw) {
  let page = 1, pageCount = 1, pageSize = preferredListPageSize, previousScope;

  function settings(scope) {
    if (scope !== previousScope) page = 1;
    else if (pageSize !== preferredListPageSize) page = Math.floor((page-1)*pageSize/preferredListPageSize)+1;
    previousScope = scope;
    pageSize = preferredListPageSize;
    return {page,pageSize};
  }
  function goTo(nextPage) {
    if (nextPage === page || nextPage < 1 || nextPage > pageCount) return;
    page = nextPage;
    return redraw();
  }
  function navigate(nextPage) {
    goTo(nextPage);
    heading.focus({preventScroll:true});
    heading.scrollIntoView({block:'start'});
  }
  const controls = bars.map((bar, index) => {
    const range = document.createElement('span');
    range.className = 'page-range';
    if (index === 0) range.setAttribute('aria-live','polite');
    const sizeLabel = document.createElement('label');
    sizeLabel.className = 'page-size';
    const size = document.createElement('select');
    size.setAttribute('aria-label','페이지당 표시 건수');
    size.replaceChildren(...listPageSizes.map(n => new Option(n + '건', String(n))));
    size.value = String(pageSize);
    size.onchange = () => {
      preferredListPageSize = Number(size.value);
      try { localStorage.setItem('everycoll.pageSize',size.value); } catch { /* Keep the in-memory preference. */ }
      redraw();
    };
    sizeLabel.append('페이지당 ',size);
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.textContent = '이전';
    previous.setAttribute('aria-label','이전 페이지');
    previous.onclick = () => navigate(page-1);
    const select = document.createElement('select');
    select.setAttribute('aria-label','페이지 선택');
    select.onchange = () => navigate(Number(select.value));
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = '다음';
    next.setAttribute('aria-label','다음 페이지');
    next.onclick = () => navigate(page+1);
    bar.append(range,sizeLabel,previous,select,next);
    return {bar,range,size,previous,select,next};
  });

  function show(total, scope, actualPage) {
    settings(scope);
    pageCount = Math.max(1,Math.ceil(total/pageSize));
    page = Math.min(actualPage ?? page,pageCount);
    const start = (page-1)*pageSize;
    const end = Math.min(start+pageSize,total);
    for (const {bar,range,size,previous,select,next} of controls) {
      bar.hidden = total === 0;
      size.value = String(pageSize);
      if (bar.hidden) continue;
      range.textContent = (start+1).toLocaleString('ko-KR') + '–' + end.toLocaleString('ko-KR') + ' / ' + total.toLocaleString('ko-KR');
      if (select.options.length !== pageCount) {
        select.replaceChildren(...Array.from({length:pageCount},(_,i) =>
          new Option((i+1) + ' / ' + pageCount + '페이지',String(i+1))));
      }
      select.value = String(page);
      previous.disabled = page === 1;
      next.disabled = page === pageCount;
    }
    return {start,end};
  }
  return {
    settings, show,
    slice(items,scope) {
      const {start,end} = show(items.length,scope);
      return items.slice(start,end);
    },
    first: () => goTo(1),
    last: () => goTo(pageCount),
    reset: () => { page = 1; },
  };
}
