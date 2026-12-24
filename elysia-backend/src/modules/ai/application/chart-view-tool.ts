// view_chart: the picture of the chart that came with the message, for when it was not attached to
// the question (context/select) and the answer turns out to need it.
import { z } from 'zod';
import { defineTool, type AssistantTool } from './tool-definition';

export const VIEW_CHART = 'view_chart';

export function viewChartTool(picture: string): AssistantTool {
  return defineTool(
    VIEW_CHART,
    'Look at a picture of the chart on their screen as it is right now: candles, indicators, drawings, the price scale and the time axis. Call it when the answer depends on how something looks (a pattern, a candle, where a drawing sits) and no picture came with the message. It is shown to you right after this step.',
    z.strictObject({}),
    async () => ({ result: { note: 'The picture follows. Read exact prices from tools or the drawing list, not by eye.' }, images: [picture] }),
  );
}
