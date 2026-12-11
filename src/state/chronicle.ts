import {
  STARTER_CHARS,
  TONGYONG_TOTAL_COUNT,
  getCharLevel,
  normalizePairKey,
} from "../../shared/tongyong-charset.ts";
import type { LocalSaveState } from "./storage.ts";

export type ChronicleVolumeId = "benji" | "bowu" | "dongjian" | "yiwen";

export interface ChronicleVolumeDef {
  id: ChronicleVolumeId;
  title: string;
  subtitle: string;
}

export const CHRONICLE_VOLUMES: readonly ChronicleVolumeDef[] = [
  { id: "benji", title: "本纪", subtitle: "立世之基" },
  { id: "bowu", title: "博物", subtitle: "格物致知" },
  { id: "dongjian", title: "洞见", subtitle: "积微成著" },
  { id: "yiwen", title: "逸闻", subtitle: "奇遇轶事" },
] as const;

export interface PeriodicElementCell {
  atomicNumber: number;
  char: string;
  symbol: string;
  row: number; // 1..7 main table, 9 lanthanides, 10 actinides
  col: number; // 1..18
  missing?: boolean; // Not in 《通用规范汉字表》(2013)
}

export interface BowuGroupSpec {
  label: string;
  chars: readonly string[];
  accentColors?: readonly string[];
}

export type BowuDetailKind = "seasons" | "colors" | "numbers" | "ganzhi" | "mansions" | "periodic";

export interface ChronicleMilestoneDef {
  id: string;
  volume: ChronicleVolumeId;
  title: string;
  glyph: string;
  description: string;
  unlockHint?: string;
  isSecret?: boolean;
  bowuKind?: BowuDetailKind;
  bowuGroups?: readonly BowuGroupSpec[];
  bowuNote?: string;
}

export interface ChronicleMilestoneStatus {
  def: ChronicleMilestoneDef;
  unlocked: boolean;
  unlockedAt: number | null;
  unread: boolean;
  current: number;
  total: number;
  showProgress: boolean;
}

export const PERIODIC_ELEMENTS: readonly PeriodicElementCell[] = [
  // Period 1
  { atomicNumber: 1, char: "氢", symbol: "H", row: 1, col: 1 },
  { atomicNumber: 2, char: "氦", symbol: "He", row: 1, col: 18 },
  // Period 2
  { atomicNumber: 3, char: "锂", symbol: "Li", row: 2, col: 1 },
  { atomicNumber: 4, char: "铍", symbol: "Be", row: 2, col: 2 },
  { atomicNumber: 5, char: "硼", symbol: "B", row: 2, col: 13 },
  { atomicNumber: 6, char: "碳", symbol: "C", row: 2, col: 14 },
  { atomicNumber: 7, char: "氮", symbol: "N", row: 2, col: 15 },
  { atomicNumber: 8, char: "氧", symbol: "O", row: 2, col: 16 },
  { atomicNumber: 9, char: "氟", symbol: "F", row: 2, col: 17 },
  { atomicNumber: 10, char: "氖", symbol: "Ne", row: 2, col: 18 },
  // Period 3
  { atomicNumber: 11, char: "钠", symbol: "Na", row: 3, col: 1 },
  { atomicNumber: 12, char: "镁", symbol: "Mg", row: 3, col: 2 },
  { atomicNumber: 13, char: "铝", symbol: "Al", row: 3, col: 13 },
  { atomicNumber: 14, char: "硅", symbol: "Si", row: 3, col: 14 },
  { atomicNumber: 15, char: "磷", symbol: "P", row: 3, col: 15 },
  { atomicNumber: 16, char: "硫", symbol: "S", row: 3, col: 16 },
  { atomicNumber: 17, char: "氯", symbol: "Cl", row: 3, col: 17 },
  { atomicNumber: 18, char: "氩", symbol: "Ar", row: 3, col: 18 },
  // Period 4
  { atomicNumber: 19, char: "钾", symbol: "K", row: 4, col: 1 },
  { atomicNumber: 20, char: "钙", symbol: "Ca", row: 4, col: 2 },
  { atomicNumber: 21, char: "钪", symbol: "Sc", row: 4, col: 3 },
  { atomicNumber: 22, char: "钛", symbol: "Ti", row: 4, col: 4 },
  { atomicNumber: 23, char: "钒", symbol: "V", row: 4, col: 5 },
  { atomicNumber: 24, char: "铬", symbol: "Cr", row: 4, col: 6 },
  { atomicNumber: 25, char: "锰", symbol: "Mn", row: 4, col: 7 },
  { atomicNumber: 26, char: "铁", symbol: "Fe", row: 4, col: 8 },
  { atomicNumber: 27, char: "钴", symbol: "Co", row: 4, col: 9 },
  { atomicNumber: 28, char: "镍", symbol: "Ni", row: 4, col: 10 },
  { atomicNumber: 29, char: "铜", symbol: "Cu", row: 4, col: 11 },
  { atomicNumber: 30, char: "锌", symbol: "Zn", row: 4, col: 12 },
  { atomicNumber: 31, char: "镓", symbol: "Ga", row: 4, col: 13 },
  { atomicNumber: 32, char: "锗", symbol: "Ge", row: 4, col: 14 },
  { atomicNumber: 33, char: "砷", symbol: "As", row: 4, col: 15 },
  { atomicNumber: 34, char: "硒", symbol: "Se", row: 4, col: 16 },
  { atomicNumber: 35, char: "溴", symbol: "Br", row: 4, col: 17 },
  { atomicNumber: 36, char: "氪", symbol: "Kr", row: 4, col: 18 },
  // Period 5
  { atomicNumber: 37, char: "铷", symbol: "Rb", row: 5, col: 1 },
  { atomicNumber: 38, char: "锶", symbol: "Sr", row: 5, col: 2 },
  { atomicNumber: 39, char: "钇", symbol: "Y", row: 5, col: 3 },
  { atomicNumber: 40, char: "锆", symbol: "Zr", row: 5, col: 4 },
  { atomicNumber: 41, char: "铌", symbol: "Nb", row: 5, col: 5 },
  { atomicNumber: 42, char: "钼", symbol: "Mo", row: 5, col: 6 },
  { atomicNumber: 43, char: "锝", symbol: "Tc", row: 5, col: 7 },
  { atomicNumber: 44, char: "钌", symbol: "Ru", row: 5, col: 8 },
  { atomicNumber: 45, char: "铑", symbol: "Rh", row: 5, col: 9 },
  { atomicNumber: 46, char: "钯", symbol: "Pd", row: 5, col: 10 },
  { atomicNumber: 47, char: "银", symbol: "Ag", row: 5, col: 11 },
  { atomicNumber: 48, char: "镉", symbol: "Cd", row: 5, col: 12 },
  { atomicNumber: 49, char: "铟", symbol: "In", row: 5, col: 13 },
  { atomicNumber: 50, char: "锡", symbol: "Sn", row: 5, col: 14 },
  { atomicNumber: 51, char: "锑", symbol: "Sb", row: 5, col: 15 },
  { atomicNumber: 52, char: "碲", symbol: "Te", row: 5, col: 16 },
  { atomicNumber: 53, char: "碘", symbol: "I", row: 5, col: 17 },
  { atomicNumber: 54, char: "氙", symbol: "Xe", row: 5, col: 18 },
  // Period 6 (57-71 placed in Lanthanide row 9, cols 4-18)
  { atomicNumber: 55, char: "铯", symbol: "Cs", row: 6, col: 1 },
  { atomicNumber: 56, char: "钡", symbol: "Ba", row: 6, col: 2 },
  { atomicNumber: 57, char: "镧", symbol: "La", row: 9, col: 4 },
  { atomicNumber: 58, char: "铈", symbol: "Ce", row: 9, col: 5 },
  { atomicNumber: 59, char: "镨", symbol: "Pr", row: 9, col: 6 },
  { atomicNumber: 60, char: "钕", symbol: "Nd", row: 9, col: 7 },
  { atomicNumber: 61, char: "钷", symbol: "Pm", row: 9, col: 8 },
  { atomicNumber: 62, char: "钐", symbol: "Sm", row: 9, col: 9 },
  { atomicNumber: 63, char: "铕", symbol: "Eu", row: 9, col: 10 },
  { atomicNumber: 64, char: "钆", symbol: "Gd", row: 9, col: 11 },
  { atomicNumber: 65, char: "铽", symbol: "Tb", row: 9, col: 12 },
  { atomicNumber: 66, char: "镝", symbol: "Dy", row: 9, col: 13 },
  { atomicNumber: 67, char: "钬", symbol: "Ho", row: 9, col: 14 },
  { atomicNumber: 68, char: "铒", symbol: "Er", row: 9, col: 15 },
  { atomicNumber: 69, char: "铥", symbol: "Tm", row: 9, col: 16 },
  { atomicNumber: 70, char: "镱", symbol: "Yb", row: 9, col: 17 },
  { atomicNumber: 71, char: "镥", symbol: "Lu", row: 9, col: 18 },
  { atomicNumber: 72, char: "铪", symbol: "Hf", row: 6, col: 4 },
  { atomicNumber: 73, char: "钽", symbol: "Ta", row: 6, col: 5 },
  { atomicNumber: 74, char: "钨", symbol: "W", row: 6, col: 6 },
  { atomicNumber: 75, char: "铼", symbol: "Re", row: 6, col: 7 },
  { atomicNumber: 76, char: "锇", symbol: "Os", row: 6, col: 8 },
  { atomicNumber: 77, char: "铱", symbol: "Ir", row: 6, col: 9 },
  { atomicNumber: 78, char: "铂", symbol: "Pt", row: 6, col: 10 },
  { atomicNumber: 79, char: "金", symbol: "Au", row: 6, col: 11 },
  { atomicNumber: 80, char: "汞", symbol: "Hg", row: 6, col: 12 },
  { atomicNumber: 81, char: "铊", symbol: "Tl", row: 6, col: 13 },
  { atomicNumber: 82, char: "铅", symbol: "Pb", row: 6, col: 14 },
  { atomicNumber: 83, char: "铋", symbol: "Bi", row: 6, col: 15 },
  { atomicNumber: 84, char: "钋", symbol: "Po", row: 6, col: 16 },
  { atomicNumber: 85, char: "砹", symbol: "At", row: 6, col: 17 },
  { atomicNumber: 86, char: "氡", symbol: "Rn", row: 6, col: 18 },
  // Period 7 (89-103 placed in Actinide row 10, cols 4-18)
  { atomicNumber: 87, char: "钫", symbol: "Fr", row: 7, col: 1 },
  { atomicNumber: 88, char: "镭", symbol: "Ra", row: 7, col: 2 },
  { atomicNumber: 89, char: "锕", symbol: "Ac", row: 10, col: 4 },
  { atomicNumber: 90, char: "钍", symbol: "Th", row: 10, col: 5 },
  { atomicNumber: 91, char: "镤", symbol: "Pa", row: 10, col: 6 },
  { atomicNumber: 92, char: "铀", symbol: "U", row: 10, col: 7 },
  { atomicNumber: 93, char: "镎", symbol: "Np", row: 10, col: 8 },
  { atomicNumber: 94, char: "钚", symbol: "Pu", row: 10, col: 9 },
  { atomicNumber: 95, char: "镅", symbol: "Am", row: 10, col: 10 },
  { atomicNumber: 96, char: "锔", symbol: "Cm", row: 10, col: 11 },
  { atomicNumber: 97, char: "锫", symbol: "Bk", row: 10, col: 12 },
  { atomicNumber: 98, char: "锎", symbol: "Cf", row: 10, col: 13 },
  { atomicNumber: 99, char: "锿", symbol: "Es", row: 10, col: 14 },
  { atomicNumber: 100, char: "镄", symbol: "Fm", row: 10, col: 15 },
  { atomicNumber: 101, char: "钔", symbol: "Md", row: 10, col: 16 },
  { atomicNumber: 102, char: "锘", symbol: "No", row: 10, col: 17 },
  { atomicNumber: 103, char: "铹", symbol: "Lr", row: 10, col: 18 },
  { atomicNumber: 104, char: "𬬻", symbol: "Rf", row: 7, col: 4 },
  { atomicNumber: 105, char: "𬭊", symbol: "Db", row: 7, col: 5 },
  { atomicNumber: 106, char: "𬭳", symbol: "Sg", row: 7, col: 6 },
  { atomicNumber: 107, char: "𬭛", symbol: "Bh", row: 7, col: 7 },
  { atomicNumber: 108, char: "𬭶", symbol: "Hs", row: 7, col: 8 },
  { atomicNumber: 109, char: "鿏", symbol: "Mt", row: 7, col: 9 },
  { atomicNumber: 110, char: "𫟼", symbol: "Ds", row: 7, col: 10 },
  { atomicNumber: 111, char: "𬬭", symbol: "Rg", row: 7, col: 11 },
  { atomicNumber: 112, char: "鿔", symbol: "Cn", row: 7, col: 12, missing: true },
  { atomicNumber: 113, char: "鿭", symbol: "Nh", row: 7, col: 13, missing: true },
  { atomicNumber: 114, char: "𫓧", symbol: "Fl", row: 7, col: 14 },
  { atomicNumber: 115, char: "镆", symbol: "Mc", row: 7, col: 15 },
  { atomicNumber: 116, char: "𫟷", symbol: "Lv", row: 7, col: 16, missing: true },
  { atomicNumber: 117, char: "鿬", symbol: "Ts", row: 7, col: 17, missing: true },
  { atomicNumber: 118, char: "鿫", symbol: "Og", row: 7, col: 18, missing: true },
] as const;

export const TONGYONG_ELEMENT_CHARS: readonly string[] = PERIODIC_ELEMENTS.filter(
  (el) => !el.missing
).map((el) => el.char);

const SEASONS_CHARS = ["春", "夏", "秋", "冬"] as const;
const COLORS_CHARS = ["红", "橙", "黄", "绿", "青", "蓝", "紫"] as const;
const COLORS_ACCENTS = [
  "#c0392b",
  "#d97724",
  "#c99b1e",
  "#2f855a",
  "#2b7a78",
  "#2b5ea8",
  "#6b469c",
] as const;
const NUMBERS_UNITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;
const NUMBERS_SCALES = ["十", "百", "千", "万", "亿"] as const;
const NUMBERS_ALL = [...NUMBERS_UNITS, ...NUMBERS_SCALES] as const;
const STEMS_CHARS = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"] as const;
const BRANCHES_CHARS = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"] as const;
const GANZHI_ALL = [...STEMS_CHARS, ...BRANCHES_CHARS] as const;
const MANSIONS_EAST = ["角", "亢", "氐", "房", "心", "尾", "箕"] as const;
const MANSIONS_NORTH = ["斗", "牛", "女", "虚", "危", "室", "壁"] as const;
const MANSIONS_WEST = ["奎", "娄", "胃", "昴", "毕", "觜", "参"] as const;
const MANSIONS_SOUTH = ["井", "鬼", "柳", "星", "张", "翼", "轸"] as const;
const MANSIONS_ALL = [
  ...MANSIONS_EAST,
  ...MANSIONS_NORTH,
  ...MANSIONS_WEST,
  ...MANSIONS_SOUTH,
] as const;

const RIDDLE_RECIPES = [
  { a: "黄", b: "绢", result: "绝" },
  { a: "幼", b: "妇", result: "妙" },
  { a: "外", b: "孙", result: "好" },
  { a: "齑", b: "臼", result: "辞" },
] as const;

const CREATOR_CHARS = ["仓", "颉", "沮", "诵"] as const;

export const CHRONICLE_MILESTONES: readonly ChronicleMilestoneDef[] = [
  // 本纪 (6)
  {
    id: "benji_home",
    volume: "benji",
    title: "起居",
    glyph: "家",
    description: "解锁「家」字",
  },
  {
    id: "benji_human",
    volume: "benji",
    title: "立身",
    glyph: "人",
    description: "解锁「人」字",
  },
  {
    id: "benji_wen",
    volume: "benji",
    title: "载道",
    glyph: "文",
    description: "解锁「文」字",
  },
  {
    id: "benji_de",
    volume: "benji",
    title: "通言",
    glyph: "的",
    description: "解锁「的」字",
  },
  {
    id: "benji_first",
    volume: "benji",
    title: "太初",
    glyph: "一",
    description: "解锁通规第一字",
  },
  {
    id: "benji_last",
    volume: "benji",
    title: "结末",
    glyph: "蠼",
    description: "解锁通规最末一字",
  },

  // 博物 (6)
  {
    id: "bowu_seasons",
    volume: "bowu",
    title: "四时",
    glyph: "季",
    description: "集齐春夏秋冬",
    bowuKind: "seasons",
    bowuGroups: [{ label: "四时节序", chars: SEASONS_CHARS }],
  },
  {
    id: "bowu_colors",
    volume: "bowu",
    title: "七色",
    glyph: "彩",
    description: "集齐红橙黄绿青蓝紫",
    bowuKind: "colors",
    bowuGroups: [{ label: "七彩光谱", chars: COLORS_CHARS, accentColors: COLORS_ACCENTS }],
  },
  {
    id: "bowu_numbers",
    volume: "bowu",
    title: "数字",
    glyph: "计",
    description: "集齐零至十与百千万亿",
    bowuKind: "numbers",
    bowuGroups: [
      { label: "个位", chars: NUMBERS_UNITS },
      { label: "进位", chars: NUMBERS_SCALES },
    ],
  },
  {
    id: "bowu_ganzhi",
    volume: "bowu",
    title: "干支",
    glyph: "甲",
    description: "集齐十天干与十二地支",
    bowuKind: "ganzhi",
    bowuGroups: [
      { label: "十天干", chars: STEMS_CHARS },
      { label: "十二地支", chars: BRANCHES_CHARS },
    ],
  },
  {
    id: "bowu_mansions",
    volume: "bowu",
    title: "星宿",
    glyph: "辰",
    description: "集齐二十八星宿",
    bowuKind: "mansions",
    bowuGroups: [
      { label: "东方青龙七宿", chars: MANSIONS_EAST },
      { label: "北方玄武七宿", chars: MANSIONS_NORTH },
      { label: "西方白虎七宿", chars: MANSIONS_WEST },
      { label: "南方朱雀七宿", chars: MANSIONS_SOUTH },
    ],
  },
  {
    id: "bowu_elements",
    volume: "bowu",
    title: "万物",
    glyph: "素",
    description: "集齐通规百十三元素",
    bowuKind: "periodic",
    bowuNote: "鿔（112）、鿭（113）、𫟷（116）、鿬（117）、鿫（118）五字不在《通用规范汉字表》内，阙如",
  },

  // 洞见 (4)
  {
    id: "dj_500",
    volume: "dongjian",
    title: "小满",
    glyph: "满",
    description: "累计解锁 500 字",
  },
  {
    id: "dj_l3_400",
    volume: "dongjian",
    title: "索隐",
    glyph: "隐",
    description: "累计解锁 400 个三级字",
  },
  {
    id: "dj_5000",
    volume: "dongjian",
    title: "长行",
    glyph: "行",
    description: "累计解锁 5000 字",
  },
  {
    id: "dj_all",
    volume: "dongjian",
    title: "大成",
    glyph: "成",
    description: "解锁全部 8105 个通规字",
  },

  // 逸闻 (6)
  {
    id: "yw_neutralize",
    volume: "yiwen",
    title: "中和",
    glyph: "盐",
    description: "「其实还有水。」",
    unlockHint: "以「酸」与「碱」合成「盐」",
    isSecret: true,
  },
  {
    id: "yw_riddle",
    volume: "yiwen",
    title: "辨谜",
    glyph: "辞",
    description: "「乃觉三十里。」",
    unlockHint: "集齐「黄+绢→绝」「幼+妇→妙」「外+孙→好」「齑+臼→辞」四则配方",
    isSecret: true,
  },
  {
    id: "yw_mishap",
    volume: "yiwen",
    title: "多舛",
    glyph: "舛",
    description: "「不是你的错！」",
    unlockHint: "累计发现 10 组无法合成的组合",
    isSecret: true,
  },
  {
    id: "yw_return",
    volume: "yiwen",
    title: "归真",
    glyph: "真",
    description: "「又见面了吗？」",
    unlockHint: "通过合成重新得到任意一个五行本元字",
    isSecret: true,
  },
  {
    id: "yw_us",
    volume: "yiwen",
    title: "你我",
    glyph: "诵",
    description: "「我，与我们。」",
    unlockHint: "集齐「仓」「颉」「沮」「诵」四字",
    isSecret: true,
  },
  {
    id: "yw_hello",
    volume: "yiwen",
    title: "问好",
    glyph: "嗨",
    description: "「？？？？？？」",
    unlockHint: "以「复」与「令」合成「嗨」",
    isSecret: true,
  },
] as const;

export const CHRONICLE_BY_ID: ReadonlyMap<string, ChronicleMilestoneDef> = new Map(
  CHRONICLE_MILESTONES.map((m) => [m.id, m])
);

export const CHRONICLE_VOLUME_BY_ID: ReadonlyMap<ChronicleVolumeId, ChronicleVolumeDef> = new Map(
  CHRONICLE_VOLUMES.map((v) => [v.id, v])
);

function hasExactRecipe(state: LocalSaveState, a: string, b: string, expectedResult: string): boolean {
  const { pairKey } = normalizePairKey(a, b);
  return state.recipes[pairKey]?.result === expectedResult;
}

function countCharsInSet(chars: readonly string[], discoveredSet: ReadonlySet<string>): number {
  let count = 0;
  for (const ch of chars) {
    if (discoveredSet.has(ch)) count += 1;
  }
  return count;
}

function evaluateOne(
  def: ChronicleMilestoneDef,
  state: LocalSaveState,
  discoveredSet: ReadonlySet<string>,
  level3Count: number,
  hasRecraftedStarter: boolean
): { met: boolean; current: number; total: number; showProgress: boolean } {
  switch (def.id) {
    case "benji_home":
    case "benji_human":
    case "benji_wen":
    case "benji_de":
    case "benji_first":
    case "benji_last": {
      const has = discoveredSet.has(def.glyph);
      return { met: has, current: has ? 1 : 0, total: 1, showProgress: false };
    }

    case "bowu_seasons": {
      const cur = countCharsInSet(SEASONS_CHARS, discoveredSet);
      return { met: cur >= SEASONS_CHARS.length, current: cur, total: SEASONS_CHARS.length, showProgress: true };
    }
    case "bowu_colors": {
      const cur = countCharsInSet(COLORS_CHARS, discoveredSet);
      return { met: cur >= COLORS_CHARS.length, current: cur, total: COLORS_CHARS.length, showProgress: true };
    }
    case "bowu_numbers": {
      const cur = countCharsInSet(NUMBERS_ALL, discoveredSet);
      return { met: cur >= NUMBERS_ALL.length, current: cur, total: NUMBERS_ALL.length, showProgress: true };
    }
    case "bowu_ganzhi": {
      const cur = countCharsInSet(GANZHI_ALL, discoveredSet);
      return { met: cur >= GANZHI_ALL.length, current: cur, total: GANZHI_ALL.length, showProgress: true };
    }
    case "bowu_mansions": {
      const cur = countCharsInSet(MANSIONS_ALL, discoveredSet);
      return { met: cur >= MANSIONS_ALL.length, current: cur, total: MANSIONS_ALL.length, showProgress: true };
    }
    case "bowu_elements": {
      const cur = countCharsInSet(TONGYONG_ELEMENT_CHARS, discoveredSet);
      return {
        met: cur >= TONGYONG_ELEMENT_CHARS.length,
        current: cur,
        total: TONGYONG_ELEMENT_CHARS.length,
        showProgress: true,
      };
    }

    case "dj_500": {
      const cur = Math.min(state.discovered.length, 500);
      return { met: state.discovered.length >= 500, current: cur, total: 500, showProgress: true };
    }
    case "dj_l3_400": {
      const cur = Math.min(level3Count, 400);
      return { met: level3Count >= 400, current: cur, total: 400, showProgress: true };
    }
    case "dj_5000": {
      const cur = Math.min(state.discovered.length, 5000);
      return { met: state.discovered.length >= 5000, current: cur, total: 5000, showProgress: true };
    }
    case "dj_all": {
      const cur = Math.min(state.discovered.length, TONGYONG_TOTAL_COUNT);
      return {
        met: state.discovered.length >= TONGYONG_TOTAL_COUNT,
        current: cur,
        total: TONGYONG_TOTAL_COUNT,
        showProgress: true,
      };
    }

    case "yw_neutralize": {
      const met = hasExactRecipe(state, "酸", "碱", "盐");
      return { met, current: met ? 1 : 0, total: 1, showProgress: false };
    }
    case "yw_riddle": {
      let cur = 0;
      for (const r of RIDDLE_RECIPES) {
        if (hasExactRecipe(state, r.a, r.b, r.result)) cur += 1;
      }
      return { met: cur >= RIDDLE_RECIPES.length, current: cur, total: RIDDLE_RECIPES.length, showProgress: false };
    }
    case "yw_mishap": {
      const cur = state.failedPairs.length;
      return { met: cur >= 10, current: Math.min(cur, 10), total: 10, showProgress: false };
    }
    case "yw_return": {
      return { met: hasRecraftedStarter, current: hasRecraftedStarter ? 1 : 0, total: 1, showProgress: false };
    }
    case "yw_us": {
      const cur = countCharsInSet(CREATOR_CHARS, discoveredSet);
      return { met: cur >= CREATOR_CHARS.length, current: cur, total: CREATOR_CHARS.length, showProgress: false };
    }
    case "yw_hello": {
      const met = hasExactRecipe(state, "复", "令", "嗨");
      return { met, current: met ? 1 : 0, total: 1, showProgress: false };
    }
    default:
      return { met: false, current: 0, total: 1, showProgress: false };
  }
}

export function evaluateChronicle(state: LocalSaveState): ChronicleMilestoneStatus[] {
  const discoveredSet = new Set(state.discovered);
  const starterSet = new Set<string>(STARTER_CHARS);
  const unreadSet = new Set(state.unreadMilestones);

  let level3Count = 0;
  for (const ch of discoveredSet) {
    if (getCharLevel(ch) === 3) level3Count += 1;
  }

  let hasRecraftedStarter = false;
  for (const rec of Object.values(state.recipes)) {
    if (starterSet.has(rec.result)) {
      hasRecraftedStarter = true;
      break;
    }
  }

  return CHRONICLE_MILESTONES.map((def) => {
    const res = evaluateOne(def, state, discoveredSet, level3Count, hasRecraftedStarter);
    const savedAt = state.milestones[def.id];
    const unlocked = typeof savedAt === "number" || res.met;
    return {
      def,
      unlocked,
      unlockedAt: typeof savedAt === "number" ? savedAt : null,
      unread: unreadSet.has(def.id),
      current: unlocked ? res.total : res.current,
      total: res.total,
      showProgress: res.showProgress,
    };
  });
}

/**
 * Evaluate milestones against `state`, persist any newly satisfied entries into
 * `state.milestones` and `state.unreadMilestones`, and return the list of newly
 * unlocked milestone definitions.
 *
 * When `silent` is true (e.g. retroactive upgrade of an existing demo player's save),
 * callers should NOT pop achievement banners — only the header red dot lights up via
 * `unreadMilestones`.
 */
export function syncMilestones(
  state: LocalSaveState,
  now = Date.now()
): { state: LocalSaveState; newlyUnlocked: ChronicleMilestoneDef[]; changed: boolean } {
  const statuses = evaluateChronicle(state);
  const newlyUnlocked: ChronicleMilestoneDef[] = [];
  let nextMilestones: Record<string, number> | null = null;
  let nextUnread: string[] | null = null;

  for (const st of statuses) {
    if (st.unlocked && typeof state.milestones[st.def.id] !== "number") {
      if (!nextMilestones) nextMilestones = { ...state.milestones };
      if (!nextUnread) nextUnread = [...state.unreadMilestones];
      nextMilestones[st.def.id] = now;
      if (!nextUnread.includes(st.def.id)) {
        nextUnread.push(st.def.id);
      }
      newlyUnlocked.push(st.def);
    }
  }

  if (!nextMilestones && state.milestonesInitialized) {
    return { state, newlyUnlocked: [], changed: false };
  }

  return {
    state: {
      ...state,
      milestones: nextMilestones ?? state.milestones,
      unreadMilestones: nextUnread ?? state.unreadMilestones,
      milestonesInitialized: true,
      updatedAt: now,
    },
    newlyUnlocked,
    changed: true,
  };
}
