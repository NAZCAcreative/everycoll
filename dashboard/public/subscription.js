'use strict';

(() => {
  const dialog = document.createElement('dialog');
  dialog.className = 'sub-dialog';
  dialog.setAttribute('aria-labelledby','subTitle');
  dialog.innerHTML = `
    <div class="sub-shell">
      <header class="sub-head"><span class="sub-wordmark">everycoll<span>.</span></span><button type="button" class="sub-close" aria-label="구독 창 닫기">×</button></header>
      <div class="sub-inner">
        <h2 id="subTitle" tabindex="-1">브리핑 구독 신청</h2>
        <p class="sub-intro" id="subIntro"></p>
        <p id="subLoading" role="status">신청 정보를 불러오는 중…</p>
        <form id="subForm" hidden>
          <ol class="sub-steps" aria-label="신청 단계"><li>관심 분야</li><li>이메일</li></ol>
          <section id="subPreferences">
            <label class="sub-label" for="subCountry">관심 국가</label><select id="subCountry"></select>
            <fieldset class="sub-fields"><legend>관심 카테고리 <small>여러 개 선택 가능</small></legend><div id="subTopics" class="sub-topics"></div>
              <button type="button" id="subExpand" class="sub-text" aria-controls="subTopics" aria-expanded="false">모든 분야 보기</button>
            </fieldset>
            <label class="sub-label sub-watch-label" for="subTrackedTerms">매일 평가할 내 키워드 <small>선택</small></label>
            <textarea id="subTrackedTerms" rows="3" placeholder="키워드를 한 줄에 하나씩" aria-describedby="subWatchHint"></textarea>
            <p class="sub-fine" id="subWatchHint">선택한 국가에서 키워드마다 YouTube 관련 영상 최대 50편을 검색합니다. 누적 조회수, 게시 후 일평균 조회수, <button type="button" data-term="반응률">반응률</button>로 날짜별 <button type="button" data-term="성과 점수">성과 점수</button>를 계산해 저장합니다.</p>
          </section>
          <section id="subAddress" hidden><p class="sub-summary" id="subSummary"></p>
            <p class="sub-fine" id="subDelivery"></p>
            <label class="sub-label" for="subEmail">이메일 주소</label><input id="subEmail" name="email" type="email" autocomplete="email" maxlength="254" placeholder="name@example.com" aria-describedby="subDelivery">
            <label class="sub-consent"><input type="checkbox" id="subConsent"><span>이메일 발송이 시작되면 선택한 국가와 분야의 브리핑을 이메일로 받는 데 동의합니다.</span></label>
          </section>
          <p class="sub-error" id="subError" role="alert" hidden></p>
          <div class="sub-actions"><button type="button" class="sub-back sub-text" hidden>이전</button><button type="submit" class="primary-action"><span id="subSubmitText">다음</span><span class="action-arrow" aria-hidden="true">→</span></button></div>
          <button type="button" class="sub-text sub-cancel" hidden>구독 신청 취소</button>
        </form>
        <section class="sub-archive" id="subArchive" aria-labelledby="subArchiveTitle" hidden>
          <h3 id="subArchiveTitle">날짜별 내 브리핑</h3>
          <label class="sub-label" id="subDayLabel" hidden>수집일 <select id="subIssueDay"></select></label>
          <div id="subIssue" aria-live="polite"></div>
        </section>
        <div class="sub-result" id="subResult" hidden><p id="subResultText"></p><div id="subResultActions" class="sub-actions"></div></div>
      </div>
    </div>`;
  document.body.append(dialog);
  const get = id => dialog.querySelector('#'+id);
  const form = get('subForm');
  const steps = form.querySelector('.sub-steps');
  const submit = form.querySelector('[type=submit]');
  const back = form.querySelector('.sub-back');
  const cancel = form.querySelector('.sub-cancel');
  let options, own, step, expanded, busy = false, opener, cycle = 0, selected = new Set();
  const endpoint = '/api/briefing/subscription';
  const account = window.EverycollAccount;
  const messages = {email:'이메일 주소를 확인해 주세요.',topics:'관심 카테고리를 하나 이상 선택해 주세요.',
    country:'관심 국가를 선택해 주세요.',consent:'이메일 수신 동의를 확인해 주세요.',
    tracked_terms:'키워드마다 문자나 숫자를 넣고 80자 이내로 입력해 주세요.',too_large:'입력한 키워드의 분량을 줄여 주세요.',
    rate_limit:'신청이 많습니다. 1분 뒤 다시 시도해 주세요.',missing:'신청 정보를 다시 열어 확인해 주세요.'};

  async function request(path,method='GET',body) {
    const headers = {};
    if (path === endpoint || path.startsWith('/api/briefing/issues')) headers['X-Everycoll-Account'] = (await account.current())?.id || 'guest';
    if (body) headers['Content-Type']='application/json';
    const response = await fetch(path,{method,headers,credentials:'same-origin',cache:'no-store',
      ...(body && {body:JSON.stringify(body)})});
    const data = await response.json();
    if (data.error === 'different_account') await account.refresh().catch(()=>{});
    if (!response.ok) throw new Error(data.error || 'unavailable');
    return data;
  }
  function setError(message='') {
    get('subError').textContent = message;
    get('subError').hidden = !message;
  }
  function button(label,fn,style='primary-action') {
    const el = document.createElement('button');
    el.type='button'; el.className=style; el.textContent=label; el.onclick=fn; return el;
  }
  let labelVersion = 0;
  function setManagementLabel(saved,persist=true) {
    ++labelVersion;
    const header=document.querySelector('[data-header-sub-label]');
    const hero=document.querySelector('[data-subscribe-label]');
    if (header) header.textContent=saved ? '구독 관리' : '구독하기';
    if (hero) hero.textContent=saved ? '내 구독 관리' : '브리핑 구독하기';
    if (account.user || !persist) return;
    try {
      if (saved) localStorage.setItem('everycoll-briefing-request','1');
      else localStorage.removeItem('everycoll-briefing-request');
    } catch { /* The private cookie still manages the subscription. */ }
  }
  let activeScope;
  function updateScope({user,known}) {
    const nextScope = known ? (user?.id || 'guest') : undefined;
    if (activeScope === nextScope) return;
    if (activeScope !== undefined) {
      ++cycle;
      if (dialog.open) dialog.close();
      own = null; form.reset(); selected.clear();
      for (const id of ['subIntro','subSummary','subResultText','subIssue','subIssueDay']) get(id).replaceChildren();
    }
    activeScope = nextScope;
    let saved = false;
    if (activeScope === 'guest') { try { saved = localStorage.getItem('everycoll-briefing-request')==='1'; } catch {} }
    setManagementLabel(saved,false);
    if (user) {
      const version = labelVersion;
      request(endpoint).then(state => {
        if (version === labelVersion && user.id === account.user?.id) setManagementLabel(!!state.subscription,false);
      }).catch(()=>{});
    }
  }
  window.addEventListener('everycoll-account-change', event => updateScope(event.detail));
  account.ready.then(() => updateScope(account));
  function result(title,text,...actions) {
    get('subArchive').hidden=true;
    form.hidden=true; get('subLoading').hidden=true; get('subIntro').hidden=true;
    get('subTitle').textContent=title; get('subResultText').textContent=text;
    get('subResultActions').replaceChildren(...actions); get('subResult').hidden=false; get('subTitle').focus();
  }
  function drawTopics() {
    const choices = options.topics.filter((topic,i) => expanded || i < 8 || selected.has(topic.id));
    get('subTopics').replaceChildren(...choices.map(topic => {
      const label=document.createElement('label'); label.className='sub-chip';
      const input=document.createElement('input'); input.type='checkbox'; input.value=topic.id; input.checked=selected.has(topic.id);
      input.onchange=() => { if (input.checked) selected.add(topic.id); else selected.delete(topic.id); setError(); };
      label.append(input,document.createTextNode(topic.label)); return label;
    }));
    get('subExpand').textContent=expanded ? '분야 접기' : '모든 분야 보기';
    get('subExpand').setAttribute('aria-expanded',String(expanded));
  }
  function showStep(next) {
    step=next; setError(); form.hidden=false; get('subIntro').hidden=false; get('subResult').hidden=true;
    get('subTitle').textContent=own ? '내 브리핑 설정' : '브리핑 구독 신청';
    get('subIntro').textContent=own ? (own.maskedEmail+'로 신청한 관심 분야를 관리합니다.') :
      step===1 ? '관심 국가와 분야를 고르면 웹의 구독 관리에서 브리핑을 볼 수 있습니다. 이메일 자동 발송은 준비 중입니다.' : '이메일 발송이 시작될 때 사용할 주소를 입력해 주세요.';
    steps.hidden=!!own;
    [...steps.children].forEach((el,i) => { if (i+1===step) el.setAttribute('aria-current','step'); else el.removeAttribute('aria-current'); });
    get('subPreferences').hidden=step!==1; get('subAddress').hidden=step!==2; back.hidden=step!==2;
    cancel.hidden=!own; get('subEmail').required=step===2; get('subConsent').required=step===2;
    get('subSubmitText').textContent=own ? '설정 저장' : step===1 ? '다음' : '구독 신청하기';
    if (step===2) {
      get('subDelivery').textContent = (account.user ? '수집이 끝난 브리핑은 이 계정의 구독 관리에서 확인할 수 있습니다.' :
        '수집이 끝난 브리핑은 신청한 브라우저의 구독 관리에서 확인할 수 있습니다.') + ' 현재 이메일은 발송 대기 상태로만 등록됩니다.';
      const country = get('subCountry').selectedOptions[0].text;
      get('subSummary').textContent=country+' · '+options.topics.filter(t=>selected.has(t.id)).map(t=>t.label).join(', ');
      get('subEmail').focus();
    }
    get('subArchive').hidden=!own;
  }
  function line(tag,text) {
    const el=document.createElement(tag); el.textContent=text; return el;
  }
  let issueRequest=0;
  async function loadIssue(day='') {
    const id=++issueRequest, ownerCycle=cycle, box=get('subIssue');
    box.textContent='수집 기록을 불러오는 중…';
    try {
      const {issue,availableDates}=await request('/api/briefing/issues'+(day?'?'+new URLSearchParams({date:day}):''));
      if (id!==issueRequest || ownerCycle!==cycle || !dialog.open) return;
      get('subDayLabel').hidden=!availableDates.length;
      get('subIssueDay').replaceChildren(...availableDates.map(d=>new Option(d,d)));
      get('subIssueDay').value=day || issue?.archiveDate || '';
      if (!issue) { box.textContent='선택한 관심 분야와 키워드 수집이 모두 끝나면 여기에 표시됩니다.'; return; }
      box.replaceChildren();
      for (const card of issue.topics) {
        const label=options.topics.find(t=>t.id===card.topic)?.label || card.topic;
        const item=line('article','');
        const link=line('a',label+' 전체 보기 ↗');
        link.href='/studio?'+new URLSearchParams({view:'topics',mode:'archive',list:'keywords',format:'all',country:issue.country,topic:card.topic,date:issue.archiveDate});
        item.append(link,line('p',card.status === 'classification_pending' ? '이전 기록의 분야 근거 확인이 필요합니다.' :
          '영상 '+card.videoCount+'편 · 키워드 '+card.keywordCount+'개'));
        if (card.keywords.length) item.append(line('p',card.keywords.map(k=>k.term).join(' · ')));
        box.append(item);
      }
      for (const search of issue.searches) {
        const item=line('article','');
        const heading=line('strong', search.term + ' · ');
        heading.append(termHelp.button('성과 점수'), search.score == null ? ' 평가 보류' : ' ' + search.score + '점');
        item.append(heading,
          line('p',search.assessment+' 조회수가 공개된 영상 '+search.sampleSize+'편.'));
        for (const video of search.evidence) {
          if (!/^[\w-]{11}$/.test(video.videoId)) continue;
          const link=line('a',video.title); link.href='https://www.youtube.com/watch?v='+video.videoId;
          link.target='_blank'; link.rel='noopener noreferrer'; item.append(link);
        }
        box.append(item);
      }
    } catch {
      if (id===issueRequest && ownerCycle===cycle && dialog.open) {
        box.replaceChildren(line('p','수집 기록을 불러오지 못했습니다.'),button('다시 불러오기',()=>loadIssue(day),'sub-text'));
      }
    }
  }
  get('subIssueDay').onchange=event=>loadIssue(event.target.value);
  async function initialize() {
    const id=++cycle;
    busy=false; own=null; expanded=false; submit.disabled=false; form.reset();
    get('subTitle').textContent='브리핑 구독 신청'; get('subIntro').hidden=true; form.hidden=true;
    get('subLoading').hidden=false; get('subResult').hidden=true;
    get('subArchive').hidden=true; get('subDayLabel').hidden=true;
    try {
      const [catalog,state]=await Promise.all([options || request('/api/briefing/options'),request(endpoint)]);
      if (id!==cycle || !dialog.open) return;
      options=catalog; own=state.subscription; setManagementLabel(!!own);
      const url=new URL(location.href);
      const country=own?.country || document.body.dataset.previewCountry || url.searchParams.get('country')?.toUpperCase() || 'KR';
      const topic=document.body.dataset.previewTopic || url.searchParams.get('topic') ||
        (url.searchParams.get('view')==='topics' ? 'gaming' : url.searchParams.get('category'));
      selected=new Set(own?.topics || (options.topics.some(t=>t.id===topic) ? [topic] : []));
      get('subCountry').replaceChildren(...options.countries.map(c=>new Option(c.name,c.code)));
      get('subCountry').value=options.countries.some(c=>c.code===country) ? country : 'KR';
      get('subTrackedTerms').value=(own?.trackedTerms || []).join('\n');
      drawTopics(); get('subLoading').hidden=true; showStep(1);
      if (own) loadIssue();
    } catch {
      if (id===cycle && dialog.open) result('신청 정보를 불러오지 못했습니다','잠시 후 다시 열 수 있습니다.',button('다시 불러오기',initialize));
    }
  }
  function open(trigger) {
    if (dialog.open) return;
    opener=trigger; dialog.showModal(); initialize();
  }
  function close() { dialog.close(); }
  for (const trigger of document.querySelectorAll('[data-subscribe]')) {
    trigger.setAttribute('aria-haspopup','dialog'); trigger.addEventListener('click',()=>open(trigger));
  }
  dialog.querySelector('.sub-close').onclick=close;
  dialog.addEventListener('click',event=>{ if (event.target===dialog) close(); });
  dialog.addEventListener('close',()=>{ ++cycle; form.reset(); opener?.focus({preventScroll:true}); });
  get('subExpand').onclick=()=>{expanded=!expanded;drawTopics();};
  back.onclick=()=>{showStep(1);get('subCountry').focus();};
  form.onsubmit=async event=>{
    event.preventDefault();
    if (busy) return;
    if (!selected.size) {setError(messages.topics);get('subTopics').querySelector('input')?.focus();return;}
    const trackedTerms=get('subTrackedTerms').value.split(/\r?\n/).map(t=>t.trim()).filter(Boolean);
    if (trackedTerms.some(t=>t.length>80 || !/[\p{L}\p{N}]/u.test(t) || /\p{Cc}/u.test(t))) {
      showStep(1); setError(messages.tracked_terms); get('subTrackedTerms').focus(); return;
    }
    if (step===1 && !own) {showStep(2);return;}
    if (!form.reportValidity()) return;
    const id=cycle; busy=true; submit.disabled=true; setError();
    const data={country:get('subCountry').value,topics:[...selected],trackedTerms};
    try {
      if (!own) Object.assign(data,{email:get('subEmail').value,consent:get('subConsent').checked});
      await request(endpoint,own?'PATCH':'POST',data);
      if (id!==cycle) return;
      setManagementLabel(true);
      const chartLink=document.createElement('a');
      chartLink.className='sub-text'; chartLink.textContent='선택한 분야 보기';
      chartLink.href='/studio?'+new URLSearchParams({country:data.country,topic:data.topics[0],view:'topics',list:'keywords',format:'all',mode:'archive'});
      result(own?'관심 분야를 저장했습니다':'구독 신청을 받았습니다',own?'다음 브리핑에 선택한 국가와 분야를 사용합니다.':
        '수집이 끝난 브리핑은 웹의 구독 관리에서 확인하세요. 이메일은 발송 대기 상태이며 이미 신청한 주소는 기존 설정을 유지합니다.',chartLink,button('확인',close));
    } catch(error) { if(id===cycle) setError(messages[error.message] || '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.'); }
    finally { if(id===cycle) {busy=false;submit.disabled=false;} }
  };
  cancel.onclick=()=>{
    if(busy) return;
    const confirm=button('신청 취소하기',async()=>{
      if(busy) return;
      const id=cycle; busy=true; confirm.disabled=true;
      try {
        await request(endpoint,'DELETE');
        if(id===cycle) {
          setManagementLabel(false);
          result('구독 신청을 취소했습니다','등록한 이메일과 관심 분야를 삭제했습니다.',button('닫기',close));
        }
      } catch {if(id===cycle){get('subResultText').textContent='취소하지 못했습니다. 다시 시도해 주세요.';confirm.disabled=false;}}
      finally{if(id===cycle) busy=false;}
    });
    result('구독 신청을 취소할까요?','이메일과 관심 분야를 삭제합니다.',button('계속 구독하기',()=>showStep(1),'sub-text'),confirm);
  };
  if(location.hash==='#subscribe') open(document.querySelector('[data-subscribe]'));
})();
