'use strict';
(() => {
  const get = id => document.getElementById(id);
  const review = get('discoveryReview'), summary = get('discoverySummary');
  if (!summary) return;
  const count = n => Number(n).toLocaleString('ko-KR');
  const routes={country_chart:'국가 차트',category_chart:'분야 차트',topic_search:'분야 검색',channel_upload:'현지 채널 업로드',
    trend_search:'현지 급상승 검색어',exploration:'새 채널 탐색'};
  const time = s => new Date(s).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hour12:false});
  const make = (tag,text) => { const el=document.createElement(tag); el.textContent=text; return el; };
  function videoLink(v) {
    const a=make('a',v.title);
    a.href='https://www.youtube.com/watch?v='+encodeURIComponent(v.id);
    a.target='_blank'; a.rel='noopener noreferrer';
    return a;
  }
  let pending;
  async function load() {
    pending?.abort();
    const request=new AbortController(); pending=request;
    const date=get('discoveryDay')?.value;
    summary.textContent='관측 기록을 불러오는 중…';
    if(review) get('discoveryComparison').textContent='';
    try {
      const res=await fetch('/api/discovery'+(date?'?date='+encodeURIComponent(date):''),{signal:request.signal});
      if(res.status===404) { summary.textContent='이 날짜에 보관된 수집 기록이 없습니다.'; return; }
      if(!res.ok) throw new Error();
      const r=await res.json();
      if(request!==pending) return;
      if(review) {
        get('discoveryDay').value=r.day;
        summary.textContent=r.day+' 한국시간 · 고유 영상 '+count(r.uniqueVideos)+' / '+count(r.target)+'편 · '+
          (r.uniqueVideos>=r.target?'목표 달성':count(r.target-r.uniqueVideos)+'편 남음');
        get('discoveryComparison').textContent='기록 시작 이후 첫 발견 '+count(r.firstSeen)+'편 · 이전에 발견한 영상 '+count(r.continuing)+
          '편 · 3시간 이상 간격으로 재관측 '+count(r.reobserved)+'편 · 급상승 기준 충족 '+count(r.risingCount)+'편'+
          (r.trendMatches==null?'':' · 현지 급상승 검색어와 제목 일치 '+count(r.trendMatches)+'편')+
          (r.medianDiscoveryHours==null?'':' · 급상승 영상 게시 후 첫 발견까지 중앙값 '+count(r.medianDiscoveryHours)+'시간')+
          (r.lastPass?.status==='partial'?' · '+time(r.lastPass.at)+' KST 추가 탐색 일부 미완료':'');
        return;
      }
      const list=get('discoveryVideos');
      const verified=r.rising.length>0;
      const examples=verified?r.rising:(r.pending??[]);
      list.replaceChildren(...examples.filter(v=>/^[\w-]{11}$/.test(v.id)).slice(0,6).map(v=>{
        const li=document.createElement('li');
        const source=v.evidence ? ' · '+v.evidence.market+' '+routes[v.evidence.route]+
          (['trend_search','exploration'].includes(v.evidence.route)?' ‘'+v.evidence.detail+'’':'') : '';
        const measured=verified ? time(v.from)+'–'+time(v.to)+' KST · 영상 전체 조회수 +'+count(v.increase) :
          time(v.at)+' KST 관측 · 영상 전체 조회수 '+count(v.views);
        li.append(videoLink(v),make('small',measured+source),window.EverycollCandidates.button(v)); return li;
      }));
      get('discoveryTitle').textContent=verified?'지금 뜨는 영상':examples.length?'재관측 중인 영상':'지금 뜨는 영상';
      summary.textContent=verified ? r.day+' · 게시 후 경과 기간이 비슷한 영상 중 시간당 증가량 상위 10% · 3시간 이상 관측 · 1,000회 이상 증가' :
        examples.length ? r.day+' · 공개 상태와 조회수를 확인한 후보입니다. 3시간 이상 간격의 공개 관측이 쌓이면 증가량을 비교합니다.' :
        r.day+' · 공개용으로 두 번 이상 관측해 급상승 기준을 충족한 영상이 생기면 표시합니다.';
      get('discoveryTopics').hidden=!r.events.length;
      get('discoveryEvents').replaceChildren(...r.events.map(e=>{
        const li=make('li',e.market+' · '+e.detail+' · '+count(e.creators)+'개 채널');
        const links=document.createElement('ul');
        for(const video of e.videos.slice(0,3)) {
          const item=document.createElement('li'); item.append(videoLink(video),window.EverycollCandidates.button(video)); links.append(item);
        }
        li.append(links);return li;
      }));
    } catch {
      if(!request.signal.aborted) summary.textContent='관측 기록을 불러오지 못했습니다.';
    }
  }
  if(review) {
    review.addEventListener('toggle',()=>{if(review.open) load();});
    get('discoveryDay').addEventListener('change',load);
    if(location.hash==='#discoveryReview') review.open=true;
  } else load();
})();
