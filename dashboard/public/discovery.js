'use strict';
(() => {
  const get = id => document.getElementById(id);
  const review = get('discoveryReview'), summary = get('discoverySummary');
  // The studio's collection summary. The briefing page reads the same report in briefing-news.js.
  if (!summary || !review) return;
  const count = n => Number(n).toLocaleString('ko-KR');
  const time = s => new Date(s).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hour12:false});
  let pending;
  async function load() {
    pending?.abort();
    const request=new AbortController(); pending=request;
    const date=get('discoveryDay')?.value;
    summary.textContent='관측 기록을 불러오는 중…';
    get('discoveryComparison').textContent='';
    try {
      const res=await fetch('/api/discovery'+(date?'?date='+encodeURIComponent(date):''),{signal:request.signal});
      if(res.status===404) { summary.textContent='이 날짜에 보관된 수집 기록이 없습니다.'; return; }
      if(!res.ok) throw new Error();
      const r=await res.json();
      if(request!==pending) return;
      get('discoveryDay').value=r.day;
      summary.textContent=r.day+' 한국시간 · 고유 영상 '+count(r.uniqueVideos)+' / '+count(r.target)+'편 · '+
        (r.uniqueVideos>=r.target?'목표 달성':count(r.target-r.uniqueVideos)+'편 남음');
      get('discoveryComparison').textContent='기록 시작 이후 첫 발견 '+count(r.firstSeen)+'편 · 이전에 발견한 영상 '+count(r.continuing)+
        '편 · 3시간 이상 간격으로 재관측 '+count(r.reobserved)+'편 · 급상승 기준 충족 '+count(r.risingCount)+'편'+
        (r.trendMatches==null?'':' · 현지 급상승 검색어와 제목 일치 '+count(r.trendMatches)+'편')+
        (r.medianDiscoveryHours==null?'':' · 급상승 영상 게시 후 첫 발견까지 중앙값 '+count(r.medianDiscoveryHours)+'시간')+
        (r.lastPass?.status==='partial'?' · '+time(r.lastPass.at)+' KST 추가 탐색 일부 미완료':'');
    } catch {
      if(!request.signal.aborted) summary.textContent='관측 기록을 불러오지 못했습니다.';
    }
  }
  review.addEventListener('toggle',()=>{if(review.open) load();});
  get('discoveryDay').addEventListener('change',load);
  if(location.hash==='#discoveryReview') review.open=true;
})();
