# Paper DAG

Run this from the project where you want to use `paper-dag`.

```sh
npx skills add ideless/paper-dag -a codex claude-code opencode
```

To target one agent, pass only its name after `-a`. Add `-g` to make the skill available across your projects. Start a new agent session after installing.

See the [Skills CLI documentation](https://github.com/vercel-labs/skills) for more installation options and supported agents.

## Agent prompts

Replace `path/to/paper.pdf` with the path to your paper, then paste the prompt into your agent session.

### Codex

```text
Use $paper-dag to turn path/to/paper.pdf into a proof-dependency graph. Save it as dag.json and validate it.
```

### Claude Code

```text
/paper-dag Turn path/to/paper.pdf into a proof-dependency graph. Save it as dag.json and validate it.
```

### OpenCode

```text
Use the paper-dag skill to turn path/to/paper.pdf into a proof-dependency graph. Save it as dag.json and validate it.
```

### Other agents

The OpenCode prompt also works with other agents that have the skill installed. For an agent that reads the skill instructions directly, use this prompt.

```text
Read and follow https://github.com/ideless/paper-dag/blob/main/skills/paper-dag/SKILL.md to turn path/to/paper.pdf into a proof-dependency graph. Save it as dag.json and validate it with the skill's validator.
```

## View the graph

To verify that the graph renders, load `dag.json` with **Open JSON…** in the [Paper DAG viewer](https://ideless.github.io/paper-dag/).

To run the viewer locally, use `npm ci` and `npm run dev`, then open the URL Vite prints. To test the production build and offline support, run `npm run build` followed by `npm run preview`.
