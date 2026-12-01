'use strict';

const termHelp = (() => {
  const statistics = ['YouTube가 제공하는 영상 통계', 'https://developers.google.com/youtube/data/reference/rest/v3/videos#statistics'];
  const terms = {
    '반응률': {
      meaning: '영상 조회 100회당 좋아요와 댓글이 합쳐서 몇 건인지 나타내는 값입니다. 한 사람이 좋아요를 누르고 댓글도 한 번 달면 두 건으로 셉니다.',
      formula: '(좋아요 수 + 댓글 수) ÷ 조회수 × 100',
      example: '조회수 1,000회에 좋아요 25개, 댓글 5개라면 30 ÷ 1,000 × 100 = 3%입니다.',
      note: '조회수가 0이거나 조회수·좋아요·댓글 중 하나라도 확인할 수 없으면 그 영상은 반응률 계산에서 제외합니다.',
      source: statistics,
    },
    '누적 조회수': {
      meaning: '통계를 확인한 시점까지 YouTube가 집계한 영상의 전체 조회 횟수입니다. 국가를 선택해도 조회수는 그 영상의 전체 수치입니다.',
      example: '어제 900회였던 영상이 오늘 1,200회라면, 오늘 수집 기록의 누적 조회수는 1,200회입니다.',
      source: statistics,
    },
    '게시 후 일평균 조회수': {
      meaning: '영상이 공개된 뒤 하루에 평균 몇 회 조회됐는지를 뜻합니다. 게시한 지 24시간이 안 된 영상은 1일로 계산합니다.',
      formula: '누적 조회수 ÷ 게시 후 지난 일수',
      example: '공개된 지 4일 된 영상의 조회수가 8,000회라면 하루 평균은 2,000회입니다.',
    },
    '중앙값': {
      meaning: '값을 작은 순서대로 놓았을 때 가운데에 있는 값입니다. 값이 짝수 개면 가운데 두 값의 평균을 씁니다.',
      example: '영상 세 편의 조회수가 100회, 200회, 9,000회라면 중앙값은 200회입니다.',
    },
    '표본': {
      meaning: '이번 계산에 실제로 사용한 영상들입니다. 필요한 수치의 공개 여부에 따라 항목마다 영상 수가 달라질 수 있습니다.',
      example: '검색된 영상 중 조건에 맞고 조회수까지 확인된 영상이 12편이면, 누적 조회수의 표본은 12편입니다.',
    },
    '배점': {
      meaning: '전체 점수에서 각 항목에 나누어 둔 점수입니다. 세 항목의 자료가 모두 있을 때 누적 조회수에 60점, 일평균 조회수에 30점, 반응률에 10점을 배정합니다.',
      note: '한 항목 전체에 자료가 없으면, 계산할 수 있는 항목의 배점 합을 기준으로 100점 만점에 맞춥니다.',
    },
    '기준값': {
      meaning: '이 대시보드가 항목별 점수를 계산할 때 기준으로 삼는 수치입니다. 중앙값이 기준값과 같으면 그 항목 배점의 절반을 얻습니다.',
      example: '반응률의 기준값은 3%입니다. 영상들의 반응률 중앙값이 3%라면 반응률 배점 10점 중 5점을 얻습니다.',
    },
    '성과 점수': {
      meaning: '입력한 키워드로 검색해 찾은 영상들의 공개 성과를 100점 만점으로 요약한 값입니다. 누적 조회수, 게시 후 일평균 조회수, 반응률의 중앙값으로 계산합니다.',
      note: '점수 옆의 평가 편수는 조회수를 확인한 영상 수입니다. 근거 영상을 열면 어떤 영상이 계산에 들어갔는지 확인할 수 있습니다.',
    },
    '근거 영상 성과': {
      meaning: '수집한 차트에서 해당 키워드가 제목이나 태그에 등장한 영상들의 성과 점수입니다. 그때 저장한 조회수·좋아요·댓글로 계산합니다.',
      example: '한 키워드가 차트 영상 4편에서 발견되고 그중 3편의 조회수가 공개돼 있으면, 조회수 중앙값은 그 3편으로 계산합니다.',
    },
    '추천 점수': {
      meaning: '선택한 차트에서 여러 채널이 한 표현을 얼마나 뚜렷하게 쓰는지 나타냅니다. 각 채널에서 제목·태그와 출처 순위 근거가 가장 강한 한 편을 합산합니다.',
      example: '출처 차트 1위의 제목과 태그에 모두 쓰인 채널 한 곳은 최대 33.3점, 같은 강도의 두 곳은 50점, 여섯 곳은 75점입니다. 다른 키워드의 순위는 이 계산에 영향을 주지 않습니다.',
    },
    '가중치': {
      meaning: '점수를 합칠 때 어떤 근거를 얼마나 크게 반영할지 정한 수입니다.',
      example: '추천 점수를 낼 때 같은 순위의 영상이라도 표현이 제목과 태그 양쪽에 있으면 1, 제목에만 있으면 0.8, 태그에만 있으면 0.45를 적용합니다.',
    },
    '관련성순': {
      meaning: 'YouTube가 입력한 검색어와 관련이 높다고 판단한 결과부터 보여주는 순서입니다.',
      example: '‘제주 여행’을 평가하면 이 순서로 최대 50편을 가져온 다음, 선택한 조건에 맞는 영상의 공개 통계를 확인합니다.',
      source: ['YouTube 검색 결과 정렬 기준', 'https://developers.google.com/youtube/data/reference/rest/v3/search/list#order'],
    },
    '수집 키워드': {
      meaning: '선택한 차트 영상의 제목이나 업로더 태그에서 실제로 찾은 단어나 구절입니다. 여러 채널과 영상에 등장한 표현을 먼저 보여줍니다.',
    },
    '업로더 태그': {
      meaning: '영상을 올린 사람이 영상에 붙인 설명용 단어나 구절입니다. YouTube가 제공한 태그를 읽기 때문에 제목에 보이지 않는 표현도 키워드 근거가 될 수 있습니다.',
      example: '제목이 ‘비 오는 날의 산책’이고 올린 사람이 ‘제주 여행’을 태그로 붙였다면, ‘제주 여행’의 근거는 태그입니다.',
      source: ['YouTube 영상 태그 항목', 'https://developers.google.com/youtube/data/reference/rest/v3/videos#snippet.tags'],
    },
    '근거 영상': {
      meaning: '키워드나 점수가 어디에서 나왔는지 직접 확인할 수 있는 원본 영상입니다. 수집 키워드에서는 표현이 등장한 영상이고, 내 키워드 평가에서는 검색 후 점수 계산에 사용한 영상입니다.',
    },
    '첫 근거 영상': {
      meaning: '선택한 차트의 수집 순서에서 해당 표현이 가장 먼저 확인된 영상입니다.',
      example: '표현이 수집 목록의 4번째와 12번째 영상에 있다면 첫 근거 영상은 4번째 영상입니다.',
    },
    '국가 차트에서 분류': {
      meaning: '선택한 국가의 차트에서 공식 분야 차트·등록 장르·영상의 공개 주제 중 두 근거가 일치한 편수입니다. 음식·패션·뷰티·피트니스·경제·취미는 공개 주제와 제목 본문이 모두 뒷받침해야 합니다.',
      source: ['YouTube 영상 주제 정의', 'https://developers.google.com/youtube/data/reference/rest/v3/videos#topicDetails.topicCategories'],
    },
    '수집일': {
      meaning: '대시보드가 실제로 자료를 확인해 저장한 날짜입니다. 달력은 한국 시간을 기준으로 이 날짜의 기록을 엽니다.',
      example: '월요일에 공개된 영상을 수요일에 수집했다면 게시일은 월요일, 수집일은 수요일입니다.',
    },
    '게시일': {
      meaning: 'YouTube에 영상이 공개된 날짜입니다. 내 키워드 평가에서 게시일을 고르면 한국 시간으로 그날 공개된 영상만 검색합니다.',
    },
    'KST': {
      meaning: '한국 표준시를 뜻합니다. 협정 세계시(UTC)보다 9시간 빠르며, 수집 달력과 기록 시각은 한국 시간을 사용합니다.',
      example: 'UTC로 0시는 한국 시간으로 같은 날 오전 9시입니다.',
    },
    '분석 필터': {
      meaning: '결과를 원하는 영상으로 좁히는 조건입니다. 여러 조건을 고르면 그 조건을 모두 충족한 영상만 남습니다.',
      example: '‘조회수 10만 회 이상’과 ‘최근 7일’을 함께 고르면, 최근 7일 동안 게시된 영상 중 누적 조회수가 10만 회 이상인 영상이 남습니다.',
    },
    '@핸들': {
      meaning: 'YouTube에서 한 채널을 가리키는 @로 시작하는 고유한 이름입니다. 채널 페이지나 채널 주소에서 찾을 수 있습니다.',
      example: '채널 주소가 youtube.com/@youtubecreators라면 핸들은 @youtubecreators입니다.',
      source: ['YouTube 핸들 도움말', 'https://support.google.com/youtube/answer/11585688?hl=ko'],
    },
    '채널 ID': {
      meaning: 'YouTube가 각 채널에 부여하는 고유한 문자열입니다. 이름이 같은 채널도 ID로 구별할 수 있습니다.',
      example: '채널 주소에 /channel/UC…가 있다면 /channel/ 뒤의 UC로 시작하는 전체 문자열이 채널 ID입니다.',
    },
    'API 키': {
      meaning: '대시보드가 YouTube에 공개 데이터를 요청할 때 어느 프로젝트의 요청인지 알려 주는 문자열입니다.',
      source: ['YouTube Data API 시작 안내', 'https://developers.google.com/youtube/data/getting-started'],
    },
    '명목 GDP': {
      meaning: '한 나라에서 일정 기간 생산한 최종 상품과 서비스의 가치를 그때의 가격으로 합한 금액입니다. 국가 선택 목록은 한국을 맨 앞에 두고, 나머지 국가는 미국 달러로 표시한 명목 GDP가 큰 순서로 보여줍니다.',
      source: ['세계은행 GDP 자료', 'https://data.worldbank.org/indicator/NY.GDP.MKTP.CD'],
    },
  };

  const dialog = document.createElement('dialog');
  dialog.id = 'termHelp';
  dialog.setAttribute('aria-labelledby', 'termHelpTitle');
  dialog.setAttribute('aria-describedby', 'termMeaning');
  dialog.innerHTML = `
    <div class="term-sheet">
      <header><h2 id="termHelpTitle">용어 설명</h2><button type="button" class="term-close" aria-label="용어 설명 닫기">닫기</button></header>
      <select aria-label="설명을 볼 용어" autofocus></select>
      <div class="term-content" aria-live="polite">
        <p id="termMeaning"></p><p class="term-formula" hidden></p><p class="term-example" hidden></p><p class="term-note" hidden></p>
      </div>
      <a class="term-source" target="_blank" rel="noopener noreferrer" hidden></a>
    </div>`;
  document.body.append(dialog);
  const select = dialog.querySelector('select');
  for (const term of Object.keys(terms).sort((a, b) => a.localeCompare(b, 'ko'))) {
    select.add(new Option(term, term));
  }
  const meaning = dialog.querySelector('#termMeaning');
  const formula = dialog.querySelector('.term-formula');
  const example = dialog.querySelector('.term-example');
  const note = dialog.querySelector('.term-note');
  const link = dialog.querySelector('.term-source');

  function showDefinition(term) {
    select.value = term;
    const entry = terms[term];
    meaning.textContent = entry.meaning;
    formula.hidden = !entry.formula;
    formula.textContent = entry.formula || '';
    example.hidden = !entry.example;
    example.textContent = entry.example ? '예를 들어, ' + entry.example : '';
    note.hidden = !entry.note;
    note.textContent = entry.note || '';
    link.hidden = !entry.source;
    if (entry.source) {
      link.textContent = entry.source[0];
      link.href = entry.source[1];
    } else {
      link.textContent = '';
      link.removeAttribute('href');
    }
  }
  function describe(trigger) {
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', dialog.id);
    trigger.title = trigger.dataset.term + ' 뜻 보기';
  }
  function button(term, caption = term) {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.dataset.term = term;
    trigger.textContent = caption;
    describe(trigger);
    return trigger;
  }
  function annotate(text, ...names) {
    const fragment = document.createDocumentFragment();
    const matches = names.map(term => ({ term, at: text.indexOf(term) }))
      .filter(match => match.at >= 0)
      .sort((a, b) => a.at - b.at || b.term.length - a.term.length);
    let start = 0;
    for (const { term, at } of matches) {
      if (at < start) continue;
      fragment.append(text.slice(start, at), button(term));
      start = at + term.length;
    }
    fragment.append(text.slice(start));
    return fragment;
  }
  // Only authored labels are interactive. Video titles, tags and user keywords stay plain text.
  document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('button[data-term]').forEach(describe));
  document.addEventListener('click', event => {
    const trigger = event.target.closest?.('button[data-term]');
    if (!trigger || !Object.hasOwn(terms, trigger.dataset.term)) return;
    dialog.classList.toggle('term-light', Boolean(trigger.closest('.brief-home, .sub-dialog')));
    showDefinition(trigger.dataset.term);
    dialog.showModal();
  });
  select.onchange = () => showDefinition(select.value);
  dialog.querySelector('.term-close').onclick = () => dialog.close();
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  return { button, annotate };
})();
