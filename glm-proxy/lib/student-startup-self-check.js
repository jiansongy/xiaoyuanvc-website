"use strict";

const ACTION_LIBRARY = require("./action-library.json");

const {
  TOOL_ID_STUDENT_STARTUP_SELF_CHECK,
  appendHistory,
  buildToolWorkspace,
  createId,
  getLatestHistory,
  nowIso,
} = require("./data-store");
const { callStructuredGLM } = require("./glm");

const DIMENSIONS = [
  { key: "problem", label: "痛点真实度" },
  { key: "wedge", label: "初始突破口" },
  { key: "mvp", label: "快速验证力" },
  { key: "team", label: "团队-赛道匹配" },
  { key: "growth", label: "演进空间" },
];

const ACTION_LIBRARY_VERSION = 1;
const SCORING_DEADLINE_MS = 52000;
const MIN_RECALIBRATION_BUDGET_MS = 10000;
const ACTIONS_BY_ID = ACTION_LIBRARY.reduce(function (acc, item) {
  acc[item.actionId] = item;
  return acc;
}, {});
const ACTIONS_BY_DIMENSION = ACTION_LIBRARY.reduce(function (acc, item) {
  const key = item.dimension;
  if (!acc[key]) {
    acc[key] = [];
  }
  acc[key].push(item);
  return acc;
}, {});

const REASONING_SCHEMA_EXAMPLE = {
  dimensionScores: {
    problem: 7,
    wedge: 6,
    mvp: 5,
    team: 6,
    growth: 7,
  },
  dimensionRationales: {
    problem: "为什么是这个分，用一句到两句解释。",
    wedge: "为什么是这个分，用一句到两句解释。",
    mvp: "为什么是这个分，用一句到两句解释。",
    team: "为什么是这个分，用一句到两句解释。",
    growth: "为什么是这个分，用一句到两句解释。",
  },
  overallSummary:
    "先给一句总判断，再指出最大机会和最大风险，风格可严厉或温和，但评分必须客观。",
  strengths: ["优势 1", "优势 2"],
  risks: ["风险 1", "风险 2"],
  sectorLabel: "校园招聘",
};

function clampScore(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return 5;
  }
  return Math.max(1, Math.min(10, Math.round(parsed)));
}

function normalizeFreeText(input) {
  return String(input || "")
    .trim()
    .replace(/\s+/g, " ");
}

function buildInputSnapshot(draftData) {
  const draft = draftData && typeof draftData === "object" ? draftData : {};
  return {
    product: normalizeFreeText(draft.product),
    audience: normalizeFreeText(draft.audience),
    model: normalizeFreeText(draft.model),
    stage: normalizeFreeText(draft.stage),
    team: normalizeFreeText(draft.team),
    validationPlan: normalizeFreeText(draft.validationPlan),
    mode: draft.mode === "roast" ? "roast" : "gentle",
  };
}

function hasAnyKeyword(text, keywords) {
  const normalizedText = String(text || "").toLowerCase();
  return keywords.some(function (keyword) {
    return normalizedText.includes(String(keyword).toLowerCase());
  });
}

function isSpecificEnough(text) {
  return normalizeFreeText(text).length >= 18;
}

function hasUserInterviewEvidence(snapshot) {
  // Free text may describe plans or missing evidence; only use the selected stage here.
  return ["已做用户访谈", "已做 MVP", "已有用户", "已有收入"].includes(snapshot.stage);
}

function hasMvpEvidence(snapshot) {
  return ["已做 MVP", "已有用户", "已有收入"].includes(snapshot.stage);
}

function hasTimeBoundPlan(snapshot) {
  return (
    Boolean(snapshot.validationPlan) &&
    hasAnyKeyword(snapshot.validationPlan, [
      "本周",
      "这周",
      "7天",
      "一周",
      "两周",
      "本月",
      "月底前",
      "周内",
      "3天",
      "48小时",
    ]) &&
    hasAnyKeyword(snapshot.validationPlan, [
      "测试",
      "验证",
      "访谈",
      "上线",
      "招募",
      "试投放",
      "收集",
      "跑",
    ])
  );
}

function scoreTeamMatch(snapshot) {
  const teamText = snapshot.team.toLowerCase();
  const combined = (
    snapshot.product +
    " " +
    snapshot.audience +
    " " +
    snapshot.model
  ).toLowerCase();

  if (!teamText) {
    return false;
  }

  const directPairs = [
    ["计算机", ["软件", "平台", "ai", "工具", "系统", "小程序"]],
    ["编程", ["软件", "平台", "ai", "工具", "系统"]],
    ["设计", ["内容", "品牌", "社区", "消费", "产品"]],
    ["运营", ["社区", "增长", "招募", "电商", "平台"]],
    ["销售", ["to b", "企业", "saas", "招生", "招聘"]],
    ["教育", ["学习", "学生", "课程", "校园"]],
    ["医学", ["医疗", "健康", "诊疗"]],
    ["餐饮", ["餐饮", "外卖", "门店"]],
  ];

  return directPairs.some(function (pair) {
    return (
      teamText.includes(pair[0]) &&
      pair[1].some(function (keyword) {
        return combined.includes(keyword);
      })
    );
  });
}

function inferSectorLabel(snapshot) {
  const text = (
    snapshot.product +
    " " +
    snapshot.audience +
    " " +
    snapshot.model
  ).toLowerCase();

  const candidates = [
    ["校园招聘", ["兼职", "实习", "招聘", "求职", "就业"]],
    ["AI 工具", ["ai", "智能", "大模型", "自动化"]],
    ["教育", ["课程", "学习", "教育", "训练营", "老师"]],
    ["餐饮", ["餐饮", "奶茶", "咖啡", "外卖", "门店"]],
    ["校园生活", ["校园", "宿舍", "社团", "大学生"]],
    ["本地生活", ["本地", "社区", "门店", "周边"]],
    ["医疗健康", ["医疗", "健康", "诊所", "心理"]],
  ];

  const match = candidates.find(function (candidate) {
    return candidate[1].some(function (keyword) {
      return text.includes(keyword);
    });
  });

  if (match) {
    return match[0];
  }

  if (snapshot.audience) {
    return snapshot.audience.slice(0, 12);
  }

  return "你的目标行业";
}

function selectActionIdForDimension(dimensionKey, snapshot) {
  const audienceSpecific = isSpecificEnough(snapshot.audience);
  const modelSpecific = isSpecificEnough(snapshot.model);
  const productSpecific = isSpecificEnough(snapshot.product);
  const interviews = hasUserInterviewEvidence(snapshot);
  const mvp = hasMvpEvidence(snapshot);
  const timeBoundPlan = hasTimeBoundPlan(snapshot);
  const teamMatch = scoreTeamMatch(snapshot);
  const earlyStage = snapshot.stage === "只有想法" || snapshot.stage === "已做用户访谈";

  const dimensionStrategies = {
    problem: [
      function () {
        return interviews ? "" : "Action_001";
      },
      function () {
        return audienceSpecific ? "" : "Action_005";
      },
      function () {
        return modelSpecific ? "" : "Action_003";
      },
      function () {
        return productSpecific ? "Action_006" : "Action_007";
      },
      function () {
        return "Action_010";
      },
    ],
    wedge: [
      function () {
        return audienceSpecific ? "" : "Action_012";
      },
      function () {
        return modelSpecific ? "" : "Action_014";
      },
      function () {
        return snapshot.validationPlan ? "Action_013" : "Action_011";
      },
      function () {
        return "Action_018";
      },
      function () {
        return "Action_020";
      },
    ],
    mvp: [
      function () {
        return timeBoundPlan ? "" : "Action_021";
      },
      function () {
        return mvp ? "" : "Action_022";
      },
      function () {
        return interviews ? "Action_023" : "Action_026";
      },
      function () {
        return earlyStage ? "Action_024" : "Action_028";
      },
      function () {
        return "Action_030";
      },
    ],
    team: [
      function () {
        return snapshot.team ? "" : "Action_031";
      },
      function () {
        return teamMatch ? "" : "Action_034";
      },
      function () {
        return snapshot.team ? "Action_033" : "Action_032";
      },
      function () {
        return "Action_037";
      },
      function () {
        return "Action_039";
      },
    ],
    growth: [
      function () {
        return earlyStage ? "Action_041" : "Action_046";
      },
      function () {
        return modelSpecific ? "" : "Action_044";
      },
      function () {
        return hasAnyKeyword(snapshot.model + " " + snapshot.validationPlan, ["复购", "留存", "回访"])
          ? "Action_045"
          : "Action_042";
      },
      function () {
        return mvp ? "Action_049" : "Action_048";
      },
      function () {
        return "Action_050";
      },
    ],
  };

  const strategies = dimensionStrategies[dimensionKey] || [];
  for (let i = 0; i < strategies.length; i++) {
    const actionId = strategies[i]();
    if (actionId && ACTIONS_BY_ID[actionId]) {
      return actionId;
    }
  }

  const fallbackList = ACTIONS_BY_DIMENSION[dimensionKey] || [];
  return fallbackList.length ? fallbackList[0].actionId : "";
}

function fillActionTemplate(text, labels) {
  return String(text || "")
    .replace(/\{\{industry\}\}/g, labels.industry)
    .replace(/\{\{audience\}\}/g, labels.audience)
    .replace(/\{\{product\}\}/g, labels.product);
}

function buildHeuristicLayer(snapshot) {
  const interviews = hasUserInterviewEvidence(snapshot);
  const mvp = hasMvpEvidence(snapshot);
  const teamMatch = scoreTeamMatch(snapshot);
  const timeBoundPlan = hasTimeBoundPlan(snapshot);
  const audienceSpecific = isSpecificEnough(snapshot.audience);
  const modelSpecific = isSpecificEnough(snapshot.model);
  const productSpecific = isSpecificEnough(snapshot.product);

  const triggeredRules = [
    {
      key: "interviews",
      label: "阶段自报：访谈基础",
      hit: interviews,
      score: interviews ? 5 : 0,
    },
    {
      key: "mvp",
      label: "阶段自报：MVP 基础",
      hit: mvp,
      score: mvp ? 5 : 0,
    },
    {
      key: "team_match",
      label: "核心成员背景与赛道匹配",
      hit: teamMatch,
      score: teamMatch ? 5 : 0,
    },
    {
      key: "time_bound_plan",
      label: "有明确时间边界的测试计划",
      hit: timeBoundPlan,
      score: timeBoundPlan ? 5 : 0,
    },
  ];

  const dimensionScores = {
    problem: clampScore(3 + (interviews ? 4 : 0) + (productSpecific ? 1 : 0)),
    wedge: clampScore(
      3 + (audienceSpecific ? 3 : 0) + (modelSpecific ? 2 : 0),
    ),
    mvp: clampScore(3 + (mvp ? 4 : 0) + (timeBoundPlan ? 3 : 0)),
    team: clampScore(3 + (snapshot.team ? 2 : 0) + (teamMatch ? 4 : 0)),
    growth: clampScore(
      3 +
        (modelSpecific ? 2 : 0) +
        (audienceSpecific ? 1 : 0) +
        (snapshot.stage === "已有用户" || snapshot.stage === "已有收入" ? 2 : 0),
    ),
  };

  const totalScore = triggeredRules.reduce(function (sum, rule) {
    return sum + rule.score;
  }, 0);

  return {
    score: totalScore,
    maxScore: 20,
    triggeredRules: triggeredRules,
    dimensionScores: dimensionScores,
  };
}

function buildReasoningMessages(snapshot, mode) {
  const isRoast = mode === "roast";
  const styleInstruction = isRoast
    ? [
        "你是毒舌、挑剔、只认一手证据的早期 VC 合伙人（毒舌 VC 模式）。",
        "表达风格：用短句、反问和一针见血的商业判断直接戳穿自我感动、泛化人群、“以后再收费”等常见幻想；语言必须鲜明犀利、带点辣味，读起来像真实投资人当面拷问。",
        "边界要求：只批评项目假设与证据缺口，不搞人身攻击；且绝对不能因为嘴毒就压低评分，评分必须严格按客观证据打分。",
      ].join("\n")
    : [
        "你是温和、诚实、善于带大学生迈出第一步的创业导师（温柔导师模式）。",
        "表达风格：先肯定学生已经想对或做对的一步，再用商量、引导、陪跑的口吻指出证据缺口和本周可落地的验证做法；语气温润有耐心，像面对面辅导。",
        "边界要求：鼓励不等于放水，不能因为温和就拔高评分，评分必须严格按客观证据打分。",
      ].join("\n");

  const anchorExamples = isRoast
    ? {
        high: {
          dimensionScores: {
            problem: 9,
            wedge: 8,
            mvp: 8,
            team: 8,
            growth: 8,
          },
          dimensionRationales: {
            problem: "难得不是拍脑袋，做过多轮访谈，痛点总算有真实样本托底。",
            wedge: "切口够窄，直接从校园社群起量，比泛泛喊“服务全大学生”清醒得多。",
            mvp: "本周动作具体、成本低，至少知道先拿小实验试水温。",
            team: "团队履历和这摊事对得上，不是纯外行硬凑。",
            growth: "先吃透校园再往外扩，逻辑站得住，但别高兴太早。",
          },
          overallSummary:
            "总算看到一个带证据来的项目，不是空转概念。现在最大的坑只有一个：别人夸好不等于肯掏钱，先拿真付费说话。",
          strengths: ["有一手访谈托底，不是纯想象", "切入口够聚焦，能立刻触达"],
          risks: ["口头好评不等于付费意愿，还没过收钱这一关"],
          sectorLabel: "校园工具",
        },
        mid: {
          dimensionScores: {
            problem: 6,
            wedge: 5,
            mvp: 4,
            team: 5,
            growth: 6,
          },
          dimensionRationales: {
            problem: "直觉听起来顺耳，但目前零访谈记录，痛点还停留在你自己的想象里。",
            wedge: "目标人群写得太泛，谁都想服务的结果通常是谁都打不动。",
            mvp: "连本周找谁测、看什么指标都没写清，这不是验证计划，是口号。",
            team: "有一点沾边能力，但最缺能把第一批用户拉进来的人。",
            growth: "故事听着有空间，可第一步都还没跑通，谈扩张太早。",
          },
          overallSummary:
            "方向不算离谱，但现在只是一份自我感动的 PPT 概念。别再打磨功能脑洞了，这周先找到 5 个具体的人验证他们到底愿不愿意用。",
          strengths: ["选题切中常见校园场景，有验证价值"],
          risks: ["验证动作空泛，没有时间点和样本", "人群太宽，第一单不知道从哪来"],
          sectorLabel: "教育",
        },
        low: {
          dimensionScores: {
            problem: 3,
            wedge: 3,
            mvp: 2,
            team: 3,
            growth: 4,
          },
          dimensionRationales: {
            problem: "没有一个真实用户原话支撑，典型的“我觉得大家需要”。",
            wedge: "第一批种子用户是谁都说不清，上线了也只能发给自己朋友圈看。",
            mvp: "既没做原型也没写测试动作，准备靠空想跑赢市场吗？",
            team: "团队背景和赛道要求几乎脱节，真干起来到处是短板。",
            growth: "“以后再收费”“做大做强”不是商业模式，是许愿单。",
          },
          overallSummary:
            "现在写一行代码都是浪费时间。痛点、人群、收费全靠猜，赶紧合上电脑，先去问 5 个目标用户他们现在怎么花时间花钱解决这事。",
          strengths: ["有动手想试一试的意愿"],
          risks: ["零真实需求证据，高概率伪需求", "缺乏可执行的本周验证动作"],
          sectorLabel: "泛工具",
        },
      }
    : {
        high: {
          dimensionScores: {
            problem: 9,
            wedge: 8,
            mvp: 8,
            team: 8,
            growth: 8,
          },
          dimensionRationales: {
            problem: "你已经做过多轮真实访谈，说明痛点不是主观臆测，起步非常扎实。",
            wedge: "第一批用户画像很清晰，先从校园社群切入，冷启动阻力会小很多。",
            mvp: "本周内的验证动作具体、投入可控，能很快拿到真实反馈。",
            team: "团队技能和这个方向很贴合，具备把第一版做出来的底气。",
            growth: "先在校园跑通再逐步外扩的节奏很稳健，后续有演进空间。",
          },
          overallSummary:
            "你已经跨过了“只停留在想法”的阶段，底子很扎实。接下来最关键的一步，是顺着现有种子用户继续验证他们是否愿意持续使用或付费。",
          strengths: ["真实需求信号强，访谈功课扎实", "起步切入口清楚，容易落地"],
          risks: ["仍需进一步验证规模化后的付费意愿"],
          sectorLabel: "校园工具",
        },
        mid: {
          dimensionScores: {
            problem: 6,
            wedge: 5,
            mvp: 4,
            team: 5,
            growth: 6,
          },
          dimensionRationales: {
            problem: "你捕捉到的场景很有生活观察感，但还缺几份真实用户的访谈原话来佐证。",
            wedge: "目标用户目前还偏宽泛，建议先缩到一个你本周就能联系到的小人群。",
            mvp: "你已经有了尝试的想法，如果把验证拆成“这周找谁、问什么”，推进会顺很多。",
            team: "团队已有部分相关积累，后续可以留意补齐最缺的一块执行能力。",
            growth: "这个方向长期有想象力，先把第一批种子用户服务好，路会越走越清。",
          },
          overallSummary:
            "能想到这个方向已经是很不错的起点，只是现在还偏概念。建议先别急着把产品做全，这周先挑一小群目标同学聊完需求，你的判断会立刻清晰很多。",
          strengths: ["选题贴近校园观察，有继续深挖的价值"],
          risks: ["验证动作还不够具体，容易停在讨论阶段", "起步人群偏泛，建议先收窄"],
          sectorLabel: "教育",
        },
        low: {
          dimensionScores: {
            problem: 3,
            wedge: 3,
            mvp: 2,
            team: 3,
            growth: 4,
          },
          dimensionRationales: {
            problem: "目前的描述还偏个人直觉，需要通过真实访谈确认别人是不是也同样困扰。",
            wedge: "第一批用户还比较模糊，先试着写下 5 个你身边可能遇到这问题的人。",
            mvp: "目前还没有可落地的本周验证动作，先从一次简单的聊天或表单测试开始就好。",
            team: "现有背景和项目要求之间还有距离，可以先从小范围试错中边做边补。",
            growth: "盈利和扩展路径还待验证，先把第一个小需求跑通再看放大空间。",
          },
          overallSummary:
            "有创业好奇心是很好的开始，只是现在还缺一手证据支撑，先别急着投入大量时间做产品。这周先回到问题本身，找 5 位同学聊聊他们真实的做法，会帮你少走很多弯路。",
          strengths: ["有个人兴趣和主动探索的意愿"],
          risks: ["真实需求证据还不足", "缺少具体的本周起步验证动作"],
          sectorLabel: "泛工具",
        },
      };

  const systemPrompt = [
    styleInstruction,
    "你在做学生创业自检的 AI 专家评分层。",
    "任务要求：",
    "1. 评分只针对项目本身与输入证据，不受说话风格影响。",
    "2. 五个维度都要打 1-10 分，1-3 表示基础极弱，4-6 表示方向存在明显缺口，7-8 表示有验证基础，9-10 仅给证据极强的项目。",
    "3. 输出必须是 JSON 对象，字段结构严格对齐示例。",
    "4. `dimensionRationales` 和 `overallSummary` 必须鲜明体现当前模式风格，并具体指出输入中的证据与缺口，避免套话。",
    "5. `sectorLabel` 用 2-8 个汉字概括赛道。",
  ].join("\n");

  const userPrompt = [
    "评分锚点示例（优）:",
    JSON.stringify(anchorExamples.high),
    "评分锚点示例（中）:",
    JSON.stringify(anchorExamples.mid),
    "评分锚点示例（差）:",
    JSON.stringify(anchorExamples.low),
    "必须输出的 JSON 结构示例：",
    JSON.stringify(REASONING_SCHEMA_EXAMPLE),
    "当前项目输入：",
    JSON.stringify(snapshot, null, 2),
  ].join("\n\n");

  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];
}

function normalizeReasoningResult(parsed, snapshot) {
  const source = parsed && typeof parsed === "object" ? parsed : {};
  const scores =
    source.dimensionScores && typeof source.dimensionScores === "object"
      ? source.dimensionScores
      : {};
  const rationales =
    source.dimensionRationales && typeof source.dimensionRationales === "object"
      ? source.dimensionRationales
      : {};

  const dimensionScores = DIMENSIONS.reduce(function (acc, dim) {
    acc[dim.key] = clampScore(scores[dim.key]);
    return acc;
  }, {});

  const dimensionRationales = DIMENSIONS.reduce(function (acc, dim) {
    acc[dim.key] = normalizeFreeText(rationales[dim.key]);
    return acc;
  }, {});

  return {
    dimensionScores: dimensionScores,
    dimensionRationales: dimensionRationales,
    overallSummary: normalizeFreeText(source.overallSummary),
    strengths: Array.isArray(source.strengths)
      ? source.strengths.map(normalizeFreeText).filter(Boolean).slice(0, 3)
      : [],
    risks: Array.isArray(source.risks)
      ? source.risks.map(normalizeFreeText).filter(Boolean).slice(0, 3)
      : [],
    sectorLabel: normalizeFreeText(source.sectorLabel) || inferSectorLabel(snapshot),
  };
}

function combineDimensionScores(heuristicScores, reasoningScores) {
  return DIMENSIONS.reduce(function (acc, dim) {
    acc[dim.key] = clampScore(
      heuristicScores[dim.key] * 0.4 + reasoningScores[dim.key] * 0.6,
    );
    return acc;
  }, {});
}

function getTotalScore(scores) {
  return DIMENSIONS.reduce(function (sum, dim) {
    return sum + clampScore(scores[dim.key]);
  }, 0);
}

function getTier(totalScore) {
  if (totalScore >= 40) {
    return "独角兽预备";
  }
  if (totalScore >= 30) {
    return "潜力股";
  }
  if (totalScore >= 20) {
    return "拉面盈利级";
  }
  return "回炉重造";
}

function canonicalizeSnapshot(snapshot) {
  return [
    snapshot.product,
    snapshot.audience,
    snapshot.model,
    snapshot.stage,
    snapshot.team,
    snapshot.validationPlan,
  ]
    .join("\n")
    .toLowerCase();
}

function tokenize(text) {
  return Array.from(new Set(text.split(/[^a-z0-9\u4e00-\u9fa5]+/i).filter(Boolean)));
}

function calculateInputSimilarity(currentSnapshot, previousSnapshot) {
  const currentTokens = tokenize(canonicalizeSnapshot(currentSnapshot));
  const previousTokens = tokenize(canonicalizeSnapshot(previousSnapshot));

  if (!currentTokens.length && !previousTokens.length) {
    return 1;
  }

  const previousSet = new Set(previousTokens);
  let overlap = 0;

  currentTokens.forEach(function (token) {
    if (previousSet.has(token)) {
      overlap++;
    }
  });

  return (2 * overlap) / (currentTokens.length + previousTokens.length);
}

function isExactSnapshotMatch(currentSnapshot, previousSnapshot) {
  return canonicalizeSnapshot(currentSnapshot) === canonicalizeSnapshot(previousSnapshot);
}

function alignReasoningScoresToFinal(heuristicScores, reasoningScores, targetFinalScores) {
  return DIMENSIONS.reduce(function (acc, dim) {
    const heuristicScore = clampScore(heuristicScores[dim.key]);
    const reasoningScore = clampScore(reasoningScores[dim.key]);
    const targetFinalScore = clampScore(targetFinalScores[dim.key]);

    let bestScore = reasoningScore;
    let bestDistance = Infinity;

    for (let candidate = 1; candidate <= 10; candidate++) {
      const combined = clampScore(heuristicScore * 0.4 + candidate * 0.6);
      if (combined !== targetFinalScore) {
        continue;
      }

      const distance = Math.abs(candidate - reasoningScore);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestScore = candidate;
      }
    }

    acc[dim.key] = bestScore;
    return acc;
  }, {});
}

async function maybeRecalibrateWithHistory(options) {
  const latestHistory = options.latestHistory;
  if (!latestHistory || !latestHistory.outputSnapshot) {
    return {
      recalibrated: false,
      reusedPreviousScores: false,
      inputSimilarity: 0,
      comparedVersionId: null,
      reasoning: options.reasoning,
      finalDimensionScores: options.finalDimensionScores,
    };
  }

  const previousInput = buildInputSnapshot(latestHistory.inputSnapshot);
  const similarity = calculateInputSimilarity(options.snapshot, previousInput);
  const exactMatch = isExactSnapshotMatch(options.snapshot, previousInput);
  const previousScores =
    latestHistory.outputSnapshot.finalDimensionScores ||
    latestHistory.outputSnapshot.scoring ||
    null;

  const previousHeuristic = latestHistory.outputSnapshot.heuristicLayer;
  const previousRules = previousHeuristic && Array.isArray(previousHeuristic.triggeredRules)
    ? previousHeuristic.triggeredRules
    : [];
  const currentEvidenceFlags = {
    interviews: hasUserInterviewEvidence(previousInput),
    mvp: hasMvpEvidence(previousInput),
  };
  // Do not let exact reuse or near-match recalibration preserve obsolete evidence bonuses.
  const compatibleEvidence = Object.keys(currentEvidenceFlags).every(function (key) {
    const rule = previousRules.find(function (item) { return item && item.key === key; });
    return rule && typeof rule.hit === "boolean" && rule.hit === currentEvidenceFlags[key];
  });

  if (!previousScores || !compatibleEvidence) {
    return {
      recalibrated: false,
      reusedPreviousScores: false,
      inputSimilarity: similarity,
      comparedVersionId: latestHistory.versionId,
      reasoning: options.reasoning,
      finalDimensionScores: options.finalDimensionScores,
    };
  }

  if (exactMatch) {
    return {
      recalibrated: false,
      reusedPreviousScores: true,
      inputSimilarity: similarity,
      comparedVersionId: latestHistory.versionId,
      reasoning: Object.assign({}, options.reasoning, {
        dimensionScores: alignReasoningScoresToFinal(
          options.heuristicScores,
          options.reasoning.dimensionScores,
          previousScores,
        ),
      }),
      finalDimensionScores: previousScores,
    };
  }

  const previousTotal = getTotalScore(previousScores);
  const currentTotal = getTotalScore(options.finalDimensionScores);

  if (similarity < 0.88 || Math.abs(previousTotal - currentTotal) <= 5) {
    return {
      recalibrated: false,
      reusedPreviousScores: false,
      inputSimilarity: similarity,
      comparedVersionId: latestHistory.versionId,
      reasoning: options.reasoning,
      finalDimensionScores: options.finalDimensionScores,
    };
  }

  if (options.deadlineAt - Date.now() < MIN_RECALIBRATION_BUDGET_MS) {
    return {
      recalibrated: false,
      reusedPreviousScores: false,
      inputSimilarity: similarity,
      comparedVersionId: latestHistory.versionId,
      reasoning: options.reasoning,
      finalDimensionScores: options.finalDimensionScores,
    };
  }

  const recalibrationMessages = [
    {
      role: "system",
      content:
        "你在做同一项目的评分稳定性复核。若输入改动极小，分数不应跳变。请输出与之前相同 JSON 结构，必要时微调，但不能无依据大幅波动。",
    },
    {
      role: "user",
      content: JSON.stringify(
        {
          currentInput: options.snapshot,
          previousInput: previousInput,
          previousFinalScores: previousScores,
          currentInitialReasoning: options.reasoning,
        },
        null,
        2,
      ),
    },
  ];

  const recalibrated = await callStructuredGLM({
    deadlineAt: options.deadlineAt,
    messages: recalibrationMessages,
    temperature: 0.1,
  });
  const recalibratedReasoning = normalizeReasoningResult(
    recalibrated.parsed,
    options.snapshot,
  );

  return {
    recalibrated: true,
    reusedPreviousScores: false,
    inputSimilarity: similarity,
    comparedVersionId: latestHistory.versionId,
    reasoning: recalibratedReasoning,
    finalDimensionScores: combineDimensionScores(
      options.heuristicScores,
      recalibratedReasoning.dimensionScores,
    ),
  };
}

function buildActions(finalDimensionScores, sectorLabel, snapshot) {
  const labels = {
    industry: sectorLabel || inferSectorLabel(snapshot),
    audience: snapshot.audience || "目标用户",
    product: snapshot.product || "当前方案",
  };

  return DIMENSIONS.map(function (dim) {
    const actionId = selectActionIdForDimension(dim.key, snapshot);
    return {
      key: dim.key,
      score: finalDimensionScores[dim.key],
      template: ACTIONS_BY_ID[actionId],
      label: dim.label,
    };
  })
    .filter(function (item) {
      return item.score < 6 && item.template;
    })
    .sort(function (a, b) {
      return a.score - b.score;
    })
    .slice(0, 3)
    .map(function (item, index) {
      return {
        actionId: item.template.actionId,
        toolId: TOOL_ID_STUDENT_STARTUP_SELF_CHECK,
        status: "待办",
        customNote: "",
        title: fillActionTemplate(item.template.title, labels),
        brief: fillActionTemplate(item.template.brief, labels),
        dimension: item.key,
        priority: index + 1,
        libraryVersion: ACTION_LIBRARY_VERSION,
      };
    });
}

function buildManualChecklist(snapshot, heuristicLayer) {
  const sectorLabel = inferSectorLabel(snapshot);
  const checklist = [];

  if (!hasUserInterviewEvidence(snapshot)) {
    checklist.push({
      title: "先补 5-10 个真实用户访谈",
      brief:
        "现在最缺的不是继续想功能，而是补到第一手证据。优先找真正会遇到这个问题的人，确认他们现在怎么解决、为什么现有方案不够好。",
    });
  }

  if (!isSpecificEnough(snapshot.audience) || !isSpecificEnough(snapshot.model)) {
    checklist.push({
      title: "把第一批用户和收费方式写具体",
      brief:
        "不要只写“大学生”或“以后再收费”。先写清楚第一批最容易触达的用户是谁，以及你准备先用什么方式验证他们愿不愿意留下联系方式或付费。",
    });
  }

  if (!hasTimeBoundPlan(snapshot)) {
    checklist.push({
      title: "写一份 7 天内能执行的验证计划",
      brief:
        "把本周要做的动作、样本数量和判断标准写出来，例如访谈多少人、上线什么最小页面、看到什么信号算继续做。",
    });
  }

  if (!hasMvpEvidence(snapshot)) {
    checklist.push({
      title: "做一个最小验证载体",
      brief:
        "不一定要完整产品。对 " +
        sectorLabel +
        " 这个方向，先用表单、落地页、Demo 或手动服务把关键假设跑起来。",
    });
  }

  if (!scoreTeamMatch(snapshot) || !snapshot.team) {
    checklist.push({
      title: "梳理当前团队缺口",
      brief:
        "把现有能力、缺失能力和下一位关键合作者画像列出来，避免项目推进到一半才发现核心环节没人能做。",
      });
  }

  if (!checklist.length) {
    checklist.push(
      {
        title: "把最大风险改成可验证问题",
        brief:
          "不要继续抽象讨论，直接把当前最不确定的一点改写成一句可验证假设，并给出本周验证动作。",
      },
      {
        title: "优先验证真实使用意愿",
        brief:
          "先拿到用户愿意停下来、愿意留下联系方式或愿意继续试用的信号，再考虑把方案做大。",
      },
      {
        title: "记录本轮输入和结果差异",
        brief:
          "把这次改了什么、分数为什么变化、下次准备补什么证据写下来，避免反复凭感觉迭代。",
      },
    );
  }

  return checklist.slice(0, 3);
}

function buildAnalysisMarkdown(result) {
  const rationaleLines = DIMENSIONS.map(function (dim) {
    return (
      "### " +
      dim.label +
      "\n" +
      (result.reasoningLayer.dimensionRationales[dim.key] ||
        "当前输入不足以支撑更高判断。")
    );
  }).join("\n\n");

  const strengths = result.reasoningLayer.strengths.length
    ? result.reasoningLayer.strengths.map(function (item) {
        return "- " + item;
      }).join("\n")
    : "- 暂无明显强信号，先把问题验证做扎实。";

  const risks = result.reasoningLayer.risks.length
    ? result.reasoningLayer.risks.map(function (item) {
        return "- " + item;
      }).join("\n")
    : "- 当前最大的风险是证据不足。";

  const nextActions = result.actions.length
    ? result.actions
        .map(function (action) {
          return (
            action.priority +
            ". **" +
            action.title +
            "**： " +
            action.brief
          );
        })
        .join("\n")
    : "1. 继续积累一手验证证据，把目前最高分的维度做成更强的正反馈。";

  const manualChecklist = Array.isArray(result.manualChecklist) && result.manualChecklist.length
    ? result.manualChecklist
        .map(function (item, index) {
          return index + 1 + ". **" + item.title + "**： " + item.brief;
        })
        .join("\n")
    : "";

  const degradationNote =
    result.gracefulDegradation &&
    result.gracefulDegradation.stage === "compact_advice"
      ? "## 当前模式\n这次主模型响应较慢，系统已自动切到快速模型，为你先生成了一份精简建议。内容可用于继续推进，但仍建议你后续再看一次完整版判断。\n"
      : result.gracefulDegradation &&
          result.gracefulDegradation.stage === "manual_checklist"
        ? "## 当前模式\n这次 AI 完整分析没有成功返回，系统先给你一份手动评估清单。内容已保存，不会丢失，你可以先按下面的动作继续推进。\n"
        : "";

  return [
    degradationNote,
    "## 整体评价",
    result.reasoningLayer.overallSummary || "这个方向还需要更多一手验证，先别急着自我说服。",
    "",
    "## 五维解释",
    rationaleLines,
    "",
    "## 当前最强信号",
    strengths,
    "",
    "## 当前最大风险",
    risks,
    "",
    "## 本周优先动作",
    nextActions,
    manualChecklist ? "\n## 手动评估清单\n" + manualChecklist : "",
  ].join("\n");
}

function buildOutputSnapshot(result) {
  return {
    generatedAt: nowIso(),
    totalScore: result.totalScore,
    tier: result.tier,
    finalDimensionScores: result.finalDimensionScores,
    heuristicLayer: result.heuristicLayer,
    reasoningLayer: result.reasoningLayer,
    actions: result.actions,
    actionLibraryVersion: ACTION_LIBRARY_VERSION,
    manualChecklist: result.manualChecklist || [],
    gracefulDegradation: result.gracefulDegradation || null,
    analysisMarkdown: result.analysisMarkdown,
    consistencyCheck: result.consistencyCheck,
  };
}

function buildFallbackResult(snapshot, heuristicLayer, latestHistory) {
  const finalDimensionScores = heuristicLayer.dimensionScores;
  const totalScore = getTotalScore(finalDimensionScores);
  const sectorLabel = inferSectorLabel(snapshot);
  const actions = buildActions(finalDimensionScores, sectorLabel, snapshot);
  const manualChecklist = buildManualChecklist(snapshot, heuristicLayer);
  const reasoningLayer = {
    dimensionScores: finalDimensionScores,
    dimensionRationales: DIMENSIONS.reduce(function (acc, dim) {
      acc[dim.key] = "AI 评分暂时不可用，先按规则层给出保守判断。";
      return acc;
    }, {}),
    overallSummary:
      "AI 专家评分暂时不可用，这次结果按确定性规则层生成。它适合拿来做本周行动清单，不建议当成最终结论。",
    strengths: heuristicLayer.triggeredRules
      .filter(function (rule) {
        return rule.hit;
      })
      .map(function (rule) {
        return rule.label;
      }),
    risks: heuristicLayer.triggeredRules
      .filter(function (rule) {
        return !rule.hit;
      })
      .map(function (rule) {
        return "缺少：" + rule.label;
      }),
    sectorLabel: sectorLabel,
  };

  const result = {
    totalScore: totalScore,
    tier: getTier(totalScore),
    finalDimensionScores: finalDimensionScores,
    heuristicLayer: heuristicLayer,
    reasoningLayer: reasoningLayer,
    actions: actions,
    manualChecklist: manualChecklist,
    gracefulDegradation: {
      stage: "manual_checklist",
      autoRetried: true,
      usedFallbackModel: false,
    },
    analysisMarkdown: "",
    consistencyCheck: {
      recalibrated: false,
      comparedVersionId: latestHistory ? latestHistory.versionId : null,
      inputSimilarity: 0,
      fallback: true,
      reusedPreviousScores: false,
    },
  };

  result.analysisMarkdown = buildAnalysisMarkdown(result);
  return result;
}

async function scoreStudentStartupSelfCheck(payload) {
  const deadlineAt = Date.now() + SCORING_DEADLINE_MS;
  const workspace = buildToolWorkspace(
    Object.assign({}, payload, {
      toolId: TOOL_ID_STUDENT_STARTUP_SELF_CHECK,
    }),
  );
  const latestHistory = getLatestHistory(workspace.toolHistory);
  const snapshot = buildInputSnapshot(workspace.toolState.draftData);
  const heuristicLayer = buildHeuristicLayer(snapshot);

  if (!snapshot.product || snapshot.product.length < 20) {
    throw new Error("产品描述至少需要 20 个字");
  }

  let result;
  try {
    const reasoningResponse = await callStructuredGLM({
      deadlineAt: deadlineAt,
      messages: buildReasoningMessages(snapshot, snapshot.mode),
      temperature: 0.2,
    });

    let reasoningLayer = normalizeReasoningResult(reasoningResponse.parsed, snapshot);
    let finalDimensionScores = combineDimensionScores(
      heuristicLayer.dimensionScores,
      reasoningLayer.dimensionScores,
    );

    const recalibration = await maybeRecalibrateWithHistory({
      deadlineAt: deadlineAt,
      latestHistory: latestHistory,
      snapshot: snapshot,
      heuristicScores: heuristicLayer.dimensionScores,
      finalDimensionScores: finalDimensionScores,
      reasoning: reasoningLayer,
    });

    if (recalibration.recalibrated || recalibration.reusedPreviousScores) {
      reasoningLayer = recalibration.reasoning;
      finalDimensionScores = recalibration.finalDimensionScores;
    }

    const totalScore = getTotalScore(finalDimensionScores);
    const sectorLabel = reasoningLayer.sectorLabel || inferSectorLabel(snapshot);
    const actions = buildActions(finalDimensionScores, sectorLabel, snapshot);

    result = {
      totalScore: totalScore,
      tier: getTier(totalScore),
      finalDimensionScores: finalDimensionScores,
      heuristicLayer: heuristicLayer,
      reasoningLayer: reasoningLayer,
      actions: actions,
      manualChecklist: [],
      gracefulDegradation: {
        stage: reasoningResponse.usedFallbackModel ? "compact_advice" : "full_analysis",
        autoRetried: Boolean(reasoningResponse.retriedPrimary),
        usedFallbackModel: Boolean(reasoningResponse.usedFallbackModel),
      },
      consistencyCheck: {
        recalibrated: recalibration.recalibrated,
        reusedPreviousScores: recalibration.reusedPreviousScores,
        comparedVersionId: recalibration.comparedVersionId,
        inputSimilarity: recalibration.inputSimilarity,
        fallback: false,
      },
    };
    result.analysisMarkdown = buildAnalysisMarkdown(result);
  } catch (err) {
    result = buildFallbackResult(snapshot, heuristicLayer, latestHistory);
    result.fallbackReason = err.message;
  }

  const historyEntry = {
    versionId: createId("ver"),
    inputSnapshot: snapshot,
    outputSnapshot: buildOutputSnapshot(result),
    isShared: false,
    createdAt: nowIso(),
  };

  const toolHistory = appendHistory(workspace.toolHistory, historyEntry, 20);

  return {
    ok: true,
    toolId: TOOL_ID_STUDENT_STARTUP_SELF_CHECK,
    userProfile: workspace.userProfile,
    toolState: workspace.toolState,
    toolHistory: toolHistory,
    historyEntry: historyEntry,
    scoring: result,
    outputSnapshot: historyEntry.outputSnapshot,
  };
}

module.exports = {
  ACTION_LIBRARY,
  ACTION_LIBRARY_VERSION,
  DIMENSIONS,
  TOOL_ID_STUDENT_STARTUP_SELF_CHECK,
  buildActions,
  buildHeuristicLayer,
  buildInputSnapshot,
  buildManualChecklist,
  buildReasoningMessages,
  calculateInputSimilarity,
  combineDimensionScores,
  alignReasoningScoresToFinal,
  getTier,
  getTotalScore,
  inferSectorLabel,
  isExactSnapshotMatch,
  selectActionIdForDimension,
  scoreStudentStartupSelfCheck,
};
