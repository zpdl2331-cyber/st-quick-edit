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

const DEFAULT_SETTINGS = {
  enabled: true,
  profileId: "",
  showQuickChips: true,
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

const MAX_UNDO = 20;
const undoStackByChat = new Map();

let floatBtnEl = null;
let capturedSelection = null;
let selectionTimer = null;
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

function getActiveChat() {
  return getContext?.()?.chat || chat || [];
}

function getChatKey() {
  const ctx = getContext?.();
  return String(ctx?.chatId || ctx?.characterId || "default");
}

function getUndoStack() {
  const key = getChatKey();
  if (!undoStackByChat.has(key)) {
    undoStackByChat.set(key, []);
  }
  return undoStackByChat.get(key);
}

function cloneExtraSnapshot(extra) {
  if (!extra || typeof extra !== "object") return undefined;
  try {
    return JSON.parse(JSON.stringify(extra));
  } catch {
    return { ...extra };
  }
}

function pushUndoSnapshot(mesId) {
  const msg = getActiveChat()[mesId];
  if (!msg) return;
  const stack = getUndoStack();
  stack.push({
    mesId,
    swipeId: msg.swipe_id,
    prevMes: msg.mes,
    prevSwipes: Array.isArray(msg.swipes) ? [...msg.swipes] : undefined,
    prevSwipeInfo: Array.isArray(msg.swipe_info)
      ? JSON.parse(JSON.stringify(msg.swipe_info))
      : undefined,
    prevExtra: cloneExtraSnapshot(msg.extra),
  });
  if (stack.length > MAX_UNDO) {
    stack.shift();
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
 * 문맥 점수로 후보 위치 중 최적 span 선택
 */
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

/**
 * 마크다운(*, _)·따옴표(“”, ‘’)·연속 공백을 정규화하면서 원본 인덱스 매핑 테이블 생성
 */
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

/**
 * fullText 내에서 snippet의 { start, end, text } 위치를 찾음
 */
function findSpanInText(fullText, snippet, beforeCtx = "", afterCtx = "") {
  if (!fullText || !snippet) return null;
  const target = String(snippet).trim();
  if (!target) return null;

  // 1) 정확 일치 시도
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

  // 2) 마크다운/따옴표/공백 정규화 일치 시도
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
      // 선택 경계에 인접한 마크다운 기호(*, _) 짝 맞추기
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
  // think 태그 제거
  cleaned = cleaned.replace(/<(think|thought|thinking|reasoning|antthinking)>[\s\S]*?<\/\1>/gi, "").trim();
  // 코드블록 제거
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

async function requestAIJson(systemPrompt, userPayload, maxTokens = 2048, _retried = false) {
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
      return requestAIJson(systemPrompt, userPayload, Math.max(512, Math.floor(maxTokens / 2)), true);
    }
    throw err;
  }
}

function spliceText(fullText, span, replacement) {
  const before = fullText.slice(0, span.start);
  const after = fullText.slice(span.end);
  if (!replacement) {
    // 삭제 시 이중 공백/과도한 빈 줄 정리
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

async function undoLastEdit() {
  const stack = getUndoStack();
  const snap = stack.pop();
  if (!snap) {
    toastr?.info?.("되돌릴 수정 내역이 없어요.", "✏️ 톡톡 수정");
    return false;
  }

  const msg = getActiveChat()[snap.mesId];
  if (!msg) {
    toastr?.warning?.("해당 메시지를 찾을 수 없어요.", "✏️ 톡톡 수정");
    return false;
  }

  msg.mes = snap.prevMes;
  if (snap.prevSwipes !== undefined) {
    msg.swipes = snap.prevSwipes;
  }
  if (snap.swipeId !== undefined) {
    msg.swipe_id = snap.swipeId;
  }
  if (snap.prevSwipeInfo !== undefined) {
    msg.swipe_info = snap.prevSwipeInfo;
  }
  if (snap.prevExtra !== undefined) {
    msg.extra = snap.prevExtra;
  }

  const display = getDisplayState(msg);
  renderMessageDom(snap.mesId, display.fullText);
  await persistChat();
  toastr?.success?.("방금 수정을 되돌렸어요!", "✏️ 톡톡 수정");
  return true;
}

async function executePartialEdit(job, instruction, saveAsNewSwipe) {
  const msg = getActiveChat()[job.mesId];
  if (!msg) throw new Error("메시지를 찾을 수 없어요.");

  const display = getDisplayState(msg);
  const origFull = String(msg.mes || "");

  // 번역 화면을 보고 있는 경우 vs 원문 화면을 보고 있는 경우
  let activeKind = display.kind;
  let displaySpan = null;

  if (activeKind !== "original") {
    displaySpan = findSpanInText(
      display.fullText,
      job.selectedText,
      job.beforeCtx,
      job.afterCtx
    );
    // 혹시 번역 extra가 남아있는데 실제 화면은 원문인 경우 폴백 체크
    if (!displaySpan && findSpanInText(origFull, job.selectedText, job.beforeCtx, job.afterCtx)) {
      activeKind = "original";
    }
  }

  let newOriginalText = "";
  let newDisplayText = "";

  if (activeKind === "original") {
    const origSpan = findSpanInText(origFull, job.selectedText, job.beforeCtx, job.afterCtx);
    if (!origSpan) {
      throw new Error("선택한 부분을 메시지에서 정확히 찾지 못했어요. 한 문장 이상 드래그해 주세요!");
    }

    const systemPrompt = [
      "You are a precision fiction editor for roleplay chat messages.",
      "Rewrite ONLY the `selected` passage according to the user's `instruction`.",
      "Strictly match the language, POV, tense, character voice, and formatting (quotes/markdown) of `selected` and surrounding context.",
      "If the instruction asks to delete/remove the passage, return an empty string \"\".",
      'Return ONLY valid JSON: {"replacement": "..."} with no extra commentary.',
    ].join("\n");

    const payload = {
      before_context: origFull.slice(Math.max(0, origSpan.start - 600), origSpan.start),
      selected: origSpan.text,
      after_context: origFull.slice(origSpan.end, Math.min(origFull.length, origSpan.end + 600)),
      instruction,
    };

    const parsed = await requestAIJson(systemPrompt, payload, 2048);
    if (typeof parsed?.replacement !== "string") {
      throw new Error("AI가 수정 결과를 돌려주지 않았어요.");
    }
    newOriginalText = spliceText(origFull, origSpan, parsed.replacement);
    newDisplayText = newOriginalText;
  } else {
    const targetDisplayText = displaySpan ? displaySpan.text : job.selectedText;
    const dStart = displaySpan ? displaySpan.start : 0;
    const dEnd = displaySpan ? displaySpan.end : 0;

    const systemPrompt = [
      "You are a precision bilingual roleplay editor.",
      "The user is reading a translated chat message (`displayed_snippet`) and wants to edit ONLY that part according to `instruction`.",
      "1. Find the exact verbatim corresponding passage inside `original_full` and put it in `original_target` (MUST be an exact character-for-character substring of `original_full`).",
      "2. Rewrite `original_target` according to `instruction`, keeping the EXACT language, POV, tense, and style of `original_full`, into `original_replacement` (use \"\" if deleting).",
      "3. Produce `display_replacement`: the natural Korean version of `original_replacement` that seamlessly matches the tone, style, and any bilingual dialogue format (e.g., \"English [한글]\" or \"日本語 (한글)\") visible in `displayed_snippet` and its surrounding display context (use \"\" if deleting).",
      'Return ONLY valid JSON: {"original_target":"...","original_replacement":"...","display_replacement":"..."}',
    ].join("\n");

    const payload = {
      original_full: origFull,
      display_before_context: displaySpan
        ? display.fullText.slice(Math.max(0, dStart - 180), dStart)
        : "",
      displayed_snippet: targetDisplayText,
      display_after_context: displaySpan
        ? display.fullText.slice(dEnd, Math.min(display.fullText.length, dEnd + 180))
        : "",
      instruction,
    };

    const parsed = await requestAIJson(systemPrompt, payload, 2560);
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
        "원문에서 해당 부분을 찾지 못했어요. 한 문장 이상 조금 더 넉넉하게 드래그해서 다시 시도해 주세요!"
      );
    }

    newOriginalText = spliceText(origFull, origSpan, parsed.original_replacement);
    if (displaySpan) {
      newDisplayText = spliceText(display.fullText, displaySpan, parsed.display_replacement);
    } else {
      // 화면 매칭이 안 됐던 특수 케이스: 단순 치환 시도 후 실패 시 원문 대체 방지
      const fallbackSpan = findSpanInText(display.fullText, job.selectedText, "", "");
      if (!fallbackSpan) {
        throw new Error("화면 글에서 바꿀 위치를 찾지 못했어요. 조금 더 길게 드래그해 주세요!");
      }
      newDisplayText = spliceText(display.fullText, fallbackSpan, parsed.display_replacement);
    }
  }

  // 되돌리기 스냅샷 저장
  pushUndoSnapshot(job.mesId);

  // 메시지/스와이프 업데이트 (베녜 자동 전체 재번역 이벤트를 건드리지 않고 직접 반영)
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

  // 번역 저장소 동기화
  if (activeKind === "beignet") {
    if (!msg.extra) msg.extra = {};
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
  } else if (activeKind === "display_text") {
    if (!msg.extra) msg.extra = {};
    msg.extra.display_text = newDisplayText;
  }

  const visibleResult = activeKind === "original" ? newOriginalText : newDisplayText;
  renderMessageDom(job.mesId, visibleResult);
  await persistChat();

  toastr?.success?.("부분 수정 완료! (누르면 되돌리기)", "✏️ 톡톡 수정", {
    timeOut: 6000,
    onclick: () => undoLastEdit(),
  });
}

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
  btn.textContent = "✏️ 수정";
  btn.style.display = "none";

  // 모바일/PC 모두 클릭 시 드래그 선택이 먼저 풀리지 않도록 preventDefault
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
      openQuickEditModal(job);
    }
  });

  document.body.appendChild(btn);
  floatBtnEl = btn;
  return btn;
}

function captureCurrentSelection() {
  const settings = getSettings();
  if (!settings.enabled || isModalOpen) {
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

  // 입력창/팝업 내부 선택 무시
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

  // 선택 앞뒤 문맥 추출 (중복 문구 구분용)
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
    // 모바일에서는 기본 복사/공유 바가 선택 영역 위에 뜨므로 아래쪽에 우선 배치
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

async function openQuickEditModal(job) {
  if (isModalOpen || isSubmitting) return;
  const msg = getActiveChat()[job.mesId];
  if (!msg) return;

  isModalOpen = true;
  const settings = getSettings();
  const display = getDisplayState(msg);
  const canSwipe = isLatestSwipeableAiMessage(job.mesId);

  const wrap = document.createElement("div");
  wrap.className = "qe-modal-wrap";

  const modeLabel =
    display.kind === "beignet"
      ? "베녜 번역 연동"
      : display.kind === "display_text"
        ? "번역문 연동"
        : "원문 직접 수정";

  wrap.innerHTML = `
    <div class="qe-modal-title">
      <span>✏️ 톡톡 부분 수정</span>
      <span class="qe-mode-badge">${modeLabel}</span>
    </div>
    <div class="qe-preview-box" id="qe_preview_box"></div>
    ${settings.showQuickChips ? '<div class="qe-chips-row" id="qe_chips_row"></div>' : ""}
    <textarea class="text_pole qe-instruction-input" id="qe_instruction" rows="2" placeholder="예: 좀 더 다정하게 바꿔줘 / 이 대사 빼줘"></textarea>
    <div class="qe-status-text" id="qe_status_text"></div>
    <div class="qe-modal-footer">
      ${
        canSwipe
          ? `<label class="qe-swipe-check"><input type="checkbox" id="qe_new_swipe" /><span>새 스와이프로 저장</span></label>`
          : "<span></span>"
      }
      <div class="qe-modal-actions">
        <button type="button" class="menu_button" id="qe_cancel_btn">취소</button>
        <button type="button" class="menu_button" id="qe_apply_btn">✨ 바로 수정</button>
      </div>
    </div>
  `;

  const previewEl = wrap.querySelector("#qe_preview_box");
  previewEl.textContent = job.selectedText;

  const instructionEl = wrap.querySelector("#qe_instruction");
  const statusEl = wrap.querySelector("#qe_status_text");
  const applyBtn = wrap.querySelector("#qe_apply_btn");
  const cancelBtn = wrap.querySelector("#qe_cancel_btn");
  const newSwipeEl = wrap.querySelector("#qe_new_swipe");

  if (settings.showQuickChips) {
    const chipsRow = wrap.querySelector("#qe_chips_row");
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

  const runSubmit = async () => {
    if (isSubmitting) return;
    const instruction = instructionEl.value.trim();
    if (!instruction) {
      statusEl.textContent = "어떻게 고칠지 한 줄만 적어줘!";
      instructionEl.focus();
      return;
    }

    isSubmitting = true;
    applyBtn.disabled = true;
    cancelBtn.disabled = true;
    instructionEl.disabled = true;
    applyBtn.textContent = "✏️ 수정 중...";
    statusEl.textContent = "선택한 부분만 콕 집어서 고치고 있어요...";

    try {
      await executePartialEdit(job, instruction, Boolean(newSwipeEl?.checked));
      closePopup();
    } catch (err) {
      console.error(`[${MODULE_NAME}] 수정 실패:`, err);
      statusEl.textContent = getFriendlyErrorMessage(err);
      applyBtn.disabled = false;
      cancelBtn.disabled = false;
      instructionEl.disabled = false;
      applyBtn.textContent = "✨ 바로 수정";
    } finally {
      isSubmitting = false;
    }
  };

  applyBtn.addEventListener("click", runSubmit);
  cancelBtn.addEventListener("click", closePopup);
  instructionEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      runSubmit();
    }
  });

  setTimeout(() => instructionEl.focus(), 60);

  try {
    await callGenericPopup(wrap, POPUP_TYPE.TEXT, "", {
      wide: false,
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
        toastr?.info?.("이미 최신 버전입니다!", "✏️ 톡톡 수정");
        return;
      }
      if (statusEl) statusEl.textContent = "새 버전 적용 완료! 잠시 후 새로고침돼요.";
      toastr?.success?.("새 버전으로 업데이트했어요! 새로고침합니다.", "✏️ 톡톡 수정");
      setTimeout(() => location.reload(), 900);
      return;
    } catch (err) {
      lastError = String(err?.message || err);
    }
  }

  if (statusEl) statusEl.textContent = `업데이트 확인 실패 (${lastError || "오류"})`;
  toastr?.error?.("업데이트 확인에 실패했어요.", "✏️ 톡톡 수정");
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
      <b>✏️ 톡톡 수정</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <div class="qe-settings-card">
        <label class="qe-setting-row">
          <span>🟢 드래그 수정 버튼 켜기</span>
          <input type="checkbox" id="qe_enable_toggle" />
        </label>
        <label class="qe-setting-row">
          <span>🏷️ 빠른 수정 칩 버튼 보기</span>
          <input type="checkbox" id="qe_chips_toggle" />
        </label>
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
  const chipsEl = drawer.querySelector("#qe_chips_toggle");
  const profileEl = drawer.querySelector("#qe_profile_select");
  const refreshEl = drawer.querySelector("#qe_profile_refresh");
  const undoEl = drawer.querySelector("#qe_undo_btn");
  const updateEl = drawer.querySelector("#qe_update_btn");
  const statusEl = drawer.querySelector("#qe_update_status");

  enableEl.checked = Boolean(settings.enabled);
  chipsEl.checked = Boolean(settings.showQuickChips);
  populateProfileSelect(profileEl);

  enableEl.addEventListener("change", () => {
    getSettings().enabled = enableEl.checked;
    saveSettings();
    if (!enableEl.checked) hideFloatButton();
  });

  chipsEl.addEventListener("change", () => {
    getSettings().showQuickChips = chipsEl.checked;
    saveSettings();
  });

  profileEl.addEventListener("change", () => {
    getSettings().profileId = profileEl.value;
    saveSettings();
  });

  refreshEl.addEventListener("click", () => {
    populateProfileSelect(profileEl);
    toastr?.info?.("연결 프로필 목록을 새로 불러왔어요.", "✏️ 톡톡 수정");
  });

  undoEl.addEventListener("click", () => {
    undoLastEdit();
  });

  updateEl.addEventListener("click", () => {
    checkAndUpdateExtension(statusEl);
  });
}

jQuery(() => {
  mountSettingsPanel();

  document.addEventListener("pointerup", () => scheduleSelectionCheck(80));
  document.addEventListener("mouseup", () => scheduleSelectionCheck(60));
  document.addEventListener("touchend", () => scheduleSelectionCheck(180));
  document.addEventListener("selectionchange", () => scheduleSelectionCheck(200));
  window.addEventListener(
    "scroll",
    () => {
      if (floatBtnEl && floatBtnEl.style.display !== "none") {
        scheduleSelectionCheck(120);
      }
    },
    true
  );

  eventSource?.on?.(event_types.CHAT_CHANGED, () => {
    hideFloatButton();
    capturedSelection = null;
  });

  eventSource?.on?.(event_types.APP_READY, () => {
    mountSettingsPanel();
  });
});
