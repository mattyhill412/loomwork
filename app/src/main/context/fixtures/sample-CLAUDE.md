# pocket_orchard

Sample farming game built in **Unity 6000.6.8f1** (Unity 6.6) with **URP**.

## Unity project
- Always commit `.meta` files alongside their assets; never hand-write or hand-edit `.meta` files or GUIDs — let Unity generate them.
- Game code goes under `Assets/_Project/` (Scripts, Prefabs, Scenes, Art, Audio).

## Roles

There are two roles. If your working directory is the main checkout, you are the **commander**. If it is a task worktree, you are a **worker**.

### Worker contract (task worktrees)
- Your task is in `.task/BRIEF.md`. Do exactly that scope; if the brief is ambiguous or blocked, write the question in `.task/REPORT.md` under **Blocked** and stop.
- Before **every** commit, run `powershell -NoProfile -ExecutionPolicy Bypass -File tools/agents/compile-check.ps1` from your worktree root (~1 min). It must print `COMPILE OK`.
- When done, write `.task/REPORT.md`:
  - **Summary** — what was built.
  - **Blocked / follow-ups** — open questions, suggested next tasks.
  Then stop and wait.
