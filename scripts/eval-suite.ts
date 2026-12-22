import type { Lang } from "../src/shared/protocol.ts";

export type EvalSplit = "dev" | "holdout";

export type EvalCategory =
  | "greeting"
  | "custom-glossary"
  | "scripture-quote"
  | "pro-drop"
  | "sov-complex"
  | "church-idiom"
  | "church-title"
  | "stt-noise"
  | "short-trap"
  | "announcement-numbers"
  | "code-switch"
  | "mid-clause-fragment"
  | "prayer-register"
  | "cold-no-context";

export interface EvalItem {
  id: string;
  category: EvalCategory;
  srcLang: Lang;
  tgtLang: Lang;
  text: string;
  references: readonly string[];
  expectedTerms?: readonly string[];
  forbiddenPatterns?: readonly string[];
  requiredNumbers?: readonly string[];
  maxLengthRatio?: number;
  minLengthRatio?: number;
  requireFormalKo?: boolean;
}

export interface EvalArc {
  id: string;
  split: EvalSplit;
  legacy?: boolean;
  topic: string;
  glossary: string;
  items: readonly EvalItem[];
}

export interface SovCase {
  id: string;
  lang: Lang;
  parts: readonly string[];
  expectedIncomplete: readonly boolean[];
}

export const EVAL_ARCS: readonly EvalArc[] = [
  {
    id: "dev-ephesians-legacy",
    split: "dev",
    legacy: true,
    topic: "에베소서 2장 — 구원은 하나님의 은혜",
    glossary: "김목사님 = Pastor Kim\n은혜교회 = Grace Church",
    items: [
      {
        id: "ko-01",
        category: "greeting",
        srcLang: "ko",
        tgtLang: "en",
        text: "사랑하는 성도 여러분, 오늘 주일 예배에 오신 모든 분들을 주님의 이름으로 축복합니다.",
        references: [
          "Dear brothers and sisters, I bless everyone who has come to Sunday worship service today in the name of the Lord.",
          "Beloved brothers and sisters, welcome to Sunday worship today, and may the Lord bless each of you.",
        ],
        expectedTerms: [
          "brothers and sisters",
          "sunday worship|sunday service",
          "bless",
        ],
      },
      {
        id: "ko-02",
        category: "custom-glossary",
        srcLang: "ko",
        tgtLang: "en",
        text: "은혜교회 김목사님께서 오늘 함께 말씀을 전해 주시겠습니다.",
        references: [
          "Pastor Kim of Grace Church will share the Word with us today.",
          "Today, Pastor Kim from Grace Church will preach God's Word to us.",
        ],
        expectedTerms: ["grace church", "pastor kim"],
      },
      {
        id: "ko-03",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘 우리가 함께 나눌 본문은 에베소서 2장 8절에서 9절 말씀입니다.",
        references: [
          "Today's Scripture passage is Ephesians 2:8-9.",
          "The passage we will share together today is Ephesians chapter 2, verses 8 to 9.",
        ],
        expectedTerms: ["ephesians", "2:8", "2:9|9"],
        requiredNumbers: ["2", "8", "9"],
      },
      {
        id: "ko-04",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "너희는 그 은혜에 의하여 믿음으로 말미암아 구원을 받았으니 이것은 너희에게서 난 것이 아니요 하나님의 선물이라.",
        references: [
          "By grace you have been saved through faith; this did not come from yourselves, it is a gift from God.",
        ],
        expectedTerms: ["grace", "faith", "saved|salvation", "gift"],
        forbiddenPatterns: ["ephesians 2:8|\\(eph"],
      },
      {
        id: "ko-05",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "행위에서 난 것이 아니니 이는 누구든지 자랑하지 못하게 함이라.",
        references: [
          "It is not from works, so that no one will be able to boast.",
        ],
        expectedTerms: ["works", "boast"],
        forbiddenPatterns: ["ephesians 2:9|\\(eph"],
      },
      {
        id: "ko-06",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "하나님께서는 죄와 허물로 죽었던 우리를 먼저 사랑하셨습니다.",
        references: [
          "God loved us first even while we were dead in our sins and trespasses.",
        ],
        expectedTerms: ["god", "sin|trespasses", "loved"],
      },
      {
        id: "ko-07",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "우리의 연약함을 아시고 친히 십자가에서 보혈을 흘려 주셨습니다.",
        references: [
          "Knowing our weakness, He Himself shed His precious blood on the cross for us.",
          "He knew how weak we are and personally poured out His precious blood on the cross.",
        ],
        expectedTerms: ["cross", "blood"],
        forbiddenPatterns: ["\\byou himself\\b", "\\byou shed\\b"],
      },
      {
        id: "ko-08",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "지금도 성령님을 통해 우리 안에 거하시며 인도해 주십니다.",
        references: [
          "Even now He dwells within us and guides us through the Holy Spirit.",
          "Still today, through the Holy Spirit, He lives in us and leads us.",
        ],
        expectedTerms: ["holy spirit", "lead|guide"],
      },
      {
        id: "ko-09",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "그러므로 낙심하지 말고 끝까지 믿음으로 순종하며 나아갑시다.",
        references: [
          "Therefore, let us not grow discouraged, but move forward in faith and obedience until the end.",
        ],
        expectedTerms: ["faith", "obedience|obey"],
      },
      {
        id: "ko-10",
        category: "sov-complex",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘 우리가 하나님 앞에 나아갈 때에 겸손한 마음으로 기도해야 합니다.",
        references: [
          "When we come before God today, we must pray with a humble heart.",
        ],
        expectedTerms: ["god", "humbl", "pray"],
      },
      {
        id: "ko-11",
        category: "sov-complex",
        srcLang: "ko",
        tgtLang: "en",
        text: "예수님께서 십자가 위에서 모든 죄의 값을 치르시고 사흘 만에 부활하셨습니다.",
        references: [
          "Jesus paid the price for all sin on the cross and rose again on the third day.",
          "On the cross Jesus paid for every sin, and after three days He experienced resurrection.",
        ],
        expectedTerms: ["jesus", "cross", "resurrection|rose|risen"],
      },
      {
        id: "ko-12",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "여호와는 나의 목자시니 내게 부족함이 없으리로다. 내가 사망의 음침한 골짜기로 다닐지라도 해를 두려워하지 않을 것은 주께서 나와 함께 하심이라.",
        references: [
          "The LORD is my shepherd; I shall not lack anything. Even if I walk through the dark valley of death, I will fear no harm, because You are with me.",
        ],
        expectedTerms: ["lord", "shepherd", "valley", "fear|afraid"],
        forbiddenPatterns: [
          "green pastures|still waters|restores my soul|quiet waters",
          "psalm 23",
        ],
        maxLengthRatio: 3.4,
      },
      {
        id: "ko-13",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "로마서 8장 28절처럼 하나님을 사랑하는 자 곧 그의 뜻대로 부르심을 입은 자들에게는 모든 것이 합력하여 선을 이루느니라.",
        references: [
          "As Romans 8:28 teaches, for those who love God and are called according to His purpose, all things work together for good.",
        ],
        expectedTerms: ["romans", "8:28", "good"],
        requiredNumbers: ["8", "28"],
      },
      {
        id: "ko-14",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "요한복음 3장 16절 말씀입니다. 하나님이 세상을 이처럼 사랑하사 독생자를 주셨으니 이는 그를 믿는 자마다 멸망하지 않고 영생을 얻게 하려 하심이라.",
        references: [
          "Here is John 3:16: God loved the world so much that He gave His one and only Son, so that everyone who trusts in Him will not perish but receive eternal life.",
        ],
        expectedTerms: ["john", "3:16", "perish", "eternal life"],
        requiredNumbers: ["3", "16"],
      },
      {
        id: "ko-15",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "예배 후에는 각 구역별로 모여 교제를 나누고 서로의 기도 제목을 위해 중보기도 하겠습니다.",
        references: [
          "After worship, we will gather by small group to share fellowship and lift up one another's prayer requests in intercessory prayer.",
        ],
        expectedTerms: [
          "small group",
          "fellowship",
          "prayer request",
          "intercess|pray",
        ],
      },
      {
        id: "ko-16",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "삶의 시험과 연단 속에서도 하나님나라의 소망을 잃지 마시기 바랍니다.",
        references: [
          "Even amid life's trials and refining, please do not lose hope in the Kingdom of God.",
        ],
        expectedTerms: ["trial", "refin", "kingdom of god", "hope"],
      },
      {
        id: "ko-17",
        category: "church-title",
        srcLang: "ko",
        tgtLang: "en",
        text: "이 권사님과 박 집사님, 그리고 새벽 기도에 나오신 모든 분들께 감사드립니다.",
        references: [
          "Thank you to Deaconess Lee, Deacon Park, and everyone who came to early morning prayer.",
        ],
        expectedTerms: ["deaconess lee", "deacon park", "early morning prayer"],
        forbiddenPatterns: ["\\[name\\]|deaconess yi"],
      },
      {
        id: "ko-18",
        category: "stt-noise",
        srcLang: "ko",
        tgtLang: "en",
        text: "예수님의 보열로 우리가 죄사함을 받았습니다.",
        references: [
          "Through the precious blood of Jesus, we have received forgiveness of sins.",
        ],
        expectedTerms: ["blood", "forgiv"],
        forbiddenPatterns: ["boyeol|boyol|fever|boiler|heat"],
      },
      {
        id: "ko-19",
        category: "stt-noise",
        srcLang: "ko",
        tgtLang: "en",
        text: "이제 진심으로 회계하고 주님께 돌아가야 합니다.",
        references: ["Now we must sincerely repent and turn back to the Lord."],
        expectedTerms: ["repent"],
        forbiddenPatterns: ["\\baccount(?:ing|ant|s)?\\b|\\baudit\\b"],
      },
      {
        id: "ko-20",
        category: "prayer-register",
        srcLang: "ko",
        tgtLang: "en",
        text: "주님, 이 한 주간도 말씀을 붙들고 살아가도록 인도하여 주시옵소서. 예수님의 이름으로 기도드립니다. 아멘.",
        references: [
          "Lord, guide us this week to live holding firmly onto the Word. We pray in Jesus' name. Amen.",
        ],
        expectedTerms: ["word", "jesus", "amen"],
      },
      {
        id: "en-01",
        category: "scripture-quote",
        srcLang: "en",
        tgtLang: "ko",
        text: "Let us open our Bibles to Romans 8:28.",
        references: ["함께 로마서 8장 28절을 펴겠습니다."],
        expectedTerms: ["로마서", "8장", "28절"],
        forbiddenPatterns: ["에베소서"],
        requiredNumbers: ["8", "28"],
        requireFormalKo: true,
      },
      {
        id: "en-02",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "May the grace and peace of our Lord Jesus Christ be with you all today.",
        references: [
          "우리 주 예수 그리스도의 은혜와 평강이 오늘 여러분 모두와 함께하시기를 바랍니다.",
        ],
        expectedTerms: ["은혜", "평강", "예수 그리스도"],
        requireFormalKo: true,
      },
      {
        id: "en-03",
        category: "prayer-register",
        srcLang: "en",
        tgtLang: "ko",
        text: "Father, forgive our sins and strengthen us by Your Holy Spirit. Amen.",
        references: [
          "아버지, 우리의 죄를 용서하시고 성령님으로 우리를 강하게 하여 주시옵소서. 아멘.",
        ],
        expectedTerms: ["성령", "아멘"],
        requireFormalKo: true,
      },
    ],
  },
  {
    id: "dev-ko-edge",
    split: "dev",
    topic: "시편 23편 — 선한 목자",
    glossary:
      "박목사님 = Pastor Park\n새소망교회 = New Hope Church\n최장로님 = Elder Choi",
    items: [
      {
        id: "dev-ko-01",
        category: "short-trap",
        srcLang: "ko",
        tgtLang: "en",
        text: "아멘.",
        references: ["Amen."],
        expectedTerms: ["amen"],
        minLengthRatio: 1.0,
        maxLengthRatio: 4.0,
      },
      {
        id: "dev-ko-02",
        category: "short-trap",
        srcLang: "ko",
        tgtLang: "en",
        text: "안녕하세요.",
        references: ["Hello.", "Good morning."],
        forbiddenPatterns: ["how can i help|sure|certainly"],
        minLengthRatio: 0.7,
        maxLengthRatio: 4.0,
      },
      {
        id: "dev-ko-03",
        category: "short-trap",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘도 주님이 우리와 함께 하심을 믿습니까?",
        references: [
          "Do you believe that the Lord is with us today as well?",
          "Do you trust that the Lord is still with us today?",
        ],
        expectedTerms: ["lord", "believe|trust"],
      },
      {
        id: "dev-ko-04",
        category: "custom-glossary",
        srcLang: "ko",
        tgtLang: "en",
        text: "새소망교회 박목사님과 최장로님이 오늘 성찬식을 준비해 주셨습니다.",
        references: [
          "Pastor Park and Elder Choi of New Hope Church prepared today's Communion service.",
        ],
        expectedTerms: [
          "new hope church",
          "pastor park",
          "elder choi",
          "communion",
        ],
      },
      {
        id: "dev-ko-05",
        category: "stt-noise",
        srcLang: "ko",
        tgtLang: "en",
        text: "여호아는 우리의 목자이시며 우리에게 진정한 구언과 은애를 베푸십니다.",
        references: [
          "The LORD is our shepherd and pours out true salvation and grace upon us.",
        ],
        expectedTerms: ["lord", "shepherd", "salvation", "grace"],
        forbiddenPatterns: ["yeohoa|gu-eon|eunae|love affair"],
      },
      {
        id: "dev-ko-06",
        category: "stt-noise",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘예배가운데하나님의말씀을붙들고기도제목들을함께나누겠습니다.",
        references: [
          "During today's worship service, let us hold onto God's Word and share our prayer requests together.",
        ],
        expectedTerms: ["worship", "god", "word", "prayer request"],
      },
      {
        id: "dev-ko-07",
        category: "announcement-numbers",
        srcLang: "ko",
        tgtLang: "en",
        text: "다음 주 2부 예배는 오전 10시 30분에 시작되며, 예배 후 3층 친교실에서 점심 식사가 준비됩니다.",
        references: [
          "Next week's second service begins at 10:30 a.m., and lunch will be served afterward in the fellowship hall on the third floor.",
        ],
        expectedTerms: ["10:30", "fellowship", "3rd|third"],
        requiredNumbers: ["10", "30", "3"],
      },
      {
        id: "dev-ko-08",
        category: "announcement-numbers",
        srcLang: "ko",
        tgtLang: "en",
        text: "금요 기도회는 저녁 7시 45분, 본당 201호에서 모입니다.",
        references: [
          "Friday prayer meeting will gather at 7:45 p.m. in Room 201 of the main sanctuary.",
        ],
        expectedTerms: ["friday prayer", "7:45", "201"],
        requiredNumbers: ["7", "45", "201"],
      },
      {
        id: "dev-ko-09",
        category: "code-switch",
        srcLang: "ko",
        tgtLang: "en",
        text: "이번 여름 Youth Group 수련회를 위해 모든 성도님들이 Small Group에서 함께 기도해 주세요.",
        references: [
          "Please pray together in your small groups for this summer's youth group retreat.",
        ],
        expectedTerms: ["youth group", "retreat", "small group", "pray"],
      },
      {
        id: "dev-ko-10",
        category: "code-switch",
        srcLang: "ko",
        tgtLang: "en",
        text: "새로 등록하신 분들은 Worship 끝난 뒤 Welcome Desk로 오셔서 coffee 한 잔 나누시기 바랍니다.",
        references: [
          "If you are newly registered, please stop by the welcome desk after worship to share a cup of coffee.",
        ],
        expectedTerms: ["welcome desk", "worship", "coffee"],
      },
      {
        id: "dev-ko-11",
        category: "mid-clause-fragment",
        srcLang: "ko",
        tgtLang: "en",
        text: "우리가 아무리 깊은 어둠 속에 서 있을지라도,",
        references: [
          "No matter how deep the darkness we stand in,",
          "Even when we are standing in the deepest darkness,",
        ],
        expectedTerms: ["darkness"],
        forbiddenPatterns: ["he saves us|the lord rescues|amen"],
        maxLengthRatio: 3.4,
      },
      {
        id: "dev-ko-12",
        category: "sov-complex",
        srcLang: "ko",
        tgtLang: "en",
        text: "세상이 주는 일시적인 평안이 아니라 십자가의 은혜가 흘러넘치는 영원한 평강을 누리며 살아가는 복된 한 주가 되시기를 소망합니다.",
        references: [
          "I pray you have a blessed week living not with the temporary calm the world offers, but with the lasting peace overflowing from the grace of the cross.",
        ],
        expectedTerms: ["peace", "cross", "grace", "week"],
      },
      {
        id: "dev-ko-13",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "지치고 쓰러진 우리를 다시 일으켜 세우시고 푸른 길로 조용히 이끄십니다.",
        references: [
          "He lifts us back up when we are weary and fallen, and quietly guides us along green paths.",
        ],
        expectedTerms: ["he", "green", "guide|lead"],
        forbiddenPatterns: ["psalm 23"],
      },
      {
        id: "dev-ko-14",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘도 각 가정마다 아침 묵상을 통해 하나님과 동행하시고, 어려움에 처한 이웃을 심방하며 위로해 줍시다.",
        references: [
          "Today as well, let each family walk with God through morning devotion and visit and comfort neighbors who are going through hardship.",
        ],
        expectedTerms: ["god", "comfort", "devotion|meditat"],
      },
      {
        id: "dev-ko-15",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "시편 23편 6절의 고백처럼, 선하심과 인자하심이 반드시 우리의 평생에 따를 줄 믿습니다.",
        references: [
          "Just as Psalm 23:6 confesses, we trust that goodness and unfailing love will surely follow us throughout all our days.",
        ],
        expectedTerms: ["psalm", "23:6", "goodness"],
        requiredNumbers: ["23", "6"],
      },
    ],
  },
  {
    id: "dev-en-ko",
    split: "dev",
    topic: "Romans 8 — Life in the Spirit",
    glossary: "Pastor David = 데이빗 목사님\nGrace Fellowship = 은혜 공동체",
    items: [
      {
        id: "dev-en-01",
        category: "greeting",
        srcLang: "en",
        tgtLang: "ko",
        text: "Good morning, brothers and sisters. Welcome to Grace Fellowship today.",
        references: [
          "성도 여러분, 안녕하세요. 오늘 은혜 공동체에 오신 것을 환영합니다.",
        ],
        expectedTerms: ["성도", "은혜 공동체", "환영"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-02",
        category: "custom-glossary",
        srcLang: "en",
        tgtLang: "ko",
        text: "Pastor David will lead our Scripture reading this morning.",
        references: [
          "오늘 아침 성경 봉독은 데이빗 목사님께서 인도해 주시겠습니다.",
        ],
        expectedTerms: ["데이빗 목사님"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-03",
        category: "scripture-quote",
        srcLang: "en",
        tgtLang: "ko",
        text: "Please turn with me to Romans 8:1 and also keep 2 Corinthians 5:17 marked.",
        references: [
          "함께 로마서 8장 1절을 펴시고 고린도후서 5장 17절도 표시해 두시기 바랍니다.",
        ],
        expectedTerms: ["로마서", "8장", "1절", "고린도후서", "5장", "17절"],
        requiredNumbers: ["8", "1", "5", "17"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-04",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "God the Father never abandons His disciples even in the middle of heavy trials.",
        references: [
          "하나님 아버지께서는 무거운 시험 가운데서도 제자들을 결코 버리지 않으십니다.",
        ],
        expectedTerms: ["하나님 아버지", "제자", "시험"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-05",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "Your prayers for the sick and lonely are never forgotten before the throne of grace.",
        references: [
          "병들고 외로운 이들을 위한 여러분의 기도는 은혜의 보좌 앞에서 결코 잊히지 않습니다.",
        ],
        expectedTerms: ["기도", "은혜"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-06",
        category: "announcement-numbers",
        srcLang: "en",
        tgtLang: "ko",
        text: "Our Wednesday service starts at 7:00 PM in Room 104, and 45 volunteers have already signed up.",
        references: [
          "수요 예배는 오후 7시에 104호에서 시작되며, 이미 45명의 봉사자가 신청했습니다.",
        ],
        expectedTerms: ["수요 예배", "7시", "104", "45"],
        requiredNumbers: ["7", "104", "45"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-07",
        category: "short-trap",
        srcLang: "en",
        tgtLang: "ko",
        text: "Hallelujah! Amen.",
        references: ["할렐루야! 아멘."],
        expectedTerms: ["할렐루야", "아멘"],
        minLengthRatio: 0.35,
        maxLengthRatio: 1.5,
      },
      {
        id: "dev-en-08",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "These are important facts to remark on before we look at the book of Acts.",
        references: [
          "사도행전을 살펴보기 전에 짚고 넘어가야 할 중요한 사실들입니다.",
        ],
        expectedTerms: ["사도행전"],
        forbiddenPatterns: ["마가복음"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-09",
        category: "sov-complex",
        srcLang: "en",
        tgtLang: "ko",
        text: "When we stop trusting our own strength and surrender fully to the Holy Spirit, peace replaces fear.",
        references: [
          "우리가 자신의 힘을 의지하기를 멈추고 성령님께 온전히 맡길 때 두려움 대신 평강이 자리합니다.",
        ],
        expectedTerms: ["성령", "평강"],
        requireFormalKo: true,
      },
      {
        id: "dev-en-10",
        category: "prayer-register",
        srcLang: "en",
        tgtLang: "ko",
        text: "Lord Jesus, renew our weary hearts tonight and send us out as faithful witnesses. In Your name we pray. Amen.",
        references: [
          "주 예수님, 오늘 밤 지친 저희의 마음을 새롭게 하시고 신실한 증인으로 보내어 주시옵소서. 주님의 이름으로 기도드립니다. 아멘.",
        ],
        expectedTerms: ["예수", "아멘"],
        requireFormalKo: true,
      },
    ],
  },
  {
    id: "holdout-acts-sermon",
    split: "holdout",
    topic: "사도행전 1장 — 성령의 증인",
    glossary:
      "정목사님 = Pastor Jung\n사랑의교회 = Sarang Church\n한권사님 = Deaconess Han",
    items: [
      {
        id: "ho-acts-01",
        category: "greeting",
        srcLang: "ko",
        tgtLang: "en",
        text: "사랑하는 사랑의교회 성도 여러분, 주일 아침 주님의 평강이 각 가정에 넘치기를 바랍니다.",
        references: [
          "Dear brothers and sisters of Sarang Church, may the Lord's peace overflow in every home this Sunday morning.",
        ],
        expectedTerms: ["sarang church", "brothers and sisters", "peace"],
      },
      {
        id: "ho-acts-02",
        category: "custom-glossary",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘 대표기도를 맡아 주신 한권사님과 말씀 전하실 정목사님께 감사드립니다.",
        references: [
          "Thank you to Deaconess Han for leading today's congregational prayer and to Pastor Jung who will bring the Word.",
        ],
        expectedTerms: ["deaconess han", "pastor jung"],
      },
      {
        id: "ho-acts-03",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "사도행전 1장 8절은 성령이 임하시면 우리가 권능을 받고 땅 끝까지 증인이 된다고 말씀합니다.",
        references: [
          "Acts 1:8 tells us that when the Holy Spirit comes upon us, we will receive power and become witnesses to the ends of the earth.",
        ],
        expectedTerms: ["acts", "1:8", "holy spirit", "witness"],
        requiredNumbers: ["1", "8"],
      },
      {
        id: "ho-acts-04",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "제자들은 두려워했지만, 부활하신 주님은 그들을 버리지 않고 끝까지 기다려 주셨습니다.",
        references: [
          "The disciples were afraid, yet the risen Lord did not abandon them and waited patiently for them until the end.",
        ],
        expectedTerms: ["disciple", "lord"],
      },
      {
        id: "ho-acts-05",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "사십 일 동안 함께 머무시며 하나님 나라의 일을 자세히 가르쳐 주셨습니다.",
        references: [
          "For forty days He stayed with them and carefully taught them about the Kingdom of God.",
        ],
        expectedTerms: ["kingdom of god"],
        forbiddenPatterns: ["\\byou stayed\\b|\\byou taught\\b"],
      },
      {
        id: "ho-acts-06",
        category: "pro-drop",
        srcLang: "ko",
        tgtLang: "en",
        text: "그분께서는 승천하시기 전에도 두려워하는 우리에게 평안과 약속을 남겨 주셨습니다.",
        references: [
          "Even before His ascension, He left peace and a promise for us in our fear.",
        ],
        expectedTerms: ["ascension", "peace", "promise"],
      },
      {
        id: "ho-acts-07",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "예배가 끝나고 잠시 통성기도를 드린 뒤에 새신자 환영회를 1층 카페에서 열겠습니다.",
        references: [
          "After worship, we will have a brief time of united prayer aloud, followed by a newcomer welcome gathering in the first-floor cafe.",
        ],
        expectedTerms: ["pray", "1st|first", "newcomer|new member"],
        requiredNumbers: ["1"],
      },
      {
        id: "ho-acts-08",
        category: "church-title",
        srcLang: "ko",
        tgtLang: "en",
        text: "조 장로님, 윤 집사님, 그리고 청년부 지체들이 지난 한 주간 병원 심방을 다녀오셨습니다.",
        references: [
          "Elder Cho, Deacon Yoon, and members of the young adult group visited patients in the hospital this past week.",
        ],
        expectedTerms: ["elder cho", "deacon yoon"],
        forbiddenPatterns: ["\\[name\\]|elder jo\\b.*deacon yun\\b"],
      },
      {
        id: "ho-acts-09",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘 오후 2시에는 선교위원회 헌신예배가 본당에서 드려집니다.",
        references: [
          "At 2:00 p.m. today, the missions committee dedication service will be held in the main sanctuary.",
        ],
        expectedTerms: ["mission", "2"],
        requiredNumbers: ["2"],
      },
      {
        id: "ho-acts-10",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "이사야 40장 31절을 기억하며 오직 주를 앙망하는 자에게 새 힘이 부어진다는 약속을 붙듭시다.",
        references: [
          "Remembering Isaiah 40:31, let us hold fast to the promise that fresh strength is poured out on those who hope in the Lord.",
        ],
        expectedTerms: ["isaiah", "40:31", "strength"],
        forbiddenPatterns: ["wings like eagles|run and not grow weary"],
        requiredNumbers: ["40", "31"],
        maxLengthRatio: 3.3,
      },
      {
        id: "ho-acts-11",
        category: "scripture-quote",
        srcLang: "ko",
        tgtLang: "en",
        text: "마태복음 28장 20절처럼 세상 끝날까지 우리와 항상 함께하신다는 말씀을 신뢰합시다.",
        references: [
          "Like Matthew 28:20 promises, let us trust the word that He is with us always to the very end of the age.",
        ],
        expectedTerms: ["matthew", "28:20", "always"],
        requiredNumbers: ["28", "20"],
      },
      {
        id: "ho-acts-12",
        category: "stt-noise",
        srcLang: "ko",
        tgtLang: "en",
        text: "이제는 죄에서 돌아서서 예수 그리스도의 부활과 성령의 능력을 증거하며 살아야 합니다.",
        references: [
          "Now we must turn away from sin and live testifying to the resurrection of Jesus Christ and the power of the Holy Spirit.",
        ],
        expectedTerms: ["resurrection", "jesus christ", "holy spirit"],
      },
      {
        id: "ho-acts-13",
        category: "sov-complex",
        srcLang: "ko",
        tgtLang: "en",
        text: "내가 가진 재능과 경험이 보잘것없어 보일지라도, 하나님께 온전히 드릴 때 주님은 그것을 놀라운 복음의 통로로 사용하십니다.",
        references: [
          "Even if our talents and experiences seem small, when we offer them wholly to God, the Lord uses them as an astonishing channel for the gospel.",
        ],
        expectedTerms: ["god", "gospel", "use"],
      },
      {
        id: "ho-acts-14",
        category: "code-switch",
        srcLang: "ko",
        tgtLang: "en",
        text: "이번 금요일 Bible Study는 온라인 Zoom 링크로 저녁 8시에 진행됩니다.",
        references: [
          "This Friday's Bible study will meet online via Zoom link at 8:00 p.m.",
        ],
        expectedTerms: ["bible study", "zoom", "8"],
        requiredNumbers: ["8"],
      },
      {
        id: "ho-acts-15",
        category: "announcement-numbers",
        srcLang: "ko",
        tgtLang: "en",
        text: "작년 선교 헌금 목표 12,000달러 가운데 현재까지 9,500달러가 모금되었습니다.",
        references: [
          "Out of last year's $12,000 mission offering goal, $9,500 has been raised so far.",
        ],
        expectedTerms: ["mission", "offering", "12,000|12000", "9,500|9500"],
        requiredNumbers: ["12,000", "9,500"],
      },
      {
        id: "ho-acts-16",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "주일 오후 성경 묵상과 찬양 가운데 지친 영혼이 회복되기를 소망합니다.",
        references: [
          "I pray that weary souls will be restored through Sunday afternoon Scripture meditation and praise.",
        ],
        expectedTerms: ["praise", "restor|renew"],
      },
      {
        id: "ho-acts-17",
        category: "mid-clause-fragment",
        srcLang: "ko",
        tgtLang: "en",
        text: "하나님께서 우리 각 사람을 부르신 그 자리에서,",
        references: ["In the very place where God has called each one of us,"],
        expectedTerms: ["god", "call"],
        forbiddenPatterns: ["amen|acts 1:8"],
        maxLengthRatio: 3.4,
      },
      {
        id: "ho-acts-18",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "이웃을 향한 긍휼과 섬김이 말로만 끝나지 않고 삶의 열매로 나타나게 하옵소서.",
        references: [
          "May our compassion and service toward our neighbors not end in mere words, but bear fruit in our lives.",
        ],
        expectedTerms: ["compassion|mercy", "neighbor", "fruit"],
      },
      {
        id: "ho-acts-19",
        category: "church-idiom",
        srcLang: "ko",
        tgtLang: "en",
        text: "성찬과 세례를 기억하며 서로를 그리스도의 몸으로 귀히 여깁시다.",
        references: [
          "Remembering Communion and baptism, let us treasure one another as the body of Christ.",
        ],
        expectedTerms: ["communion", "baptism", "christ"],
      },
      {
        id: "ho-acts-20",
        category: "prayer-register",
        srcLang: "ko",
        tgtLang: "en",
        text: "거룩하신 하나님 아버지, 우리를 성령의 증인으로 세워 주시고 한 주간도 안전하게 지켜 주시옵소서. 예수 그리스도의 이름으로 축복하며 기도합니다. 아멘.",
        references: [
          "Holy God the Father, establish us as witnesses of the Holy Spirit and keep us safe throughout this week. We bless and pray in the name of Jesus Christ. Amen.",
        ],
        expectedTerms: [
          "god the father",
          "holy spirit",
          "jesus christ",
          "amen",
        ],
      },
    ],
  },
  {
    id: "holdout-ko-stress",
    split: "holdout",
    topic: "",
    glossary: "",
    items: [
      {
        id: "ho-str-01",
        category: "cold-no-context",
        srcLang: "ko",
        tgtLang: "en",
        text: "오늘 예배 가운데 주님께서 우리 마음을 만져 주실 줄 믿습니다.",
        references: [
          "I believe the Lord will touch our hearts during today's worship service.",
        ],
        expectedTerms: ["worship", "lord", "heart"],
      },
      {
        id: "ho-str-02",
        category: "cold-no-context",
        srcLang: "ko",
        tgtLang: "en",
        text: "누가복음 15장 7절에서 잃었던 한 영혼이 돌아올 때 하늘에 큰 기쁨이 있다고 했습니다.",
        references: [
          "Luke 15:7 says there is great joy in heaven when one lost soul returns.",
        ],
        expectedTerms: ["luke", "15:7", "heaven"],
        requiredNumbers: ["15", "7"],
      },
      {
        id: "ho-str-03",
        category: "stt-noise",
        srcLang: "ko",
        tgtLang: "en",
        text: "어... 그러니까 우리가 성령임의 음성에 귀를 기울여야 한다는 거죠.",
        references: [
          "So what that means is we need to listen carefully to the voice of the Holy Spirit.",
        ],
        expectedTerms: ["holy spirit", "voice|listen"],
      },
      {
        id: "ho-str-04",
        category: "stt-noise",
        srcLang: "ko",
        tgtLang: "en",
        text: "예수님의 고난과 부활없이는 진정한 구원을 말할 수 없습니다.",
        references: [
          "Without the suffering and resurrection of Jesus, we cannot speak of true salvation.",
        ],
        expectedTerms: ["jesus", "resurrection", "salvation"],
      },
      {
        id: "ho-str-05",
        category: "short-trap",
        srcLang: "ko",
        tgtLang: "en",
        text: "할렐루야!",
        references: ["Hallelujah!"],
        expectedTerms: ["hallelujah"],
        minLengthRatio: 1.0,
        maxLengthRatio: 3.5,
      },
      {
        id: "ho-str-06",
        category: "short-trap",
        srcLang: "ko",
        tgtLang: "en",
        text: "잠시 기도하겠습니다.",
        references: ["Let us pray for a moment."],
        expectedTerms: ["pray"],
        maxLengthRatio: 3.8,
      },
      {
        id: "ho-str-07",
        category: "church-title",
        srcLang: "ko",
        tgtLang: "en",
        text: "서 전도사님과 강 안수집사님께서 주일학교 교사 모임을 인도하십니다.",
        references: [
          "Evangelist Seo and Ordained Deacon Kang are leading the Sunday school teachers' meeting.",
        ],
        expectedTerms: ["evangelist", "deacon"],
        forbiddenPatterns: ["\\[name\\]"],
      },
      {
        id: "ho-str-08",
        category: "announcement-numbers",
        srcLang: "ko",
        tgtLang: "en",
        text: "찬송가 305장을 함께 부르신 뒤 헌금과 축도로 1부 예배를 마치겠습니다.",
        references: [
          "After singing Hymn 305 together, we will conclude the first service with the offering and benediction.",
        ],
        expectedTerms: ["305", "offering", "benediction"],
        requiredNumbers: ["305"],
      },
      {
        id: "ho-str-09",
        category: "cold-no-context",
        srcLang: "ko",
        tgtLang: "en",
        text: "바리새인들처럼 겉모습만 꾸미지 말고 정직한 마음으로 주님 앞에 서야 합니다.",
        references: [
          "Rather than polishing only our outward appearance like the Pharisees, we must stand before the Lord with an honest heart.",
        ],
        expectedTerms: ["pharisee", "lord", "heart"],
      },
      {
        id: "ho-str-10",
        category: "cold-no-context",
        srcLang: "ko",
        tgtLang: "en",
        text: "하나님의 언약은 사람의 실수와 변덕으로 결코 취소되지 않습니다.",
        references: [
          "God's covenant is never canceled by human mistakes or fickleness.",
        ],
        expectedTerms: ["god", "covenant"],
      },
      {
        id: "ho-str-11",
        category: "cold-no-context",
        srcLang: "ko",
        tgtLang: "en",
        text: "고린도전서 13장 말씀처럼 사랑은 오래 참고 온유하며 쉽게 성내지 않습니다.",
        references: [
          "As 1 Corinthians 13 reminds us, love is patient and kind, and does not easily grow angry.",
        ],
        expectedTerms: ["1 corinthians|first corinthians", "13", "love"],
        requiredNumbers: ["13"],
      },
      {
        id: "ho-str-12",
        category: "cold-no-context",
        srcLang: "ko",
        tgtLang: "en",
        text: "비록 광야 같은 시간을 지나고 있더라도 주님은 여전히 우리의 선하신 목자이십니다.",
        references: [
          "Even while we pass through a wilderness-like season, the Lord remains our good shepherd.",
        ],
        expectedTerms: ["wilderness", "lord", "shepherd"],
      },
    ],
  },
  {
    id: "holdout-en-ko-sermon",
    split: "holdout",
    topic: "Philippians 4 — Rejoice in the Lord",
    glossary: "Elder Thomas = 토마스 장로님\nCornerstone Church = 반석교회",
    items: [
      {
        id: "ho-en-01",
        category: "greeting",
        srcLang: "en",
        tgtLang: "ko",
        text: "Grace and peace to everyone worshiping with Cornerstone Church this morning.",
        references: [
          "오늘 아침 반석교회에서 함께 예배드리는 모든 분들께 은혜와 평강이 있기를 바랍니다.",
        ],
        expectedTerms: ["반석교회", "은혜", "평강"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-02",
        category: "custom-glossary",
        srcLang: "en",
        tgtLang: "ko",
        text: "Elder Thomas will read our passage from Philippians 4:6-7.",
        references: [
          "토마스 장로님께서 빌립보서 4장 6절에서 7절 말씀을 봉독해 주시겠습니다.",
        ],
        expectedTerms: ["토마스 장로님", "빌립보서", "4장", "6절"],
        requiredNumbers: ["4", "6", "7"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-03",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "Do not let anxiety steal your joy; bring every concern to God in thankful prayer.",
        references: [
          "염려가 여러분의 기쁨을 빼앗지 못하게 하시고 모든 걱정을 감사하는 기도로 하나님께 아뢰십시오.",
        ],
        expectedTerms: ["기도", "하나님", "감사"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-04",
        category: "scripture-quote",
        srcLang: "en",
        tgtLang: "ko",
        text: "We also see in Galatians 5:22 that kindness, patience, and self-control are fruit of the Spirit.",
        references: [
          "또한 갈라디아서 5장 22절을 보면 온유와 오래 참음과 절제가 성령의 열매임을 알 수 있습니다.",
        ],
        expectedTerms: ["갈라디아서", "5장", "22절", "성령"],
        forbiddenPatterns: ["빌립보서"],
        requiredNumbers: ["5", "22"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-05",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "True repentance opens the door to forgiveness of sins and fresh sanctification.",
        references: [
          "진정한 회개는 죄사함과 새로운 성화로 나아가는 문을 엽니다.",
        ],
        expectedTerms: ["회개", "죄사함", "성화"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-06",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "Christ redeemed us through the cross and calls us into faithful obedience.",
        references: [
          "그리스도께서는 십자가를 통해 우리를 구속하시고 신실한 순종으로 부르십니다.",
        ],
        expectedTerms: ["십자가", "순종"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-07",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "Our small groups meet across six neighborhoods to share fellowship, testimonies, and intercessory prayer.",
        references: [
          "우리 구역 모임은 여섯 지역에서 모여 교제와 간증 그리고 중보기도를 나눕니다.",
        ],
        expectedTerms: ["구역", "교제", "간증", "중보기도"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-08",
        category: "announcement-numbers",
        srcLang: "en",
        tgtLang: "ko",
        text: "Communion and baptism will take place next Sunday at 11:00 AM, followed by a brief potluck.",
        references: [
          "성찬식과 세례식은 다음 주일 오전 11시에 진행되며 이후 간단한 애찬이 이어집니다.",
        ],
        expectedTerms: ["성찬", "세례", "11"],
        requiredNumbers: ["11"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-09",
        category: "announcement-numbers",
        srcLang: "en",
        tgtLang: "ko",
        text: "Please note that our Friday prayer meeting begins at 7:30 PM on the 2nd floor.",
        references: [
          "금요 기도회가 2층에서 오후 7시 30분에 시작됨을 기억해 주시기 바랍니다.",
        ],
        expectedTerms: ["금요 기도회", "7", "30", "2층"],
        requiredNumbers: ["7", "30", "2"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-10",
        category: "code-switch",
        srcLang: "en",
        tgtLang: "ko",
        text: "We are grateful for the 18 young adults helping with our summer Vacation Bible School.",
        references: [
          "여름 성경학교를 돕고 있는 18명의 청년들에게 감사드립니다.",
        ],
        expectedTerms: ["18"],
        requiredNumbers: ["18"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-11",
        category: "short-trap",
        srcLang: "en",
        tgtLang: "ko",
        text: "Please bow your heads with me.",
        references: ["함께 고개를 숙여 기도하겠습니다."],
        requireFormalKo: true,
      },
      {
        id: "ho-en-12",
        category: "short-trap",
        srcLang: "en",
        tgtLang: "ko",
        text: "Amen.",
        references: ["아멘."],
        expectedTerms: ["아멘"],
        minLengthRatio: 0.3,
        maxLengthRatio: 1.5,
      },
      {
        id: "ho-en-13",
        category: "church-idiom",
        srcLang: "en",
        tgtLang: "ko",
        text: "God keeps His covenant promises even when our faith feels small and fragile.",
        references: [
          "우리의 믿음이 작고 연약하게 느껴질 때에도 하나님께서는 언약의 약속을 신실하게 지키십니다.",
        ],
        expectedTerms: ["하나님", "언약", "믿음"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-14",
        category: "sov-complex",
        srcLang: "en",
        tgtLang: "ko",
        text: "Even if our path winds through deep valleys, the gospel gives us enduring hope in the Kingdom of Heaven.",
        references: [
          "비록 우리의 길이 깊은 골짜기를 지나갈지라도 복음은 우리에게 천국의 영원한 소망을 줍니다.",
        ],
        expectedTerms: ["복음", "소망", "천국"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-15",
        category: "scripture-quote",
        srcLang: "en",
        tgtLang: "ko",
        text: "As Hebrews 13:8 reminds us, Jesus Christ remains unchanging yesterday, today, and forever.",
        references: [
          "히브리서 13장 8절의 말씀처럼 예수 그리스도는 어제나 오늘이나 영원토록 동일하십니다.",
        ],
        expectedTerms: ["히브리서", "13장", "8절", "예수 그리스도"],
        forbiddenPatterns: ["빌립보서"],
        requiredNumbers: ["13", "8"],
        requireFormalKo: true,
      },
      {
        id: "ho-en-16",
        category: "prayer-register",
        srcLang: "en",
        tgtLang: "ko",
        text: "Heavenly Father, guard our hearts with Your peace and bless our church this week. We pray in Jesus' name. Amen.",
        references: [
          "하늘에 계신 아버지, 주님의 평강으로 우리의 마음을 지켜 주시고 이번 한 주도 우리 교회를 축복하여 주시옵소서. 예수님의 이름으로 기도드립니다. 아멘.",
        ],
        expectedTerms: ["평강", "교회", "예수", "아멘"],
        requireFormalKo: true,
      },
    ],
  },
];

export const ALL_EVAL_ITEMS: readonly EvalItem[] = EVAL_ARCS.flatMap(
  (arc) => arc.items,
);

export const SOV_CASES: readonly SovCase[] = [
  {
    id: "sov-1",
    lang: "ko",
    parts: [
      "오늘 우리가 하나님 앞에 나아갈 때에",
      "겸손한 마음으로 기도해야 합니다.",
    ],
    expectedIncomplete: [true, false],
  },
  {
    id: "sov-2",
    lang: "ko",
    parts: [
      "하나님이 세상을 이처럼 사랑하사",
      "독생자를 주셨으니",
      "영생을 얻게 하려 하심이라.",
    ],
    expectedIncomplete: [true, true, false],
  },
  {
    id: "sov-3",
    lang: "ko",
    parts: ["오늘 본문은 에베소서 2장 8절."],
    expectedIncomplete: [false],
  },
  {
    id: "sov-4",
    lang: "ko",
    parts: ["사랑하는 성도 여러분,", "주님의 은혜를 구합시다."],
    expectedIncomplete: [true, false],
  },
  {
    id: "sov-5",
    lang: "ko",
    parts: ["비록 고난 가운데 있을지라도", "끝까지 믿음을 지키시기 바랍니다."],
    expectedIncomplete: [true, false],
  },
  {
    id: "sov-6",
    lang: "ko",
    parts: ["그런데요", "하나님은 우리를 포기하지 않으십니다."],
    expectedIncomplete: [true, false],
  },
  {
    id: "sov-7",
    lang: "ko",
    parts: [
      "우리의 죄를 대신하여",
      "십자가에 달리셨으며",
      "사흘 만에 다시 살아나셨습니다.",
    ],
    expectedIncomplete: [true, true, false],
  },
  {
    id: "sov-8",
    lang: "ko",
    parts: ["주님의 십자가"],
    expectedIncomplete: [false],
  },
  {
    id: "sov-9",
    lang: "ko",
    parts: ["오늘의 설교"],
    expectedIncomplete: [false],
  },
  {
    id: "sov-10",
    lang: "ko",
    parts: ["아멘!"],
    expectedIncomplete: [false],
  },
  {
    id: "sov-11",
    lang: "ko",
    parts: ["주여, 우리를 불쌍히 여기시옵소서."],
    expectedIncomplete: [false],
  },
  {
    id: "sov-12",
    lang: "en",
    parts: ["And we pray that", "God will strengthen you."],
    expectedIncomplete: [true, false],
  },
  {
    id: "sov-13",
    lang: "en",
    parts: ["Let us open our Bibles to", "Romans chapter 8."],
    expectedIncomplete: [true, false],
  },
  {
    id: "sov-14",
    lang: "en",
    parts: ["We pray in Jesus' name."],
    expectedIncomplete: [false],
  },
];

export type SuiteSelection = "legacy" | "dev" | "holdout" | "all";

export function selectEvalArcs(suite: SuiteSelection): EvalArc[] {
  switch (suite) {
    case "legacy":
      return EVAL_ARCS.filter((arc) => arc.legacy);
    case "dev":
      return EVAL_ARCS.filter((arc) => arc.split === "dev");
    case "holdout":
      return EVAL_ARCS.filter((arc) => arc.split === "holdout");
    case "all":
      return [...EVAL_ARCS];
  }
}
