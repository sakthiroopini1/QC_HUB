'use strict';

const REQUEST_PATTERNS = [
  { regex: /\b(please|pls|plz|kindly)\b/i, label: 'direct request' },
  {
    regex: /\b(can you|could you|would you|will you|need you to|want you to|requesting you to)\b/i,
    label: 'direct assignment',
  },
  {
    regex: /\b(assigning|assigned to you|over to you|on your plate|action item|to-?do|pick this up|take this up|take a look|look into)\b/i,
    label: 'explicit assignment',
  },
  {
    regex: /\bhelp\s+(me|us)?\s*(with|check|test|verify|retest|review|validate)\b/i,
    label: 'help request',
  },
];

const ACTION_VERB_REGEX =
  /\b(re-?test|test|verify|validate|check|confirm|reproduce|repro|investigate|debug|audit|review(?:s|ed)?|qc|feedback|plan(?:ning)?|log a bug|raise a bug|file a bug|report a bug|update|add tests?|write tests?|run (?:the )?(?:suite|tests?|playwright|regression|smoke)|smoke test|regression|sign[- ]?off|prepare|share|send|document|track|follow[- ]?up|compare|monitor|automate|deploy|fix)\b/i;

const DEADLINE_REGEX =
  /\b(today|eod|end of day|tomorrow|asap|urgent|high priority|p0|p1|before (?:release|deploy|deployment|demo|staging|prod)|by \d{1,2}(?::\d{2})?\s?(?:am|pm)|by (?:monday|tuesday|wednesday|thursday|friday|eod))\b/i;

const PURE_BANTER_REGEX =
  /^(?:thanks?|thank you|thx|ty|cheers|noted|got it|sounds good|ok(?:ay)?|sure|great|awesome|nice|cool|good (?:morning|afternoon|evening)|gm|ge|happy \w+|congrats|congratulations|welcome|lol|haha+|np|no problem|acknowledged|will do|all good|makes sense|perfect|super|done|merged|deployed|fixed it|thanks a lot|thank you so much)[\s!.,🙏👍]*$/i;

const PURE_FYI_PREFIX_REGEX =
  /^(?:just\s+)?(?:fyi|for your info(?:rmation)?|heads[- ]?up|just sharing|just letting you know|quick update|no action needed|for awareness)\b/i;

const NO_ACTION_REGEX = /\b(no action needed|just fyi|purely fyi|no action required|for your awareness only)\b/i;

const SOCIAL_QUESTION_REGEX =
  /^(?:how are you|are you (?:there|around|free|online|joining|in office)|had lunch|did you eat|good morning|what'?s up)\b/i;

/**
 * Checks whether a Google Chat message directly @mentions the target user
 * (explicitly rejecting self-authored messages and @all mentions).
 *
 * @param {object} message Google Chat API Message resource
 * @param {string} selfUserName Resource name e.g. 'users/1234567890'
 * @returns {boolean}
 */
function isDirectUserMention(message, selfUserName) {
  if (!message || !selfUserName) return false;

  const senderName = message.sender?.name || '';
  if (senderName && senderName === selfUserName) {
    return false;
  }

  const annotations = Array.isArray(message.annotations) ? message.annotations : [];
  for (const ann of annotations) {
    if (ann?.type !== 'USER_MENTION') continue;
    const mention = ann.userMention;
    if (!mention) continue;
    if (mention.type === 'MENTION_ALL') continue;
    if (mention.user?.name === selfUserName) {
      return true;
    }
  }

  return false;
}

/**
 * Removes the target user's @mention text using Google Chat annotation offsets
 * (falling back to stripping raw <users/...> markers).
 */
function stripSelfMentions(rawText, message, selfUserName) {
  const text = String(rawText || '');
  if (!text) return '';

  const annotations = Array.isArray(message?.annotations) ? message.annotations : [];
  const spans = annotations
    .filter(
      (a) =>
        a?.type === 'USER_MENTION' &&
        a.userMention?.type !== 'MENTION_ALL' &&
        (!selfUserName || a.userMention?.user?.name === selfUserName) &&
        Number.isInteger(a.startIndex) &&
        Number.isInteger(a.length) &&
        a.length > 0
    )
    .sort((a, b) => b.startIndex - a.startIndex);

  let cleaned = text;
  for (const span of spans) {
    const start = span.startIndex;
    const end = Math.min(cleaned.length, start + span.length);
    if (start >= 0 && start < cleaned.length) {
      cleaned = `${cleaned.slice(0, start)} ${cleaned.slice(end)}`;
    }
  }

  cleaned = cleaned
    .replace(/<users\/[^>]+>/g, ' ')
    .replace(/^[\s,:-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}

/**
 * Produces a concise, plain-English task title from a cleaned chat message.
 */
function extractSuggestedTitle(cleanedText, maxLen = 140) {
  let firstLine = String(cleanedText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);

  if (!firstLine) return '';

  // Strip common conversational greetings & soft request prefixes
  firstLine = firstLine
    .replace(/^(?:hi|hey|hello|dear|team)[,\s!:-]+/i, '')
    .replace(
      /^(?:please|pls|plz|kindly|can you(?: please| pls)?|could you(?: please| pls)?|would you(?: please| pls)?|need you to|want you to)\s+/i,
      ''
    )
    .replace(/\s+(?:please|pls|plz|thanks?|thank you)[\s!.]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!firstLine) {
    firstLine = String(cleanedText || '').trim();
  }

  // Capitalize first alphabetic character
  firstLine = firstLine.charAt(0).toUpperCase() + firstLine.slice(1);

  if (firstLine.length > maxLen) {
    return `${firstLine.slice(0, maxLen - 1).trimEnd()}…`;
  }
  return firstLine;
}

/**
 * Matches Space display name first, then message text against projectHints map.
 * @param {string} spaceName
 * @param {string} messageText
 * @param {Record<string, string>} projectHints
 * @returns {string | null}
 */
function inferProjectSlugHint(spaceName, messageText, projectHints = {}) {
  if (!projectHints || typeof projectHints !== 'object') return null;

  const entries = Object.entries(projectHints).filter(
    ([k, v]) => typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()
  );
  if (entries.length === 0) return null;

  const lowerSpace = String(spaceName || '').toLowerCase();
  for (const [needle, slug] of entries) {
    if (lowerSpace.includes(needle.toLowerCase())) {
      return slug.trim();
    }
  }

  const lowerMsg = String(messageText || '').toLowerCase();
  for (const [needle, slug] of entries) {
    if (lowerMsg.includes(needle.toLowerCase())) {
      return slug.trim();
    }
  }

  return null;
}

/**
 * Builds a clean Google Chat web deep link from space & thread/message resource names.
 */
function buildChatMessageUrl(spaceResourceName, threadResourceName) {
  const spaceMatch = String(spaceResourceName || '').match(/^spaces\/([^/]+)$/);
  if (!spaceMatch) return '';
  const spaceId = spaceMatch[1];

  const threadMatch = String(threadResourceName || '').match(/\/threads\/([^/]+)$/);
  if (threadMatch) {
    return `https://chat.google.com/room/${spaceId}/${threadMatch[1]}`;
  }
  return `https://chat.google.com/room/${spaceId}`;
}

/**
 * Deterministic classifier that decides whether a Google Chat message is an
 * assigned task directed at the user (vs. banter, @all, or pure FYI).
 *
 * @param {object} message Google Chat API Message resource
 * @param {object} options
 * @param {string} options.selfUserName Authenticated user's Chat resource name (users/...)
 * @param {string} [options.spaceName] Human-readable Space display name
 * @param {Record<string, string>} [options.projectHints] Substring -> qc-hub project slug map
 * @returns {{
 *   isTask: boolean,
 *   score: number,
 *   reason: string,
 *   suggestedTitle: string,
 *   projectSlugHint: string | null,
 *   cleanedText: string
 * }}
 */
function classifyChatMessage(message, { selfUserName, spaceName = '', projectHints = {} } = {}) {
  if (!isDirectUserMention(message, selfUserName)) {
    return {
      isTask: false,
      score: 0,
      reason: 'Not a direct @mention of you (or authored by you / @all).',
      suggestedTitle: '',
      projectSlugHint: null,
      cleanedText: '',
    };
  }

  const rawText = String(message.text || message.formattedText || '').trim();
  const cleanedText = stripSelfMentions(rawText, message, selfUserName);
  const words = cleanedText.split(/\s+/).filter(Boolean);

  if (words.length < 3 || cleanedText.length < 10) {
    return {
      isTask: false,
      score: 0,
      reason: 'Short acknowledgment or empty message.',
      suggestedTitle: '',
      projectSlugHint: null,
      cleanedText,
    };
  }

  if (PURE_BANTER_REGEX.test(cleanedText)) {
    return {
      isTask: false,
      score: 0,
      reason: 'Casual acknowledgment or banter.',
      suggestedTitle: '',
      projectSlugHint: null,
      cleanedText,
    };
  }

  if (NO_ACTION_REGEX.test(cleanedText)) {
    return {
      isTask: false,
      score: 0,
      reason: 'Marked as FYI / no action required.',
      suggestedTitle: '',
      projectSlugHint: null,
      cleanedText,
    };
  }

  let score = 0;
  const reasons = [];

  for (const { regex, label } of REQUEST_PATTERNS) {
    if (regex.test(cleanedText)) {
      score += 2;
      reasons.push(label);
      break;
    }
  }

  const verbMatch = cleanedText.match(ACTION_VERB_REGEX);
  if (verbMatch) {
    score += 1.5;
    reasons.push(`action verb ("${verbMatch[0].toLowerCase()}")`);
  }

  const deadlineMatch = cleanedText.match(DEADLINE_REGEX);
  if (deadlineMatch) {
    score += 1;
    reasons.push(`timeline cue ("${deadlineMatch[0].toLowerCase()}")`);
  }

  const isQuestion = cleanedText.includes('?');
  if (isQuestion && words.length >= 4 && !SOCIAL_QUESTION_REGEX.test(cleanedText)) {
    score += 0.75;
    reasons.push('actionable question');
  }

  // Pure FYI prefix without a strong request cue is treated as non-task FYI
  if (PURE_FYI_PREFIX_REGEX.test(cleanedText) && score < 3.0) {
    return {
      isTask: false,
      score,
      reason: 'Informational FYI without an explicit assignment.',
      suggestedTitle: '',
      projectSlugHint: null,
      cleanedText,
    };
  }

  const isTask = score >= 1.5;
  if (!isTask) {
    return {
      isTask: false,
      score,
      reason: 'No task assignment or action cue detected.',
      suggestedTitle: '',
      projectSlugHint: null,
      cleanedText,
    };
  }

  const suggestedTitle = extractSuggestedTitle(cleanedText);
  const projectSlugHint = inferProjectSlugHint(spaceName, cleanedText, projectHints);

  return {
    isTask: true,
    score,
    reason: `Matched ${reasons.join(' + ')}`,
    suggestedTitle,
    projectSlugHint,
    cleanedText,
  };
}

module.exports = {
  buildChatMessageUrl,
  classifyChatMessage,
  extractSuggestedTitle,
  inferProjectSlugHint,
  isDirectUserMention,
  stripSelfMentions,
};
