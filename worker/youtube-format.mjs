const hashtag = /[#＃](?:shorts|ytshorts|youtubeshorts|(?:유튜브)?[쇼숏]츠|ショート動画|ショート)(?![\p{L}\p{N}_])/iu;
const shortTag = /^#?(?:shorts|yt\s?shorts|youtube\s?shorts|(?:유튜브\s?)?[쇼숏]츠|ショート動画|ショート)$/iu;
const shortsCutoff = Date.parse('2024-10-15T00:00:00Z');
const artistCutoff = Date.parse('2025-12-08T00:00:00Z');

function durationSeconds(value) {
  const parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value ?? '');
  if (!parts) return null;
  const [, days = 0, hours = 0, minutes = 0, seconds = 0] = parts;
  const total = Number(days) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  return Number.isFinite(total) && total > 0 ? total : null;
}

export function formatMetadata({ contentDetails, player }) {
  return { ...(contentDetails?.duration && { duration: contentDetails.duration }),
    ...(player?.embedWidth && player.embedHeight && { embedWidth: player.embedWidth, embedHeight: player.embedHeight }) };
}

export function videoFormat(video) {
  const seconds = durationSeconds(video.duration);
  const width = Number(video.embedWidth), height = Number(video.embedHeight);
  const hasRatio = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0;
  const published = Date.parse(video.publishedAt);
  if (seconds > 180) return { id: 'video', label: '일반 동영상', basis: '재생 시간 3분 초과' };
  if (hasRatio && width > height) return { id: 'video', label: '일반 동영상', basis: 'YouTube가 제공한 가로 화면 비율' };
  if (seconds > 60 && published < shortsCutoff) {
    return { id: 'video', label: '일반 동영상', basis: '3분 쇼츠 도입 전 공개된 1분 초과 영상' };
  }
  if (hasRatio && seconds && (published >= artistCutoff || (seconds <= 60 && published >= shortsCutoff))) {
    return { id: 'shorts', label: '쇼츠 추정', basis: '세로·정사각형 화면 비율과 재생 시간, 공개일 기준' };
  }
  const inTitle = hashtag.test(String(video.title ?? '').normalize('NFKC'));
  const inTags = Array.isArray(video.tags) && video.tags.some(tag => typeof tag === 'string' && shortTag.test(tag.trim().normalize('NFKC')));
  if (inTitle || inTags) return { id: 'shorts', label: '쇼츠 추정', basis: (inTitle ? '제목' : '업로더 태그') + '의 쇼츠 표기' };
  return { id: 'unknown', label: '형식 미확인', basis: '수집된 정보만으로 영상 형식을 확인할 수 없음' };
}

export function parseVideoFormat(params) {
  const values = params.getAll('format');
  if (!values.length || (values.length === 1 && values[0] === 'all')) return null;
  if (values.length !== 1 || !['shorts', 'video', 'unknown'].includes(values[0])) {
    throw Object.assign(new Error('invalid_filters'), { code: 'invalid_filters' });
  }
  return values[0];
}
