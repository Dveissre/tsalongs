import { normalizeCandidateChar, normalizePairKey } from "../../shared/tongyong-charset.ts";

const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";

export type ReasoningMode = "off" | "low" | "default";

export const SYNTHESIS_SYSTEM_PROMPT = [
  "你是中文单字合成游戏的判定引擎。玩家将两个汉字融合，请你判定最贴切的新单字。",
  "规则：",
  "1. 结果必须是《通用规范汉字表》中的单个简体汉字，且不得等于输入的两个字本身。",
  "2. 须同时融合两字关联，切勿只取一字之意而忽略另一字；备注须直白交代两字推出该字的理由。",
  "3. 结合两种联想视角：①概念交互（两事物相互作用或叠加强化）；②双字成词（若 AB 或 BA 本身是汉语中极自然的常见双字词，如老土、水族、火车，提炼该词整体最核心的新含义或代表单字，如 老+土→俗、水+族→鱼；须体现整词意象，不可只同义替换其中一字）。当整词含义明显更自然时，优先采纳成词联想。",
  "4. 精准区分「元概念归约」与「具体意象精炼」：①元概念归约：当两字是同一基本人类/物理核心概念的近义词或子集（如 民/众/群/庶/仁 之于「人」，迅/捷/疾/速 之于「快」，生/命 之于「活」），请直接提炼出那个最根本的基础核心字（如 人、快、活），这叫归本而非降格，切忌在同级近义词间循环互转（如 民+众 又转回 群）；②具体意象精炼：当两字指向具体地貌、器物、工艺、感官强度或鲜明意境（如 陶+火→窑、玉+雕→琢、水+土→泥/淖、寒+夜→寂/霜），请务必选出同样精准传神的专门字或雅致字（包括通规二级/三级传神字），绝不敷衍成“边、大、好、冷”等空洞泛词。",
  "5. 严格压低直接偏旁拼字或叠字的比重——仅当组字本身构成精妙的表意双关（如 日+月→明、人+木→休、木+木→林），或语义上除组字外别无更贴切之字时，才使用字形组合。",
  "6. 尽量合出一个合理或妙趣横生的单字；仅当两字极度缺乏任何可解释关联时，才设 impossible 为 true 且 candidates 为空数组。",
  "7. 按把握从高到低给出 2 到 3 个不同候选字，每个附带 6 到 16 字的简短白话备注（不加末尾句号）。",
  '8. 仅输出严格 JSON：{"candidates":[{"char":"汽","reason":"水遇烈火受热蒸发成水汽"}],"impossible":false}',
].join("\n");

export interface SynthesisCandidate {
  char: string;
  reason: string;
}

export interface ResolvedSynthesis {
  result: string | null;
  reason: string;
  alternatives: SynthesisCandidate[];
}

export interface DeepSeekUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  cacheHitTokens: number | null;
}

interface RawCandidate {
  char?: unknown;
  reason?: unknown;
}

interface RawModelPayload {
  candidates?: unknown;
  impossible?: unknown;
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function cleanReason(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .replace(/[\r\n\t]/g, "")
    .replace(/[。！？.!?]+$/g, "")
    .trim();
  return Array.from(cleaned).slice(0, 20).join("");
}

/**
 * Parse and validate multi-candidate JSON returned by the LLM.
 * Returns null only when the payload itself is malformed/unparseable (treat as transient 502).
 */
export function resolveSynthesisCandidates(
  rawContent: string,
  charA: string,
  charB: string
): ResolvedSynthesis | null {
  let parsed: RawModelPayload;
  try {
    parsed = JSON.parse(stripCodeFences(rawContent)) as RawModelPayload;
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") return null;

  if (
    parsed.impossible === true &&
    (!Array.isArray(parsed.candidates) || parsed.candidates.length === 0)
  ) {
    return { result: null, reason: "", alternatives: [] };
  }

  if (!Array.isArray(parsed.candidates)) {
    return null;
  }

  const valid: SynthesisCandidate[] = [];
  const seen = new Set<string>();

  for (const entry of parsed.candidates as RawCandidate[]) {
    if (!entry || typeof entry !== "object" || typeof entry.char !== "string") {
      continue;
    }
    const normalized = normalizeCandidateChar(entry.char);
    if (!normalized) continue;
    if (normalized === charA || normalized === charB) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    valid.push({
      char: normalized,
      reason: cleanReason(entry.reason),
    });
  }

  if (valid.length === 0) {
    return { result: null, reason: "", alternatives: [] };
  }

  return {
    result: valid[0].char,
    reason: valid[0].reason,
    alternatives: valid.slice(1),
  };
}

function buildRequestBody(
  model: string,
  charA: string,
  charB: string,
  reasoningMode: ReasoningMode,
  includeReasoningOptions: boolean
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    temperature: 0.3,
    stream: false,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYNTHESIS_SYSTEM_PROMPT },
      { role: "user", content: `${charA} + ${charB}` },
    ],
  };

  if (!includeReasoningOptions) return body;

  if (reasoningMode === "off") {
    body.thinking = { type: "disabled" };
  } else if (reasoningMode === "low") {
    body.reasoning_effort = "low";
  }
  return body;
}

function extractContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === "string"
          ? part
          : typeof (part as { text?: unknown })?.text === "string"
            ? (part as { text: string }).text
            : ""
      )
      .join("");
  }
  return "";
}

export const FLAVOR_SYSTEM_PROMPT = [
  "你为一款极简新中式活字沙盒游戏撰写单字四字风味题辞（字笺）。",
  "要求：",
  "1. 针对给定的单个汉字，写恰好 4 个汉字、凝练隽永且略带古意的风味短语，贴合该字本义或意象（如 金→百炼成器、木→枝向长风、水→润物无声、人→万物之灵）。",
  "2. 严格限制恰好 4 字，禁止任何标点符号，禁止解释性套话。",
  '3. 仅输出严格 JSON：{"flavor":"枝向长风"}',
].join("\n");

export function cleanFlavor(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(/[\p{P}\p{S}\s]+/gu, "").trim();
  return Array.from(cleaned).slice(0, 4).join("");
}

export const REASON_DRAFT_SYSTEM_PROMPT = [
  "你是中文单字合成游戏的策划助手。已知两个输入汉字和管理员指定的合成结果单字，请用一句 6 到 16 字的简短白话，自然合理地交代由这两字推导出该结果字的联想逻辑。",
  "要求：直白清晰、呼应两字关联，不必凑四字古风，不加末尾句号。",
  '仅输出严格 JSON：{"reason":"水遇烈火受热蒸发成水汽"}',
].join("\n");

export async function generateRecipeReason(params: {
  apiKey: string;
  model: string;
  charA: string;
  charB: string;
  result: string;
}): Promise<string> {
  const body: Record<string, unknown> = {
    model: params.model,
    temperature: 0.4,
    stream: false,
    thinking: { type: "disabled" },
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: REASON_DRAFT_SYSTEM_PROMPT },
      { role: "user", content: `${params.charA} + ${params.charB} -> ${params.result}` },
    ],
  };

  try {
    const res = await fetch(DEEPSEEK_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) return "";
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const rawContent = extractContent(data?.choices?.[0]?.message?.content);
    if (!rawContent) return "";
    const parsed = JSON.parse(stripCodeFences(rawContent)) as { reason?: unknown };
    return cleanReason(parsed?.reason);
  } catch {
    return "";
  }
}

export async function generateCharFlavor(params: {
  apiKey: string;
  model: string;
  char: string;
}): Promise<string> {
  const body: Record<string, unknown> = {
    model: params.model,
    temperature: 0.6,
    stream: false,
    thinking: { type: "disabled" },
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: FLAVOR_SYSTEM_PROMPT },
      { role: "user", content: params.char },
    ],
  };

  try {
    const res = await fetch(DEEPSEEK_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) return "";
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const rawContent = extractContent(data?.choices?.[0]?.message?.content);
    if (!rawContent) return "";
    const parsed = JSON.parse(stripCodeFences(rawContent)) as { flavor?: unknown };
    return cleanFlavor(parsed?.flavor);
  } catch {
    return "";
  }
}

export async function callDeepSeekSynthesis(params: {
  apiKey: string;
  model: string;
  charA: string;
  charB: string;
  reasoningMode?: ReasoningMode;
}): Promise<
  | { ok: true; synthesis: ResolvedSynthesis; usage: DeepSeekUsage; rawContent: string }
  | { ok: false; status: number; detail: string }
> {
  const reasoningMode: ReasoningMode = params.reasoningMode ?? "off";

  const doFetch = async (body: Record<string, unknown>) => {
    const res = await fetch(DEEPSEEK_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data: {
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_cache_hit_tokens?: number;
      };
      error?: { message?: string };
      message?: string;
    } | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { res, data };
  };

  let body = buildRequestBody(params.model, params.charA, params.charB, reasoningMode, true);
  let res: Response;
  let data: Awaited<ReturnType<typeof doFetch>>["data"];

  try {
    ({ res, data } = await doFetch(body));
    // Fallback: retry without reasoning params if upstream rejects them
    if (
      !res.ok &&
      (res.status === 400 || res.status === 422) &&
      (body.reasoning_effort !== undefined || body.thinking !== undefined)
    ) {
      const detail = String(data?.error?.message || data?.message || "");
      if (/reasoning|thinking|unknown|unrecognized|extra|invalid/i.test(detail)) {
        body = buildRequestBody(params.model, params.charA, params.charB, reasoningMode, false);
        ({ res, data } = await doFetch(body));
      }
    }
  } catch {
    return { ok: false, status: 502, detail: "无法连接上游模型服务。" };
  }

  if (!res.ok) {
    const detail = data?.error?.message || data?.message || `上游接口返回 HTTP ${res.status}`;
    return { ok: false, status: 502, detail };
  }

  const rawContent = extractContent(data?.choices?.[0]?.message?.content);
  if (!rawContent) {
    return { ok: false, status: 502, detail: "上游模型返回空内容。" };
  }

  const synthesis = resolveSynthesisCandidates(rawContent, params.charA, params.charB);
  if (!synthesis) {
    return { ok: false, status: 502, detail: "上游模型返回格式无效。" };
  }

  return {
    ok: true,
    synthesis,
    rawContent,
    usage: {
      promptTokens: data?.usage?.prompt_tokens ?? null,
      completionTokens: data?.usage?.completion_tokens ?? null,
      cacheHitTokens: data?.usage?.prompt_cache_hit_tokens ?? null,
    },
  };
}

export interface ReverseCandidateRaw {
  pairKey: string;
  a: string;
  b: string;
  reason: string;
}

export const REVERSE_SYNTHESIS_SYSTEM_PROMPT = [
  "你是中文单字合成游戏《沮诵》（类似 Infinite Craft）的配方设计师。给定一个目标汉字，请反向构思最自然、富有巧思的「甲 + 乙 → 目标字」概念合成配方。",
  "严格规则：",
  "1. 甲、乙必须是《通用规范汉字表》中的完整、独立的常用简体汉字，且均不得等于目标字本身。",
  "2. 严禁拆分笔画或使用不成字的偏旁部首（绝不可输出 丿、丶、丨、乛、氵、亻、扌、艹、讠、忄 等符号）。必须以「概念交互 / 语义融合 / 生活情景 / 常见双字词」为主（如：心 ← 悲+喜、血+跳；汽 ← 晒+水、水+煮；家 ← 楼+灯、墙+灶）。",
  "3. 优先选用常用通规一级实意汉字作为甲、乙；仅当目标字属于生僻专名、化学元素或动植物专字时，才可采用「独立意符字 + 独立声旁字」（如 金+忒→铽）。",
  "4. 禁止使用空洞泛词拼凑（如 书+玉、古+火、城+鲁 等）。",
  "5. 按推荐顺位从高到低给出 8 组互不相同的（甲, 乙）候选方案，尽量拓展不同联想角度（物理现象、器物用途、情感反义、成语典故等），以便系统过滤库中已占用组合后仍保留充足高质选项。",
  "6. 每组附带 6 到 16 字的简短白话备注（不加末尾句号），直白交代两字合成目标字的理由。",
  '7. 仅输出严格 JSON：{"candidates":[{"a":"悲","b":"喜","reason":"悲喜交集皆发乎人心"},{"a":"晒","b":"水","reason":"日晒使水蒸发成为水汽"}]}',
].join("\n");

export function resolveReverseCandidates(
  rawContent: string,
  targetChar: string
): ReverseCandidateRaw[] | null {
  let parsed: { candidates?: unknown };
  try {
    parsed = JSON.parse(stripCodeFences(rawContent)) as { candidates?: unknown };
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.candidates)) {
    return null;
  }

  const valid: ReverseCandidateRaw[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.candidates as Array<{ a?: unknown; b?: unknown; reason?: unknown }>) {
    if (!entry || typeof entry !== "object") continue;
    const rawA = typeof entry.a === "string" ? normalizeCandidateChar(entry.a) : null;
    const rawB = typeof entry.b === "string" ? normalizeCandidateChar(entry.b) : null;
    if (!rawA || !rawB) continue;
    if (rawA === targetChar || rawB === targetChar) continue;
    const norm = normalizePairKey(rawA, rawB);
    if (seen.has(norm.pairKey)) continue;
    seen.add(norm.pairKey);
    valid.push({
      pairKey: norm.pairKey,
      a: norm.charA,
      b: norm.charB,
      reason: cleanReason(entry.reason),
    });
  }
  return valid;
}

export async function callDeepSeekReverseSynthesis(params: {
  apiKey: string;
  model: string;
  targetChar: string;
  existingPairs?: string[];
  reasoningMode?: ReasoningMode;
}): Promise<
  | { ok: true; candidates: ReverseCandidateRaw[]; rawContent: string }
  | { ok: false; status: number; detail: string }
> {
  const reasoningMode: ReasoningMode = params.reasoningMode ?? "low";
  const avoidNote =
    params.existingPairs && params.existingPairs.length > 0
      ? `\n请避开以下已被占用的组合（切勿重复）：${params.existingPairs.slice(0, 24).join("、")}`
      : "";
  const userContent = `目标字：${params.targetChar}${avoidNote}`;

  const buildBody = (includeReasoning: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: params.model,
      temperature: 0.55,
      stream: false,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: REVERSE_SYNTHESIS_SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
    };
    if (!includeReasoning) return body;
    if (reasoningMode === "off") body.thinking = { type: "disabled" };
    else if (reasoningMode === "low") body.reasoning_effort = "low";
    return body;
  };

  const doFetch = async (body: Record<string, unknown>) => {
    const res = await fetch(DEEPSEEK_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data: {
      choices?: Array<{ message?: { content?: unknown } }>;
      error?: { message?: string };
      message?: string;
    } | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { res, data };
  };

  let body = buildBody(true);
  let res: Response;
  let data: Awaited<ReturnType<typeof doFetch>>["data"];

  try {
    ({ res, data } = await doFetch(body));
    if (
      !res.ok &&
      (res.status === 400 || res.status === 422) &&
      (body.reasoning_effort !== undefined || body.thinking !== undefined)
    ) {
      const detail = String(data?.error?.message || data?.message || "");
      if (/reasoning|thinking|unknown|unrecognized|extra|invalid/i.test(detail)) {
        body = buildBody(false);
        ({ res, data } = await doFetch(body));
      }
    }
  } catch {
    return { ok: false, status: 502, detail: "无法连接上游模型服务。" };
  }

  if (!res.ok) {
    const detail = data?.error?.message || data?.message || `上游接口返回 HTTP ${res.status}`;
    return { ok: false, status: 502, detail };
  }

  const rawContent = extractContent(data?.choices?.[0]?.message?.content);
  if (!rawContent) {
    return { ok: false, status: 502, detail: "上游模型返回空内容。" };
  }

  const candidates = resolveReverseCandidates(rawContent, params.targetChar);
  if (!candidates) {
    return { ok: false, status: 502, detail: "上游模型返回格式无效。" };
  }

  return { ok: true, candidates, rawContent };
}
