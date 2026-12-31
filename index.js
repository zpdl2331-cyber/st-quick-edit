import { extension_settings, getContext } from "../../../extensions.js";
import { POPUP_TYPE, callGenericPopup } from "../../../popup.js";
import {
  saveSettingsDebounced,
  chat,
  messageFormatting,
  eventSource,
  event_types,
  saveChatConditional,
} from "../../../../script.js";

const MODULE_NAME = "quick_partial_edit";
const APP_TITLE = "소극적 통제광";

// 테마 연동 + 프리셋 지원 쫀득 지우개 아이콘
const ERASER_SVG = `<svg width="19" height="19" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg"><g transform="rotate(-38 16 16)"><rect x="5.5" y="9.5" width="21" height="12.5" rx="4.2" fill="#FAF5EE" stroke="currentColor" stroke-opacity="0.72" stroke-width="1.5"/><path d="M13 9.5H22.3C24.6196 9.5 26.5 11.3804 26.5 13.7V17.8C26.5 20.1196 24.6196 22 22.3 22H13V9.5Z" fill="var(--qe-eraser-color, var(--SmartThemeQuoteColor, #f27aa2))" stroke="currentColor" stroke-opacity="0.72" stroke-width="1.5"/><path d="M13.6 18.2H25.8V17.8C25.8 19.7 24.2 21.3 22.3 21.3H13.6V18.2Z" fill="#000000" fill-opacity="0.14"/><path d="M15.5 12H23" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" opacity="0.75"/></g></svg>`;

const ERASER_COLOR_PRESETS = [
  { id: "theme", label: "테마 연동", color: "" },
  { id: "strawberry", label: "딸기우유", color: "#f27aa2" },
  { id: "wine", label: "버건디 와인", color: "#8c3b55" },
  { id: "soda", label: "소다 하늘", color: "#6eb5ff" },
  { id: "lavender", label: "라벤더", color: "#a384e8" },
  { id: "sage", label: "세이지 민트", color: "#68b691" },
  { id: "mocha", label: "모카 베이지", color: "#b08463" },
  { id: "charcoal", label: "차콜 블랙", color: "#4a4e57" },
];

const DEFAULT_SETTINGS = {
  enabled: true,
  enableDragButton: false,
  eraserColor: "theme",
  profileId: "",
};

const QUICK_CHIPS = [
  { label: "더 다정하게", prompt: "좀 더 다정하고 따뜻한 어조로 바꿔줘" },
  { label: "더 거칠게", prompt: "좀 더 거칠고 무뚝뚝한 어조로 바꿔줘" },
  { label: "더 길고 자세하게", prompt: "감정선과 묘사를 조금 더 길고 자세하게 늘려줘" },
  { label: "간결하게", prompt: "불필요한 수식어를 줄이고 간결하게 다듬어줘" },
  { label: "자연스럽게 다듬기", prompt: "어색한 표현을 자연스러운 문장으로 다듬어줘" },
  {
    label: "이 부분 삭제",
    prompt: "이 부분을 자연스럽게 삭제하고 앞뒤 문맥을 매끄럽게 이어줘",
  },
];

let inputBtnEl = null;
let pickBannerEl = null;
let floatBtnEl = null;
let textareaResizeObserver = null;
let observedTextarea = null;
let capturedSelection = null;
let selectionTimer = null;
let isPickMode = false;
let isModalOpen = false;
let isSubmitting = false;

function getSettings() {
  if (!extension_settings[MODULE_NAME]) {
    extension_settings[MODULE_NAME] = { ...DEFAULT_SETTINGS };
  }
  const s = extension_settings[MODULE_NAME];
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (s[k] === undefined) s[k] = v;
  }
  return s;
}

function saveSettings() {
  saveSettingsDebounced();
}

function applyEraserColor() {
  const s = getSettings();
  const preset = ERASER_COLOR_PRESETS.find((p) => p.id === s.eraserColor);
  if (!preset || !preset.color) {
    document.documentElement.style.removeProperty("--qe-eraser-color");
  } else {
    document.documentElement.style.setProperty("--qe-eraser-color", preset.color);
  }
}

function getActiveChat() {
  return getContext?.()?.chat || chat || [];
}

function getExtensionFolderName() {
  try {
    const url = new URL(import.meta.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const idx = parts.lastIndexOf("third-party");
    if (idx !== -1 && parts[idx + 1]) {
      return decodeURIComponent(parts[idx + 1]);
    }
    if (parts.length >= 2) {
      return decodeURIComponent(parts[parts.length - 2]);
    }
  } catch (err) {
    console.warn(`[${MODULE_NAME}] 폴더명 추론 실패:`, err);
  }
  return "st-quick-edit";
}

function cloneExtraSnapshot(extra) {
  if (!extra || typeof extra !== "object") return undefined;
  try {
    return JSON.parse(JSON.stringify(extra));
  } catch {
    return { ...extra };
  }
}

function getProfileOptions() {
  const ctx = getContext?.();
  const cm = ctx?.extensionSettings?.connectionManager;
  const profiles = Array.isArray(cm?.profiles) ? cm.profiles : [];
  return profiles.map((p) => ({
    id: p.id,
    name: p.name || p.id,
    selected: p.id === cm?.selectedProfile,
  }));
}

function resolveProfileId() {
  const s = getSettings();
  const profiles = getProfileOptions();
  if (s.profileId && profiles.some((p) => p.id === s.profileId)) {
    return s.profileId;
  }
  const active = profiles.find((p) => p.selected);
  return active ? active.id : profiles[0]?.id || "";
}

function populateProfileSelect(selectEl) {
  if (!selectEl) return;
  const s = getSettings();
  const profiles = getProfileOptions();
  selectEl.innerHTML = "";
  if (profiles.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "연결 프로필 없음";
    selectEl.appendChild(opt);
    return;
  }
  const activeOpt = document.createElement("option");
  activeOpt.value = "";
  const activeProfile = profiles.find((p) => p.selected);
  activeOpt.textContent = activeProfile
    ? `현재 프로필 (${activeProfile.name})`
    : "현재 프로필 사용";
  selectEl.appendChild(activeOpt);

  for (const p of profiles) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    if (s.profileId === p.id) opt.selected = true;
    selectEl.appendChild(opt);
  }
}

/**
 * Beignet (st-glm-fast-translator)의 getSwipeTranslationKey와 동일한 해시 함수
 */
function getBeignetSwipeKey(text) {
  const s = String(text || "");
  let h1 = 2166136261;
  let h2 = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 = ((h2 << 5) + h2) ^ c;
  }
  return `k_${s.length}_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

/**
 * 따옴표/괄호(특히 한영/한일병기 대사)를 쪼개지 않고 문단·문장 단위로 안전하게 분리
 */
function splitTextIntoSentences(fullText) {
  const str = String(fullText || "");
  const chunks = [];
  if (!str.trim()) return chunks;

  const paraMatches = [];
  const lineRe = /[^\n]+/g;
  let m;
  while ((m = lineRe.exec(str)) !== null) {
    const raw = m[0];
    const leadWs = raw.match(/^\s*/)?.[0].length || 0;
    const trailWs = raw.match(/\s*$/)?.[0].length || 0;
    const pStart = m.index + leadWs;
    const pEnd = m.index + raw.length - trailWs;
    if (pEnd > pStart) {
      paraMatches.push({ start: pStart, end: pEnd });
    }
  }

  const closeQuoteChars = new Set(['"', "”", "」", "』", "’"]);
  const sentenceEndChars = new Set([".", "!", "?", "。", "！", "？", "…"]);

  paraMatches.forEach((para, paraIdx) => {
    let segStart = para.start;
    let inDoubleQuote = false;
    let inCurlyDouble = false;
    let inCorner = false;
    let squareDepth = 0;
    let parenDepth = 0;

    for (let i = para.start; i < para.end; i++) {
      const ch = str[i];
      if (ch === '"') inDoubleQuote = !inDoubleQuote;
      else if (ch === "“") inCurlyDouble = true;
      else if (ch === "”") inCurlyDouble = false;
      else if (ch === "「" || ch === "『") inCorner = true;
      else if (ch === "」" || ch === "』") inCorner = false;
      else if (ch === "[") squareDepth++;
      else if (ch === "]" && squareDepth > 0) squareDepth--;
      else if (ch === "(") parenDepth++;
      else if (ch === ")" && parenDepth > 0) parenDepth--;

      const inQuoteOrBracket =
        inDoubleQuote || inCurlyDouble || inCorner || squareDepth > 0 || parenDepth > 0;
      if (inQuoteOrBracket) continue;

      let isBoundary = false;
      if (sentenceEndChars.has(ch)) {
        const next = str[i + 1];
        if (!next || /\s/.test(next)) {
          isBoundary = true;
        }
      } else if (closeQuoteChars.has(ch)) {
        const prev = str[i - 1];
        const next = str[i + 1];
        if (
          prev &&
          (sentenceEndChars.has(prev) || prev === "]" || prev === ")") &&
          (!next || /\s/.test(next))
        ) {
          isBoundary = true;
        }
      }

      if (isBoundary) {
        const sliceEnd = i + 1;
        while (segStart < sliceEnd && /\s/.test(str[segStart])) segStart++;
        if (sliceEnd > segStart) {
          chunks.push({
            id: chunks.length,
            paraIdx,
            start: segStart,
            end: sliceEnd,
            text: str.slice(segStart, sliceEnd),
          });
        }
        segStart = sliceEnd;
        while (segStart < para.end && /\s/.test(str[segStart])) segStart++;
        i = segStart - 1;
      }
    }

    while (segStart < para.end && /\s/.test(str[segStart])) segStart++;
    if (para.end > segStart) {
      chunks.push({
        id: chunks.length,
        paraIdx,
        start: segStart,
        end: para.end,
        text: str.slice(segStart, para.end),
      });
    }
  });

  return chunks;
}

/**
 * 괄호([]) 밖의 대략적인 문장 수 카운트 (번역 누락 감지용)
 */
function countSentencesRough(text) {
  const cleaned = String(text || "").replace(/\[[^\]]*\]/g, "");
  const matches = cleaned.match(/[.!?。！？…]+(?=\s|$|["”」』])/g);
  return matches ? matches.length : cleaned.trim() ? 1 : 0;
}

function pickBestCandidate(fullText, candidates, beforeCtx, afterCtx) {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const bTail = (beforeCtx || "").slice(-40).replace(/\s+/g, " ").trim();
  const aHead = (afterCtx || "").slice(0, 40).replace(/\s+/g, " ").trim();
  if (!bTail && !aHead) return candidates[0];

  let best = candidates[0];
  let bestScore = -1;

  for (const cand of candidates) {
    let score = 0;
    const rawBefore = fullText
      .slice(Math.max(0, cand.start - 80), cand.start)
      .replace(/\s+/g, " ")
      .trim();
    const rawAfter = fullText
      .slice(cand.end, Math.min(fullText.length, cand.end + 80))
      .replace(/\s+/g, " ")
      .trim();

    if (bTail && rawBefore) {
      for (let len = Math.min(bTail.length, 30); len >= 4; len--) {
        if (rawBefore.endsWith(bTail.slice(-len))) {
          score += len;
          break;
        }
      }
    }
    if (aHead && rawAfter) {
      for (let len = Math.min(aHead.length, 30); len >= 4; len--) {
        if (rawAfter.startsWith(aHead.slice(0, len))) {
          score += len;
          break;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

function normalizeWithMap(str) {
  let norm = "";
  const map = [];
  let prevSpace = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "*" || ch === "_") continue;

    let mapped = ch;
    if (ch === "“" || ch === "”") mapped = '"';
    else if (ch === "‘" || ch === "’") mapped = "'";

    if (/\s/.test(mapped)) {
      if (!prevSpace && norm.length > 0) {
        norm += " ";
        map.push(i);
        prevSpace = true;
      }
      continue;
    }
    prevSpace = false;
    norm += mapped;
    map.push(i);
  }

  if (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    map.pop();
  }
  return { norm, map };
}

function findSpanInText(fullText, snippet, beforeCtx = "", afterCtx = "") {
  if (!fullText || !snippet) return null;
  const target = String(snippet).trim();
  if (!target) return null;

  const exactCandidates = [];
  let pos = 0;
  while (pos <= fullText.length - target.length) {
    const idx = fullText.indexOf(target, pos);
    if (idx === -1) break;
    exactCandidates.push({
      start: idx,
      end: idx + target.length,
      text: fullText.slice(idx, idx + target.length),
    });
    pos = idx + Math.max(1, target.length);
  }
  if (exactCandidates.length > 0) {
    return pickBestCandidate(fullText, exactCandidates, beforeCtx, afterCtx);
  }

  const { norm: normFull, map } = normalizeWithMap(fullText);
  const { norm: normTarget } = normalizeWithMap(target);
  if (!normTarget) return null;

  const flexCandidates = [];
  let fPos = 0;
  while (fPos <= normFull.length - normTarget.length) {
    const idx = normFull.indexOf(normTarget, fPos);
    if (idx === -1) break;
    const rawStart = map[idx];
    const rawEndIdx = map[idx + normTarget.length - 1];
    if (rawStart !== undefined && rawEndIdx !== undefined) {
      let start = rawStart;
      let end = rawEndIdx + 1;
      for (const marker of ["*", "_"]) {
        const innerCount = fullText.slice(start, end).split(marker).length - 1;
        if (innerCount % 2 === 1) {
          if (start > 0 && fullText[start - 1] === marker) start--;
          else if (fullText[end] === marker) end++;
        } else if (start > 0 && fullText[start - 1] === marker && fullText[end] === marker) {
          start--;
          end++;
        }
      }
      flexCandidates.push({
        start,
        end,
        text: fullText.slice(start, end),
      });
    }
    fPos = idx + Math.max(1, normTarget.length);
  }
  if (flexCandidates.length > 0) {
    return pickBestCandidate(fullText, flexCandidates, beforeCtx, afterCtx);
  }

  return null;
}

function getDisplayState(msg) {
  if (!msg) return { kind: "original", fullText: "" };
  if (msg.extra?.glm_translation && !msg.extra?.glm_show_original) {
    return { kind: "beignet", fullText: String(msg.extra.glm_translation) };
  }
  if (msg.extra?.display_text && msg.extra.display_text !== msg.mes) {
    return { kind: "display_text", fullText: String(msg.extra.display_text) };
  }
  return { kind: "original", fullText: String(msg.mes || "") };
}

function extractTextFromResponse(res) {
  if (typeof res === "string") return res;
  if (!res || typeof res !== "object") return "";
  return (
    res.content ??
    res.text ??
    res.message?.content ??
    res.choices?.[0]?.message?.content ??
    ""
  );
}

function parseJsonResponse(rawText) {
  let cleaned = String(rawText || "").trim();
  cleaned = cleaned
    .replace(/<(think|thought|thinking|reasoning|antthinking)>[\s\S]*?<\/\1>/gi, "")
    .trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(cleaned);
}

function getFriendlyErrorMessage(err) {
  const msg = String(err?.message || err || "");
  if (/Express mode|API key is required for Vertex AI Express/i.test(msg)) {
    return "연결 프로필 오류: Vertex AI 풀키 대신 익스키(Express Mode) 프로필을 만들어 연결해 주세요.";
  }
  if (/JSON/i.test(msg)) {
    return "AI 응답 형식을 해석하지 못했어요. 다시 한 번 눌러봐 주세요!";
  }
  return msg || "수정 요청 중 오류가 발생했어요.";
}

async function requestAIJson(systemPrompt, userPayload, maxTokens = 2560, _retried = false) {
  const ctx = getContext?.();
  const service = ctx?.ConnectionManagerRequestService;
  if (!service || typeof service.sendRequest !== "function") {
    throw new Error("실리태번 연결 서비스를 찾을 수 없어요.");
  }

  const profileId = resolveProfileId();
  if (!profileId) {
    throw new Error("사용할 연결 프로필이 없어요. 확장 설정에서 프로필을 확인해 주세요.");
  }

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: JSON.stringify(userPayload) },
  ];

  try {
    const res = await service.sendRequest(
      profileId,
      messages,
      maxTokens,
      {
        stream: false,
        extractData: true,
        includePreset: false,
        includeInstruct: false,
      },
      { temperature: 0.4 }
    );
    const text = extractTextFromResponse(res);
    return parseJsonResponse(text);
  } catch (err) {
    const msg = String(err?.message || err || "");
    const isLimitErr =
      !_retried &&
      (err?.status === 402 ||
        /\b402\b|max_tokens|token limit|insufficient credit|afford/i.test(msg));
    if (isLimitErr) {
      return requestAIJson(
        systemPrompt,
        userPayload,
        Math.max(512, Math.floor(maxTokens / 2)),
        true
      );
    }
    throw err;
  }
}

function spliceText(fullText, span, replacement) {
  const before = fullText.slice(0, span.start);
  const after = fullText.slice(span.end);
  if (!replacement) {
    return (before.replace(/[ \t]+$/, "") + " " + after.replace(/^[ \t]+/, ""))
      .replace(/\n[ \t]+\n/g, "\n\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return before + replacement + after;
}

function renderMessageDom(mesId, visibleText) {
  const mesEl = document.querySelector(`#chat .mes[mesid="${mesId}"]`);
  if (!mesEl) return;
  const textEl = mesEl.querySelector(".mes_text");
  if (!textEl) return;
  const msg = getActiveChat()[mesId];
  textEl.innerHTML = messageFormatting(
    visibleText,
    msg?.name || "",
    Boolean(msg?.is_system),
    Boolean(msg?.is_user),
    mesId
  );
}

async function persistChat() {
  if (typeof saveChatConditional === "function") {
    await saveChatConditional();
  } else {
    await getContext?.()?.saveChat?.();
  }
}

function clearAllChatBackups() {
  const activeChat = getActiveChat();
  for (const m of activeChat) {
    if (m?.extra?.qe_last_backup) {
      delete m.extra.qe_last_backup;
    }
  }
}

function findBackupMessage(preferredMesId = null) {
  const activeChat = getActiveChat();
  if (
    preferredMesId !== null &&
    Number.isInteger(preferredMesId) &&
    activeChat[preferredMesId]?.extra?.qe_last_backup
  ) {
    return { mesId: preferredMesId, msg: activeChat[preferredMesId] };
  }
  for (let i = activeChat.length - 1; i >= 0; i--) {
    if (activeChat[i]?.extra?.qe_last_backup) {
      return { mesId: i, msg: activeChat[i] };
    }
  }
  return null;
}

async function undoLastEdit(preferredMesId = null) {
  const found = findBackupMessage(preferredMesId);
  if (!found) {
    toastr?.info?.("되돌릴 수정 내역이 없어요.", APP_TITLE);
    return false;
  }

  const { mesId, msg } = found;
  const backup = msg.extra.qe_last_backup;

  if (backup.wasNewSwipe && Array.isArray(msg.swipes) && msg.swipes.length > 1) {
    msg.swipes.pop();
    if (Array.isArray(msg.swipe_info) && msg.swipe_info.length > msg.swipes.length) {
      msg.swipe_info.pop();
    }
    msg.swipe_id = Number.isInteger(backup.swipeId)
      ? Math.min(backup.swipeId, msg.swipes.length - 1)
      : msg.swipes.length - 1;
  } else if (
    Array.isArray(msg.swipes) &&
    Number.isInteger(backup.swipeId) &&
    msg.swipes[backup.swipeId] !== undefined
  ) {
    msg.swipe_id = backup.swipeId;
    msg.swipes[backup.swipeId] = backup.prevMes;
  }

  msg.mes = backup.prevMes;

  if (backup.prevGlmTranslation !== null && backup.prevGlmTranslation !== undefined) {
    msg.extra.glm_translation = backup.prevGlmTranslation;
    msg.extra.glm_source_text = backup.prevGlmSource ?? backup.prevMes;
    msg.extra.glm_show_original = Boolean(backup.prevGlmShowOriginal);
    if (!msg.extra.glm_translations_map || typeof msg.extra.glm_translations_map !== "object") {
      msg.extra.glm_translations_map = {};
    }
    const prevKey = getBeignetSwipeKey(backup.prevMes);
    msg.extra.glm_translations_map[prevKey] = {
      translation: backup.prevGlmTranslation,
      showOriginal: Boolean(backup.prevGlmShowOriginal),
      history: [{ text: backup.prevGlmTranslation, ts: Date.now() }],
      activeIdx: 0,
    };
  }
  if (backup.prevDisplayText !== null && backup.prevDisplayText !== undefined) {
    msg.extra.display_text = backup.prevDisplayText;
  }

  delete msg.extra.qe_last_backup;

  const display = getDisplayState(msg);
  renderMessageDom(mesId, display.fullText);
  await persistChat();
  toastr?.success?.("방금 수정을 되돌렸어요!", APP_TITLE);
  return true;
}

/**
 * 1단계: 메시지를 실제로 건드리지 않고 수정 전/후 미리보기 결과만 생성
 */
async function generatePartialEditPreview(mesId, displaySpan, instruction) {
  const msg = getActiveChat()[mesId];
  if (!msg) throw new Error("메시지를 찾을 수 없어요.");

  const display = getDisplayState(msg);
  const origFull = String(msg.mes || "");

  if (display.kind === "original") {
    const systemPrompt = [
      "You are a precision fiction editor for roleplay chat messages.",
      "Rewrite ONLY the `selected` passage according to the user's `instruction`.",
      "Strictly match the language, POV, tense, character voice, and formatting (quotes/markdown) of `selected` and surrounding context.",
      'If the instruction asks to delete/remove the passage, return an empty string "".',
      'Return ONLY valid JSON: {"replacement": "..."} with no extra commentary.',
    ].join("\n");

    const payload = {
      before_context: origFull.slice(Math.max(0, displaySpan.start - 600), displaySpan.start),
      selected: displaySpan.text,
      after_context: origFull.slice(
        displaySpan.end,
        Math.min(origFull.length, displaySpan.end + 600)
      ),
      instruction,
    };

    const parsed = await requestAIJson(systemPrompt, payload, 2560);
    if (typeof parsed?.replacement !== "string") {
      throw new Error("AI가 수정 결과를 돌려주지 않았어요.");
    }

    return {
      mesId,
      activeKind: "original",
      displaySpan,
      displayReplacement: parsed.replacement,
      origSpan: displaySpan,
      originalTarget: displaySpan.text,
      originalReplacement: parsed.replacement,
    };
  }

  // 번역 화면 모드 (방식 1: 원문 + 번역 동시 수정)
  const systemPrompt = [
    "You are a precision bilingual roleplay editor.",
    "The user is reading a translated chat message (`displayed_snippet`) and wants to edit ONLY that part according to `instruction`.",
    "1. Find ONLY the exact verbatim corresponding passage inside `original_full` and put it in `original_target` (MUST be an exact character-for-character substring of `original_full`). Do NOT expand `original_target` to include neighboring sentences that are not in `displayed_snippet`.",
    '2. Rewrite `original_target` according to `instruction`, keeping the EXACT language, POV, tense, and style of `original_full`, into `original_replacement` (use "" if deleting).',
    '3. CRITICAL — ZERO OMISSIONS: `display_replacement` MUST translate EVERY SINGLE sentence, clause, and detail of `original_replacement` into natural Korean. NEVER omit, drop, or summarize any sentence! Match the exact tone and any bilingual dialogue format (e.g., "English [한글]", "日本語 (한글)", or corner brackets 「日本語 (한글)」 — preserve the exact quote marks and bracket style) visible in `displayed_snippet` and surrounding context (use "" if deleting).',
    'Return ONLY valid JSON: {"original_target":"...","original_replacement":"...","display_replacement":"..."}',
  ].join("\n");

  const payload = {
    original_full: origFull,
    display_before_context: display.fullText.slice(
      Math.max(0, displaySpan.start - 180),
      displaySpan.start
    ),
    displayed_snippet: displaySpan.text,
    display_after_context: display.fullText.slice(
      displaySpan.end,
      Math.min(display.fullText.length, displaySpan.end + 180)
    ),
    instruction,
  };

  const parsed = await requestAIJson(systemPrompt, payload, 3072);
  if (
    typeof parsed?.original_target !== "string" ||
    typeof parsed?.original_replacement !== "string" ||
    typeof parsed?.display_replacement !== "string"
  ) {
    throw new Error("AI가 수정 결과를 올바르게 돌려주지 않았어요.");
  }

  const origSpan = findSpanInText(origFull, parsed.original_target, "", "");
  if (!origSpan) {
    throw new Error(
      "원문에서 해당 부분을 정확히 찾지 못했어요. [+ 앞 문단]이나 [+ 뒤 문단]으로 범위를 조금 넓혀 다시 시도해 주세요!"
    );
  }

  let finalDisplayReplacement = parsed.display_replacement;

  // 자동 누락/생략 감지 가드: 영어 문장이 여러 개인데 한국어 번역이 너무 짧거나 문장이 빠진 경우 1회 완역 보강
  const origSentCount = countSentencesRough(parsed.original_replacement);
  const koSentCount = countSentencesRough(finalDisplayReplacement);
  const looksOmitted =
    parsed.original_replacement.trim().length > 40 &&
    finalDisplayReplacement.trim().length > 0 &&
    origSentCount >= 2 &&
    (finalDisplayReplacement.trim().length < parsed.original_replacement.trim().length * 0.42 ||
      koSentCount < origSentCount - 1);

  if (looksOmitted) {
    try {
      const fillPrompt = [
        "Translate EVERY SINGLE sentence of `source_text` into natural Korean with ZERO omissions.",
        "Do NOT drop or summarize any sentence. Match the tone and exact quote/bracket format (including \"English [한글]\", \"日本語 (한글)\", or corner brackets 「...」) shown in `style_reference`.",
        'Return ONLY valid JSON: {"translation": "..."}',
      ].join("\n");
      const fillRes = await requestAIJson(
        fillPrompt,
        {
          style_reference: displaySpan.text,
          source_text: parsed.original_replacement,
        },
        3072
      );
      if (
        typeof fillRes?.translation === "string" &&
        fillRes.translation.trim().length > finalDisplayReplacement.trim().length
      ) {
        finalDisplayReplacement = fillRes.translation.trim();
      }
    } catch {
      // 보강 호출 실패 시 기존 결과 유지
    }
  }

  return {
    mesId,
    activeKind: display.kind,
    displaySpan,
    displayReplacement: finalDisplayReplacement,
    origSpan,
    originalTarget: origSpan.text,
    originalReplacement: parsed.original_replacement,
  };
}

/**
 * 2단계: 사용자가 '✅ 적용'을 눌렀을 때만 실제 채팅에 반영 + 최근 1건 경량 백업 저장
 */
async function applyPartialEdit(preview, saveAsNewSwipe) {
  const msg = getActiveChat()[preview.mesId];
  if (!msg) throw new Error("메시지를 찾을 수 없어요.");

  const origFull = String(msg.mes || "");
  const display = getDisplayState(msg);

  const newOriginalText = spliceText(origFull, preview.origSpan, preview.originalReplacement);
  const newDisplayText =
    preview.activeKind === "original"
      ? newOriginalText
      : spliceText(display.fullText, preview.displaySpan, preview.displayReplacement);

  // 채팅 전체에 딱 1건의 경량 백업만 유지 (렉/용량 증가 방지)
  clearAllChatBackups();
  if (!msg.extra) msg.extra = {};
  msg.extra.qe_last_backup = {
    ts: Date.now(),
    swipeId: msg.swipe_id,
    wasNewSwipe: Boolean(saveAsNewSwipe && Array.isArray(msg.swipes)),
    prevMes: origFull,
    prevGlmTranslation:
      preview.activeKind === "beignet" ? (msg.extra.glm_translation ?? null) : null,
    prevGlmSource:
      preview.activeKind === "beignet" ? (msg.extra.glm_source_text ?? null) : null,
    prevGlmShowOriginal:
      preview.activeKind === "beignet" ? Boolean(msg.extra.glm_show_original) : false,
    prevDisplayText:
      preview.activeKind === "display_text" ? (msg.extra.display_text ?? null) : null,
  };

  if (saveAsNewSwipe && Array.isArray(msg.swipes)) {
    msg.swipes.push(newOriginalText);
    msg.swipe_id = msg.swipes.length - 1;
    if (Array.isArray(msg.swipe_info)) {
      msg.swipe_info[msg.swipe_id] = {
        send_date: msg.send_date || Date.now(),
        gen_started: msg.gen_started,
        gen_finished: msg.gen_finished,
        extra: cloneExtraSnapshot(msg.extra),
      };
    }
    msg.mes = newOriginalText;
  } else {
    msg.mes = newOriginalText;
    if (
      Array.isArray(msg.swipes) &&
      Number.isInteger(msg.swipe_id) &&
      msg.swipes[msg.swipe_id] !== undefined
    ) {
      msg.swipes[msg.swipe_id] = newOriginalText;
    }
  }

  if (preview.activeKind === "beignet") {
    if (!msg.extra.glm_translations_map || typeof msg.extra.glm_translations_map !== "object") {
      msg.extra.glm_translations_map = {};
    }
    const newKey = getBeignetSwipeKey(newOriginalText);
    msg.extra.glm_translation = newDisplayText;
    msg.extra.glm_source_text = newOriginalText;
    msg.extra.glm_show_original = false;
    msg.extra.glm_translations_map[newKey] = {
      translation: newDisplayText,
      showOriginal: false,
      history: [{ text: newDisplayText, ts: Date.now() }],
      activeIdx: 0,
    };
  } else if (preview.activeKind === "display_text") {
    msg.extra.display_text = newDisplayText;
  }

  const visibleResult = preview.activeKind === "original" ? newOriginalText : newDisplayText;
  renderMessageDom(preview.mesId, visibleResult);
  await persistChat();

  toastr?.success?.("부분 수정 적용 완료!", APP_TITLE);
}

/* ============================================================================
 * 인풋창(#send_textarea) 왼쪽 정렬 아이콘 + 문단 콕 집기 모드
 * ============================================================================ */

function ensurePickBanner() {
  if (pickBannerEl) return pickBannerEl;
  const banner = document.createElement("div");
  banner.className = "qe-pick-banner";
  banner.style.display = "none";
  document.body.appendChild(banner);
  pickBannerEl = banner;
  return banner;
}

function renderPickBanner() {
  const banner = ensurePickBanner();
  if (!isPickMode) {
    banner.style.display = "none";
    return;
  }
  banner.innerHTML = "";

  const label = document.createElement("span");
  label.className = "qe-pick-banner-text";
  label.innerHTML = `${ERASER_SVG}<span>고칠 문단을 톡! 눌러줘</span>`;
  banner.appendChild(label);

  if (findBackupMessage()) {
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "qe-pick-banner-btn";
    undoBtn.textContent = "↩️ 되돌리기";
    undoBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      exitPickMode();
      await undoLastEdit();
    });
    banner.appendChild(undoBtn);
  }

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "qe-pick-banner-btn";
  cancelBtn.textContent = "취소";
  cancelBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    exitPickMode();
  });
  banner.appendChild(cancelBtn);

  banner.style.display = "inline-flex";
}

function enterPickMode() {
  if (isModalOpen || isSubmitting) return;
  isPickMode = true;
  document.body.classList.add("qe-pick-mode");
  if (inputBtnEl) inputBtnEl.classList.add("active");
  renderPickBanner();
}

function exitPickMode() {
  isPickMode = false;
  document.body.classList.remove("qe-pick-mode");
  if (inputBtnEl) inputBtnEl.classList.remove("active");
  if (pickBannerEl) pickBannerEl.style.display = "none";
}

function togglePickMode() {
  if (isPickMode) exitPickMode();
  else enterPickMode();
}

function ensureInputEraserButton() {
  if (inputBtnEl) return inputBtnEl;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "qe-input-btn";
  btn.title = `${APP_TITLE}: 눌러서 고칠 문단 콕 집기`;
  btn.setAttribute("aria-label", `${APP_TITLE} 문단 선택`);
  btn.innerHTML = ERASER_SVG;
  btn.style.display = "none";

  // 인풋창 포커스/커서 흔들림 없이 바로 모드 전환
  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    togglePickMode();
  });

  document.body.appendChild(btn);
  inputBtnEl = btn;
  return btn;
}

function repositionInputButton() {
  const settings = getSettings();
  const ta = document.getElementById("send_textarea");
  const btn = ensureInputEraserButton();

  if (!settings.enabled || !ta) {
    btn.style.display = "none";
    document.body.classList.remove("qe-input-padded");
    if (ta && ta.dataset.qePadded === "1") {
      ta.style.removeProperty("padding-left");
      delete ta.dataset.qePadded;
    }
    return;
  }

  // 어떤 커스텀 테마든 실제 텍스트 입력 커서 영역 왼쪽에 겹치지 않게 여백 강제 확보
  document.body.classList.add("qe-input-padded");
  const cs = getComputedStyle(ta);
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  if (padLeft < 36) {
    ta.style.setProperty("padding-left", "36px", "important");
    ta.dataset.qePadded = "1";
  }

  if (observedTextarea !== ta && typeof ResizeObserver !== "undefined") {
    if (textareaResizeObserver) textareaResizeObserver.disconnect();
    textareaResizeObserver = new ResizeObserver(() => repositionInputButton());
    textareaResizeObserver.observe(ta);
    observedTextarea = ta;
  }

  const rect = ta.getBoundingClientRect();
  if (
    rect.width < 40 ||
    rect.height < 16 ||
    cs.display === "none" ||
    cs.visibility === "hidden"
  ) {
    btn.style.display = "none";
    return;
  }

  const btnSize = 26;
  const left = rect.left + 6;
  const top = rect.top + Math.min(Math.max(4, (rect.height - btnSize) / 2), 12);

  const sendFormEl = ta.closest("#send_form") || document.getElementById("send_form");
  const formZ = sendFormEl ? parseInt(getComputedStyle(sendFormEl).zIndex, 10) : NaN;
  const targetZ = Number.isFinite(formZ) && formZ > 0 ? Math.min(formZ + 1, 200) : 35;

  btn.style.zIndex = String(targetZ);
  btn.style.left = `${Math.round(left)}px`;
  btn.style.top = `${Math.round(top)}px`;
  btn.style.display = "inline-flex";
}

function resolveTappedParaIndex(mesText, target, fullText, chunks) {
  if (!chunks || chunks.length === 0) return 0;
  const paraEl = target.closest("p, li, blockquote, h1, h2, h3, h4");
  const tappedText =
    paraEl && paraEl !== mesText ? String(paraEl.innerText || paraEl.textContent || "").trim() : "";

  if (tappedText) {
    const matchedSpan = findSpanInText(fullText, tappedText, "", "");
    if (matchedSpan) {
      const hit = chunks.find(
        (c) => c.end > matchedSpan.start && c.start < matchedSpan.end
      );
      if (hit) return hit.paraIdx;
    }

    // 일부만 잡혔을 경우 DOM 문단 순서로 폴백 매칭
    const blockEls = Array.from(mesText.querySelectorAll("p, li, blockquote"));
    const domIdx = blockEls.indexOf(paraEl);
    if (domIdx >= 0) {
      const maxParaIdx = chunks[chunks.length - 1].paraIdx;
      return Math.min(domIdx, maxParaIdx);
    }
  }
  return 0;
}

function handlePickModeClick(e) {
  if (!isPickMode) return;
  const target = e.target;
  if (!(target instanceof Element)) return;

  // 배너나 인풋 아이콘 자체 클릭은 허용
  if (target.closest(".qe-pick-banner") || target.closest(".qe-input-btn")) {
    return;
  }

  const mesText = target.closest("#chat .mes .mes_text");
  if (!mesText) return;

  const mesEl = mesText.closest(".mes");
  const mesIdAttr = mesEl?.getAttribute("mesid");
  const mesId = mesIdAttr !== null ? Number(mesIdAttr) : NaN;
  const msg = Number.isInteger(mesId) ? getActiveChat()[mesId] : null;
  if (!msg || msg.is_system) return;

  e.preventDefault();
  e.stopPropagation();

  const display = getDisplayState(msg);
  const chunks = splitTextIntoSentences(display.fullText);
  const paraIdx = resolveTappedParaIndex(mesText, target, display.fullText, chunks);

  exitPickMode();
  openQuickEditModal(mesId, null, paraIdx);
}

/* ============================================================================
 * 선택형 드래그 플로팅 버튼 (기본 OFF)
 * ============================================================================ */

function hideFloatButton() {
  if (floatBtnEl) {
    floatBtnEl.style.display = "none";
  }
}

function ensureFloatButton() {
  if (floatBtnEl) return floatBtnEl;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "qe-float-btn";
  btn.innerHTML = `${ERASER_SVG}<span>수정</span>`;
  btn.style.display = "none";

  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const job = capturedSelection;
    hideFloatButton();
    if (job) {
      const msg = getActiveChat()[job.mesId];
      const display = getDisplayState(msg);
      const preSpan = findSpanInText(
        display.fullText,
        job.selectedText,
        job.beforeCtx,
        job.afterCtx
      );
      openQuickEditModal(job.mesId, preSpan, null);
    }
  });

  document.body.appendChild(btn);
  floatBtnEl = btn;
  return btn;
}

function captureCurrentSelection() {
  const settings = getSettings();
  if (!settings.enabled || !settings.enableDragButton || isModalOpen || isPickMode) {
    hideFloatButton();
    return;
  }

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    hideFloatButton();
    return;
  }

  const selectedText = sel.toString().trim();
  if (selectedText.length < 2 || selectedText.length > 5000) {
    hideFloatButton();
    return;
  }

  const range = sel.getRangeAt(0);
  const startNode =
    range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement
      : range.startContainer;
  const endNode =
    range.endContainer.nodeType === Node.TEXT_NODE
      ? range.endContainer.parentElement
      : range.endContainer;

  if (!startNode || !endNode) {
    hideFloatButton();
    return;
  }

  if (startNode.closest("input, textarea, dialog, .popup, .qe-modal-wrap")) {
    hideFloatButton();
    return;
  }

  const startMes = startNode.closest(".mes");
  const endMes = endNode.closest(".mes");
  if (!startMes || (endMes && startMes !== endMes)) {
    hideFloatButton();
    return;
  }

  const mesText =
    startNode.closest(".mes_text") ||
    endNode.closest(".mes_text") ||
    startMes.querySelector(".mes_text");
  if (!mesText) {
    hideFloatButton();
    return;
  }

  const mesIdAttr = startMes.getAttribute("mesid");
  const mesId = mesIdAttr !== null ? Number(mesIdAttr) : NaN;
  const activeChat = getActiveChat();
  if (!Number.isInteger(mesId) || !activeChat[mesId]) {
    hideFloatButton();
    return;
  }

  let beforeCtx = "";
  let afterCtx = "";
  try {
    const preRange = document.createRange();
    preRange.selectNodeContents(mesText);
    preRange.setEnd(range.startContainer, range.startOffset);
    beforeCtx = preRange.toString().slice(-80);

    const postRange = document.createRange();
    postRange.selectNodeContents(mesText);
    postRange.setStart(range.endContainer, range.endOffset);
    afterCtx = postRange.toString().slice(0, 80);
  } catch {
    // 문맥 추출 실패 시 빈 문자열 유지
  }

  let rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    const rects = Array.from(range.getClientRects?.() || []).filter(
      (r) => r.width > 0 || r.height > 0
    );
    rect = rects[0] || null;
  }
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    hideFloatButton();
    return;
  }

  capturedSelection = { mesId, selectedText, beforeCtx, afterCtx };

  const btn = ensureFloatButton();
  btn.style.display = "inline-flex";
  const btnWidth = btn.offsetWidth || 76;
  const btnHeight = btn.offsetHeight || 32;

  const isTouchDevice =
    Boolean(window.matchMedia?.("(pointer: coarse)")?.matches) || "ontouchstart" in window;

  let top;
  if (isTouchDevice) {
    top = rect.bottom + 14;
    if (top + btnHeight + 16 > window.innerHeight) {
      top = rect.top - btnHeight - 10;
    }
  } else {
    top = rect.top - btnHeight - 10;
    if (top < 56) {
      top = rect.bottom + 10;
    }
  }
  top = Math.min(window.innerHeight - btnHeight - 8, Math.max(8, top));

  const centerX = rect.left + rect.width / 2 - btnWidth / 2;
  const left = Math.min(window.innerWidth - btnWidth - 8, Math.max(8, centerX));

  btn.style.top = `${Math.round(top)}px`;
  btn.style.left = `${Math.round(left)}px`;
}

function scheduleSelectionCheck(delay = 140) {
  if (!getSettings().enableDragButton) return;
  if (selectionTimer) clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => {
    captureCurrentSelection();
  }, delay);
}

function isLatestSwipeableAiMessage(mesId) {
  const activeChat = getActiveChat();
  const msg = activeChat[mesId];
  return Boolean(
    msg &&
      !msg.is_user &&
      !msg.is_system &&
      mesId === activeChat.length - 1 &&
      Array.isArray(msg.swipes)
  );
}

async function openQuickEditModal(mesId, preselectedSpan = null, initialParaIdx = null) {
  if (isModalOpen || isSubmitting) return;
  const msg = getActiveChat()[mesId];
  if (!msg) return;

  const settings = getSettings();
  const display = getDisplayState(msg);
  const chunks = splitTextIntoSentences(display.fullText);
  if (chunks.length === 0) {
    toastr?.warning?.("수정할 문장이 비어 있어요.", APP_TITLE);
    return;
  }

  isModalOpen = true;
  const canSwipe = isLatestSwipeableAiMessage(mesId);
  const maxParaIdx = chunks[chunks.length - 1].paraIdx;

  let selStartIdx = null;
  let selEndIdx = null;
  let visibleParaStart = 0;
  let visibleParaEnd = maxParaIdx;

  if (initialParaIdx !== null && Number.isInteger(initialParaIdx)) {
    const clamped = Math.max(0, Math.min(initialParaIdx, maxParaIdx));
    visibleParaStart = clamped;
    visibleParaEnd = clamped;
  } else if (preselectedSpan) {
    const overlapping = chunks
      .map((c, idx) => ({ c, idx }))
      .filter(({ c }) => c.end > preselectedSpan.start && c.start < preselectedSpan.end);
    if (overlapping.length > 0) {
      selStartIdx = overlapping[0].idx;
      selEndIdx = overlapping[overlapping.length - 1].idx;
      visibleParaStart = overlapping[0].c.paraIdx;
      visibleParaEnd = overlapping[overlapping.length - 1].c.paraIdx;
    }
  }

  // 처음 열린 문단에 문장이 딱 1개뿐이면 바로 자동 선택!
  const initialVisible = chunks.filter(
    (c) => c.paraIdx >= visibleParaStart && c.paraIdx <= visibleParaEnd
  );
  if (selStartIdx === null && initialVisible.length === 1) {
    selStartIdx = initialVisible[0].id;
    selEndIdx = initialVisible[0].id;
  }

  let currentPreview = null;

  const wrap = document.createElement("div");
  wrap.className = "qe-modal-wrap";

  wrap.innerHTML = `
    <div class="qe-modal-title">
      <span class="qe-title-left">${ERASER_SVG}<span>${APP_TITLE}</span></span>
    </div>
    <div class="qe-picker-meta">
      <span id="qe_sel_count">고칠 문장을 톡톡 눌러 골라줘!</span>
      <button type="button" class="qe-clear-sel-btn" id="qe_clear_sel">선택 해제</button>
    </div>
    <div class="qe-expand-row" id="qe_prev_para_row" style="display:none;">
      <button type="button" class="qe-expand-btn" id="qe_prev_para_btn">+ 앞 문단 더 보기</button>
    </div>
    <div class="qe-sentence-list" id="qe_sentence_list"></div>
    <div class="qe-expand-row" id="qe_next_para_row" style="display:none;">
      <button type="button" class="qe-expand-btn" id="qe_next_para_btn">+ 뒤 문단 더 보기</button>
    </div>
    <div class="qe-chips-row" id="qe_chips_row"></div>
    <textarea class="text_pole qe-instruction-input" id="qe_instruction" rows="2" placeholder="예: 좀 더 다정하게 바꿔줘 / 이 대사 빼줘"></textarea>
    <div class="qe-diff-box" id="qe_diff_box" style="display:none;"></div>
    <div class="qe-status-text" id="qe_status_text"></div>
    <div class="qe-modal-footer">
      ${
        canSwipe
          ? `<label class="qe-swipe-check"><input type="checkbox" id="qe_new_swipe" /><span>새 스와이프로 저장</span></label>`
          : "<span></span>"
      }
      <div class="qe-modal-actions">
        <button type="button" class="menu_button" id="qe_cancel_btn">취소</button>
        <button type="button" class="menu_button" id="qe_preview_btn">✨ 수정해보기</button>
        <button type="button" class="menu_button" id="qe_apply_btn" style="display:none;">✅ 적용</button>
      </div>
    </div>
  `;

  const selCountEl = wrap.querySelector("#qe_sel_count");
  const clearSelBtn = wrap.querySelector("#qe_clear_sel");
  const prevParaRow = wrap.querySelector("#qe_prev_para_row");
  const prevParaBtn = wrap.querySelector("#qe_prev_para_btn");
  const nextParaRow = wrap.querySelector("#qe_next_para_row");
  const nextParaBtn = wrap.querySelector("#qe_next_para_btn");
  const listEl = wrap.querySelector("#qe_sentence_list");
  const instructionEl = wrap.querySelector("#qe_instruction");
  const diffBoxEl = wrap.querySelector("#qe_diff_box");
  const statusEl = wrap.querySelector("#qe_status_text");
  const previewBtn = wrap.querySelector("#qe_preview_btn");
  const applyBtn = wrap.querySelector("#qe_apply_btn");
  const cancelBtn = wrap.querySelector("#qe_cancel_btn");
  const newSwipeEl = wrap.querySelector("#qe_new_swipe");

  const getSelectedSpan = () => {
    if (selStartIdx === null || selEndIdx === null) return null;
    const start = chunks[selStartIdx].start;
    const end = chunks[selEndIdx].end;
    return { start, end, text: display.fullText.slice(start, end) };
  };

  const resetPreview = () => {
    currentPreview = null;
    diffBoxEl.style.display = "none";
    diffBoxEl.innerHTML = "";
    applyBtn.style.display = "none";
    previewBtn.textContent = "✨ 수정해보기";
  };

  const renderSelectionMeta = () => {
    const sentBtns = listEl.querySelectorAll(".qe-sent-item");
    sentBtns.forEach((b) => {
      const idx = Number(b.dataset.idx);
      const isSelected = selStartIdx !== null && idx >= selStartIdx && idx <= selEndIdx;
      b.classList.toggle("selected", isSelected);
    });
    if (selStartIdx === null) {
      selCountEl.textContent = "고칠 문장을 톡톡 눌러 골라줘! (연속 선택 가능)";
    } else {
      const count = selEndIdx - selStartIdx + 1;
      selCountEl.textContent = `선택됨: ${count}문장`;
    }
  };

  const renderVisibleSentences = () => {
    listEl.innerHTML = "";
    prevParaRow.style.display = visibleParaStart > 0 ? "flex" : "none";
    nextParaRow.style.display = visibleParaEnd < maxParaIdx ? "flex" : "none";

    const visibleChunks = chunks.filter(
      (c) => c.paraIdx >= visibleParaStart && c.paraIdx <= visibleParaEnd
    );

    let currentParaIdx = -1;
    let paraGroupEl = null;
    for (const chunk of visibleChunks) {
      if (chunk.paraIdx !== currentParaIdx) {
        currentParaIdx = chunk.paraIdx;
        paraGroupEl = document.createElement("div");
        paraGroupEl.className = "qe-para-group";
        listEl.appendChild(paraGroupEl);
      }
      const sBtn = document.createElement("button");
      sBtn.type = "button";
      sBtn.className = "qe-sent-item";
      sBtn.dataset.idx = String(chunk.id);
      sBtn.textContent = chunk.text;
      sBtn.addEventListener("click", () => {
        if (isSubmitting) return;
        const idx = chunk.id;
        if (selStartIdx === null) {
          selStartIdx = idx;
          selEndIdx = idx;
        } else if (selStartIdx === idx && selEndIdx === idx) {
          selStartIdx = null;
          selEndIdx = null;
        } else if (idx < selStartIdx) {
          selStartIdx = idx;
        } else if (idx > selEndIdx) {
          selEndIdx = idx;
        } else if (idx === selStartIdx) {
          selStartIdx++;
        } else if (idx === selEndIdx) {
          selEndIdx--;
        } else {
          selStartIdx = idx;
          selEndIdx = idx;
        }
        resetPreview();
        statusEl.textContent = "";
        renderSelectionMeta();
      });
      paraGroupEl.appendChild(sBtn);
    }

    renderSelectionMeta();
  };

  renderVisibleSentences();

  prevParaBtn.addEventListener("click", () => {
    if (isSubmitting || visibleParaStart <= 0) return;
    visibleParaStart--;
    renderVisibleSentences();
  });

  nextParaBtn.addEventListener("click", () => {
    if (isSubmitting || visibleParaEnd >= maxParaIdx) return;
    visibleParaEnd++;
    renderVisibleSentences();
  });

  clearSelBtn.addEventListener("click", () => {
    if (isSubmitting) return;
    selStartIdx = null;
    selEndIdx = null;
    resetPreview();
    statusEl.textContent = "";
    renderSelectionMeta();
  });

  const chipsRow = wrap.querySelector("#qe_chips_row");
  if (chipsRow) {
    for (const chip of QUICK_CHIPS) {
      const cBtn = document.createElement("button");
      cBtn.type = "button";
      cBtn.className = "qe-chip";
      cBtn.textContent = chip.label;
      cBtn.addEventListener("click", () => {
        instructionEl.value = chip.prompt;
        instructionEl.focus();
      });
      chipsRow.appendChild(cBtn);
    }
  }

  const closePopup = () => {
    const dialog = wrap.closest("dialog.popup, .popup");
    const closeBtn =
      dialog?.querySelector?.(".popup-button-cancel") ||
      dialog?.querySelector?.(".popup-button-ok");
    if (closeBtn) closeBtn.click();
    else dialog?.close?.();
  };

  const renderDiffPreview = (preview) => {
    diffBoxEl.innerHTML = "";
    const beforeCard = document.createElement("div");
    beforeCard.className = "qe-diff-card before";
    beforeCard.innerHTML = `<div class="qe-diff-label">수정 전</div>`;
    const beforeText = document.createElement("div");
    beforeText.textContent = preview.displaySpan.text;
    beforeCard.appendChild(beforeText);

    const afterCard = document.createElement("div");
    afterCard.className = "qe-diff-card after";
    afterCard.innerHTML = `<div class="qe-diff-label">수정 후</div>`;
    const afterText = document.createElement("div");
    afterText.textContent = preview.displayReplacement.trim()
      ? preview.displayReplacement
      : "(삭제됨)";
    afterCard.appendChild(afterText);

    diffBoxEl.appendChild(beforeCard);
    diffBoxEl.appendChild(afterCard);

    if (preview.activeKind !== "original") {
      const details = document.createElement("details");
      details.className = "qe-orig-diff";
      const summary = document.createElement("summary");
      summary.textContent = "영어 원문 비교 보기";
      details.appendChild(summary);

      const body = document.createElement("div");
      body.className = "qe-orig-diff-body";

      const oBefore = document.createElement("div");
      oBefore.className = "qe-diff-card before";
      oBefore.innerHTML = `<div class="qe-diff-label">원문 수정 전</div>`;
      const oBeforeText = document.createElement("div");
      oBeforeText.textContent = preview.originalTarget;
      oBefore.appendChild(oBeforeText);

      const oAfter = document.createElement("div");
      oAfter.className = "qe-diff-card after";
      oAfter.innerHTML = `<div class="qe-diff-label">원문 수정 후</div>`;
      const oAfterText = document.createElement("div");
      oAfterText.textContent = preview.originalReplacement.trim()
        ? preview.originalReplacement
        : "(삭제됨)";
      oAfter.appendChild(oAfterText);

      body.appendChild(oBefore);
      body.appendChild(oAfter);
      details.appendChild(body);
      diffBoxEl.appendChild(details);
    }

    diffBoxEl.style.display = "flex";
    applyBtn.style.display = "inline-flex";
    previewBtn.textContent = "🔄 다시 수정";
  };

  const runPreview = async () => {
    if (isSubmitting) return;
    const span = getSelectedSpan();
    if (!span) {
      statusEl.textContent = "위에서 고칠 문장을 먼저 톡 눌러 골라줘!";
      return;
    }
    const instruction = instructionEl.value.trim();
    if (!instruction) {
      statusEl.textContent = "어떻게 고칠지 한 줄만 적어줘!";
      instructionEl.focus();
      return;
    }

    isSubmitting = true;
    previewBtn.disabled = true;
    applyBtn.disabled = true;
    cancelBtn.disabled = true;
    instructionEl.disabled = true;
    previewBtn.textContent = "수정 중...";
    statusEl.textContent = "선택한 부분만 콕 집어서 새로 써보는 중이에요...";

    try {
      const preview = await generatePartialEditPreview(mesId, span, instruction);
      currentPreview = preview;
      renderDiffPreview(preview);
      statusEl.textContent = "마음에 들면 [✅ 적용], 다시 뽑으려면 [🔄 다시 수정]을 눌러줘!";
    } catch (err) {
      console.error(`[${MODULE_NAME}] 수정 미리보기 실패:`, err);
      statusEl.textContent = getFriendlyErrorMessage(err);
      previewBtn.textContent = currentPreview ? "🔄 다시 수정" : "✨ 수정해보기";
    } finally {
      isSubmitting = false;
      previewBtn.disabled = false;
      applyBtn.disabled = false;
      cancelBtn.disabled = false;
      instructionEl.disabled = false;
    }
  };

  previewBtn.addEventListener("click", runPreview);
  applyBtn.addEventListener("click", async () => {
    if (isSubmitting || !currentPreview) return;
    isSubmitting = true;
    applyBtn.disabled = true;
    previewBtn.disabled = true;
    cancelBtn.disabled = true;
    try {
      await applyPartialEdit(currentPreview, Boolean(newSwipeEl?.checked));
      closePopup();
    } catch (err) {
      console.error(`[${MODULE_NAME}] 적용 실패:`, err);
      statusEl.textContent = getFriendlyErrorMessage(err);
      applyBtn.disabled = false;
      previewBtn.disabled = false;
      cancelBtn.disabled = false;
    } finally {
      isSubmitting = false;
    }
  });
  cancelBtn.addEventListener("click", closePopup);
  instructionEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      runPreview();
    }
  });

  setTimeout(() => instructionEl.focus(), 60);

  try {
    await callGenericPopup(wrap, POPUP_TYPE.TEXT, "", {
      wide: true,
      allowVerticalScrolling: true,
      okButton: false,
      cancelButton: false,
    });
  } finally {
    isModalOpen = false;
  }
}

async function checkAndUpdateExtension(statusEl) {
  const folder = getExtensionFolderName();
  const candidates = [folder, `third-party/${folder}`];
  const headers = getContext?.()?.getRequestHeaders?.() || {
    "Content-Type": "application/json",
  };

  if (statusEl) statusEl.textContent = "업데이트 확인 중...";
  let lastError = "";

  for (const candidate of candidates) {
    try {
      const res = await fetch("/api/extensions/update", {
        method: "POST",
        headers,
        body: JSON.stringify({ extensionName: candidate, global: false }),
      });
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const data = await res.json().catch(() => ({}));
      if (data?.isUpToDate) {
        if (statusEl) statusEl.textContent = "이미 최신 버전입니다!";
        toastr?.info?.("이미 최신 버전입니다!", APP_TITLE);
        return;
      }
      if (statusEl) statusEl.textContent = "업데이트 완료! 새로고침하면 적용돼요.";
      toastr?.success?.("새 버전으로 업데이트했어요! 원하실 때 새로고침해 주세요.", APP_TITLE);
      return;
    } catch (err) {
      lastError = String(err?.message || err);
    }
  }

  if (statusEl) statusEl.textContent = `업데이트 확인 실패 (${lastError || "오류"})`;
  toastr?.error?.("업데이트 확인에 실패했어요.", APP_TITLE);
}

function mountSettingsPanel() {
  const container =
    document.getElementById("extensions_settings2") ||
    document.getElementById("extensions_settings");
  if (!container || document.getElementById("qe_settings_drawer")) return;

  const settings = getSettings();
  const drawer = document.createElement("div");
  drawer.id = "qe_settings_drawer";
  drawer.className = "inline-drawer";
  drawer.innerHTML = `
    <div class="inline-drawer-toggle inline-drawer-header">
      <b class="qe-title-left">${ERASER_SVG}<span>${APP_TITLE}</span></b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <div class="qe-settings-card">
        <label class="qe-setting-row">
          <span>🟢 인풋창 왼쪽 수정 아이콘 켜기</span>
          <input type="checkbox" id="qe_enable_toggle" />
        </label>
        <label class="qe-setting-row">
          <span>🖱️ 드래그 수정 버튼 켜기</span>
          <input type="checkbox" id="qe_drag_toggle" />
        </label>
        <div class="qe-setting-col">
          <span>🎨 지우개 색깔 <small id="qe_color_name" class="qe-color-name"></small></span>
          <div class="qe-color-row" id="qe_color_row"></div>
        </div>
        <div class="qe-setting-col">
          <span>🔌 수정용 연결 프로필</span>
          <div class="qe-profile-row">
            <select id="qe_profile_select" class="text_pole"></select>
            <button type="button" class="menu_button" id="qe_profile_refresh" title="프로필 목록 새로고침">🔄</button>
          </div>
        </div>
        <div class="qe-btn-row">
          <button type="button" class="menu_button" id="qe_undo_btn">↩️ 방금 수정 되돌리기</button>
          <button type="button" class="menu_button" id="qe_update_btn">🔄 업데이트</button>
        </div>
        <div class="qe-update-status" id="qe_update_status"></div>
      </div>
    </div>
  `;

  container.appendChild(drawer);

  const enableEl = drawer.querySelector("#qe_enable_toggle");
  const dragEl = drawer.querySelector("#qe_drag_toggle");
  const colorRowEl = drawer.querySelector("#qe_color_row");
  const colorNameEl = drawer.querySelector("#qe_color_name");
  const profileEl = drawer.querySelector("#qe_profile_select");
  const refreshEl = drawer.querySelector("#qe_profile_refresh");
  const undoEl = drawer.querySelector("#qe_undo_btn");
  const updateEl = drawer.querySelector("#qe_update_btn");
  const statusEl = drawer.querySelector("#qe_update_status");

  enableEl.checked = Boolean(settings.enabled);
  dragEl.checked = Boolean(settings.enableDragButton);
  populateProfileSelect(profileEl);

  const renderColorSwatches = () => {
    if (!colorRowEl) return;
    const curId = getSettings().eraserColor || "theme";
    const activePreset = ERASER_COLOR_PRESETS.find((p) => p.id === curId) || ERASER_COLOR_PRESETS[0];
    if (colorNameEl) colorNameEl.textContent = `(${activePreset.label})`;

    colorRowEl.innerHTML = "";
    for (const preset of ERASER_COLOR_PRESETS) {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "qe-color-dot";
      if (preset.id === "theme") dot.classList.add("is-theme");
      else dot.style.background = preset.color;
      if (preset.id === curId) dot.classList.add("active");
      dot.title = preset.label;
      dot.setAttribute("aria-label", preset.label);
      dot.addEventListener("click", () => {
        getSettings().eraserColor = preset.id;
        saveSettings();
        applyEraserColor();
        renderColorSwatches();
      });
      colorRowEl.appendChild(dot);
    }
  };
  renderColorSwatches();

  enableEl.addEventListener("change", () => {
    getSettings().enabled = enableEl.checked;
    saveSettings();
    if (!enableEl.checked) {
      exitPickMode();
      hideFloatButton();
    }
    repositionInputButton();
  });

  dragEl.addEventListener("change", () => {
    getSettings().enableDragButton = dragEl.checked;
    saveSettings();
    if (!dragEl.checked) hideFloatButton();
  });

  profileEl.addEventListener("change", () => {
    getSettings().profileId = profileEl.value;
    saveSettings();
  });

  refreshEl.addEventListener("click", () => {
    populateProfileSelect(profileEl);
    toastr?.info?.("연결 프로필 목록을 새로 불러왔어요.", APP_TITLE);
  });

  undoEl.addEventListener("click", () => {
    undoLastEdit();
  });

  updateEl.addEventListener("click", () => {
    checkAndUpdateExtension(statusEl);
  });
}

jQuery(() => {
  applyEraserColor();
  mountSettingsPanel();
  repositionInputButton();

  document.addEventListener("click", handlePickModeClick, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isPickMode) {
      exitPickMode();
    }
  });

  document.addEventListener("pointerup", () => scheduleSelectionCheck(80));
  document.addEventListener("mouseup", () => scheduleSelectionCheck(60));
  document.addEventListener("touchend", () => scheduleSelectionCheck(180));
  document.addEventListener("selectionchange", () => scheduleSelectionCheck(200));

  window.addEventListener("resize", repositionInputButton);
  window.addEventListener(
    "scroll",
    () => {
      repositionInputButton();
      if (floatBtnEl && floatBtnEl.style.display !== "none") {
        scheduleSelectionCheck(120);
      }
    },
    true
  );
  window.visualViewport?.addEventListener("resize", repositionInputButton);
  window.visualViewport?.addEventListener("scroll", repositionInputButton);

  eventSource?.on?.(event_types.CHAT_CHANGED, () => {
    exitPickMode();
    hideFloatButton();
    capturedSelection = null;
    setTimeout(repositionInputButton, 120);
  });

  eventSource?.on?.(event_types.APP_READY, () => {
    mountSettingsPanel();
    repositionInputButton();
  });
});
