// What one message needs, judged from its words before the model is called. Pure. Every guess has a
// way back: a missing picture can be asked for (view_chart), a missing tool group loaded (load_tools).

/** Words about how things look on the chart, or that point at something on it. */
const VISUAL = /\b(see|seeing|look\w*|picture|screen ?shot|pattern\w*|candle\w*|wicks?|draw\w*|drawn|lines?|box(es)?|zones?|levels?|trend\w*|analy[sz]\w*|analysis|setups?|support|resistance|structure|break ?out\w*|shape|mark\w*|this chart|(on|in) (my|the) chart|what do you think|here|there|wrong|correct\w*|dekh\w*)\b/i;

/** Requests a picture of the chart adds nothing to: figures, the account, the app itself, small talk. */
const NO_PICTURE = /\b(price|how much|quote|open|switch|go to|take me|orders?|buy|sell|positions?|balance|equity|account|alerts?|notify|watch ?list|theme|dark mode|light mode|layout|how do i|how to|where (is|can)|settings|holdings?|portfolio|news|calendar|remember|forget)\b|^(hi|hello|hey|thanks|thank you|ok(ay)?|cool|great)[\s!.]*$/i;

/**
 * Whether the picture of the chart goes with the question. When the words do not settle it, it does:
 * a wrongly attached picture costs tokens, a missing one costs a step.
 */
export function needsChartPicture(input: { message: string; teaching?: boolean; hasFiles?: boolean }): boolean {
  if (input.teaching || input.hasFiles || VISUAL.test(input.message)) return true;
  return !NO_PICTURE.test(input.message.trim());
}
