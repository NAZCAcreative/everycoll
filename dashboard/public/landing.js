'use strict';

// Preserve bookmarks to the briefing sections and dialogs that previously lived at /.
function openBookmarkedBriefing() {
  if (['#discovery', '#preview', '#subscribe', '#login'].includes(location.hash)) {
    location.replace('/briefing' + location.search + location.hash);
  }
}
openBookmarkedBriefing();
window.addEventListener('hashchange', openBookmarkedBriefing);

const art = document.querySelector('.art');
const parallax = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');

function followPointer(event) {
  art.style.setProperty('--shift-x', (event.clientX / innerWidth - .5) * 16 + 'px');
  art.style.setProperty('--shift-y', (event.clientY / innerHeight - .5) * 12 + 'px');
}

function resetPosition() {
  art.style.removeProperty('--shift-x');
  art.style.removeProperty('--shift-y');
}

function syncParallax() {
  if (parallax.matches) {
    window.addEventListener('pointermove', followPointer);
    document.documentElement.addEventListener('pointerleave', resetPosition);
  } else {
    window.removeEventListener('pointermove', followPointer);
    document.documentElement.removeEventListener('pointerleave', resetPosition);
    resetPosition();
  }
}
parallax.addEventListener('change', syncParallax);
syncParallax();
