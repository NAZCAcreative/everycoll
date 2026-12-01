'use strict';

function createArchiveCalendar(onSelect) {
  const get = id => document.getElementById(id);
  const picker = get('archiveCalendar');
  const grid = get('calendarDays');
  const prev = get('calendarPrev'), next = get('calendarNext');
  let dates = [], selected = '', month = '', status = '';
  function choose(day) {
    picker.open = false;
    picker.querySelector('summary').focus();
    onSelect(day);
  }
  function render() {
    const months = [...new Set(dates.map(day => day.slice(0, 7)))].sort();
    const previous = months.filter(m => m < month).at(-1);
    const following = months.find(m => m > month);
    prev.disabled = !previous;
    next.disabled = !following;
    prev.onclick = () => { month = previous; render(); };
    next.onclick = () => { month = following; render(); };
    grid.replaceChildren();
    if (!month) { get('calendarMonth').textContent = status ? '수집 날짜' : '수집 기록 없음'; return; }
    const [year, number] = month.split('-').map(Number);
    get('calendarMonth').textContent = year + '년 ' + number + '월';
    for (const label of '일월화수목금토') {
      const weekday = document.createElement('span');
      weekday.textContent = label;
      weekday.setAttribute('aria-hidden', 'true');
      grid.append(weekday);
    }
    const first = new Date(month + '-01T00:00:00Z');
    const end = new Date(Date.UTC(year, number, 0)).getUTCDate();
    for (let i = 1; i <= end; i++) {
      const day = month + '-' + String(i).padStart(2, '0');
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = !dates.includes(day);
      button.textContent = String(i);
      button.setAttribute('aria-label', day + (button.disabled ? ' 수집 기록 없음' : ' 수집 기록'));
      button.setAttribute('aria-pressed', String(day === selected));
      if (i === 1) button.style.gridColumnStart = String(first.getUTCDay() + 1);
      button.onclick = () => choose(day);
      grid.append(button);
    }
  }
  get('calendarLatest').onclick = () => choose('');
  picker.addEventListener('keydown', event => {
    if (event.key === 'Escape') { picker.open = false; picker.querySelector('summary').focus(); }
  });
  document.addEventListener('click', event => { if (!picker.contains(event.target)) picker.open = false; });
  return (available, day, message = '') => {
    const keepMonth = picker.open && selected === day && available.some(entry => entry.startsWith(month + '-'));
    dates = available;
    selected = day;
    status = message;
    if (!keepMonth) month = (/^\d{4}-\d{2}-\d{2}$/.test(day) ? day : dates[0])?.slice(0, 7) || '';
    get('archiveDateLabel').textContent = selected ? '수집일 · ' + selected : '수집 달력';
    get('calendarStatus').textContent = status;
    get('calendarStatus').hidden = !status;
    render();
  };
}
