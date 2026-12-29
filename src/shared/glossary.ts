import type { Lang } from "./protocol.ts";

export const MAX_GLOSSARY_LENGTH = 2_000;
export const MAX_TOPIC_LENGTH = 200;
export const MAX_SERMON_NOTES_LENGTH = 600;
export const HANGUL_PATTERN = /[가-힣]/;

export type GlossaryCategory =
  "weekly" | "church" | "theology" | "worship" | "people" | "books";

export interface GlossaryEntry {
  source: string;
  target: string;
  isCustom: boolean;
  category: GlossaryCategory;
}

type GlossaryPair = readonly [ko: string, en: string];

export function normalizeBoundedText(
  value: string | undefined,
  maxLen: number,
): string {
  return (value ?? "").trim().replace(/\s+/g, " ").slice(0, maxLen);
}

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
  ["나목사님", "Pastor Na"],
  ["토니목사님", "Pastor Tony"],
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

const AMBIGUOUS_EN_PERSON_BOOKS = new Set([
  "john",
  "matthew",
  "luke",
  "james",
  "jude",
  "titus",
  "philemon",
]);

const KO_SHORT_BOOK_BOUNDARY = new Set(["아가", "미가", "요나"]);
const KO_BOOK_CONTEXT_CUE = /(?:장|절|서)/;
const KO_PREFIX_BOUNDARY_RE = /[\s,.;:!?'"“”‘’()[\]—–-]/;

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
  // Match exact phrase or simple plural/possessive inflections (trial->trials, testimony->testimonies).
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

function matchesTerm(
  haystackLower: string,
  termLower: string,
  lang: Lang,
  haystackCompact?: string,
  termCompact?: string,
): boolean {
  if (!termLower) return false;
  if (lang === "ko") {
    if (haystackLower.includes(termLower)) return true;
    // Match Korean phrases/3+ char compounds even when STT drops or inserts spaces.
    if (shouldAllowFlexibleKoSpacing(termLower)) {
      const hCompact = haystackCompact ?? haystackLower.replace(/\s+/g, "");
      const tCompact = termCompact ?? termLower.replace(/\s+/g, "");
      return hCompact.includes(tCompact);
    }
    return false;
  }
  if (lang !== "en") return haystackLower.includes(termLower);
  return findEnglishTermSpan(haystackLower, termLower) !== null;
}

function matchesKoBibleBook(haystackLower: string, book: string): boolean {
  if (!KO_SHORT_BOOK_BOUNDARY.has(book)) {
    return matchesTerm(haystackLower, book, "ko");
  }
  let cursor = 0;
  while (cursor <= haystackLower.length - book.length) {
    const idx = haystackLower.indexOf(book, cursor);
    if (idx === -1) return false;
    const before = idx === 0 ? "" : haystackLower[idx - 1];
    const beforeOk =
      !before || before === "\u0000" || KO_PREFIX_BOUNDARY_RE.test(before);
    if (beforeOk) {
      if (book !== "아가") return true;
      const window = haystackLower.slice(
        Math.max(0, idx - 6),
        Math.min(haystackLower.length, idx + book.length + 8),
      );
      if (KO_BOOK_CONTEXT_CUE.test(window)) return true;
    }
    cursor = idx + 1;
  }
  return false;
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
  const isPersonBook = AMBIGUOUS_EN_PERSON_BOOKS.has(bookLower);
  if (!isPersonBook && !AMBIGUOUS_EN_BIBLE_BOOKS.has(bookLower)) return true;
  const before = originalText.slice(Math.max(0, start - 24), start);
  if (EN_BOOK_BEFORE_CUE.test(before)) return true;
  const after = originalText.slice(
    end,
    Math.min(originalText.length, end + 24),
  );
  if (EN_BOOK_AFTER_CUE.test(after)) return true;
  // Person-named books require an explicit book/chapter/verse cue to avoid clobbering people ("John stood").
  if (isPersonBook) return false;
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
  if (
    !AMBIGUOUS_EN_BIBLE_BOOKS.has(needle) &&
    !AMBIGUOUS_EN_PERSON_BOOKS.has(needle)
  ) {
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

interface IndexedGlossaryEntry {
  entry: GlossaryEntry;
  key: string;
  compact: string;
}

function indexEntries(list: GlossaryEntry[]): IndexedGlossaryEntry[] {
  return [...list]
    .sort((a, b) => b.source.length - a.source.length)
    .map((entry) => {
      const key = entry.source.toLowerCase();
      return { entry, key, compact: key.replace(/\s+/g, "") };
    });
}

function buildStaticCoreEntries(srcLang: Lang, tgtLang: Lang): GlossaryEntry[] {
  const bySource = new Map<string, GlossaryEntry>();
  const swapCore = srcLang === "en" && tgtLang === "ko";
  for (const group of CATEGORIZED_CORE_GLOSSARY) {
    for (const pair of group.pairs) {
      const entry = pairToEntry(pair, swapCore, group.category);
      const key = entry.source.toLowerCase();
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
  return Array.from(bySource.values());
}

function buildStaticBookEntries(
  srcLang: Lang,
  tgtLang: Lang,
): IndexedGlossaryEntry[] {
  const swap = srcLang === "en" && tgtLang === "ko";
  const seen = new Set<string>();
  const list: GlossaryEntry[] = [];
  const raw = [
    ...BIBLE_BOOKS_GLOSSARY.map((pair) => pairToEntry(pair, swap, "books")),
    ...(srcLang === "ko" && tgtLang === "en"
      ? KO_BIBLE_BOOK_ALIASES.map((pair) => pairToEntry(pair, false, "books"))
      : swap
        ? EN_BIBLE_BOOK_ALIASES.map((pair) => pairToEntry(pair, false, "books"))
        : []),
  ];
  for (const entry of raw) {
    const key = entry.source.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(entry);
  }
  return indexEntries(list);
}

const STATIC_CORE_CACHE = new Map<string, GlossaryEntry[]>();
const STATIC_CORE_INDEXED_CACHE = new Map<string, IndexedGlossaryEntry[]>();
const STATIC_CORE_MULTIWORD_CACHE = new Map<string, IndexedGlossaryEntry[]>();
const STATIC_BOOKS_INDEXED_CACHE = new Map<string, IndexedGlossaryEntry[]>();

function getStaticCore(srcLang: Lang, tgtLang: Lang): GlossaryEntry[] {
  const id = `${srcLang}-${tgtLang}`;
  let cached = STATIC_CORE_CACHE.get(id);
  if (!cached) {
    cached = buildStaticCoreEntries(srcLang, tgtLang);
    STATIC_CORE_CACHE.set(id, cached);
  }
  return cached;
}

function getStaticCoreIndexed(
  srcLang: Lang,
  tgtLang: Lang,
): {
  multiWord: IndexedGlossaryEntry[];
  all: IndexedGlossaryEntry[];
} {
  const id = `${srcLang}-${tgtLang}`;
  let all = STATIC_CORE_INDEXED_CACHE.get(id);
  let multiWord = STATIC_CORE_MULTIWORD_CACHE.get(id);
  if (!all || !multiWord) {
    all = indexEntries(getStaticCore(srcLang, tgtLang));
    multiWord = all.filter((item) => /\s/.test(item.key));
    STATIC_CORE_INDEXED_CACHE.set(id, all);
    STATIC_CORE_MULTIWORD_CACHE.set(id, multiWord);
  }
  return { multiWord, all };
}

function getStaticBooksIndexed(
  srcLang: Lang,
  tgtLang: Lang,
): IndexedGlossaryEntry[] {
  const id = `${srcLang}-${tgtLang}`;
  let cached = STATIC_BOOKS_INDEXED_CACHE.get(id);
  if (!cached) {
    cached = buildStaticBookEntries(srcLang, tgtLang);
    STATIC_BOOKS_INDEXED_CACHE.set(id, cached);
  }
  return cached;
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

const CUSTOM_GLOSSARY_CACHE_MAX = 4;
const customGlossaryCache = new Map<
  string,
  Array<{ source: string; target: string }>
>();

export function parseCustomGlossary(
  customGlossary?: string,
): Array<{ source: string; target: string }> {
  const bounded = (customGlossary ?? "").trim().slice(0, MAX_GLOSSARY_LENGTH);
  if (!bounded) return [];
  const cached = customGlossaryCache.get(bounded);
  if (cached) return cached;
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
  const parsed = Array.from(bySource.values());
  if (customGlossaryCache.size >= CUSTOM_GLOSSARY_CACHE_MAX) {
    const oldest = customGlossaryCache.keys().next().value;
    if (oldest !== undefined) customGlossaryCache.delete(oldest);
  }
  customGlossaryCache.set(bounded, parsed);
  return parsed;
}

export function parseGlossaryEntries(
  customGlossary?: string,
  srcLang: Lang = "ko",
  tgtLang: Lang = "en",
  weeklyGlossary?: string,
): GlossaryEntry[] {
  const bySource = new Map<string, GlossaryEntry>();
  for (const entry of getStaticCore(srcLang, tgtLang)) {
    bySource.set(entry.source.toLowerCase(), entry);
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

export function formatGlossaryLines(entries: readonly GlossaryEntry[]): string {
  return entries.map((entry) => `${entry.source} = ${entry.target}`).join("\n");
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

// Ambiguous 1-syllable surnames that collide with everyday Korean determiners/prefixes when spaced.
const KO_UNSPACED_ONLY_SURNAMES = new Set([
  "이",
  "한",
  "전",
  "고",
  "주",
  "신",
  "구",
]);

const KO_SURNAME_TITLE_KEYS = new Set([
  "담임목사님",
  "원로목사님",
  "부목사님",
  "협동목사님",
  "교육목사님",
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
  `(^|[\\u0000\\s,.;:!?'"“”‘’()[\\]—–-])([${Object.keys(KO_SURNAME_ROMANIZATION).join("")}])(\\s*)(${[
    ...KO_SURNAME_TITLE_MAP.keys(),
  ]
    .sort((a, b) => b.length - a.length)
    .map((title) => Array.from(title, escapeRegex).join("\\s*"))
    .join("|")})`,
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
    (
      full,
      prefix: string,
      surname: string,
      space: string,
      rawTitle: string,
    ) => {
      if (selected.length >= MAX_COMPACT_TERMS) return full;
      // Avoid matching "이 목사님" ("this pastor") or "한 성도님" ("a member") as surnames.
      if (space && KO_UNSPACED_ONLY_SURNAMES.has(surname)) return full;
      const surnameEn = KO_SURNAME_ROMANIZATION[surname];
      if (!surnameEn) return full;
      const title = rawTitle.replace(/\s+/g, "");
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

let cachedCustomLayer: {
  glossary: string;
  weeklyGlossary: string;
  customByKey: Map<string, GlossaryEntry>;
  weeklyIndexed: IndexedGlossaryEntry[];
  churchIndexed: IndexedGlossaryEntry[];
} | null = null;

function getCustomGlossaryLayer(glossary?: string, weeklyGlossary?: string) {
  const g = glossary ?? "";
  const w = weeklyGlossary ?? "";
  if (
    cachedCustomLayer &&
    cachedCustomLayer.glossary === g &&
    cachedCustomLayer.weeklyGlossary === w
  ) {
    return cachedCustomLayer;
  }
  const customByKey = new Map<string, GlossaryEntry>();
  for (const [text, category] of [
    [g, "church"],
    [w, "weekly"],
  ] as const) {
    for (const { source, target } of parseCustomGlossary(text)) {
      if (!target) continue;
      customByKey.set(source.toLowerCase(), {
        source,
        target,
        isCustom: true,
        category,
      });
    }
  }
  const weeklyEntries: GlossaryEntry[] = [];
  const churchEntries: GlossaryEntry[] = [];
  for (const entry of customByKey.values()) {
    if (entry.category === "weekly") weeklyEntries.push(entry);
    else churchEntries.push(entry);
  }
  cachedCustomLayer = {
    glossary: g,
    weeklyGlossary: w,
    customByKey,
    weeklyIndexed: indexEntries(weeklyEntries),
    churchIndexed: indexEntries(churchEntries),
  };
  return cachedCustomLayer;
}

export function selectMatchedGlossaryTerms(params: {
  sourceText: string;
  srcLang: Lang;
  tgtLang: Lang;
  glossary?: string;
  weeklyGlossary?: string;
}): GlossaryEntry[] {
  const currentTrimmed = params.sourceText.trim();
  const currentLower = currentTrimmed.toLowerCase();
  if (!currentLower) return [];

  const { customByKey, weeklyIndexed, churchIndexed } = getCustomGlossaryLayer(
    params.glossary,
    params.weeklyGlossary,
  );

  // Precedence: weekly > church > surname+title > EN multi-word phrases > Bible books > built-in.
  const selected: GlossaryEntry[] = [];
  const seen = new Set<string>();
  let remaining = currentLower;
  let remainingCompact =
    params.srcLang === "ko" ? remaining.replace(/\s+/g, "") : "";
  let remainingOrig = currentTrimmed;

  const runEntries = (list: readonly IndexedGlossaryEntry[]) => {
    for (const { entry, key, compact } of list) {
      if (selected.length >= MAX_COMPACT_TERMS) return;
      if (seen.has(key) || (customByKey.has(key) && !entry.isCustom)) continue;
      const hit =
        params.srcLang === "en" && entry.category === "books"
          ? findValidEnBibleBookSpan(remainingOrig, entry.source) !== null
          : params.srcLang === "ko" && entry.category === "books"
            ? matchesKoBibleBook(remaining, key)
            : matchesTerm(
                remaining,
                key,
                params.srcLang,
                remainingCompact,
                compact,
              );
      if (!hit) continue;
      seen.add(key);
      selected.push(entry);
      remaining = consumeTerm(remaining, key, params.srcLang);
      if (params.srcLang === "ko") {
        remainingCompact = remaining.replace(/\s+/g, "");
      } else if (params.srcLang === "en") {
        remainingOrig = consumeTerm(remainingOrig, key, params.srcLang, true);
      }
    }
  };

  runEntries(weeklyIndexed);
  runEntries(churchIndexed);
  if (params.srcLang === "ko" && params.tgtLang === "en") {
    const nextRemaining = matchKoreanSurnameTitles(remaining, seen, selected);
    if (nextRemaining !== remaining) {
      remaining = nextRemaining;
      remainingCompact = remaining.replace(/\s+/g, "");
    }
  }
  const core = getStaticCoreIndexed(params.srcLang, params.tgtLang);
  if (params.srcLang === "en") {
    // Match multi-word phrases like "John the Baptist" ahead of single-word Bible books.
    runEntries(core.multiWord);
  }
  runEntries(getStaticBooksIndexed(params.srcLang, params.tgtLang));
  runEntries(core.all);
  return selected;
}
