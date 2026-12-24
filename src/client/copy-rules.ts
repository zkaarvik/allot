/**
 * The writing rules a test can check (product plan §3.2). The copy test applies them to every piece
 * of text people read: JSX text, and strings that read as sentences. Rules about meaning, such as
 * naming the thing instead of "it", are for the copy review.
 */

/** Filler, hype and chirpy words that read as machine-written. Matched as whole words, any case. */
export const bannedWords = [
  "seamless",
  "seamlessly",
  "effortless",
  "effortlessly",
  "simply",
  "just",
  "easily",
  "unlock",
  "unlocks",
  "elevate",
  "empower",
  "supercharge",
  "streamline",
  "robust",
  "delve",
  "dive in",
  "journey",
  "magic",
  "magical",
  "game-changer",
  "oops",
  "uh-oh",
  "awesome",
  "voilà",
  "voila",
];

/** Patterns that break a rule, with the rule to show when one is found. */
export const bannedPatterns: { pattern: RegExp; rule: string }[] = [
  { pattern: /—/, rule: "No em dashes: use a period, comma or colon." },
  { pattern: /!/, rule: "No exclamation marks." },
  { pattern: /\p{Extended_Pictographic}/u, rule: "No emoji." },
  { pattern: /^(let's|here's|great|okay so)\b/i, rule: "No chirpy openers." },
  { pattern: /\bnot only\b/i, rule: 'No "Not only… but also…".' },
  { pattern: /\bwhether you're\b/i, rule: 'No "Whether you\'re X or Y…".' },
  { pattern: /\bit's not\b[^.]*,\s*it's\b/i, rule: "No \"It's not X, it's Y\"." },
  { pattern: /\b(you might want to|you may want to|consider)\b/i, rule: "No vague hedges: say what to do." },
  {
    pattern: /^something went wrong\.?$/i,
    rule: 'Never "Something went wrong" on its own: say what happened and what to do next.',
  },
  // Canadian English.
  {
    pattern:
      /\b(color|colors|center|centers|canceled|canceling|favorite|favorites|behavior|labeled|check(?=ing account))\b/i,
    rule: "Canadian spelling: colour, centre, cancelled, favourite, behaviour, labelled, chequing.",
  },
  {
    pattern: /\b\w*(author|categor|custom|normal|organ|recogn|summar)is(e|ed|es|ing|ation|ations)\b/i,
    rule: "Canadian spelling: -ize, as in categorize, authorize and recognize.",
  },
];

/** Button labels that don't say what they do (product plan §3.2: buttons say what they do). */
export const vagueLabels = ["OK", "Okay", "Submit", "Confirm", "Yes", "No", "Done", "Continue", "Click here"];
