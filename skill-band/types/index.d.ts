// A skill as the engine described it when it expanded the skill's prompt
export type SkillInfo = {
  // As the engine names it, a plugin's with its prefix (`anthropic-skills:docx`)
  name: string;
  // Where it comes from, in the engine's words (`userSettings`, `plugin`, `built-in`, ...)
  source: string;
  pluginName?: string;
  // The frontmatter's description, whitespace folded
  description?: string;
};

// A skill loaded into the main conversation: how often, and in which turn of the main loop last
export type SkillEntry = SkillInfo & { count: number; turn: number };

// A forking skill the main conversation started, which runs in an agent of its own
export type SkillRun = SkillInfo & {
  // Tells the runs apart, also while the agent is still a guess
  id: string;
  // The agent the run goes on in: the first to start after the expansion, until the Skill call names it
  agentId: string;
  state: 'running' | 'done' | 'failed' | 'stopped';
};

declare module 'claude-code' {
  interface PluginState {
    'skill-band': {
      // In the order they were first loaded
      skills: SkillEntry[];
      // Counts the main loop's turns; a skill loaded in the latest one is drawn emphasized
      turn: number;
      // Running, and ended ones until the person's next prompt, in the order they started
      runs: SkillRun[];
      // Whether the row is drawn, as the plugin's setting has it
      isShown: boolean;
      // Whether a turn of the main loop runs: a skill loaded meanwhile belongs to it
      isWorking: boolean;
      // The session id whose conversation the band shows; empty until the band has taken one up
      conversation: string;
    };
  }
}
