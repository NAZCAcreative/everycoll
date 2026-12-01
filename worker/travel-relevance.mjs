// The provider's Tourism topic can also describe an animal clip, a reaction or a news report.
// A creator representative needs evidence about this particular visit, event or destination.
export const travelContentVersion = 1;

const tripTerms = [
  /\b(?:travel(?:ling|ing|ogue)?|trips?|road\s?trips?|itinerar(?:y|ies)|backpacking|sightseeing|(?:walking|city|zoo|temple|food) tour|tour (?:guide|plan|complete guide)|tourism|train journey|places to visit|journey|camping|exploring|explore)\b/iu,
  /\b(?:[Ee]ntering|[Cc]rossing (?:into|the border into))\s+\p{Lu}[\p{L}-]+/u,
  /여행|세계\s*일주|배낭여행|당일치기|숙박비|기차|야간\s*(?:버스|열차)|국경을?\s*(?:넘|통과)|(?:실제로?\s*)?가봤|직접\s*걸어|\d+박\s*\d+일|(?:풍경|명소)\s*(?:TOP|베스트)\s*\d+/iu,
  /旅行|ひとり旅|一人旅|放浪|観光(?!客)|温泉(?:宿|旅館)|歩いて(?:一周|巡)|絶景|紅葉シーズン|まつり|祭り|パレード|街歩き|さんぽ|グルメを巡る|ビザ値上げ/u,
  /\b(?:wisata(?:nya)?|perjalanan|jelajah(?:i)?|berwisata|panduan perjalanan|tempat wisata|eksplor(?:e|asi)?|mengunjungi|berkeliling|hotel|vila|villa|di pulau|di pantai|curug|satu hari hidup di)\b/iu,
  /พาเที่ยว|ท่องเที่ยว|ติดเที่ยว|เที่ยว(?:คนเดียว|กับ|ลาว|ไทย|ญี่ปุ่น|เขา|ตลาด|ไต้หวัน|เชียง|กระบี่|เมือง)|นั่งรถไฟ|ขับรถเที่ยว|โฮมสเตย์|\d+\s*วัน\s*\d+\s*คืน|แวะเที่ยว|ตลาดคริสต์มาส|การเดินทาง|ข้าม.{1,12}ด่าน|จาก.{2,24}(?:มาถึง|ไปถึง)/u,
  /यात्रा|दर्शन|घूमने|पर्यटन|சுற்றுலா|பயணம்|യാത്ര|విహారయాత్ర/u,
];

// These primary subjects occurred in the reviewed public titles. A destination or a
// generic uploader tag can appear in each without the video documenting a trip.
const otherSubjects = [
  /(?:영상|유튜브|브이로그)\s*제작비|(?:한복|화보|제품)\s*촬영\s*(?:현장|비하인드)|(?:등산복|카메라|촬영\s*장비).{0,16}(?:지른|언박싱)/u,
  /#셔츠룸|(?:셔츠룸|룸살롱)\s*(?:예약|추천|홍보)/u,
  /(?:外国人観光客の反応|海外の反応).{0,65}新幹線|新幹線.{0,45}(?:外国人観光客|びっくり|驚愕|顔芸|ビックリ)/iu,
  /(?:liburan|traveling|jalan-jalan).{0,100}(?:jadi sorotan|curi perhatian|mencuri perhatian|momen kebersamaan|ekspresi bahagia)/iu,
  /(?:อันดับ|ที่\s*1).{0,60}เขมร.{0,30}(?:น้อยใจ|ลอกเรา)/u,
];

function clean(text) {
  return (text ?? '').normalize('NFKC').replace(/https?:\/\/\S+|#[\p{L}\p{M}\p{N}_]+/gu,' ').trim();
}

function matchTerm(text) {
  for (const pattern of tripTerms) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return null;
}

export function travelContentEvidence({title, tags, description}) {
  if (!title) return null;
  const original = title.normalize('NFKC');
  if (otherSubjects.some(pattern => pattern.test(original))) return null;
  const headline = clean(original);
  const direct = matchTerm(headline);
  if (direct) return {source:'title',term:direct};
  const village = /([가-힣]{2,6})\s+([가-힣]{2,7}(?:리|읍|면|마을))(?=\s|$|[,])/u.exec(headline);
  if (village && tags?.includes(village[1]) && tags.includes(village[2]) &&
      tags.some(tag => /^(?:국내|로컬)?여행$/u.test(tag))) return {source:'titleAndTag',term:village[0]};
  // An implicit episode title may name a place and duration, with the place independently
  // identified in a destination-specific travel tag (e.g. “중앙아시아 여행”).
  if (/\d+\s*(?:시간|일간)/u.test(headline)) {
    for (const tag of tags ?? []) {
      const place = typeof tag === 'string' && /^([\p{L}][\p{L}\s]{1,20}?)\s+여행$/u.exec(tag.normalize('NFKC').trim())?.[1];
      if (place && headline.includes(place)) return {source:'titleAndTag',term:place};
    }
  }
  // Only the introductory narrative can establish a visit. Exclude hashtag lists,
  // links, contact details, sponsorships and channel-wide promotional footers.
  const intro = (description ?? '').split(/\r?\n/u).slice(0,6)
    .filter(line => !/^\s*[#@]|https?:\/\/|구독|비즈니스|유료광고|ติดตาม|subscribe|follow (?:us|me)|download aplikasi/iu.test(line))
    .map(clean).filter(Boolean).join(' ').slice(0,400);
  const visit = intro.match(/직접\s*(?:가보|가봤|걸어|다녀)|다녀왔|여행\s*(?:코스|일정|경비)|걸어서\s*둘러|대탐험|訪れました|巡りました|旅して|今回の旅|เดินทางไป|พาทุกคนมาเที่ยว|พา(?:ไป|มา)เที่ยว|\b(?:we (?:visited|explored|toured)|join (?:us|me) on|on (?:our|my) trip|our itinerary|kami (?:berkunjung|menjelajahi|mengunjungi)|menikmati suasana.{0,15} di|inilah pasar)\b/iu);
  return visit ? {source:'description',term:visit[0]} : null;
}
