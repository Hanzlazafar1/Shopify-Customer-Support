/**
 * Advanced Pre-LLM Conversational Rule Engine
 * Handles all common greetings, conversational small talk, courtesies,
 * "how are you" queries, and typos with 0 LLM tokens and 0 cost.
 */

export type QuickRuleResult = {
  handled: boolean;
  reply?: string;
};

interface QuickRulesContext {
  aiAgentName?: string;
  allowOrderTracking?: boolean;
  allowRefundRequests?: boolean;
  allowProductLookup?: boolean;
}

/**
 * Normalizes text:
 * 1. Lowercase & strip special symbols/emojis
 * 2. Collapse repeated characters (e.g. "heyyyy" -> "hey", "hiiii" -> "hi")
 * 3. Consolidate whitespace
 */
function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, " ") // replace punctuation/emojis with space
    .replace(/(.)\1{2,}/g, "$1") // collapse 3+ repeats e.g. "heyyy" -> "hey"
    .replace(/\s+/g, " ")
    .trim();
}

/** Pick a random response from a list to keep replies feeling fresh and natural */
function pickRandom(replies: string[]): string {
  const index = Math.floor(Math.random() * replies.length);
  return replies[index];
}

/** Calculate Levenshtein Distance for typo tolerance on short greeting words */
function isCloseTo(word: string, target: string, maxDistance: number = 1): boolean {
  if (Math.abs(word.length - target.length) > maxDistance) return false;
  if (word === target) return true;

  let matrix: number[][] = [];
  for (let i = 0; i <= word.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= target.length; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= word.length; i++) {
    for (let j = 1; j <= target.length; j++) {
      if (word[i - 1] === target[j - 1]) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1, // substitution
          matrix[i][j - 1] + 1,     // insertion
          matrix[i - 1][j] + 1      // deletion
        );
      }
    }
  }

  return matrix[word.length][target.length] <= maxDistance;
}

// Canonical greeting root words for fuzzy typo matching
const FUZZY_GREETINGS = ["hello", "helo", "hey", "hi", "hola", "salam"];

// Patterns for exact or phrase-based small talk
const GREETING_STARTERS = /^(hi|hello|helo|hey|hiya|yo|hola|salam|sup|howdy)\b/i;
const GREETING_TIME_PATTERNS = /^good\s*(morning|afternoon|evening|day|night|noon)\b/i;
const HOW_ARE_YOU_PATTERNS = /^(how\s*are\s*you|how\s*r\s*u|hows\s*it\s*going|how\s*are\s*things|how\s*do\s*you\s*do|whats\s*up|wassup|what\s*up)\b/i;
const AVAILABILITY_PATTERNS = /^(are\s*you\s*there|is\s*anyone\s*(there|here)|anyone\s*here|are\s*you\s*available|are\s*you\s*online|you\s*there)\b/i;

const GRATITUDE_PATTERNS = /^(thanks|thank\s*you|thank\s*u|thx|tysm|appreciate\s*it|many\s*thanks|jazakallah)\b/i;
const FAREWELL_PATTERNS = /^(bye|goodbye|good\s*bye|cya|see\s*you|see\s*ya|take\s*care|have\s*a\s*good\s*(day|one)|talk\s*later|thats\s*all|that\s*is\s*all|nothing\s*else)\b/i;
const ACKNOWLEDGMENT_PATTERNS = /^(ok|okay|okok|ok\s*ok|okay\s*okay|k|kk|got\s*it|understood|alright|all\s*right|cool|perfect|nice|sure|fine|great|awesome|good|sounds\s*good|yes|yeah|yup|yep|acha|theek(\s*hai)?)\b/i;
const BARE_CANCEL_PATTERNS = /^(cancel|cancle|stop|nevermind|never\s*mind|quit|exit|chodo|chor\s*do|rehne\s*do)$/i;
const IDENTITY_PATTERNS = /^(who\s*are\s*you|what\s*are\s*you|what\s*is\s*your\s*name|who\s*made\s*you|are\s*you\s*(a\s*)?(robot|ai|bot|real|human))\b/i;
const HELP_PATTERNS = /^(help|help\s*me|can\s*you\s*help(\s*me)?|what\s*can\s*you\s*do|how\s*can\s*you\s*help|menu|options)\b/i;

export function handleQuickConversationRules(
  rawText: string,
  context: QuickRulesContext = {}
): QuickRuleResult {
  const clean = normalizeText(rawText);
  if (!clean) {
    return { handled: false };
  }

  // Safety: If the message contains an order number like "#1001" or an email,
  // do NOT intercept it as small talk — let it pass to order tracking / refund flows!
  if (/#?\b\d{3,}\b/.test(clean) || clean.includes("@")) {
    return { handled: false };
  }

  const agentName = context.aiAgentName || "AI Assistant";

  // Build active feature description
  const features: string[] = [];
  if (context.allowOrderTracking !== false) features.push("track an order");
  if (context.allowRefundRequests !== false) features.push("request a return or refund");
  if (context.allowProductLookup !== false) features.push("search for products");
  const featureText = features.length > 0 ? features.join(", ") : "help with your shopping questions";

  const words = clean.split(" ");
  const firstWord = words[0];

  // 1. "How are you" / "What's up" inquiries
  if (HOW_ARE_YOU_PATTERNS.test(clean)) {
    return {
      handled: true,
      reply: pickRandom([
        `I'm doing well, thank you! How can I assist you with your shopping today?`,
        `Doing great and ready to help! I can ${featureText}. What can I do for you?`,
        `I'm here and ready to assist! How can I help you today?`,
      ]),
    };
  }

  // 2. "Are you there" / Availability inquiries
  if (AVAILABILITY_PATTERNS.test(clean)) {
    return {
      handled: true,
      reply: pickRandom([
        `Yes, I'm here! How can I help you today?`,
        `I'm online and ready to help! What can I look up for you?`,
        `Yes! I can help you ${featureText}. What do you need?`,
      ]),
    };
  }

  // 3. Time-of-day greetings ("good morning", "good evening", etc.)
  if (GREETING_TIME_PATTERNS.test(clean) && words.length <= 4) {
    return {
      handled: true,
      reply: pickRandom([
        `Hello! Good day! How can I help you today? I can ${featureText}.`,
        `Hi there! Hope you're having a great day. How can I assist you?`,
      ]),
    };
  }

  // 4. General greetings & typos ("hi", "hello", "helo", "hlelo", "hey there", etc.)
  const isDirectGreeting = GREETING_STARTERS.test(clean);
  const isFuzzyGreeting = words.length <= 3 && FUZZY_GREETINGS.some((target) => isCloseTo(firstWord, target, 1));

  if ((isDirectGreeting || isFuzzyGreeting) && words.length <= 5) {
    return {
      handled: true,
      reply: pickRandom([
        `Hello! I'm ${agentName}. How can I assist you today? I can ${featureText}.`,
        `Hi there! Welcome to our store. How can I help you today?`,
        `Hello! Looking for something in particular? I can help you ${featureText}.`,
      ]),
    };
  }

  // 5. Gratitude ("thanks", "thank you so much", "thx")
  if (GRATITUDE_PATTERNS.test(clean)) {
    return {
      handled: true,
      reply: pickRandom([
        `You're very welcome! Let me know if you need anything else.`,
        `Happy to help! Have a wonderful day!`,
        `Anytime! Feel free to ask if there's anything else I can do for you.`,
      ]),
    };
  }

  // 6. Farewells ("bye", "goodbye", "see you", "that's all")
  if (FAREWELL_PATTERNS.test(clean)) {
    return {
      handled: true,
      reply: pickRandom([
        `Goodbye! Thank you for visiting our store. Reach out anytime!`,
        `Have a wonderful day! We're here whenever you need us.`,
        `Take care! Happy shopping!`,
      ]),
    };
  }

  // 7. Short affirmations & acknowledgments ("ok", "okok", "kk", "good", "cool", "yes", "sure")
  if (ACKNOWLEDGMENT_PATTERNS.test(clean) && words.length <= 3) {
    return {
      handled: true,
      reply: pickRandom([
        `Sounds good! Let me know if you need help with anything else.`,
        `Great! How else can I assist you today?`,
        `Understood! What would you like to explore next?`,
      ]),
    };
  }

  // 7b. Bare cancel/stop when no active flow is running (never intercepts "cancel my order")
  if (BARE_CANCEL_PATTERNS.test(clean)) {
    return {
      handled: true,
      reply: `Okay, stopped. Let me know how else I can help you today!`,
    };
  }

  // 8. Bot identity ("who are you", "what is your name", "are you ai")
  if (IDENTITY_PATTERNS.test(clean)) {
    return {
      handled: true,
      reply: `I am ${agentName}, your automated customer assistant for this store. I can ${featureText}.`,
    };
  }

  // 9. Help / Options request ("help", "what can you do", "menu")
  if (HELP_PATTERNS.test(clean)) {
    return {
      handled: true,
      reply: `I can help you with: ${featureText}. You can also click the quick buttons below or type your question directly!`,
    };
  }

  return { handled: false };
}
