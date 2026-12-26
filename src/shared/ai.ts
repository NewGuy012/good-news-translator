import {
  type Lang,
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_SERMON_NOTES_LENGTH,
  MAX_TOPIC_LENGTH,
  SUPPORTED_LANGUAGES,
} from "./protocol.ts";

export interface TranslationContextItem {
  sourceText: string;
  translatedText: string;
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export function computeMaxTranslationTokens(
  text: string,
  tgtLang: Lang,
): number {
  const len = text.trim().length;
  const est =
    tgtLang === "en" ? Math.ceil(len * 2.4) + 32 : Math.ceil(len * 1.3) + 32;
  return Math.min(384, Math.max(64, est));
}

export function validateLocalBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      (host.endsWith(".local") &&
        host.length > ".local".length &&
        !host.startsWith(".")));
  if (parsed.protocol !== "https:" && !isLocalHttp) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

type GlossaryCategory =
  "weekly" | "church" | "theology" | "worship" | "people" | "books";

interface GlossaryEntry {
  source: string;
  target: string;
  isCustom: boolean;
  category: GlossaryCategory;
}

type GlossaryPair = readonly [ko: string, en: string];

// Order matters for EN->KO reverse swaps (first entry wins on collisions, e.g. "God the Father" -> "하나님 아버지").
const THEOLOGY_GLOSSARY: ReadonlyArray<GlossaryPair> = [
  ["하나님", "God"],
  ["하나님 아버지", "God the Father"],
  ["여호와", "the LORD"],
  ["만군의 여호와", "the LORD Almighty"],
  ["여호와 이레", "The LORD Will Provide"],
  ["여호와 닛시", "The LORD Is My Banner"],
  ["여호와 라파", "The LORD Who Heals"],
  ["여호와 샬롬", "The LORD Is Peace"],
  ["아바 아버지", "Abba, Father"],
  ["주님", "Lord"],
  ["예수님", "Jesus"],
  ["예수 그리스도", "Jesus Christ"],
  ["주 예수 그리스도", "the Lord Jesus Christ"],
  ["성부", "God the Father"],
  ["성자", "God the Son"],
  ["성령", "Holy Spirit"],
  ["성령님", "Holy Spirit"],
  ["삼위일체", "Trinity"],
  ["독생자", "one and only Son"],
  ["하나님의 어린양", "Lamb of God"],
  ["어린양", "Lamb"],
  ["메시아", "Messiah"],
  ["임마누엘", "Immanuel"],
  ["호산나", "Hosanna"],
  ["마라나타", "Maranatha"],
  ["창조주", "Creator"],
  ["전능자", "Almighty"],
  ["구세주", "Savior"],
  ["중보자", "Mediator"],
  ["만왕의 왕", "King of kings"],
  ["만주의 주", "Lord of lords"],
  ["은혜", "grace"],
  ["구원", "salvation"],
  ["복음", "gospel"],
  ["영생", "eternal life"],
  ["십자가", "cross"],
  ["보혈", "precious blood"],
  ["속죄", "atonement"],
  ["대속", "substitutionary atonement"],
  ["화목제물", "atoning sacrifice"],
  ["성육신", "incarnation"],
  ["섭리", "providence"],
  ["부활", "resurrection"],
  ["승천", "ascension"],
  ["재림", "second coming"],
  ["회개", "repentance"],
  ["거듭남", "being born again"],
  ["죄사함", "forgiveness of sins"],
  ["칭의", "justification"],
  ["성화", "sanctification"],
  ["구속", "redemption"],
  ["언약", "covenant"],
  ["심판", "judgment"],
  ["최후의 심판", "final judgment"],
  ["종말", "end times"],
  ["천년왕국", "millennium"],
  ["휴거", "rapture"],
  ["멸망", "perish"],
  ["천국", "Kingdom of Heaven"],
  ["하나님 나라", "Kingdom of God"],
  ["말씀", "the Word"],
  ["본문", "Scripture passage"],
  ["성경", "Scripture"],
  ["구약", "Old Testament"],
  ["신약", "New Testament"],
  ["복음서", "the Gospels"],
  ["율법", "the Law"],
  ["십계명", "Ten Commandments"],
  ["팔복", "Beatitudes"],
  ["산상수훈", "Sermon on the Mount"],
  ["지상명령", "Great Commission"],
  ["시편 기자", "the Psalmist"],
  ["성전", "temple"],
  ["성막", "tabernacle"],
  ["지성소", "Most Holy Place"],
  ["언약궤", "ark of the covenant"],
  ["제단", "altar"],
  ["제사", "sacrifice"],
  ["번제", "burnt offering"],
  ["유월절", "Passover"],
  ["안식일", "Sabbath"],
  ["무교절", "Feast of Unleavened Bread"],
  ["초막절", "Feast of Tabernacles"],
  ["오순절", "Pentecost"],
  ["희년", "Year of Jubilee"],
  ["할례", "circumcision"],
  ["탕자", "prodigal son"],
  ["전신갑주", "full armor of God"],
  ["진리의 허리띠", "belt of truth"],
  ["의의 호심경", "breastplate of righteousness"],
  ["믿음의 방패", "shield of faith"],
  ["구원의 투구", "helmet of salvation"],
  ["성령의 검", "sword of the Spirit"],
  ["성령의 열매", "fruit of the Spirit"],
  ["성령 충만", "filled with the Holy Spirit"],
  ["은사", "spiritual gift"],
  ["방언", "speaking in tongues"],
  ["기름부음", "anointing"],
  ["영적 전쟁", "spiritual warfare"],
  ["표적과 기사", "signs and wonders"],
  ["믿음", "faith"],
  ["소망", "hope"],
  ["사랑", "love"],
  ["순종", "obedience"],
  ["헌신", "devotion"],
  ["순교", "martyrdom"],
  ["겸손", "humility"],
  ["거룩함", "holiness"],
  ["의로움", "righteousness"],
  ["의인", "the righteous"],
  ["죄인", "sinner"],
  ["원죄", "original sin"],
  ["허물", "transgression"],
  ["불법", "lawlessness"],
  ["타락", "corruption"],
  ["유혹", "temptation"],
  ["경외", "reverence"],
  ["경건", "godliness"],
  ["임재", "presence"],
  ["하나님과 동행", "walking with God"],
  ["주님과 동행", "walking with the Lord"],
  ["인자하심", "unfailing love"],
  ["신실하심", "faithfulness"],
  ["오래 참음", "patience"],
  ["온유", "gentleness"],
  ["절제", "self-control"],
  ["자비", "mercy"],
  ["평강", "peace"],
  ["화평", "peace"],
  ["축복", "blessing"],
  ["시험", "trial"],
  ["연단", "refining"],
  ["우상", "idol"],
  ["긍휼", "compassion"],
  ["사명", "calling"],
  ["소명", "calling"],
  ["파송", "commissioning"],
  ["신앙고백", "confession of faith"],
  ["권능", "power"],
  ["영광", "glory"],
  ["청지기", "steward"],
  ["열방", "the nations"],
  ["땅 끝", "ends of the earth"],
  ["복음 전파", "preaching the gospel"],
  ["순례자", "pilgrim"],
  ["나그네", "sojourner"],
  ["푸른 풀밭", "green pastures"],
  ["쉴 만한 물가", "quiet waters"],
  ["사망의 음침한 골짜기", "valley of the shadow of death"],
  ["나병", "leprosy"],
  ["맹인", "blind person"],
  ["제자", "disciple"],
  ["사도", "apostle"],
  ["선지자", "prophet"],
  ["증인", "witness"],
  ["천사", "angel"],
  ["사탄", "Satan"],
  ["마귀", "the devil"],
  ["목자", "shepherd"],
  ["광야", "wilderness"],
  ["가나안", "Canaan"],
  ["할렐루야", "Hallelujah"],
  ["아멘", "Amen"],
];

const WORSHIP_GLOSSARY: ReadonlyArray<GlossaryPair> = [
  ["기도", "prayer"],
  ["대표기도", "congregational prayer"],
  ["통성기도", "united prayer aloud"],
  ["합심기도", "united prayer"],
  ["중보기도", "intercessory prayer"],
  ["금식기도", "fasting prayer"],
  ["축복기도", "prayer of blessing"],
  ["안수기도", "prayer with laying on of hands"],
  ["기도 응답", "answered prayer"],
  ["기도 제목", "prayer request"],
  ["기도하시겠습니다", "Let us pray"],
  ["묵상", "meditation"],
  ["큐티", "quiet time"],
  ["심방", "pastoral visitation"],
  ["대심방", "church-wide pastoral visitation"],
  ["예배", "worship"],
  ["주일 예배", "Sunday worship service"],
  ["새벽 기도", "early morning prayer"],
  ["특별새벽기도회", "special early morning prayer"],
  ["특새", "special early morning prayer"],
  ["수요 예배", "Wednesday service"],
  ["금요 기도회", "Friday prayer meeting"],
  ["철야기도회", "all-night prayer meeting"],
  ["부흥회", "revival meeting"],
  ["헌신예배", "dedication service"],
  ["임직식", "ordination service"],
  ["추도예배", "memorial service"],
  ["천국환송예배", "homegoing service"],
  ["수련회", "retreat"],
  ["성경공부", "Bible study"],
  ["여름 성경학교", "Vacation Bible School"],
  ["제자훈련", "discipleship training"],
  ["양육", "discipleship"],
  ["새신자", "newcomer"],
  ["주일학교", "Sunday school"],
  ["유초등부", "children's ministry"],
  ["중고등부", "youth group"],
  ["청년부", "young adult ministry"],
  ["장년부", "adult ministry"],
  ["여선교회", "women's ministry"],
  ["남선교회", "men's ministry"],
  ["설교", "sermon"],
  ["강해설교", "expository sermon"],
  ["강단", "pulpit"],
  ["본당", "main sanctuary"],
  ["친교실", "fellowship hall"],
  ["교육관", "education building"],
  ["주보", "bulletin"],
  ["성경 봉독", "Scripture reading"],
  ["봉독", "Scripture reading"],
  ["교독문", "responsive reading"],
  ["송영", "doxology"],
  ["입례송", "call to worship"],
  ["특송", "special music"],
  ["헌금송", "offertory"],
  ["애찬", "fellowship meal"],
  ["교제", "fellowship"],
  ["구역", "small group"],
  ["구역장", "small group leader"],
  ["목장 모임", "small group"],
  ["순모임", "small group"],
  ["셀 모임", "small group"],
  ["순장", "small group leader"],
  ["찬양", "praise"],
  ["찬송가", "hymn"],
  ["성가대", "choir"],
  ["찬양팀", "worship team"],
  ["찬양 인도자", "worship leader"],
  ["경배와 찬양", "praise and worship"],
  ["경배", "adoration"],
  ["교회", "church"],
  ["제직회", "deacons' board"],
  ["공동의회", "congregational meeting"],
  ["노회", "presbytery"],
  ["총회", "general assembly"],
  ["성찬식", "Communion service"],
  ["성찬", "Communion"],
  ["세례", "baptism"],
  ["침례식", "baptism service"],
  ["침례", "baptism"],
  ["십일조", "tithe"],
  ["헌금", "offering"],
  ["봉헌", "offering"],
  ["축도", "benediction"],
  ["사도신경", "Apostles' Creed"],
  ["주기도문", "the Lord's Prayer"],
  ["간증", "testimony"],
  ["선교", "mission"],
  ["전도", "evangelism"],
  ["대림절", "Advent"],
  ["강림절", "Advent"],
  ["성탄절", "Christmas"],
  ["사순절", "Lent"],
  ["종려주일", "Palm Sunday"],
  ["고난주간", "Passion Week"],
  ["성금요일", "Good Friday"],
  ["부활절", "Easter"],
  ["부활주일", "Resurrection Sunday"],
  ["성령강림절", "Pentecost"],
  ["추수감사주일", "Thanksgiving Sunday"],
  ["추수감사절", "Thanksgiving"],
  ["맥추감사주일", "Firstfruits Sunday"],
  ["송구영신예배", "Watchnight service"],
  ["담임목사님", "Senior Pastor"],
  ["원로목사님", "Pastor Emeritus"],
  ["부목사님", "Associate Pastor"],
  ["협동목사님", "Cooperating Pastor"],
  ["교육목사님", "Education Pastor"],
  ["목사님", "Pastor"],
  ["사모님", "Pastor's wife"],
  ["선교사님", "Missionary"],
  ["원로장로님", "Elder Emeritus"],
  ["시무장로님", "Active Elder"],
  ["장로님", "Elder"],
  ["명예권사님", "Honorary Deaconess"],
  ["권사님", "Deaconess"],
  ["안수집사님", "Ordained Deacon"],
  ["서리집사님", "Appointed Deacon"],
  ["집사님", "Deacon"],
  ["교육전도사님", "Ministry Intern"],
  ["전도사님", "Evangelist"],
  ["강도사님", "Licensed Preacher"],
  ["지휘자님", "Choir Director"],
  ["반주자님", "Accompanist"],
  ["성도 여러분", "brothers and sisters"],
  ["성도님", "believer"],
];

// Excludes short/ambiguous Korean words (요한, 누가, 마르다, 도마, 실라, 유대, 만나) to avoid false matches.
const BIBLICAL_PEOPLE_PLACES_GLOSSARY: ReadonlyArray<GlossaryPair> = [
  ["애굽", "Egypt"],
  ["앗수르", "Assyria"],
  ["다메섹", "Damascus"],
  ["바벨론", "Babylon"],
  ["예루살렘", "Jerusalem"],
  ["갈릴리", "Galilee"],
  ["베들레헴", "Bethlehem"],
  ["나사렛", "Nazareth"],
  ["사마리아", "Samaria"],
  ["선한 사마리아인", "Good Samaritan"],
  ["사마리아인", "Samaritan"],
  ["감람산", "Mount of Olives"],
  ["시내산", "Mount Sinai"],
  ["겟세마네", "Gethsemane"],
  ["골고다", "Golgotha"],
  ["갈보리", "Calvary"],
  ["요단강", "Jordan River"],
  ["홍해", "Red Sea"],
  ["에덴동산", "Garden of Eden"],
  ["시온", "Zion"],
  ["안디옥", "Antioch"],
  ["에베소", "Ephesus"],
  ["고린도", "Corinth"],
  ["빌립보", "Philippi"],
  ["데살로니가", "Thessalonica"],
  ["가버나움", "Capernaum"],
  ["엠마오", "Emmaus"],
  ["니느웨", "Nineveh"],
  ["소돔", "Sodom"],
  ["고모라", "Gomorrah"],
  ["밧모섬", "Patmos"],
  ["아브라함", "Abraham"],
  ["이삭", "Isaac"],
  ["야곱", "Jacob"],
  ["이스라엘", "Israel"],
  ["요셉", "Joseph"],
  ["모세", "Moses"],
  ["아론", "Aaron"],
  ["다윗", "David"],
  ["솔로몬", "Solomon"],
  ["엘리야", "Elijah"],
  ["엘리사", "Elisha"],
  ["노아의 방주", "Noah's ark"],
  ["아담과 하와", "Adam and Eve"],
  ["멜기세덱", "Melchizedek"],
  ["느부갓네살", "Nebuchadnezzar"],
  ["골리앗", "Goliath"],
  ["삼손", "Samson"],
  ["기드온", "Gideon"],
  ["사울", "Saul"],
  ["바울", "Paul"],
  ["베드로", "Peter"],
  ["세례 요한", "John the Baptist"],
  ["가룟 유다", "Judas Iscariot"],
  ["마리아", "Mary"],
  ["나사로", "Lazarus"],
  ["삭개오", "Zacchaeus"],
  ["니고데모", "Nicodemus"],
  ["고넬료", "Cornelius"],
  ["바나바", "Barnabas"],
  ["스데반", "Stephen"],
  ["디모데", "Timothy"],
  ["브리스길라", "Priscilla"],
  ["아굴라", "Aquila"],
  ["아볼로", "Apollos"],
  ["빌라도", "Pilate"],
  ["헤롯", "Herod"],
  ["대제사장", "high priest"],
  ["제사장", "priest"],
  ["바리새인", "Pharisee"],
  ["사두개인", "Sadducee"],
  ["서기관", "scribe"],
  ["율법학자", "teacher of the law"],
  ["레위인", "Levite"],
  ["이방인", "Gentile"],
  ["유대인", "Jew"],
  ["세리", "tax collector"],
  ["백부장", "centurion"],
];

// KO->EN-only KRV archaic forms, Korean pastoral idioms, and terms whose English gloss is ambiguous in EN->KO.
const KO_TO_EN_ONLY_GLOSSARY: ReadonlyArray<{
  category: "theology" | "worship";
  pair: GlossaryPair;
}> = [
  { category: "theology", pair: ["보혜사", "Advocate"] },
  { category: "theology", pair: ["가라사대", "said"] },
  { category: "theology", pair: ["가로되", "said"] },
  { category: "theology", pair: ["강퍅", "hardened"] },
  { category: "theology", pair: ["푸른 초장", "green pastures"] },
  { category: "theology", pair: ["의의 흉배", "breastplate of righteousness"] },
  { category: "theology", pair: ["문둥병", "leprosy"] },
  { category: "theology", pair: ["소경", "blind person"] },
  { category: "theology", pair: ["앉은뱅이", "lame person"] },
  { category: "theology", pair: ["역사하심", "mighty work"] },
  { category: "theology", pair: ["성령의 역사", "work of the Holy Spirit"] },
  { category: "theology", pair: ["하나님의 역사", "work of God"] },
  { category: "theology", pair: ["은혜 받다", "be blessed"] },
  {
    category: "theology",
    pair: ["그리스도의 지체", "member of the body of Christ"],
  },
  { category: "theology", pair: ["선하심", "goodness"] },
  { category: "worship", pair: ["당회", "session"] },
  { category: "worship", pair: ["형제님", "Brother"] },
  { category: "worship", pair: ["자매님", "Sister"] },
];

const CATEGORIZED_CORE_GLOSSARY: ReadonlyArray<{
  category: Exclude<GlossaryCategory, "weekly" | "church" | "books">;
  pairs: ReadonlyArray<GlossaryPair>;
}> = [
  { category: "theology", pairs: THEOLOGY_GLOSSARY },
  { category: "worship", pairs: WORSHIP_GLOSSARY },
  { category: "people", pairs: BIBLICAL_PEOPLE_PLACES_GLOSSARY },
];

export const BIBLE_BOOKS_GLOSSARY: ReadonlyArray<
  readonly [ko: string, en: string]
> = [
  ["창세기", "Genesis"],
  ["출애굽기", "Exodus"],
  ["레위기", "Leviticus"],
  ["민수기", "Numbers"],
  ["신명기", "Deuteronomy"],
  ["여호수아", "Joshua"],
  ["사사기", "Judges"],
  ["룻기", "Ruth"],
  ["사무엘상", "1 Samuel"],
  ["사무엘하", "2 Samuel"],
  ["열왕기상", "1 Kings"],
  ["열왕기하", "2 Kings"],
  ["역대상", "1 Chronicles"],
  ["역대하", "2 Chronicles"],
  ["에스라", "Ezra"],
  ["느헤미야", "Nehemiah"],
  ["에스더", "Esther"],
  ["욥기", "Job"],
  ["시편", "Psalms"],
  ["잠언", "Proverbs"],
  ["전도서", "Ecclesiastes"],
  ["아가", "Song of Songs"],
  ["이사야", "Isaiah"],
  ["예레미야", "Jeremiah"],
  ["예레미야애가", "Lamentations"],
  ["에스겔", "Ezekiel"],
  ["다니엘", "Daniel"],
  ["호세아", "Hosea"],
  ["요엘", "Joel"],
  ["아모스", "Amos"],
  ["오바댜", "Obadiah"],
  ["요나", "Jonah"],
  ["미가", "Micah"],
  ["나훔", "Nahum"],
  ["하박국", "Habakkuk"],
  ["스바냐", "Zephaniah"],
  ["학개", "Haggai"],
  ["스가랴", "Zechariah"],
  ["말라기", "Malachi"],
  ["마태복음", "Matthew"],
  ["마가복음", "Mark"],
  ["누가복음", "Luke"],
  ["요한복음", "John"],
  ["사도행전", "Acts"],
  ["로마서", "Romans"],
  ["고린도전서", "1 Corinthians"],
  ["고린도후서", "2 Corinthians"],
  ["갈라디아서", "Galatians"],
  ["에베소서", "Ephesians"],
  ["빌립보서", "Philippians"],
  ["골로새서", "Colossians"],
  ["데살로니가전서", "1 Thessalonians"],
  ["데살로니가후서", "2 Thessalonians"],
  ["디모데전서", "1 Timothy"],
  ["디모데후서", "2 Timothy"],
  ["디도서", "Titus"],
  ["빌레몬서", "Philemon"],
  ["히브리서", "Hebrews"],
  ["야고보서", "James"],
  ["베드로전서", "1 Peter"],
  ["베드로후서", "2 Peter"],
  ["요한일서", "1 John"],
  ["요한이서", "2 John"],
  ["요한삼서", "3 John"],
  ["유다서", "Jude"],
  ["요한계시록", "Revelation"],
];

const KO_BIBLE_BOOK_ALIASES: ReadonlyArray<GlossaryPair> = [
  ["계시록", "Revelation"],
  ["아가서", "Song of Songs"],
  ["요한 1서", "1 John"],
  ["요한 2서", "2 John"],
  ["요한 3서", "3 John"],
];

const NUMBERED_EN_ORDINALS: ReadonlyArray<
  readonly [digit: string, word: string, abbr: string]
> = [
  ["1", "First", "1st"],
  ["2", "Second", "2nd"],
  ["3", "Third", "3rd"],
];

const EN_BIBLE_BOOK_ALIASES: ReadonlyArray<GlossaryPair> = [
  ["Psalm", "시편"],
  ["Song of Solomon", "아가"],
  ...BIBLE_BOOKS_GLOSSARY.flatMap(([ko, en]): GlossaryPair[] => {
    const match = /^([123]) (.+)$/.exec(en);
    if (!match) return [];
    const entry = NUMBERED_EN_ORDINALS.find(([digit]) => digit === match[1]);
    if (!entry) return [];
    return [
      [`${entry[1]} ${match[2]}`, ko],
      [`${entry[2]} ${match[2]}`, ko],
    ];
  }),
];

const AMBIGUOUS_EN_BIBLE_BOOKS = new Set([
  "job",
  "acts",
  "mark",
  "judges",
  "numbers",
  "ruth",
  "proverbs",
  "revelation",
  "lamentations",
]);

function pairToEntry(
  pair: GlossaryPair,
  swap: boolean,
  category: GlossaryCategory,
): GlossaryEntry {
  return {
    source: swap ? pair[1] : pair[0],
    target: swap ? pair[0] : pair[1],
    isCustom: false,
    category,
  };
}

function isAsciiWordChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function shouldAllowFlexibleKoSpacing(termLower: string): boolean {
  if (/\s/.test(termLower)) return true;
  return HANGUL_PATTERN.test(termLower) && termLower.length >= 3;
}

function buildFlexibleKoPattern(termLower: string): RegExp | null {
  const compact = termLower.replace(/\s+/g, "");
  if (HANGUL_PATTERN.test(compact) && compact.length >= 3) {
    return new RegExp(Array.from(compact, escapeRegex).join("\\s*"), "g");
  }
  if (/\s/.test(termLower)) {
    const parts = termLower.split(/\s+/).filter(Boolean).map(escapeRegex);
    return parts.length > 0 ? new RegExp(parts.join("\\s*"), "g") : null;
  }
  return null;
}

function findEnglishTermSpan(
  haystackLower: string,
  needle: string,
  startFrom = 0,
): [start: number, end: number] | null {
  // Match exact phrase or simple plural/possessive inflections (trial→trials, testimony→testimonies).
  const variants =
    needle.endsWith("y") && needle.length > 2
      ? [needle, `${needle.slice(0, -1)}ies`]
      : [needle];
  let best: [number, number] | null = null;
  for (const variant of variants) {
    let cursor = startFrom;
    while (cursor <= haystackLower.length - variant.length) {
      const idx = haystackLower.indexOf(variant, cursor);
      if (idx === -1) break;
      const beforeOk = idx === 0 || !isAsciiWordChar(haystackLower[idx - 1]);
      if (beforeOk) {
        let end = idx + variant.length;
        if (
          end < haystackLower.length &&
          !isAsciiWordChar(haystackLower[end])
        ) {
          if (
            (haystackLower[end] === "'" || haystackLower[end] === "’") &&
            haystackLower[end + 1] === "s" &&
            (end + 2 === haystackLower.length ||
              !isAsciiWordChar(haystackLower[end + 2]))
          ) {
            end += 2;
          }
          if (!best || idx < best[0]) best = [idx, end];
          break;
        }
        if (end === haystackLower.length) {
          if (!best || idx < best[0]) best = [idx, end];
          break;
        }
        if (variant === needle) {
          for (const suffix of ["s", "es"]) {
            if (
              haystackLower.startsWith(suffix, end) &&
              (end + suffix.length === haystackLower.length ||
                !isAsciiWordChar(haystackLower[end + suffix.length]))
            ) {
              if (!best || idx < best[0]) best = [idx, end + suffix.length];
              break;
            }
          }
          if (best && best[0] === idx) break;
        }
      }
      cursor = idx + 1;
    }
  }
  return best;
}

function matchesTerm(haystackLower: string, term: string, lang: Lang): boolean {
  const needle = term.toLowerCase();
  if (!needle) return false;
  if (lang === "ko") {
    if (haystackLower.includes(needle)) return true;
    // Match Korean phrases/3+ char compounds even when STT drops or inserts spaces (e.g. "하나님나라", "김 목사님").
    if (shouldAllowFlexibleKoSpacing(needle)) {
      return haystackLower
        .replace(/\s+/g, "")
        .includes(needle.replace(/\s+/g, ""));
    }
    return false;
  }
  if (lang !== "en") return haystackLower.includes(needle);
  return findEnglishTermSpan(haystackLower, needle) !== null;
}

const EN_BOOK_BEFORE_CUE =
  /\b(?:book|gospel|epistle|letter)\s+(?:of|to)\s+(?:the\s+)?$/i;
const EN_BOOK_AFTER_CUE = /^\s*(?:chapter\s+)?\d+(?::\d+)?\b/i;

function isLikelyEnBibleBookSpan(
  originalText: string,
  start: number,
  end: number,
  bookLower: string,
): boolean {
  if (!AMBIGUOUS_EN_BIBLE_BOOKS.has(bookLower)) return true;
  const before = originalText.slice(Math.max(0, start - 24), start);
  if (EN_BOOK_BEFORE_CUE.test(before)) return true;
  const after = originalText.slice(
    end,
    Math.min(originalText.length, end + 24),
  );
  if (EN_BOOK_AFTER_CUE.test(after)) return true;
  const firstChar = originalText[start] ?? "";
  if (!/[A-Z]/.test(firstChar)) return false;
  // Reject bare sentence-initial homonyms like "Mark my words" unless cued above.
  const prevNonSpace = originalText.slice(0, start).trimEnd().at(-1);
  return Boolean(prevNonSpace && !/[.!?:"“]/.test(prevNonSpace));
}

function findValidEnBibleBookSpan(
  originalText: string,
  bookSource: string,
): [start: number, end: number] | null {
  const lower = originalText.toLowerCase();
  const needle = bookSource.toLowerCase();
  if (!AMBIGUOUS_EN_BIBLE_BOOKS.has(needle)) {
    return findEnglishTermSpan(lower, needle);
  }
  if (lower.length !== originalText.length) {
    return findEnglishTermSpan(lower, needle);
  }
  let cursor = 0;
  while (cursor <= lower.length - needle.length) {
    const span = findEnglishTermSpan(lower, needle, cursor);
    if (!span) return null;
    if (isLikelyEnBibleBookSpan(originalText, span[0], span[1], needle)) {
      return span;
    }
    cursor = span[0] + 1;
  }
  return null;
}

function matchBibleBooks(
  text: string,
  srcLang: Lang,
  tgtLang: Lang,
): GlossaryEntry[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  const swap = srcLang === "en" && tgtLang === "ko";
  const matched: GlossaryEntry[] = [];
  const seen = new Set<string>();
  const candidates: GlossaryEntry[] = [
    ...BIBLE_BOOKS_GLOSSARY.map((pair) => pairToEntry(pair, swap, "books")),
    ...(srcLang === "ko" && tgtLang === "en"
      ? KO_BIBLE_BOOK_ALIASES.map((pair) => pairToEntry(pair, false, "books"))
      : swap
        ? EN_BIBLE_BOOK_ALIASES.map((pair) => pairToEntry(pair, false, "books"))
        : []),
  ];
  for (const entry of candidates) {
    const key = entry.source.toLowerCase();
    if (seen.has(key)) continue;
    const hit =
      srcLang === "en"
        ? findValidEnBibleBookSpan(trimmed, entry.source) !== null
        : matchesTerm(lower, entry.source, srcLang);
    if (hit) {
      seen.add(key);
      matched.push(entry);
    }
  }
  return matched;
}

function normalizeBoundedText(
  value: string | undefined,
  maxLen: number,
): string {
  return (value ?? "").trim().replace(/\s+/g, " ").slice(0, maxLen);
}

export function formatGlossaryFile(customGlossary: string): string {
  const header = [
    "# Good News Translator — Church Glossary",
    "# One entry per line: term = translation (lines starting with # are ignored)",
  ];
  const body = customGlossary
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return `${[...header, ...(body.length > 0 ? ["", ...body] : [])].join("\n")}\n`;
}

export function parseImportedGlossaryText(
  raw: string,
): { ok: true; text: string; truncated: boolean } | { ok: false } {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) return { ok: false };
  if (normalized.length <= MAX_GLOSSARY_LENGTH) {
    return parseCustomGlossary(normalized).length > 0
      ? { ok: true, text: normalized, truncated: false }
      : { ok: false };
  }
  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  let acc = "";
  let truncated = false;
  for (const line of lines) {
    const next = acc ? `${acc}\n${line}` : line;
    if (next.length > MAX_GLOSSARY_LENGTH) {
      truncated = true;
      break;
    }
    acc = next;
  }
  if (!acc || parseCustomGlossary(acc).length === 0) {
    return { ok: false };
  }
  return { ok: true, text: acc, truncated };
}

export function parseCustomGlossary(
  customGlossary?: string,
): Array<{ source: string; target: string }> {
  const bounded = (customGlossary ?? "").trim().slice(0, MAX_GLOSSARY_LENGTH);
  if (!bounded) return [];
  const bySource = new Map<string, { source: string; target: string }>();
  for (const rawLine of bounded.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) {
      const key = line.toLowerCase();
      if (!bySource.has(key)) {
        bySource.set(key, { source: line, target: "" });
      }
      continue;
    }
    const source = line.slice(0, eqIdx).trim();
    const target = line.slice(eqIdx + 1).trim();
    if (!source || !target) continue;
    bySource.set(source.toLowerCase(), { source, target });
  }
  return Array.from(bySource.values());
}

export function parseGlossaryEntries(
  customGlossary?: string,
  srcLang: Lang = "ko",
  tgtLang: Lang = "en",
  weeklyGlossary?: string,
): GlossaryEntry[] {
  const bySource = new Map<string, GlossaryEntry>();
  const swapCore = srcLang === "en" && tgtLang === "ko";
  for (const group of CATEGORIZED_CORE_GLOSSARY) {
    for (const pair of group.pairs) {
      const entry = pairToEntry(pair, swapCore, group.category);
      const key = entry.source.toLowerCase();
      // Preserve primary pastoral rendering on reverse swaps (e.g. "God the Father" -> "하나님 아버지", not "성부").
      if (swapCore && bySource.has(key)) continue;
      bySource.set(key, entry);
    }
  }
  if (srcLang === "ko" && tgtLang === "en") {
    for (const { category, pair } of KO_TO_EN_ONLY_GLOSSARY) {
      const entry = pairToEntry(pair, false, category);
      const key = entry.source.toLowerCase();
      if (!bySource.has(key)) bySource.set(key, entry);
    }
  }

  for (const [text, category] of [
    [customGlossary, "church"],
    [weeklyGlossary, "weekly"],
  ] as const) {
    for (const { source, target } of parseCustomGlossary(text)) {
      const key = source.toLowerCase();
      if (!target && bySource.has(key)) continue;
      bySource.set(key, { source, target, isCustom: true, category });
    }
  }
  return Array.from(bySource.values());
}

export function listGlossaryDisplayEntries(
  customGlossary?: string,
  srcLang: Lang = "ko",
  tgtLang: Lang = "en",
  weeklyGlossary?: string,
): GlossaryEntry[] {
  const merged = parseGlossaryEntries(
    customGlossary,
    srcLang,
    tgtLang,
    weeklyGlossary,
  );
  const swap = srcLang === "en" && tgtLang === "ko";
  const byKey = new Map<string, GlossaryEntry>();
  for (const entry of merged) {
    byKey.set(entry.source.toLowerCase(), entry);
  }
  const bibleBooks: GlossaryEntry[] = [];
  for (const pair of BIBLE_BOOKS_GLOSSARY) {
    const entry = pairToEntry(pair, swap, "books");
    const key = entry.source.toLowerCase();
    const existing = byKey.get(key);
    if (!existing || (existing.isCustom && !existing.target)) {
      byKey.delete(key);
      bibleBooks.push(entry);
    }
  }
  const weekly: GlossaryEntry[] = [];
  const church: GlossaryEntry[] = [];
  const core: GlossaryEntry[] = [];
  for (const entry of byKey.values()) {
    if (entry.category === "weekly") weekly.push(entry);
    else if (entry.category === "church") church.push(entry);
    else core.push(entry);
  }
  return [...weekly, ...church, ...core, ...bibleBooks];
}

function formatGlossaryLines(entries: readonly GlossaryEntry[]): string {
  return entries
    .map((entry) =>
      entry.target ? `${entry.source} = ${entry.target}` : entry.source,
    )
    .join("\n");
}

function formatRecentContext(
  context: readonly TranslationContextItem[] | undefined,
  separator: string,
): string {
  return (context ?? [])
    .filter((item) => item.sourceText.trim() && item.translatedText.trim())
    .slice(-MAX_CONTEXT_SEGMENTS)
    .map((item) => `${item.sourceText.trim()} => ${item.translatedText.trim()}`)
    .join(separator);
}

export function buildSermonTranslationMessages(params: {
  text: string;
  srcLang: Lang;
  tgtLang: Lang;
  context?: readonly TranslationContextItem[];
  glossary?: string;
  weeklyGlossary?: string;
  topic?: string;
  notes?: string;
}): ChatMessage[] {
  const srcName = SUPPORTED_LANGUAGES[params.srcLang].name;
  const tgtName = SUPPORTED_LANGUAGES[params.tgtLang].name;
  const topic = normalizeBoundedText(params.topic, MAX_TOPIC_LENGTH);
  const notes = normalizeBoundedText(params.notes, MAX_SERMON_NOTES_LENGTH);
  // Keep system prompt static across turns (rules + topic + optional notes) for LLM KV-cache reuse,
  // keep context tight (1 recent line) for low prefill latency, and put dynamic
  // matched glossary terms right before the target line so attention stays sharp.
  const rules = [
    `You are a live church sermon interpreter (${srcName} to ${tgtName}). Keep a natural, reverent pastoral tone and faithful biblical terms.`,
    "Translate ONLY what was actually spoken—never add unstated verses, citations, or [Name] brackets.",
  ];
  if (params.srcLang === "ko" && params.tgtLang === "en") {
    rules.push(
      "Natural NIV/ESV English (no thee/thou; understand KRV archaic forms like 가라사대/~하사/애굽/다메섹). Recover omitted subjects (God/He/Christ/we; -시-/께서=3rd person outside prayer; complete clauses). Natural church idioms (역사하시다=work powerfully). Fix STT typos/spacing and spoken refs (보열=precious blood, 회계=repent, 구언=salvation, 여호아=the LORD, 두 장 사 절=2:4).",
    );
  } else if (params.srcLang === "en" && params.tgtLang === "ko") {
    rules.push(
      "Use natural, reverent Korean pastoral speech (하십시오체: -습니다/-십니다, never plain -다; prayerful endings for prayers), pure Hangul (no Hanja), and standard 개역개정 (NKRV) terms and references without extra spaces (e.g., 로마서 8장 28절).",
    );
  }
  rules.push(
    "Never converse or add commentary. Output ONLY the translation with no quotes, labels, or preamble.",
  );
  if (topic) {
    rules.push(
      `Background sermon topic (never substitute into verses spoken in the line): ${topic}`,
    );
  }
  if (notes) {
    rules.push(
      `Background sermon notes (context only — never copy or add unstated points or verses): ${notes}`,
    );
  }

  const history = formatRecentContext(params.context, "\n");
  const sourceText = params.text.trim();
  const matchedTerms = selectMatchedGlossaryTerms({
    sourceText,
    srcLang: params.srcLang,
    tgtLang: params.tgtLang,
    glossary: params.glossary,
    weeklyGlossary: params.weeklyGlossary,
  });

  const userParts: string[] = [];
  if (history) {
    userParts.push(`Context (do not re-translate):\n${history}`);
  }
  if (matchedTerms.length > 0) {
    userParts.push(
      `Glossary (use exact terms):\n${formatGlossaryLines(matchedTerms)}`,
    );
  }
  userParts.push(`Translate to ${tgtName}:\n${sourceText}`);

  return [
    { role: "system", content: rules.join("\n") },
    { role: "user", content: userParts.join("\n\n") },
  ];
}

const MAX_COMPACT_TERMS = 16;

const KO_SURNAME_ROMANIZATION: Readonly<Record<string, string>> = {
  김: "Kim",
  이: "Lee",
  박: "Park",
  최: "Choi",
  정: "Jung",
  강: "Kang",
  조: "Cho",
  윤: "Yoon",
  장: "Jang",
  임: "Lim",
  한: "Han",
  오: "Oh",
  서: "Seo",
  신: "Shin",
  권: "Kwon",
  황: "Hwang",
  안: "Ahn",
  송: "Song",
  전: "Jeon",
  홍: "Hong",
  유: "Yoo",
  고: "Ko",
  문: "Moon",
  양: "Yang",
  손: "Son",
  배: "Bae",
  백: "Baek",
  허: "Heo",
  남: "Nam",
  심: "Shim",
  노: "Noh",
  하: "Ha",
  주: "Joo",
  우: "Woo",
  구: "Koo",
  민: "Min",
};

const KO_SURNAME_TITLE_KEYS = new Set([
  "담임목사님",
  "부목사님",
  "목사님",
  "사모님",
  "선교사님",
  "원로장로님",
  "시무장로님",
  "장로님",
  "명예권사님",
  "권사님",
  "안수집사님",
  "서리집사님",
  "집사님",
  "교육전도사님",
  "전도사님",
  "강도사님",
  "성도님",
]);

const KO_SURNAME_TITLE_MAP = new Map<string, string>(
  WORSHIP_GLOSSARY.filter(([ko]) => KO_SURNAME_TITLE_KEYS.has(ko)),
);

const KO_SURNAME_TITLE_PATTERN = new RegExp(
  `(^|[\\u0000\\s,.;:!?'"“”‘’()[\\]—–-])([${Object.keys(KO_SURNAME_ROMANIZATION).join("")}])(\\s*)(${[...KO_SURNAME_TITLE_MAP.keys()].sort((a, b) => b.length - a.length).join("|")})`,
  "g",
);

function formatSurnameTitleTarget(title: string, surnameEn: string): string {
  if (title === "사모님") return `Mrs. ${surnameEn} (Pastor's wife)`;
  if (title === "성도님") return `${surnameEn} (church member)`;
  return `${KO_SURNAME_TITLE_MAP.get(title)} ${surnameEn}`;
}

function matchKoreanSurnameTitles(
  remaining: string,
  seen: Set<string>,
  selected: GlossaryEntry[],
): string {
  const seenCompact = new Set<string>();
  return remaining.replace(
    KO_SURNAME_TITLE_PATTERN,
    (full, prefix: string, surname: string, space: string, title: string) => {
      if (selected.length >= MAX_COMPACT_TERMS) return full;
      const surnameEn = KO_SURNAME_ROMANIZATION[surname];
      if (!surnameEn) return full;
      const source = `${surname}${space ? " " : ""}${title}`;
      const compactKey = `${surname}${title}`;
      if (!seenCompact.has(compactKey) && !seen.has(source)) {
        seenCompact.add(compactKey);
        seen.add(source);
        selected.push({
          source,
          target: formatSurnameTitleTarget(title, surnameEn),
          isCustom: false,
          category: "worship",
        });
      }
      return `${prefix}\u0000`;
    },
  );
}

function consumeTerm(
  haystack: string,
  termLower: string,
  lang: Lang,
  preserveLength = false,
): string {
  const blank = (match: string) =>
    preserveLength ? " ".repeat(match.length) : "\u0000";
  if (lang === "ko") {
    const pattern = buildFlexibleKoPattern(termLower);
    return pattern
      ? haystack.replace(pattern, blank)
      : haystack.replaceAll(termLower, blank(termLower));
  }
  if (lang !== "en") return haystack.replaceAll(termLower, blank(termLower));
  const searchLower = haystack.toLowerCase();
  const aligned = searchLower.length === haystack.length;
  let out = "";
  let cursor = 0;
  while (cursor < searchLower.length) {
    const span = findEnglishTermSpan(searchLower, termLower, cursor);
    if (!span) {
      out += (aligned ? haystack : searchLower).slice(cursor);
      break;
    }
    out += `${(aligned ? haystack : searchLower).slice(cursor, span[0])}${preserveLength ? " ".repeat(span[1] - span[0]) : " "}`;
    cursor = span[1];
  }
  return out;
}

function selectMatchedGlossaryTerms(params: {
  sourceText: string;
  srcLang: Lang;
  tgtLang: Lang;
  glossary?: string;
  weeklyGlossary?: string;
}): GlossaryEntry[] {
  const currentTrimmed = params.sourceText.trim();
  const currentLower = currentTrimmed.toLowerCase();
  if (!currentLower) return [];
  const entries = parseGlossaryEntries(
    params.glossary,
    params.srcLang,
    params.tgtLang,
    params.weeklyGlossary,
  ).filter((entry) => entry.target.length > 0);
  const customKeys = new Set(
    entries
      .filter((entry) => entry.isCustom)
      .map((entry) => entry.source.toLowerCase()),
  );
  const currentBooks = matchBibleBooks(
    currentTrimmed,
    params.srcLang,
    params.tgtLang,
  ).filter((entry) => !customKeys.has(entry.source.toLowerCase()));

  const byLongest = (list: GlossaryEntry[]) =>
    [...list].sort((a, b) => b.source.length - a.source.length);

  // Precedence: weekly overrides > church overrides > surname+title > Bible books > built-in terms (longest first),
  // consuming matched spans so shorter substrings like "목사님" don't conflict with "김목사님".
  const selected: GlossaryEntry[] = [];
  const seen = new Set<string>();
  let remaining = currentLower;
  let remainingOrig = currentTrimmed;
  const runEntries = (list: GlossaryEntry[]) => {
    for (const entry of list) {
      if (selected.length >= MAX_COMPACT_TERMS) return;
      const key = entry.source.toLowerCase();
      if (seen.has(key)) continue;
      const hit =
        params.srcLang === "en" && entry.category === "books"
          ? findValidEnBibleBookSpan(remainingOrig, entry.source) !== null
          : matchesTerm(remaining, entry.source, params.srcLang);
      if (!hit) continue;
      seen.add(key);
      selected.push(entry);
      remaining = consumeTerm(remaining, key, params.srcLang);
      if (params.srcLang === "en") {
        remainingOrig = consumeTerm(remainingOrig, key, params.srcLang, true);
      }
    }
  };
  runEntries(byLongest(entries.filter((entry) => entry.category === "weekly")));
  runEntries(byLongest(entries.filter((entry) => entry.category === "church")));
  if (params.srcLang === "ko" && params.tgtLang === "en") {
    remaining = matchKoreanSurnameTitles(remaining, seen, selected);
  }
  runEntries(byLongest(currentBooks));
  runEntries(byLongest(entries.filter((entry) => !entry.isCustom)));
  return selected;
}

const THINK_BLOCK_PATTERN = /<think>[\s\S]*?<\/think>/gi;
const UNCLOSED_THINK_PATTERN = /<think>[\s\S]*$/i;
const GEMMA_CHANNEL_PATTERN = /<\|channel>thought[\s\S]*?<channel\|>/gi;
const UNCLOSED_GEMMA_CHANNEL_PATTERN = /<\|channel>thought[\s\S]*$/i;
const LEADING_META_LABEL_PATTERN =
  /^(?:translation|english|korean|output|translated text)\s*:\s+/i;
const SPECIAL_STOP_TOKEN_PATTERN =
  /<\|(?:eot_id|im_end|endofturn|end_of_text)\|>|<end_of_turn>|<\/s>/gi;

export function stripThinkingTags(text: string): string {
  let cleaned = text
    .replace(THINK_BLOCK_PATTERN, "")
    .replace(UNCLOSED_THINK_PATTERN, "")
    .replace(GEMMA_CHANNEL_PATTERN, "")
    .replace(UNCLOSED_GEMMA_CHANNEL_PATTERN, "")
    .replace(SPECIAL_STOP_TOKEN_PATTERN, "")
    .trim();
  const withoutLabel = cleaned.replace(LEADING_META_LABEL_PATTERN, "").trim();
  if (withoutLabel) cleaned = withoutLabel;
  if (cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (
      (first === '"' &&
        last === '"' &&
        cleaned.indexOf('"', 1) === cleaned.length - 1) ||
      (first === "“" &&
        last === "”" &&
        cleaned.indexOf("”", 1) === cleaned.length - 1)
    ) {
      return cleaned.slice(1, -1).trim();
    }
  }
  return cleaned;
}

const HANGUL_PATTERN = /[가-힣]/;
const KO_TRAILING_NOISE_PATTERN = /[\s.·。"'”’)\]]+$/u;
const KO_DISCOURSE_OPENERS_WITH_YO = new Set([
  "그런데요",
  "그래서요",
  "왜냐하면요",
]);
const KO_FINAL_ENDINGS = [
  "소서",
  "시오",
  "해요",
  "예요",
  "이에요",
  "네요",
  "군요",
  "래요",
  "대요",
  "지요",
  "까요",
  "나요",
  "가요",
  "세요",
  "셔요",
  "어요",
  "아요",
  "여요",
  "워요",
  "와요",
  "봐요",
  "줘요",
  "돼요",
  "거든요",
  "인데요",
  "는데요",
  "죠",
  "한다",
  "된다",
  "있다",
  "없다",
  "이다",
  "아니다",
  "했다",
  "였다",
  "었다",
  "았다",
  "겠다",
  "셨다",
  "렸다",
  "졌다",
  "났다",
  "왔다",
  "갔다",
  "봤다",
  "줬다",
  "는다",
  "리라",
  "노라",
  "도다",
  "로다",
  "지어다",
  "이니라",
  "느니라",
  "더라",
  "이라",
  "느냐",
  "는가",
  "인가",
  "을까",
  "거라",
  "아라",
  "어라",
  "하라",
  "말라",
  "되라",
  "보라",
  "오라",
  "가라",
  "주라",
  "아멘",
  "할렐루야",
  "샬롬",
];
const KO_INCOMPLETE_EXACT = new Set([
  "그러나",
  "그런데",
  "그래서",
  "또한",
  "만약",
  "만일",
  "비록",
  "여러분",
  ...KO_DISCOURSE_OPENERS_WITH_YO,
  "할",
  "될",
  "갈",
  "올",
  "볼",
  "줄",
]);
const KO_INCOMPLETE_SUFFIXES = [
  "에게서",
  "께서",
  "에서",
  "에게",
  "까지",
  "부터",
  "처럼",
  "보다",
  "조차",
  "마저",
  "아니라",
  "따라서",
  "면서",
  "지만",
  "는데",
  "은데",
  "아서",
  "어서",
  "해서",
  "여서",
  "셔서",
  "으니",
  "시니",
  "니까",
  "도록",
  "위해",
  "통해",
  "향해",
  "대해",
  "따라",
  "하사",
  "하여",
  "지라도",
  "주신",
  "오신",
  "계신",
  "은",
  "는",
  "을",
  "를",
  "의",
  "에",
  "께",
  "로",
  "와",
  "과",
  "이",
  "가",
  "고",
  "며",
  "면",
  "할",
  "될",
  "갈",
  "올",
  "볼",
  "줄",
];
const KO_COMPLETE_EXCEPTIONS = new Set([
  "십자가",
  "아가",
  "성가",
  "찬송가",
  "찬가",
  "정의",
  "어린이",
  "사과",
  "결과",
  "효과",
  "광고",
  "경고",
  "수고",
  "장면",
  "내면",
]);
const EN_INCOMPLETE_TAIL = new Set([
  "and",
  "but",
  "or",
  "that",
  "which",
  "who",
  "because",
  "when",
  "if",
  "to",
  "of",
  "in",
  "for",
  "with",
  "the",
  "a",
  "an",
]);

function isDeferentialKoEnding(token: string): boolean {
  for (const suffix of ["니다", "니까", "시다"]) {
    if (token.endsWith(suffix) && token.length > suffix.length) {
      const code = token.charCodeAt(token.length - suffix.length - 1);
      // Hangul final consonant ㅂ (jongseong index 17) marks deferential verb stems (합니다, 믿습니다, 입니까, 갑시다).
      if (code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 17) {
        return true;
      }
    }
  }
  return false;
}

export function isIncompleteClause(text: string, lang: Lang): boolean {
  const raw = text.trim();
  if (!raw) return false;
  if (/[,…—-]$|\.\.\.$/.test(raw)) return true;

  if (lang === "en") {
    if (/[.?!]$/.test(raw)) return false;
    const last = normalizeToken(raw.split(/\s+/).at(-1) ?? "");
    return EN_INCOMPLETE_TAIL.has(last);
  }

  if (/[?!]["'”’)\]]*$/.test(raw)) return false;
  const cleaned = raw.replace(KO_TRAILING_NOISE_PATTERN, "");
  if (!cleaned) return false;
  const lastToken = normalizeToken(cleaned.split(/\s+/).at(-1) ?? "");
  if (!lastToken || !HANGUL_PATTERN.test(lastToken)) return false;
  if (KO_COMPLETE_EXCEPTIONS.has(lastToken)) return false;
  if (
    !KO_DISCOURSE_OPENERS_WITH_YO.has(lastToken) &&
    (isDeferentialKoEnding(lastToken) ||
      KO_FINAL_ENDINGS.some((ending) => lastToken.endsWith(ending)))
  ) {
    return false;
  }
  if (KO_INCOMPLETE_EXACT.has(lastToken)) return true;
  if (
    lastToken.length >= 2 &&
    KO_INCOMPLETE_SUFFIXES.some((suffix) => lastToken.endsWith(suffix))
  ) {
    return true;
  }
  return false;
}

const SENTENCE_END_PATTERN = /([.?!。？！]+)(["'”’)\]]*)(?=\s|$)/g;
const EN_ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "rev",
  "prof",
  "st",
  "sr",
  "jr",
  "vs",
  "etc",
  "eg",
  "ie",
  "e.g",
  "i.e",
  "cf",
  "no",
  "vol",
  "ch",
  "p",
  "pp",
]);

function isNonBoundaryPeriod(
  raw: string,
  dotIdx: number,
  punct: string,
  lang: Lang,
): boolean {
  if (punct.length >= 2 && /^\.+$/.test(punct)) return true;
  if (punct !== ".") return false;
  // Skip standalone numbered list markers like "1. " when more text follows.
  if (dotIdx + 1 < raw.length) {
    const beforeSlice = raw.slice(Math.max(0, dotIdx - 4), dotIdx);
    if (/(?:^|\s)\d{1,2}$/.test(beforeSlice)) return true;
  }
  if (lang !== "en") return false;
  const wordStart = Math.max(
    raw.lastIndexOf(" ", dotIdx - 1),
    raw.lastIndexOf("\n", dotIdx - 1),
  );
  const rawToken = raw
    .slice(wordStart + 1, dotIdx)
    .toLowerCase()
    .replace(/^[^a-z]+/, "");
  if (!rawToken) return false;
  return (
    EN_ABBREVIATIONS.has(rawToken) ||
    (rawToken.length === 1 && /^[a-z]$/.test(rawToken))
  );
}

export function splitCompletedSentences(
  text: string,
  lang: Lang,
): { completed: string[]; remainder: string } {
  const raw = text.trim();
  if (!raw) return { completed: [], remainder: "" };
  const completed: string[] = [];
  let segmentStart = 0;
  SENTENCE_END_PATTERN.lastIndex = 0;
  for (
    let match = SENTENCE_END_PATTERN.exec(raw);
    match !== null;
    match = SENTENCE_END_PATTERN.exec(raw)
  ) {
    const punct = match[1];
    const dotIdx = match.index;
    if (isNonBoundaryPeriod(raw, dotIdx, punct, lang)) continue;
    const endIdx = match.index + match[0].length;
    const candidate = raw.slice(segmentStart, endIdx).trim();
    if (!candidate) continue;
    // Keep spurious STT periods on incomplete Korean clauses attached to what follows.
    if (isIncompleteClause(candidate, lang)) continue;
    completed.push(candidate);
    segmentStart = endIdx;
  }
  return { completed, remainder: raw.slice(segmentStart).trim() };
}

function hasMeaningfulTrailingSpeech(remainder: string, lang: Lang): boolean {
  if (!remainder) return false;
  if (lang === "ko") {
    return (remainder.match(/[가-힣A-Za-z0-9]/g)?.length ?? 0) >= 3;
  }
  return (
    remainder.split(/\s+/).filter(Boolean).length >= 2 ||
    remainder.replace(/[^\p{L}\p{N}]/gu, "").length >= 8
  );
}

export function pickInterimCommit(
  text: string,
  lang: Lang,
): { commitText: string; commitCount: number; remainder: string } | null {
  const { completed, remainder } = splitCompletedSentences(text, lang);
  if (completed.length === 0) return null;
  const hasTrailing = hasMeaningfulTrailingSpeech(remainder, lang);
  const confirmed = hasTrailing
    ? completed
    : completed.length >= 2
      ? completed.slice(0, -1)
      : [];
  if (confirmed.length === 0) return null;
  const commitText = confirmed.join(" ");
  const minSingleChars = lang === "ko" ? 24 : 45;
  if (confirmed.length < 2 && commitText.length < minSingleChars) return null;
  const uncommitted = [
    ...completed.slice(confirmed.length),
    ...(remainder ? [remainder] : []),
  ].join(" ");
  return { commitText, commitCount: confirmed.length, remainder: uncommitted };
}

function tokenizeWithSpans(
  text: string,
): Array<{ norm: string; start: number; end: number }> {
  const tokens: Array<{ norm: string; start: number; end: number }> = [];
  const pattern = /\S+/g;
  for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
    const norm = normalizeToken(m[0]);
    if (norm) {
      tokens.push({ norm, start: m.index, end: m.index + m[0].length });
    }
  }
  return tokens;
}

function toCompactWithEndMap(text: string): {
  compact: string;
  endIdx: number[];
} {
  let compact = "";
  const endIdx: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!/[\s,.!?;:'"“”‘’。？！]/u.test(ch)) {
      compact += ch.toLowerCase();
      endIdx.push(i + 1);
    }
  }
  return { compact, endIdx };
}

function trimAfterCompactSlice(full: string, endPos: number): string {
  return full
    .slice(endPos)
    .replace(/^[\s,.!?;:'”’。？！]+/u, "")
    .trim();
}

function bigramDice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const left = counts.get(bg) ?? 0;
    if (left > 0) {
      overlap += 1;
      counts.set(bg, left - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export function stripCommittedPrefix(
  fullText: string,
  committed: string,
  committedSentenceCount = 0,
): string {
  const full = fullText.trim();
  const prefix = committed.trim();
  if (!full || !prefix) return full;

  // 1. Exact normalized token prefix match.
  const fullTokens = tokenizeWithSpans(full);
  const prefixTokens = tokenizeWithSpans(prefix);
  if (prefixTokens.length > 0 && fullTokens.length >= prefixTokens.length) {
    let allMatch = true;
    for (let i = 0; i < prefixTokens.length; i++) {
      if (prefixTokens[i].norm !== fullTokens[i].norm) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      return full.slice(fullTokens[prefixTokens.length - 1].end).trim();
    }
  }

  // 1b. Exact compact Hangul prefix match (tolerates STT spacing/punctuation revisions).
  const isKo = HANGUL_PATTERN.test(prefix) && HANGUL_PATTERN.test(full);
  const prefixCompactInfo = isKo ? toCompactWithEndMap(prefix) : null;
  const fullCompactInfo = isKo ? toCompactWithEndMap(full) : null;
  if (
    prefixCompactInfo &&
    fullCompactInfo &&
    prefixCompactInfo.compact.length > 0 &&
    fullCompactInfo.compact.startsWith(prefixCompactInfo.compact)
  ) {
    if (fullCompactInfo.compact.length === prefixCompactInfo.compact.length) {
      return "";
    }
    return trimAfterCompactSlice(
      full,
      fullCompactInfo.endIdx[prefixCompactInfo.compact.length - 1],
    );
  }

  // 2. Bounded tail-anchor match (handles earlier wording revisions).
  const minEnd = Math.max(1, Math.floor(prefix.length * 0.5));
  const maxEnd = Math.min(full.length, Math.ceil(prefix.length * 1.5) + 4);
  for (let size = Math.min(4, prefixTokens.length); size >= 2; size--) {
    const anchor = prefixTokens.slice(-size);
    let bestEnd = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let start = 0; start <= fullTokens.length - size; start++) {
      let matched = true;
      for (let k = 0; k < size; k++) {
        if (fullTokens[start + k].norm !== anchor[k].norm) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const endPos = fullTokens[start + size - 1].end;
      if (endPos < minEnd || endPos > maxEnd) continue;
      const dist = Math.abs(endPos - prefix.length);
      if (dist < bestDist) {
        bestDist = dist;
        bestEnd = endPos;
      }
    }
    if (bestEnd !== -1) {
      return full.slice(bestEnd).trim();
    }
  }
  if (
    prefixCompactInfo &&
    fullCompactInfo &&
    prefixCompactInfo.compact.length >= 6
  ) {
    const minC = Math.max(
      1,
      Math.floor(prefixCompactInfo.compact.length * 0.5),
    );
    const maxC = Math.min(
      fullCompactInfo.compact.length,
      Math.ceil(prefixCompactInfo.compact.length * 1.5),
    );
    for (
      let len = Math.min(10, prefixCompactInfo.compact.length);
      len >= 6;
      len--
    ) {
      const anchor = prefixCompactInfo.compact.slice(-len);
      let cursor = 0;
      let bestCompactEnd = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      while (cursor <= fullCompactInfo.compact.length - len) {
        const idx = fullCompactInfo.compact.indexOf(anchor, cursor);
        if (idx === -1) break;
        const cEnd = idx + len;
        if (cEnd >= minC && cEnd <= maxC) {
          const dist = Math.abs(cEnd - prefixCompactInfo.compact.length);
          if (dist < bestDist) {
            bestDist = dist;
            bestCompactEnd = cEnd;
          }
        }
        cursor = idx + 1;
      }
      if (bestCompactEnd !== -1) {
        return trimAfterCompactSlice(
          full,
          fullCompactInfo.endIdx[bestCompactEnd - 1],
        );
      }
    }
  }

  // 3. Sentence-count fallback gated on length ratio and bigram overlap.
  if (committedSentenceCount > 0) {
    const { completed, remainder } = splitCompletedSentences(
      full,
      isKo ? "ko" : "en",
    );
    if (completed.length >= committedSentenceCount) {
      const candidate = completed.slice(0, committedSentenceCount).join(" ");
      const pNorm = toCompactWithEndMap(prefix).compact;
      const cNorm = toCompactWithEndMap(candidate).compact;
      const ratio = cNorm.length / Math.max(1, pNorm.length);
      if (ratio >= 0.5 && ratio <= 1.5 && bigramDice(pNorm, cNorm) >= 0.5) {
        return [
          ...completed.slice(committedSentenceCount),
          ...(remainder ? [remainder] : []),
        ].join(" ");
      }
    }
  }

  return full;
}

const NON_SPEECH_TAG_PATTERN =
  /\[[^\]]*\]|\((?:music|applause|laughter|silence|blank_audio|음악|박수|웃음|한숨|기침|침묵)\)|♪+/gi;

const HAS_WORD_CHAR_PATTERN = /[\p{L}\p{N}]/u;

function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function hasRepetitionLoop(text: string): boolean {
  const tokens = text.split(/\s+/).map(normalizeToken).filter(Boolean);
  if (tokens.length < 4) return false;

  // Single-token or 2..4-token phrase repeated 4+ times consecutively.
  for (let size = 1; size <= 4; size++) {
    if (tokens.length < size * 4) continue;
    for (let start = 0; start <= tokens.length - size * 4; start++) {
      let matched = true;
      for (let rep = 1; rep < 4 && matched; rep++) {
        for (let k = 0; k < size; k++) {
          if (tokens[start + k] !== tokens[start + rep * size + k]) {
            matched = false;
            break;
          }
        }
      }
      if (matched) return true;
    }
  }
  return false;
}

const NOVELTY_VOICES = new Set([
  "albert",
  "bad news",
  "bahh",
  "bells",
  "boing",
  "bubbles",
  "cellos",
  "deranged",
  "eddy",
  "flo",
  "fred",
  "good news",
  "grandma",
  "grandpa",
  "jester",
  "junior",
  "kathy",
  "organ",
  "pipe organ",
  "ralph",
  "reed",
  "rocko",
  "sandy",
  "shelley",
  "superstar",
  "trinoids",
  "whisper",
  "wobble",
  "zarvox",
]);

const MALE_VOICE_NAMES = new Set([
  // Apple macOS / iOS English & Korean
  "aaron",
  "alex",
  "aman",
  "arthur",
  "bruce",
  "damon",
  "daniel",
  "evan",
  "gordon",
  "gryphon",
  "jamie",
  "lee",
  "malcolm",
  "martin",
  "minsu",
  "nathan",
  "oliver",
  "rishi",
  "tom",
  "민수",
  // Microsoft Windows / Edge English & Korean
  "andrew",
  "bongjin",
  "brandon",
  "brian",
  "christopher",
  "david",
  "davis",
  "eric",
  "george",
  "gookmin",
  "guy",
  "hyunsu",
  "injoon",
  "jacob",
  "james",
  "jason",
  "liam",
  "mark",
  "richard",
  "roger",
  "ryan",
  "sean",
  "steffan",
  "tony",
  "william",
  "국민",
  "봉진",
  "인준",
  "현수",
]);

const ANDROID_MALE_VOICE_PATTERN =
  /(?:en-us-x-(?:iol|iom|tpd)|en-gb-x-(?:gbb|gbd|rjs)|ko-kr-x-(?:koc|kod))(?:$|[^a-z0-9])/i;

const SIRI_US_MALE_VOICE_PATTERN =
  /(?:^|[^a-z0-9])voice[^a-z0-9]*[23](?:$|[^a-z0-9])/;

const PREFERRED_EN_LOCALES = new Set(["en-gb", "en-au", "en-ca", "en-ie"]);

function normalizeVoiceLang(tag: string): string {
  return tag.trim().toLowerCase().replace(/_/g, "-");
}

export function voiceMatchesLang(voiceLang: string, lang: Lang): boolean {
  const normalized = normalizeVoiceLang(voiceLang);
  return normalized === lang || normalized.startsWith(`${lang}-`);
}

function isNoveltyVoice(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (NOVELTY_VOICES.has(lower)) return true;
  const parenIdx = lower.indexOf("(");
  return parenIdx > 0 && NOVELTY_VOICES.has(lower.slice(0, parenIdx).trim());
}

function isMaleVoice(
  voice: { name: string; voiceURI?: string },
  normalizedLang: string,
): boolean {
  const combined = `${voice.name} ${voice.voiceURI ?? ""}`.toLowerCase();
  const tokens = combined.split(/[^a-z가-힣]+/).filter(Boolean);
  if (tokens.includes("female")) return false;
  if (
    tokens.includes("male") ||
    ANDROID_MALE_VOICE_PATTERN.test(combined.replace(/_/g, "-"))
  ) {
    return true;
  }
  if (
    (normalizedLang === "en-us" || normalizedLang.startsWith("en-us-")) &&
    tokens.includes("siri") &&
    SIRI_US_MALE_VOICE_PATTERN.test(combined)
  ) {
    return true;
  }
  return tokens.some(
    (token) =>
      MALE_VOICE_NAMES.has(token) ||
      (token.endsWith("multilingual") &&
        MALE_VOICE_NAMES.has(token.slice(0, -"multilingual".length))),
  );
}

function voiceQualityScore(
  voice: {
    name: string;
    lang: string;
    voiceURI?: string;
    localService: boolean;
    default?: boolean;
  },
  lang: Lang,
): number {
  const qualityText = `${voice.name} ${voice.voiceURI ?? ""}`.toLowerCase();
  const normalizedLang = normalizeVoiceLang(voice.lang);
  const targetBcp47 = normalizeVoiceLang(SUPPORTED_LANGUAGES[lang].bcp47);
  const isTargetLocale =
    normalizedLang === targetBcp47 ||
    normalizedLang.startsWith(`${targetBcp47}-`);
  const isMale = isMaleVoice(voice, normalizedLang);

  // Space tiers by 20 (> max 15 intra-tier bonus) so target-locale male voices (e.g. en-US male) always win.
  let score: number;
  if (voice.localService && isTargetLocale && isMale) {
    score = 160;
  } else if (!voice.localService && isTargetLocale && isMale) {
    score = 140;
  } else if (voice.localService && isMale) {
    score = 120;
  } else if (voice.localService && isTargetLocale) {
    score = 100;
  } else if (voice.localService) {
    score = 80;
  } else if (isMale) {
    score = 60;
  } else if (isTargetLocale) {
    score = 40;
  } else {
    score = 20;
  }

  if (
    qualityText.includes("premium") ||
    qualityText.includes("enhanced") ||
    qualityText.includes("neural")
  ) {
    score += 10;
  } else if (
    qualityText.includes("natural") ||
    qualityText.includes("siri") ||
    qualityText.includes("google")
  ) {
    score += 6;
  }
  if (
    !isTargetLocale &&
    lang === "en" &&
    PREFERRED_EN_LOCALES.has(normalizedLang)
  ) {
    score += 2;
  }
  if (voice.default) score += 3;
  return score;
}

export function rankNativeVoices<
  T extends {
    name: string;
    lang: string;
    voiceURI?: string;
    localService: boolean;
    default?: boolean;
  },
>(voices: readonly T[], lang: Lang): T[] {
  return voices
    .filter(
      (voice) =>
        voiceMatchesLang(voice.lang, lang) && !isNoveltyVoice(voice.name),
    )
    .sort(
      (a, b) =>
        voiceQualityScore(b, lang) - voiceQualityScore(a, lang) ||
        a.name.localeCompare(b.name),
    );
}

export function cleanTranscriptText(text: string, lang: Lang): string {
  const stripped = text
    .replace(NON_SPEECH_TAG_PATTERN, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped || !HAS_WORD_CHAR_PATTERN.test(stripped)) {
    return "";
  }

  const lower = stripped.toLowerCase();
  const normalized = normalizeToken(stripped).trim();

  // Drop pure foreign-script filler hallucinations in Korean mode (e.g. Qwen3-ASR "嗯。" on silence).
  if (lang === "ko" && !/[가-힣A-Za-z0-9]/.test(stripped)) {
    return "";
  }

  // Drop exact "the end" organ/silence hallucinations without touching sentences containing "to the end".
  if (lang === "en" && normalized === "the end") {
    return "";
  }

  // Only drop boilerplate silence hallucinations, never ordinary gratitude like "Amen" or "감사합니다".
  for (const phrase of SUPPORTED_LANGUAGES[lang].hallucinations) {
    const p = phrase.toLowerCase();
    if (
      normalized === p ||
      (stripped.length <= p.length + 36 && lower.includes(p))
    ) {
      return "";
    }
  }

  if (hasRepetitionLoop(stripped)) {
    return "";
  }
  return stripped;
}

export function trimBoundaryOverlap(
  prevSource: string,
  nextSource: string,
  maxTokens = 6,
): string {
  const nextTokens = nextSource.trim().split(/\s+/).filter(Boolean);
  const prevTokens = prevSource.trim().split(/\s+/).filter(Boolean);
  if (nextTokens.length === 0 || prevTokens.length === 0) {
    return nextSource.trim();
  }

  const limit = Math.min(maxTokens, prevTokens.length, nextTokens.length - 1);
  for (let overlap = limit; overlap >= 1; overlap--) {
    let matches = true;
    for (let i = 0; i < overlap; i++) {
      const a = normalizeToken(prevTokens[prevTokens.length - overlap + i]);
      const b = normalizeToken(nextTokens[i]);
      if (!a || !b || a !== b) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return nextTokens.slice(overlap).join(" ").trim();
    }
  }
  if (HANGUL_PATTERN.test(prevSource) && HANGUL_PATTERN.test(nextSource)) {
    const prevCompact = prevSource
      .replace(/[\s,.!?;:'"“”‘’]+$/u, "")
      .replace(/\s+/g, "")
      .toLowerCase();
    const nextTrimmed = nextSource.trim();
    let nextCompact = "";
    const nextOrigEndIdx: number[] = [];
    for (let i = 0; i < nextTrimmed.length; i++) {
      const ch = nextTrimmed[i];
      if (!/\s/.test(ch)) {
        nextCompact += ch.toLowerCase();
        nextOrigEndIdx.push(i + 1);
      }
    }
    const maxChars = Math.min(18, prevCompact.length, nextCompact.length - 1);
    for (let len = maxChars; len >= 4; len--) {
      if (prevCompact.endsWith(nextCompact.slice(0, len))) {
        const sliced = nextTrimmed.slice(nextOrigEndIdx[len - 1]).trim();
        if (sliced) return sliced;
      }
    }
  }
  return nextSource.trim();
}

const KO_BIBLICAL_BLOOD_CUE =
  /(?:예수|주님|그리스도|십자가|흘리|흘려|죄사함|죄 사함|구원|은혜|성찬|어린양|보혈)/;
const KO_BIBLICAL_REPENT_CUE =
  /(?:죄|주님|하나님|예수|기도|돌아가|돌이키|용서|진심으로|구원|심판|은혜|회개|거듭)/;
const KO_FINANCIAL_CUE =
  /(?:감사|보고|장부|회계사|재무|예산|결산|법인|세무|회계처리|회계학|기업|분식|회사)/;
const KO_CHURCH_FELLOWSHIP_CUE =
  /(?:구역|모여|점심|성도|예배|교회|친교|교제|기도 제목|기도제목|중보)/;
const KO_TEXTBOOK_CUE =
  /(?:책|수업|강의|학교|학습|시험문제|과목|출판|저자|학원|학생|교과서)/;
const KO_CHURCH_OFFERING_CUE =
  /(?:십일조|예배|주일|봉헌|선교|건축|드려|드리|바치|축도|헌금|주머니|바구니)/;
const KO_RETAIL_BANK_CUE =
  /(?:결제|카드|할인|영수증|은행|인출|입금|출금|계좌|지폐|동전|부족|만원|원짜리|지갑|atm|물건|구매|가게|현금영수증|현금화)/i;
const KO_BIBLICAL_SALVATION_CUE =
  /(?:하나님|예수|주님|은혜|은애|믿음|십자가|복음|영생|죄|목자|여호와|여호아|구원)/;
const KO_BIBLICAL_GRACE_CUE =
  /(?:하나님|예수|주님|십자가|구원|구언|믿음|복음|은혜|베푸|충만|부어|여호와|여호아)/;
const KO_EUNAE_NAME_CUE =
  /(?:은애\s*(?:씨|양|님|야|집사|권사|성도|자매|목사|선생)|(?:김|이|박|최|정|강|조|윤|장|임|한|오|서|신|권|황|안|송|류|전|홍|고|문|양|손|배|백|허|유|남|심|노|하|곽|성|차|주|우|구|민)\s*은애)/;
const KO_UNAMBIGUOUS_CHURCH_FIXES: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["성령님", /성령임/g],
  ["예수님", /예수임/g],
  ["여호와", /여호아/g],
  ["할렐루야", /할레루야|하늘로야/g],
  ["데살로니가전서", /대살로니가\s*전서/g],
  ["데살로니가후서", /대살로니가\s*후서/g],
  ["예레미야애가", /예레미야\s*에가/g],
  ["빌립보서", /빌리보서|필립보서/g],
  ["골로새서", /골로세서|콜로새서/g],
  ["에베소서", /에베소스/g],
  ["출애굽기", /출에굽기/g],
];
const KO_TOPIC_GATED_NAME_VARIANTS: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["스바냐", /스바니아/g],
  ["하박국", /하박곡|하바국/g],
  ["스가랴", /스가리아/g],
  ["오바댜", /오바디아/g],
  ["느헤미야", /네헤미야/g],
  ["말라기", /말라키/g],
  ["레위기", /래위기/g],
  ["신명기", /심명기/g],
  ["에스겔", /에스갤/g],
  ["빌레몬서", /빌래몬서/g],
  ["멜기세덱", /멜기세댁/g],
  ["느부갓네살", /느부갓내살/g],
  ["겟세마네", /갯세마네|겟세마내/g],
  ["바리새인", /바리세인/g],
  ["사두개인", /사두게인/g],
];
const EN_TOPIC_GATED_NAME_VARIANTS: ReadonlyArray<
  readonly [canonical: string, pattern: RegExp]
> = [
  ["Zephaniah", /\bzephania\b/gi],
  ["Habakkuk", /\bhabakuk\b|\bhabakkok\b/gi],
  ["Melchizedek", /\bmelchisedec\b|\bmelchizidek\b/gi],
  ["Deuteronomy", /\bdeutronomy\b|\bdeuteronmy\b/gi],
  ["Ecclesiastes", /\becclesiates\b|\becclesiasters\b/gi],
  ["Thessalonians", /\bthesalonians\b/gi],
  ["Colossians", /\bcolosians\b|\bcollosians\b/gi],
  ["Gethsemane", /\bgethsemene\b|\bgethsemani\b|\bgetsemane\b/gi],
  ["Zacchaeus", /\bzacheus\b|\bzaccheus\b/gi],
  ["Nebuchadnezzar", /\bnebuchadnezar\b|\bnebukadnezzar\b|\bnebuchadnezer\b/gi],
];

export function applyConservativeSttCorrections(
  text: string,
  lang: Lang,
  glossary?: string,
  topic?: string,
  notes?: string,
  weeklyGlossary?: string,
): string {
  if (!text) return text;
  let out = text;
  const normalizedTopic = normalizeBoundedText(topic, MAX_TOPIC_LENGTH);
  const normalizedNotes = normalizeBoundedText(notes, MAX_SERMON_NOTES_LENGTH);
  const customEntries = [
    ...parseCustomGlossary(weeklyGlossary),
    ...parseCustomGlossary(glossary),
  ];
  const domainHint = [
    normalizedTopic,
    normalizedNotes,
    ...customEntries.flatMap((e) => [e.source, e.target]),
  ]
    .filter(Boolean)
    .join(" ");
  const domainHintLower = domainHint.toLowerCase();

  if (lang === "ko") {
    if (
      out.includes("보열") &&
      (KO_BIBLICAL_BLOOD_CUE.test(out) || domainHint.includes("보혈"))
    ) {
      out = out.replaceAll("보열", "보혈");
    }
    if (
      out.includes("회계") &&
      !KO_FINANCIAL_CUE.test(out) &&
      (KO_BIBLICAL_REPENT_CUE.test(out) || domainHint.includes("회개"))
    ) {
      out = out.replaceAll("회계", "회개");
    }
    if (
      out.includes("교재") &&
      !KO_TEXTBOOK_CUE.test(out) &&
      KO_CHURCH_FELLOWSHIP_CUE.test(out)
    ) {
      out = out.replaceAll("교재", "교제");
    }
    if (
      out.includes("현금") &&
      !KO_RETAIL_BANK_CUE.test(out) &&
      (KO_CHURCH_OFFERING_CUE.test(out) || domainHint.includes("헌금"))
    ) {
      out = out.replaceAll("현금", "헌금");
    }
    if (
      out.includes("구언") &&
      (KO_BIBLICAL_SALVATION_CUE.test(out) || domainHint.includes("구원"))
    ) {
      out = out.replaceAll("구언", "구원");
    }
    if (
      out.includes("은애") &&
      !KO_EUNAE_NAME_CUE.test(out) &&
      (KO_BIBLICAL_GRACE_CUE.test(out) || domainHint.includes("은혜"))
    ) {
      out = out.replaceAll("은애", "은혜");
    }
    for (const [canonical, pattern] of KO_UNAMBIGUOUS_CHURCH_FIXES) {
      out = out.replace(pattern, canonical);
    }
    for (const [canonical, pattern] of KO_TOPIC_GATED_NAME_VARIANTS) {
      if (domainHint.includes(canonical)) {
        out = out.replace(pattern, canonical);
      }
    }
    return out;
  }

  if (lang === "en") {
    for (const [canonical, pattern] of EN_TOPIC_GATED_NAME_VARIANTS) {
      if (domainHintLower.includes(canonical.toLowerCase())) {
        out = out.replace(pattern, canonical);
      }
    }
  }
  return out;
}

const AUDIO_SAMPLE_RATE = 16_000;
const VAD_FRAME_SAMPLES = 512;
const VAD_FRAME_MS = (VAD_FRAME_SAMPLES / AUDIO_SAMPLE_RATE) * 1_000; // 32 ms
const VAD_RMS_THRESHOLD = 0.012;
const SPEECH_START_PROB = 0.5;
const SPEECH_CONT_PROB = 0.35;
const PRE_ROLL_FRAMES = 12; // ~384 ms
const TRAILING_SILENCE_FRAMES = 5; // ~160 ms natural tail after last voiced frame
const MIN_UTTERANCE_SAMPLES = AUDIO_SAMPLE_RATE * 0.45;
const MIN_VOICED_FRAMES = 6; // ~192 ms actual speech
const MIN_VOICED_RATIO = 0.2;
const SILENCE_HANG_FRAMES = Math.round(700 / VAD_FRAME_MS); // ~704 ms (shaves ~192 ms vs 900 ms; SOV buffer stitches longer pauses)
const SOFT_MAX_FRAMES = Math.round(8_000 / VAD_FRAME_MS); // ~8.0 s Korean clause completion
const SOFT_PAUSE_FRAMES = Math.round(350 / VAD_FRAME_MS); // ~352 ms breath pause
const HARD_MAX_FRAMES = Math.round(16_000 / VAD_FRAME_MS); // ~16 s safety cap
const SEARCH_TAIL_FRAMES = Math.round(1_500 / VAD_FRAME_MS); // final ~1.5 s dip search
const OVERLAP_FRAMES = Math.round(450 / VAD_FRAME_MS); // ~448 ms overlap on hard split
const INTERIM_INTERVAL_FRAMES = Math.round(2_000 / VAD_FRAME_MS); // ~2 s

function concatFrames(frames: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const frame of frames) total += frame.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

export type ChunkEvent =
  | { type: "interim"; audio: Float32Array }
  | { type: "utterance"; audio: Float32Array };

interface BufferedFrame {
  samples: Float32Array;
  rms: number;
  voiced: boolean;
}

export const LOCAL_VAD_OPTIONS: VadChunkerOptions = {
  silenceHangMs: 550,
  softMaxMs: 5_500,
  softPauseMs: 250,
  hardMaxMs: 10_000,
  interimIntervalMs: 1_400,
};

export interface VadChunkerOptions {
  enableInterim?: boolean;
  speechStartProb?: number;
  speechContProb?: number;
  preRollFrames?: number;
  trailingSilenceFrames?: number;
  minVoicedFrames?: number;
  minVoicedRatio?: number;
  silenceHangMs?: number;
  softMaxMs?: number;
  softPauseMs?: number;
  hardMaxMs?: number;
  overlapMs?: number;
  interimIntervalMs?: number;
}

export class VadChunker {
  private preRoll: BufferedFrame[] = [];
  private utterance: BufferedFrame[] = [];
  private speaking = false;
  private silenceFrames = 0;
  private framesSinceInterim = 0;
  private enableInterim = true;
  private speechStartProb = SPEECH_START_PROB;
  private speechContProb = SPEECH_CONT_PROB;
  private preRollFrames = PRE_ROLL_FRAMES;
  private trailingSilenceFrames = TRAILING_SILENCE_FRAMES;
  private minVoicedFrames = MIN_VOICED_FRAMES;
  private minVoicedRatio = MIN_VOICED_RATIO;
  private silenceHangFrames = SILENCE_HANG_FRAMES;
  private softMaxFrames = SOFT_MAX_FRAMES;
  private softPauseFrames = SOFT_PAUSE_FRAMES;
  private hardMaxFrames = HARD_MAX_FRAMES;
  private overlapFrames = OVERLAP_FRAMES;
  private interimIntervalFrames = INTERIM_INTERVAL_FRAMES;

  constructor(options?: VadChunkerOptions) {
    this.updateOptions(options);
  }

  updateOptions(options?: VadChunkerOptions): void {
    if (options?.enableInterim !== undefined) {
      this.enableInterim = options.enableInterim;
    }
    this.speechStartProb = options?.speechStartProb ?? SPEECH_START_PROB;
    this.speechContProb = options?.speechContProb ?? SPEECH_CONT_PROB;
    this.preRollFrames = options?.preRollFrames ?? PRE_ROLL_FRAMES;
    this.trailingSilenceFrames =
      options?.trailingSilenceFrames ?? TRAILING_SILENCE_FRAMES;
    this.minVoicedFrames = options?.minVoicedFrames ?? MIN_VOICED_FRAMES;
    this.minVoicedRatio = options?.minVoicedRatio ?? MIN_VOICED_RATIO;
    this.silenceHangFrames =
      options?.silenceHangMs !== undefined
        ? Math.max(1, Math.round(options.silenceHangMs / VAD_FRAME_MS))
        : SILENCE_HANG_FRAMES;
    this.softMaxFrames =
      options?.softMaxMs !== undefined
        ? Math.max(1, Math.round(options.softMaxMs / VAD_FRAME_MS))
        : SOFT_MAX_FRAMES;
    this.softPauseFrames =
      options?.softPauseMs !== undefined
        ? Math.max(1, Math.round(options.softPauseMs / VAD_FRAME_MS))
        : SOFT_PAUSE_FRAMES;
    this.hardMaxFrames =
      options?.hardMaxMs !== undefined
        ? Math.max(1, Math.round(options.hardMaxMs / VAD_FRAME_MS))
        : HARD_MAX_FRAMES;
    const rawOverlap =
      options?.overlapMs !== undefined
        ? Math.max(0, Math.round(options.overlapMs / VAD_FRAME_MS))
        : OVERLAP_FRAMES;
    this.overlapFrames = Math.min(
      Math.max(0, this.hardMaxFrames - 1),
      rawOverlap,
    );
    this.interimIntervalFrames =
      options?.interimIntervalMs !== undefined
        ? Math.max(1, Math.round(options.interimIntervalMs / VAD_FRAME_MS))
        : INTERIM_INTERVAL_FRAMES;
  }

  reset(): void {
    this.preRoll = [];
    this.utterance = [];
    this.speaking = false;
    this.silenceFrames = 0;
    this.framesSinceInterim = 0;
  }

  private trimIfValid(frames: readonly BufferedFrame[]): Float32Array | null {
    let firstVoiced = -1;
    let lastVoiced = -1;
    let voicedCount = 0;
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].voiced) {
        if (firstVoiced === -1) firstVoiced = i;
        lastVoiced = i;
        voicedCount += 1;
      }
    }
    if (voicedCount < this.minVoicedFrames) return null;
    const activeSpan = lastVoiced - firstVoiced + 1;
    if (voicedCount / activeSpan < this.minVoicedRatio) return null;

    const endIdx = Math.min(
      frames.length,
      lastVoiced + 1 + this.trailingSilenceFrames,
    );
    let trimmedSamples = 0;
    for (let i = 0; i < endIdx; i++) {
      trimmedSamples += frames[i].samples.length;
    }
    if (trimmedSamples < MIN_UTTERANCE_SAMPLES) return null;
    return concatFrames(frames.slice(0, endIdx).map((frame) => frame.samples));
  }

  private emitIfValid(
    frames: readonly BufferedFrame[],
    events: ChunkEvent[],
  ): void {
    const audio = this.trimIfValid(frames);
    if (!audio) return;
    events.push({ type: "utterance", audio });
  }

  private trailingUnvoicedPreRoll(
    frames: readonly BufferedFrame[],
  ): BufferedFrame[] {
    let i = frames.length;
    while (
      i > 0 &&
      !frames[i - 1].voiced &&
      frames.length - i < this.preRollFrames
    ) {
      i -= 1;
    }
    return frames.slice(i);
  }

  flush(): ChunkEvent[] {
    const events: ChunkEvent[] = [];
    if (this.utterance.length > 0) {
      this.emitIfValid(this.utterance, events);
    }
    this.reset();
    return events;
  }

  push(
    samples: Float32Array,
    rms: number,
    speechProb: number | null,
  ): ChunkEvent[] {
    const events: ChunkEvent[] = [];
    const voiced =
      speechProb !== null
        ? speechProb >=
          (this.speaking ? this.speechContProb : this.speechStartProb)
        : rms >= VAD_RMS_THRESHOLD;
    const entry: BufferedFrame = { samples, rms, voiced };

    if (!this.speaking) {
      if (voiced) {
        this.speaking = true;
        this.silenceFrames = 0;
        this.framesSinceInterim = 0;
        this.utterance = [...this.preRoll, entry];
        this.preRoll = [];
      } else {
        this.preRoll.push(entry);
        if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
      }
      return events;
    }

    this.utterance.push(entry);
    this.framesSinceInterim += 1;
    if (voiced) {
      this.silenceFrames = 0;
    } else {
      this.silenceFrames += 1;
    }

    const hangExpired = this.silenceFrames >= this.silenceHangFrames;
    const softSplit =
      this.utterance.length >= this.softMaxFrames &&
      this.silenceFrames >= this.softPauseFrames;

    if (hangExpired || softSplit) {
      const toEmit = this.utterance;
      this.utterance = [];
      this.preRoll = this.trailingUnvoicedPreRoll(toEmit);
      this.speaking = false;
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(toEmit, events);
      return events;
    }

    if (this.utterance.length >= this.hardMaxFrames) {
      const searchStart = Math.max(
        0,
        this.utterance.length - SEARCH_TAIL_FRAMES,
      );
      let splitIdx = this.utterance.length - 1;
      let lowestRms = Number.POSITIVE_INFINITY;
      for (let i = searchStart; i < this.utterance.length; i++) {
        if (this.utterance[i].rms < lowestRms) {
          lowestRms = this.utterance[i].rms;
          splitIdx = i;
        }
      }
      const head = this.utterance.slice(0, splitIdx + 1);
      const overlapStart = Math.max(0, splitIdx + 1 - this.overlapFrames);
      this.utterance = this.utterance.slice(overlapStart);
      this.silenceFrames = 0;
      this.framesSinceInterim = 0;
      this.emitIfValid(head, events);
      return events;
    }

    if (
      this.enableInterim &&
      this.framesSinceInterim >= this.interimIntervalFrames
    ) {
      this.framesSinceInterim = 0;
      events.push({
        type: "interim",
        audio: concatFrames(this.utterance.map((frame) => frame.samples)),
      });
    }
    return events;
  }
}
