// load_tools: the way to a tool group that was not loaded for this turn (see domain/tool-routing).
// Calling it adds the group, so the model's next step is offered those tools, and returns the
// instructions that go with them.
import { z } from 'zod';
import { GROUP_LABEL, TOOL_GROUPS, type ToolGroup } from '../domain/tool-routing';
import { defineTool, type AssistantTool } from './tool-definition';

export const LOAD_TOOLS = 'load_tools';

/** `loaded` is the turn's set of groups; this tool adds to it. `guidance` gives a group's instructions. */
export function loadToolsTool(loaded: Set<ToolGroup>, guidance: (group: ToolGroup) => string): AssistantTool {
  return defineTool(
    LOAD_TOOLS,
    `Load a group of tools that is not loaded yet, then use them in your next step. Groups: ${TOOL_GROUPS.map(g => `${g} = ${GROUP_LABEL[g]}`).join('; ')}. Call it as soon as the user's request needs one of them; it is quick and the user does not see it.`,
    z.strictObject({ groups: z.array(z.enum(TOOL_GROUPS)).min(1).max(TOOL_GROUPS.length).describe('The groups to load') }),
    async ({ groups }) => {
      const added = [...new Set(groups)].filter(g => !loaded.has(g));
      for (const group of groups) loaded.add(group);
      // Research and live tests work on strategies.
      if ((loaded.has('research') || loaded.has('live')) && !loaded.has('strategy')) { loaded.add('strategy'); added.push('strategy'); }
      return {
        result: {
          loaded: [...loaded],
          note: added.length ? 'These tools are available from your next step. Follow the instructions below when you use them.' : 'Those tools were already loaded; use them.',
          instructions: added.map(g => guidance(g)).filter(Boolean).join('\n\n'),
        },
      };
    },
  );
}
