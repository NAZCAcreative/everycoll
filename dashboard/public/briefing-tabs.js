'use strict';

function onBriefingTabOpen(name, start) {
  const panel = document.getElementById(name);
  if (panel.hidden) panel.addEventListener('briefing-open', start, {once: true});
  else start();
}

let briefingOptionsRequest;
function readBriefingOptions() {
  if (!briefingOptionsRequest || Date.now() >= briefingOptionsRequest.until) {
    const entry = {until: Infinity};
    entry.read = fetch('/api/briefing/options', {signal: AbortSignal.timeout(45_000)}).then(response => {
      if (!response.ok) throw new Error('unavailable');
      return response.json();
    }).then(options => {
      entry.until = Date.now() + 60_000;
      return options;
    }).catch(error => {
      if (briefingOptionsRequest === entry) briefingOptionsRequest = null;
      throw error;
    });
    briefingOptionsRequest = entry;
  }
  return briefingOptionsRequest.read;
}

// The briefing is read one part at a time: the day's rising videos, the keyword
// forecast, or the keywords of a field. Each part keeps its place in the address.
(() => {
  const tabs = [...document.querySelectorAll('[data-brief-tab]')];
  if (!tabs.length) return;
  const panel = tab => document.getElementById(tab.dataset.briefTab);
  function open(name, {focus = false, record = false} = {}) {
    const chosen = tabs.find(tab => tab.dataset.briefTab === name);
    if (!chosen) return false;
    for (const tab of tabs) {
      const on = tab === chosen;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      panel(tab).hidden = !on;
    }
    document.body.dataset.briefTab = name;
    panel(chosen).dispatchEvent(new Event('briefing-open'));
    if (focus) chosen.focus();
    if (record) {
      history.replaceState(history.state, '', location.pathname + location.search + '#' + name);
      // A long part left scrolled down would open the next one in its middle.
      const bar = chosen.closest('.brief-tabs-bar');
      if (bar && bar.getBoundingClientRect().top <= 0) panel(chosen).scrollIntoView({block: 'start'});
    }
    return true;
  }
  for (const [index, tab] of tabs.entries()) {
    tab.onclick = () => open(tab.dataset.briefTab, {record: true});
    tab.onkeydown = event => {
      const step = {ArrowRight: 1, ArrowLeft: -1}[event.key];
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : step && tabs[(index + step + tabs.length) % tabs.length];
      if (!next) return;
      event.preventDefault();
      open(next.dataset.briefTab, {focus: true, record: true});
    };
  }
  // Other marks in the address, such as the subscription dialog's, are left alone.
  window.addEventListener('hashchange', () => open(location.hash.slice(1)));
  if (!open(location.hash.slice(1))) open(tabs[0].dataset.briefTab);
})();
